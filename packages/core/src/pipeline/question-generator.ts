import type { LLMProvider } from '../providers/types.js';
import { DIAGRAM_PROMPT_GUIDANCE } from '../types/constants.js';
import {
  LLMMoreQuestionsOutputSchema,
  type Chapter,
  type CourseModality,
  type Currency,
  type Question,
  type Segment,
  type Source,
  type UsageStats,
} from '../types/schemas.js';
import { formatTimestamp } from '../utils/citation-format.js';
import { repairAndParseJson } from '../utils/json-repair.js';
import { buildChapterRefContext, expandAndValidateRefs } from './citation-validator.js';
import { computeQuestionDedupeHash, filterNewUniqueQuestions } from './question-deduper.js';

export type MoreQuestionsFocus = 'mixed' | 'choice' | 'calculation' | 'weak_points';

export interface GenerateMoreQuestionsResult {
  added: Question[];
  droppedDuplicates: number;
  usage: UsageStats;
}

const MORE_QUESTIONS_SYSTEM_PROMPT = [
  '你是严谨的大学课程命题专家。根据给定章节原文与已有题干清单，仅输出合法 JSON，命制全新的高质量练习题。',
  '1. 严禁与「已有题干列表」重复或仅作同义改写；优先覆盖未出题考点、公式变式、反例判断与综合计算。',
  '2. 正文用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写（如 \\\\frac）。',
  '3. 每道题必须填 refs 数组，且只能引用输入给定短号（如 ["P3"],["T002"],["§5"]）；choice 题必须含至少 2 个 options。',
  '4. JSON 键：questions[{type,difficulty,stem,options,answer,explanation,diagram?,refs}]；type 仅限 "choice" | "fill_blank" | "short_answer" | "calculation"，difficulty 仅限 "easy" | "medium" | "hard"。',
  `5. ${DIAGRAM_PROMPT_GUIDANCE}`,
].join('\n');

const FOCUS_DESC: Record<MoreQuestionsFocus, string> = {
  mixed: '综合覆盖选择题、填空题、简答题与计算/证明题',
  choice: '以概念辨析与易错陷阱选择题为主',
  calculation: '以公式应用、推导与综合计算题为主',
  weak_points: '聚焦高频易错点与边界条件反例检验',
};

export async function generateMoreChapterQuestions(params: {
  courseId: string;
  chapter: Chapter;
  modality: CourseModality;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  sources: Source[];
  segmentMap: Map<string, Segment>;
  existingQuestions: Question[];
  llm: LLMProvider;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
  count?: number;
  focus?: MoreQuestionsFocus;
  signal?: AbortSignal;
}): Promise<GenerateMoreQuestionsResult> {
  const count = Math.min(10, Math.max(1, Math.round(params.count ?? 5)));
  const focus = params.focus ?? 'mixed';
  const requestCount = Math.min(12, count + 2);

  const ctx = buildChapterRefContext({
    chapter: params.chapter,
    modality: params.modality,
    pureTextMode: params.pureTextMode,
    vlmVerifiedPages: params.vlmVerifiedPages,
    sources: params.sources,
    segmentMap: params.segmentMap,
  });

  const existingSummary = params.existingQuestions
    .slice(-50)
    .map((q, i) => `${i + 1}. ${q.stem.replace(/\s+/g, ' ').slice(0, 90)}`);

  const lines = [
    `# 为章节「${params.chapter.title}」再命制一组新题`,
    `目标产出：${requestCount} 道（最终筛选保留 ${count} 道不重复新题）；侧重方向：${FOCUS_DESC[focus]}`,
  ];
  if (existingSummary.length) {
    lines.push('\n## 已有题干清单（严禁重复或同义改写）');
    lines.push(...existingSummary);
  }
  if (ctx.pdfRefs.length) {
    lines.push('\n## PDF 原文（短号 P*）');
    for (const ref of ctx.pdfRefs) {
      const seg = ctx.refMap.get(ref.toUpperCase())!.segment;
      if (seg.text.trim()) lines.push(`[${ref}] ${seg.text.trim()}`);
    }
  }
  const oralRefs = [...ctx.transcriptRefs, ...ctx.textRefs];
  if (oralRefs.length) {
    lines.push('\n## 逐字稿/文本（短号 T*/§*）');
    for (const ref of oralRefs) {
      const seg = ctx.refMap.get(ref.toUpperCase())!.segment;
      if (seg.text.trim()) {
        lines.push(
          `[${ref}${seg.startSec !== undefined ? ` ${formatTimestamp(seg.startSec)}` : ''}] ${seg.text.trim()}`,
        );
      }
    }
  }
  lines.push('\n请仅输出合法 JSON。');
  const basePrompt = lines.join('\n');

  let lastError: unknown;
  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  let currency: Currency = 'CNY';

  for (let attempt = 1; attempt <= 2; attempt++) {
    const userPrompt =
      attempt === 1
        ? basePrompt
        : `${basePrompt}\n\n[重试提示] 上次输出失败（${String(lastError)}），请精简解析并输出完整闭合 JSON。`;

    const res = await params.llm.completeJson({
      systemPrompt: MORE_QUESTIONS_SYSTEM_PROMPT,
      userPrompt,
      jsonMode: params.jsonMode,
      maxOutputTokens: params.maxOutputTokens,
      signal: params.signal,
      meta: {
        courseId: params.courseId,
        chapterId: params.chapter.id,
        chapterTitle: params.chapter.title,
        hasAlignment: params.chapter.alignment !== null,
        pdfRefs: ctx.pdfRefs,
        transcriptRefs: ctx.transcriptRefs,
        textRefs: ctx.textRefs,
        taskKind: 'more_questions',
        unitKey: `more_questions:${params.chapter.id}:${params.existingQuestions.length}`,
        targetQuestionCount: requestCount,
        existingStemCount: params.existingQuestions.length,
      },
    });
    totalIn += res.inputTokens;
    totalOut += res.outputTokens;
    totalCost = Math.round((totalCost + res.estimatedCost) * 10000) / 10000;
    currency = res.currency;

    if (res.finishReason === 'length') {
      lastError = new Error('补题输出触发长度截断 (finish_reason=length)');
      continue;
    }

    try {
      const parsed = LLMMoreQuestionsOutputSchema.parse(repairAndParseJson(res.content));
      const existingIds = new Set(params.existingQuestions.map((q) => q.id));
      const candidates: Question[] = parsed.questions.map((q) => {
        const cite = expandAndValidateRefs(q.refs, ctx, { isFormula: q.type === 'calculation' });
        const dedupeHash = computeQuestionDedupeHash(
          q.stem,
          q.answer,
          q.type === 'choice' ? q.options : undefined,
        );
        let id = `${params.chapter.id}_qx_${dedupeHash.slice(0, 8)}`;
        let suffix = 2;
        while (existingIds.has(id)) {
          id = `${params.chapter.id}_qx_${dedupeHash.slice(0, 8)}_${suffix++}`;
        }
        existingIds.add(id);
        return {
          id,
          courseId: params.courseId,
          chapterId: params.chapter.id,
          sourceNumber: q.sourceNumber?.trim() || undefined,
          answerInferred: q.answerInferred,
          answerStatus: q.answerInferred ? 'inferred' : q.answer.trim() ? 'official' : 'pending',
          ...(q.diagram ? { diagram: q.diagram } : {}),
          type: q.type,
          difficulty: q.difficulty,
          stem: q.stem,
          options: q.type === 'choice' ? q.options : undefined,
          answer: q.answer,
          explanation: q.explanation,
          ...cite,
          dedupeHash,
        };
      });

      const { accepted, droppedDuplicates } = filterNewUniqueQuestions(
        params.existingQuestions,
        candidates,
        count,
      );
      return {
        added: accepted,
        droppedDuplicates,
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

  throw new Error(`章节 ${params.chapter.id} 追加生成新题失败：${String(lastError)}`);
}
