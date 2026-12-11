import { PdftoppmMissingError, renderPdfPageToPng } from '../parsers/pdf-vlm.js';
import type { LLMProvider, VLMProvider } from '../providers/types.js';
import { ValidationError } from '../storage/fs-store.js';
import { DIAGRAM_PROMPT_GUIDANCE } from '../types/constants.js';
import {
  LLMSingleQuestionSolveOutputSchema,
  type Chapter,
  type Currency,
  type Diagram,
  type Question,
  type QuestionSolvedBy,
  type UsageStats,
} from '../types/schemas.js';
import { detectFigureQuestion } from '../utils/diagram-utils.js';
import { repairAndParseJson } from '../utils/json-repair.js';
import { splitAnswerAndExplanation } from './answer-key-extractor.js';

export type QuestionSolveMode = 'auto' | 'text' | 'vision';

export interface SolveSingleQuestionParams {
  courseId: string;
  question: Question;
  chapter?: Chapter;
  mode?: QuestionSolveMode;
  includeDiagram?: boolean;
  pageTextContext?: string;
  pdfPageInfo?: { pdfPath: string; sourceId: string; page: number };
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

const TEXT_SOLVE_SYSTEM_PROMPT = [
  '你是严谨的全学科大学课程解题助教。请针对给定单道题目给出准确答案与清晰分步解析，仅输出完整合法 JSON。',
  '1. 正文使用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写（如 \\\\frac）。',
  '2. 选择题 answer 须明确给出正确选项字母（如 "B"）；填空/计算/简答题给出简洁准确的最终答案，explanation 写出完整推导步骤与核验依据。',
  '3. 若题干明显依赖原书插图且仅凭纯文本无法唯一确定图中参数，请如实指出缺失条件，切勿编造不存在的数值。',
  '4. JSON 键：{"answer":"最终答案","explanation":"完整解析","diagram":{"kind":"mermaid"|"svg","code":"...","caption":"..."}}（diagram 为可选字段）。',
  `5. ${DIAGRAM_PROMPT_GUIDANCE}`,
].join('\n');

function buildQuestionPromptBody(params: {
  question: Question;
  chapterTitle?: string;
  pageTextContext?: string;
  includeDiagram: boolean;
  visionPage?: number;
}): string {
  const { question, chapterTitle, pageTextContext, includeDiagram, visionPage } = params;
  const lines: string[] = [];
  if (visionPage !== undefined) {
    lines.push(
      `# 单题看图求解（原书第 ${visionPage} 页）`,
      '请结合所附原书页面截图中的插图、坐标、标注与公式，精准求解下方指定题目，并仅输出合法 JSON：{"answer":"最终答案","explanation":"完整推导步骤","diagram":可选}。',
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

export async function solveSingleQuestion(
  params: SolveSingleQuestionParams,
): Promise<SolveSingleQuestionResult> {
  const requestedMode: QuestionSolveMode = params.mode ?? 'auto';
  const includeDiagram = params.includeDiagram !== false;
  const figInfo = detectFigureQuestion(params.question);

  let solvedBy: QuestionSolvedBy;
  if (requestedMode === 'vision') {
    if (!params.pdfPageInfo) {
      throw new ValidationError('本题缺少原书 PDF 页码出处，无法使用看图重解。');
    }
    if (!params.vlm) {
      throw new ValidationError('尚未配置视觉模型（VLM），请先在设置页配置 VLM 后再启用看图重解。');
    }
    if (!params.hasPdftoppm && !params.renderPdfPage) {
      throw new PdftoppmMissingError(params.pdftoppmPath || 'pdftoppm');
    }
    solvedBy = 'vision';
  } else if (requestedMode === 'auto') {
    const canVision =
      figInfo.hasFigure &&
      Boolean(params.pdfPageInfo) &&
      Boolean(params.vlm) &&
      (params.hasPdftoppm || Boolean(params.renderPdfPage));
    solvedBy = canVision ? 'vision' : 'text';
  } else {
    solvedBy = 'text';
  }

  if (solvedBy === 'vision') {
    const { pdfPath, sourceId, page } = params.pdfPageInfo!;
    const pngBuffer = params.renderPdfPage
      ? await params.renderPdfPage(pdfPath, page)
      : await renderPdfPageToPng(pdfPath, page, {
          binaryPath: params.pdftoppmPath,
          signal: params.signal,
        });
    const basePrompt = buildQuestionPromptBody({
      question: params.question,
      chapterTitle: params.chapter?.title,
      pageTextContext: params.pageTextContext,
      includeDiagram,
      visionPage: page,
    });

    let totalIn = 0;
    let totalOut = 0;
    let lastError: unknown;
    let lastRawText = '';
    let lastModel = params.vlm!.modelName;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const prompt =
        attempt === 1
          ? basePrompt
          : `${basePrompt}\n\n[重试提示] 上次输出解析失败（${String(lastError)}），请严格只输出一个完整闭合 JSON 对象 {"answer":"...","explanation":"..."}。`;
      const ocr = await params.vlm!.ocrPage({
        pngBuffer,
        page,
        sourceId,
        prompt,
        signal: params.signal,
      });
      totalIn += ocr.inputTokens;
      totalOut += ocr.outputTokens;
      lastModel = ocr.model;
      lastRawText = ocr.text;

      if (ocr.finishReason === 'length') {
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
            estimatedCost: 0,
            currency: 'CNY',
            attempts: attempt,
          },
        };
      } catch (err) {
        lastError = err;
      }
    }

    // Graceful fallback if VLM returned non-JSON plain text answer without length truncation
    if (
      lastRawText.trim().length >= 8 &&
      !(lastError instanceof Error && lastError.message.includes('finish_reason=length'))
    ) {
      const split = splitAnswerAndExplanation(lastRawText);
      if (split.answer.trim()) {
        return {
          answer: split.answer.trim(),
          explanation: split.explanation.trim() || lastRawText.trim(),
          diagram: undefined,
          solvedBy: 'vision',
          model: lastModel,
          usage: {
            inputTokens: totalIn,
            outputTokens: totalOut,
            estimatedCost: 0,
            currency: 'CNY',
            attempts: 2,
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
