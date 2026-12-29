import fs from 'node:fs/promises';
import { PdftoppmMissingError, renderPdfPageToPng } from '../parsers/pdf-vlm.js';
import type { LLMProvider, VLMProvider } from '../providers/types.js';
import { ValidationError } from '../storage/fs-store.js';
import { DIAGRAM_PROMPT_GUIDANCE } from '../types/constants.js';
import {
  DiagramSchema,
  LLMSingleQuestionSolveOutputSchema,
  type Chapter,
  type Currency,
  type Diagram,
  type Question,
  type QuestionSolvedBy,
  type SourceKind,
  type UsageStats,
} from '../types/schemas.js';
import {
  detectFigureQuestion,
  sanitizeDiagramSvg,
  validateMermaidSyntax,
} from '../utils/diagram-utils.js';
import { repairAndParseJson } from '../utils/json-repair.js';

export type QuestionSolveMode = 'auto' | 'text' | 'vision' | 'diagram_only';

export interface PdfPageRenderTarget {
  pdfPath: string;
  sourceId: string;
  sourceKind?: SourceKind;
  page: number;
  /** Pre-resolved local slide-media image paths for PPTX slides (zero pdftoppm dependency). */
  slideImagePaths?: string[];
}

export interface VisionAttachmentDescriptor {
  sourceKind: 'pdf' | 'pptx';
  page: number;
  subIndex?: number;
  subTotal?: number;
}

export interface SolveSingleQuestionParams {
  courseId: string;
  question: Question;
  chapter?: Chapter;
  mode?: QuestionSolveMode;
  includeDiagram?: boolean;
  pageTextContext?: string;
  /** Primary PDF page citation (kept for backward compatibility). */
  pdfPageInfo?: PdfPageRenderTarget;
  /** All cited PDF pages in order for cross-page figure problems (P2-4). */
  pdfPageInfos?: PdfPageRenderTarget[];
  llm: LLMProvider | null;
  vlm: VLMProvider | null;
  hasPdftoppm: boolean;
  pdftoppmPath?: string;
  jsonMode?: 'json_object' | 'prompt_only';
  maxOutputTokens?: number;
  /** Optional PNG renderer hook (defaults to renderPdfPageToPng with windowsHide: true). */
  renderPdfPage?: (pdfPath: string, page: number) => Promise<Buffer>;
  signal?: AbortSignal;
}

export interface SolveSingleQuestionResult {
  answer: string;
  explanation: string;
  diagram?: Diagram;
  solvedBy: QuestionSolvedBy;
  model: string;
  usage: UsageStats;
}

export const TEXT_SOLVE_SYSTEM_PROMPT = [
  '你是严谨的全学科大学课程解题助教。请针对给定单道题目给出准确答案与清晰分步解析，仅输出完整合法 JSON。',
  '1. 正文使用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写（如 \\\\frac）。',
  '2. 选择题 answer 须明确给出正确选项字母（如 "B"）；填空/计算/简答题给出简洁准确的最终答案，explanation 写出完整推导步骤与核验依据。',
  '3. 若题干明显依赖原书插图且仅凭纯文本无法唯一确定图中参数，请如实指出缺失条件，切勿编造不存在的数值。',
  '4. JSON 键：{"answer":"最终答案","explanation":"完整解析","diagram":{"kind":"mermaid"|"svg","code":"...","caption":"..."}}（diagram 为可选字段）。',
  `5. ${DIAGRAM_PROMPT_GUIDANCE}`,
].join('\n');

export const DIAGRAM_ONLY_SYSTEM_PROMPT = [
  '你是严谨的全学科数图结合教学可视化专家。请仅针对给定的一道题目及其已有答案/解析，绘制一张「直击本题几何/结构/原理的清晰示意图」，仅输出完整合法 JSON。',
  '1. 严禁修改或复述整段文字解析，只输出：{"diagram":{"kind":"svg"|"mermaid","code":"...","caption":"简短中文图题"}}。',
  '2. 选型原则（全学科通用）：',
  '   - 凡涉及坐标平面、数轴区间、函数图像、几何图形、复平面零极点/根轨迹/相角矢量、频域折线、受力分析、供需曲线、波形图等「几何/数学/物理/工程」题目，**优先输出自包含纯几何 SVG**：必须带 viewBox="0 0 560 320"（或合理比例）、清晰坐标轴与箭头、标出本题核心点/坐标/角度/区间/数值标签（font-size="12"~14"），主线用 #155E5F、重点标注用 #D97706 或 #DC2626、文字与轴用 #141920（暗色模式自动反色适配），严禁 <script> / <foreignObject> / 事件属性 / 外部 URL；',
  '   - 凡涉及算法流程、数据结构树/图、状态转移、网络协议时序、系统框图、概念推导逻辑链的题目，**输出标准 Mermaid**（flowchart TD/LR、stateDiagram-v2、sequenceDiagram 等），节点文字简洁无未转义特殊括号。',
  '3. 图中数值、零极点、坐标、方向与结论必须与题目及已有答案 100% 一致，绝不凭空编造冲突数据；严禁输出 ASCII 字符画。',
].join('\n');

export function extractValidatedDiagram(rawObj: unknown): Diagram {
  const candidate =
    rawObj && typeof rawObj === 'object' && 'diagram' in rawObj
      ? (rawObj as { diagram?: unknown }).diagram
      : rawObj;
  const parsed = DiagramSchema.parse(candidate);
  if (parsed.kind === 'svg') {
    const clean = sanitizeDiagramSvg(parsed.code);
    if (!clean) {
      throw new Error('生成的 SVG 示意图未通过安全白名单校验或结构不完整');
    }
    return { ...parsed, code: clean };
  }
  const checkedMermaid = validateMermaidSyntax(parsed.code);
  if (!checkedMermaid.ok) {
    throw new Error(checkedMermaid.error);
  }
  return { ...parsed, code: checkedMermaid.code };
}

const EXPLICIT_ANSWER_INLINE_RE =
  /^(?:[-*•>\s]*)(?:\*{1,2})?(?:【\s*(?:最终答案|参考答案|正确答案|标准答案|答案|答)\s*】|(?:最终答案|参考答案|正确答案|标准答案|答案|答)|(?:Final\s+)?Answer)(?:\*{1,2})?\s*[:：]\s*(.+)$/i;

const EXPLICIT_ANSWER_HEADER_RE =
  /^(?:[-*•>#\s]*)(?:\*{1,2})?(?:【\s*(?:最终答案|参考答案|正确答案|标准答案|答案|答)\s*】|(?:最终答案|参考答案|正确答案|标准答案|答案|答)|(?:Final\s+)?Answer)(?:\*{1,2})?\s*[:：]?\s*$/i;

const EXPLICIT_EXPLANATION_RE =
  /^(?:[-*•>#\s]*)(?:\*{1,2})?(?:【\s*(?:详细解析|解析|解答|解题步骤|推导过程|证明|解)\s*】|(?:详细解析|解析|解答|解题步骤|推导过程|证明|解)|(?:Solution|Explanation|Derivation))(?:\*{1,2})?\s*[:：]?\s*(.*)$/i;

/**
 * Strict plain-text fallback parser (P2-5):
 * ONLY adopts non-JSON VLM text if it contains an explicit answer label (e.g. `答案：...` / `Answer: ...`).
 * Rejects arbitrary prose, refusals, or truncated JSON fragments so garbage is never saved as an answer.
 */
export function extractExplicitPlainTextAnswer(
  rawText: string,
): { answer: string; explanation: string } | null {
  const cleaned = rawText
    .replace(/^```(?:json|markdown|text)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned || cleaned.startsWith('{') || /^"answer"\s*:/i.test(cleaned)) {
    return null;
  }

  const lines = cleaned.split(/\r?\n/);
  let answer = '';
  let answerStartIdx = -1;
  let answerEndIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const inlineMatch = EXPLICIT_ANSWER_INLINE_RE.exec(line);
    if (inlineMatch?.[1]?.trim()) {
      answer = inlineMatch[1]!.trim();
      answerStartIdx = i;
      answerEndIdx = i;
      break;
    }
    if (EXPLICIT_ANSWER_HEADER_RE.test(line)) {
      const nextLines: string[] = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const nextLine = lines[j]!.trim();
        if (!nextLine) {
          if (nextLines.length > 0) break;
          continue;
        }
        if (EXPLICIT_EXPLANATION_RE.test(nextLine)) break;
        nextLines.push(nextLine);
        if (nextLines.length >= 3) break;
      }
      if (nextLines.length > 0) {
        answer = nextLines.join('\n').trim();
        answerStartIdx = i;
        answerEndIdx = j - 1;
        break;
      }
    }
  }

  if (!answer || answer.startsWith('{') || /^["']?answer["']?\s*:/i.test(answer)) {
    return null;
  }

  // Gather explanation from explicit section or remaining lines outside the answer marker
  const expLines: string[] = [];
  let inExpSection = false;
  for (let i = 0; i < lines.length; i++) {
    if (i >= answerStartIdx && i <= answerEndIdx) continue;
    const line = lines[i]!.trim();
    if (!line) continue;
    const expMatch = EXPLICIT_EXPLANATION_RE.exec(line);
    if (expMatch) {
      inExpSection = true;
      if (expMatch[1]?.trim()) expLines.push(expMatch[1]!.trim());
      continue;
    }
    if (inExpSection || i > answerEndIdx) {
      expLines.push(line);
    }
  }

  const explanation = expLines.join('\n').trim() || cleaned;
  return { answer, explanation };
}

export function formatVisionAttachmentSummary(
  visionImages?: VisionAttachmentDescriptor[],
  visionPages?: number[],
): { headerDesc: string; mappingLines: string[] } | null {
  if (visionImages && visionImages.length > 0) {
    const hasPptx = visionImages.some((v) => v.sourceKind === 'pptx');
    const hasPdf = visionImages.some((v) => v.sourceKind === 'pdf');
    const mappingLines = visionImages.map((v, idx) =>
      v.sourceKind === 'pptx'
        ? `- 图 ${idx + 1}：PPTX 幻灯片第 ${v.page} 页${v.subTotal && v.subTotal > 1 ? `第 ${v.subIndex ?? 1}/${v.subTotal} 张` : ''}嵌入原图`
        : `- 图 ${idx + 1}：原书 PDF 第 ${v.page} 页整页截图`,
    );
    const headerDesc =
      visionImages.length === 1
        ? visionImages[0]!.sourceKind === 'pptx'
          ? `PPTX 幻灯片第 ${visionImages[0]!.page} 页嵌入原图`
          : `原书第 ${visionImages[0]!.page} 页`
        : hasPptx && !hasPdf
          ? `PPTX 幻灯片嵌入原图（共 ${visionImages.length} 张，按下方编号顺序附后）`
          : `课件与原书视觉材料（共 ${visionImages.length} 张，按下方编号顺序附后）`;
    return { headerDesc, mappingLines };
  }
  if (visionPages && visionPages.length > 0) {
    const headerDesc =
      visionPages.length === 1
        ? `原书第 ${visionPages[0]} 页`
        : `原书跨页：第 ${visionPages.join('、')} 页（共 ${visionPages.length} 张页面截图，按页码先后顺序附后）`;
    return { headerDesc, mappingLines: [] };
  }
  return null;
}

export function buildQuestionPromptBody(params: {
  question: Question;
  chapterTitle?: string;
  pageTextContext?: string;
  includeDiagram: boolean;
  visionPages?: number[];
  visionImages?: VisionAttachmentDescriptor[];
}): string {
  const { question, chapterTitle, pageTextContext, includeDiagram, visionPages, visionImages } =
    params;
  const lines: string[] = [];
  const visionSummary = formatVisionAttachmentSummary(visionImages, visionPages);
  if (visionSummary) {
    lines.push(
      `# 单题看图求解（${visionSummary.headerDesc}）`,
      '请结合所附原页截图/幻灯片嵌入原图中的插图、坐标、标注与公式，精准求解下方指定题目，并仅输出合法 JSON：{"answer":"最终答案","explanation":"完整推导步骤","diagram":可选}。',
      ...(visionSummary.mappingLines.length > 0
        ? ['【附图顺序与来源映射】', ...visionSummary.mappingLines]
        : []),
      question.sourceNumber
        ? `【严格聚焦】整页截图或幻灯片插图可能包含多道相邻题目或无关图形。你必须**只求解题号「${question.sourceNumber}」且与下方题干完全匹配的这一道题**，忽略同页上的其他题目与图形。`
        : '【严格聚焦】整页截图或幻灯片插图可能包含多道相邻题目或无关图形。你必须**只求解与下方题干完全匹配的这一道题**，忽略同页上的其他题目与图形。',
      '正文公式使用标准 LaTeX（$...$ / $$...$$），JSON 字符串反斜杠双写；严禁输出 ASCII 字符画。',
      includeDiagram ? DIAGRAM_PROMPT_GUIDANCE : '本次不要输出 diagram 字段（忽略 diagram）。',
    );
  } else {
    lines.push(`# 单题求解${chapterTitle ? `（${chapterTitle}）` : ''}`);
    if (!includeDiagram) {
      lines.push('提示：本次不要输出 diagram 字段。');
    }
  }

  if (question.sourceNumber) lines.push(`题号：${question.sourceNumber}`);
  lines.push(`题型：${question.type}；难度：${question.difficulty}`);
  lines.push(`题干：\n${question.stem}`);
  if (question.options?.length) {
    lines.push(`选项：\n${question.options.join('\n')}`);
  }
  if (pageTextContext?.trim()) {
    lines.push(`\n## 原书相关页面上下文（仅供参考）\n${pageTextContext.trim().slice(0, 4000)}`);
  }
  lines.push('\n请仅输出合法 JSON。');
  return lines.join('\n');
}

export function buildDiagramOnlyPrompt(params: {
  question: Question;
  chapterTitle?: string;
}): string {
  const promptLines = [
    `# 为单道题目绘制「数图结合」解析示意图${params.chapterTitle ? `（${params.chapterTitle}）` : ''}`,
  ];
  if (params.question.sourceNumber) promptLines.push(`题号：${params.question.sourceNumber}`);
  promptLines.push(`题型：${params.question.type}`);
  promptLines.push(`题干：\n${params.question.stem}`);
  if (params.question.options?.length) {
    promptLines.push(`选项：\n${params.question.options.join('\n')}`);
  }
  if (params.question.answer?.trim()) {
    promptLines.push(`已有答案：\n${params.question.answer.trim()}`);
  }
  if (params.question.explanation?.trim()) {
    promptLines.push(`已有解析：\n${params.question.explanation.trim().slice(0, 3000)}`);
  }
  promptLines.push(
    '\n请严格依据上述题目与答案，绘制一张最直观的专属解析示意图（SVG 或 Mermaid），并仅输出合法 JSON：{"diagram":{"kind":"svg"|"mermaid","code":"...","caption":"..."}}。',
  );
  return promptLines.join('\n');
}

export async function solveSingleQuestion(
  params: SolveSingleQuestionParams,
): Promise<SolveSingleQuestionResult> {
  const requestedMode: QuestionSolveMode = params.mode ?? 'auto';

  // Dedicated diagram-only synthesis: keeps existing answer/explanation untouched and draws one problem-specific visual diagram
  if (requestedMode === 'diagram_only') {
    if (!params.llm) {
      throw new ValidationError('尚未配置文本 LLM API Key，请先在设置页配置模型后再生成解析图。');
    }
    const basePrompt = buildDiagramOnlyPrompt({
      question: params.question,
      chapterTitle: params.chapter?.title,
    });

    let totalIn = 0;
    let totalOut = 0;
    let totalCost = 0;
    let currency: Currency = 'CNY';
    let lastError: unknown;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const userPrompt =
        attempt === 1
          ? basePrompt
          : `${basePrompt}\n\n[重试提示] 上次示意图校验失败（${String(lastError)}），请输出简洁完整、闭合合法的 SVG（带 viewBox，无 script/foreignObject）或 Mermaid JSON。`;
      const res = await params.llm.completeJson({
        systemPrompt: DIAGRAM_ONLY_SYSTEM_PROMPT,
        userPrompt,
        jsonMode: params.jsonMode ?? 'json_object',
        maxOutputTokens: Math.min(params.maxOutputTokens ?? 6144, 6144),
        signal: params.signal,
        meta: {
          courseId: params.courseId,
          chapterId: params.question.chapterId,
          chapterTitle: params.chapter?.title ?? params.question.chapterId,
          hasAlignment: false,
          pdfRefs: [],
          transcriptRefs: [],
          textRefs: [],
          taskKind: 'solve_question',
          unitKey: `diagram:${params.question.id}`,
        },
      });
      totalIn += res.inputTokens;
      totalOut += res.outputTokens;
      totalCost = Math.round((totalCost + res.estimatedCost) * 10000) / 10000;
      currency = res.currency;

      if (res.finishReason === 'length') {
        lastError = new Error('示意图生成触发输出长度截断 (finish_reason=length)');
        continue;
      }

      try {
        const diagram = extractValidatedDiagram(repairAndParseJson(res.content));
        return {
          answer: params.question.answer,
          explanation: params.question.explanation,
          diagram,
          solvedBy: 'text',
          model: res.model,
          usage: {
            inputTokens: totalIn,
            outputTokens: totalOut,
            estimatedCost: totalCost,
            currency,
            attempts: attempt,
          },
        };
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error(`解析示意图生成失败：${String(lastError)}`);
  }

  const includeDiagram = params.includeDiagram !== false;
  const figInfo = detectFigureQuestion(params.question);

  const resolvedPdfPages: PdfPageRenderTarget[] =
    params.pdfPageInfos && params.pdfPageInfos.length > 0
      ? params.pdfPageInfos
      : params.pdfPageInfo
        ? [params.pdfPageInfo]
        : [];
  const needsPdftoppm = resolvedPdfPages.some((t) => t.sourceKind !== 'pptx');

  let solvedBy: QuestionSolvedBy;
  if (requestedMode === 'vision') {
    if (resolvedPdfPages.length === 0) {
      throw new ValidationError(
        '本题缺少可用的原书 PDF / PPTX 课件页码或插图出处，无法使用看图重解。',
      );
    }
    if (!params.vlm) {
      throw new ValidationError('尚未配置视觉模型（VLM），请先在设置页配置 VLM 后再启用看图重解。');
    }
    if (needsPdftoppm && !params.hasPdftoppm && !params.renderPdfPage) {
      throw new PdftoppmMissingError(params.pdftoppmPath || 'pdftoppm');
    }
    solvedBy = 'vision';
  } else if (requestedMode === 'auto') {
    const canVision =
      figInfo.hasFigure &&
      resolvedPdfPages.length > 0 &&
      Boolean(params.vlm) &&
      (!needsPdftoppm || params.hasPdftoppm || Boolean(params.renderPdfPage));
    solvedBy = canVision ? 'vision' : 'text';
  } else {
    solvedBy = 'text';
  }

  if (solvedBy === 'vision') {
    const pngBuffers: Buffer[] = [];
    const visionImages: VisionAttachmentDescriptor[] = [];
    for (const target of resolvedPdfPages) {
      if (target.sourceKind === 'pptx') {
        const imgPaths = target.slideImagePaths ?? [];
        if (imgPaths.length === 0) {
          throw new ValidationError(
            `PPTX 第 ${target.page} 页未包含可读取的嵌入原图，无法执行看图求解。`,
          );
        }
        for (let i = 0; i < imgPaths.length; i++) {
          const buf = await fs.readFile(imgPaths[i]!);
          if (buf.length === 0) {
            throw new ValidationError(`PPTX 第 ${target.page} 页嵌入原图为空，无法执行看图求解。`);
          }
          pngBuffers.push(buf);
          visionImages.push({
            sourceKind: 'pptx',
            page: target.page,
            subIndex: i + 1,
            subTotal: imgPaths.length,
          });
        }
      } else {
        const buf = params.renderPdfPage
          ? await params.renderPdfPage(target.pdfPath, target.page)
          : await renderPdfPageToPng(target.pdfPath, target.page, {
              binaryPath: params.pdftoppmPath,
              signal: params.signal,
            });
        pngBuffers.push(buf);
        visionImages.push({ sourceKind: 'pdf', page: target.page });
      }
    }

    const primaryPage = resolvedPdfPages[0]!;
    const allPageNums = resolvedPdfPages.map((p) => p.page);
    const basePrompt = buildQuestionPromptBody({
      question: params.question,
      chapterTitle: params.chapter?.title,
      pageTextContext: params.pageTextContext,
      includeDiagram,
      visionPages: allPageNums,
      visionImages,
    });

    let totalIn = 0;
    let totalOut = 0;
    let totalCost = 0;
    let currency: Currency = 'CNY';
    let attempts = 0;
    let lastError: unknown;
    let lastRawText = '';
    let lastFinishReason = 'stop';
    let lastModel = params.vlm!.modelName;

    for (let attempt = 1; attempt <= 2; attempt++) {
      attempts = attempt;
      const prompt =
        attempt === 1
          ? basePrompt
          : `${basePrompt}\n\n[重试提示] 上次输出解析失败（${String(lastError)}），请严格只输出一个完整闭合 JSON 对象 {"answer":"...","explanation":"..."}。`;
      const ocr = await params.vlm!.ocrPage({
        pngBuffer: pngBuffers[0]!,
        ...(pngBuffers.length > 1 ? { extraPngBuffers: pngBuffers.slice(1) } : {}),
        page: primaryPage.page,
        pages: allPageNums,
        sourceId: primaryPage.sourceId,
        prompt,
        signal: params.signal,
      });
      totalIn += ocr.inputTokens;
      totalOut += ocr.outputTokens;
      if (typeof ocr.estimatedCost === 'number' && Number.isFinite(ocr.estimatedCost)) {
        totalCost = Math.round((totalCost + ocr.estimatedCost) * 10000) / 10000;
      }
      if (ocr.currency) currency = ocr.currency;
      lastModel = ocr.model;
      lastRawText = ocr.text;
      lastFinishReason = ocr.finishReason ?? 'stop';

      if (lastFinishReason === 'length') {
        lastError = new Error('视觉模型单题求解输出触发长度截断 (finish_reason=length)');
        continue;
      }

      try {
        const parsed = LLMSingleQuestionSolveOutputSchema.parse(repairAndParseJson(ocr.text));
        return {
          answer: parsed.answer.trim(),
          explanation: parsed.explanation.trim(),
          diagram: includeDiagram ? parsed.diagram : undefined,
          solvedBy: 'vision',
          model: lastModel,
          usage: {
            inputTokens: totalIn,
            outputTokens: totalOut,
            estimatedCost: totalCost,
            currency,
            attempts,
          },
        };
      } catch (err) {
        lastError = err;
      }
    }

    // Strict plain-text fallback (P2-5): require explicit answer label and zero length truncation
    if (
      lastFinishReason !== 'length' &&
      !(lastError instanceof Error && lastError.message.includes('finish_reason=length'))
    ) {
      const explicit = extractExplicitPlainTextAnswer(lastRawText);
      if (explicit) {
        return {
          answer: explicit.answer,
          explanation: explicit.explanation,
          diagram: undefined,
          solvedBy: 'vision',
          model: lastModel,
          usage: {
            inputTokens: totalIn,
            outputTokens: totalOut,
            estimatedCost: totalCost,
            currency,
            attempts,
          },
        };
      }
    }

    throw new Error(`单题视觉求解失败：${String(lastError)}`);
  }

  // Text LLM solve path
  if (!params.llm) {
    throw new ValidationError('尚未配置文本 LLM API Key，请先在设置页配置模型后再求解。');
  }
  const basePrompt = buildQuestionPromptBody({
    question: params.question,
    chapterTitle: params.chapter?.title,
    pageTextContext: params.pageTextContext,
    includeDiagram,
  });

  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  let currency: Currency = 'CNY';
  let lastError: unknown;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const userPrompt =
      attempt === 1
        ? basePrompt
        : `${basePrompt}\n\n[重试提示] 上次输出失败（${String(lastError)}），请精简推导步骤并确保输出完整闭合 JSON。`;
    const res = await params.llm.completeJson({
      systemPrompt: TEXT_SOLVE_SYSTEM_PROMPT,
      userPrompt,
      jsonMode: params.jsonMode ?? 'json_object',
      maxOutputTokens: params.maxOutputTokens ?? 6144,
      signal: params.signal,
      meta: {
        courseId: params.courseId,
        chapterId: params.question.chapterId,
        chapterTitle: params.chapter?.title ?? params.question.chapterId,
        hasAlignment: false,
        pdfRefs: [],
        transcriptRefs: [],
        textRefs: [],
        taskKind: 'solve_question',
        unitKey: `solve:${params.question.id}`,
      },
    });
    totalIn += res.inputTokens;
    totalOut += res.outputTokens;
    totalCost = Math.round((totalCost + res.estimatedCost) * 10000) / 10000;
    currency = res.currency;

    if (res.finishReason === 'length') {
      lastError = new Error('单题求解输出触发长度截断 (finish_reason=length)');
      continue;
    }

    try {
      const parsed = LLMSingleQuestionSolveOutputSchema.parse(repairAndParseJson(res.content));
      return {
        answer: parsed.answer.trim(),
        explanation: parsed.explanation.trim(),
        diagram: includeDiagram ? parsed.diagram : undefined,
        solvedBy: 'text',
        model: res.model,
        usage: {
          inputTokens: totalIn,
          outputTokens: totalOut,
          estimatedCost: totalCost,
          currency,
          attempts: attempt,
        },
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(`单题文本求解失败：${String(lastError)}`);
}
