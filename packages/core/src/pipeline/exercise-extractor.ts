import type { LLMProvider } from '../providers/types.js';
import { sha256Hex } from '../storage/fs-store.js';
import {
  CHAPTER_LIMITS,
  DIAGRAM_PROMPT_GUIDANCE,
  EXERCISE_PROMPT_VERSION,
  SCAN_PAGE_WARNING_TEXT,
  SCHEMA_VERSION,
} from '../types/constants.js';
import {
  ChapterNotesJSONSchema,
  ChapterQuestionsArtifactSchema,
  ExerciseBatchArtifactSchema,
  LLMExerciseBatchOutputSchema,
  LLMExerciseExtractOnlyOutputSchema,
  type Chapter,
  type ChapterNotesJSON,
  type ChapterQuestionsArtifact,
  type CitedPoint,
  type CourseModality,
  type Currency,
  type ExerciseAnswerEntry,
  type ExerciseBatchArtifact,
  type ExerciseSolveMode,
  type FormulaItem,
  type LLMExerciseBatchOutput,
  type LLMExerciseExtractOnlyOutput,
  type Question,
  type Segment,
  type Source,
} from '../types/schemas.js';
import { repairAndParseJson } from '../utils/json-repair.js';
import { normalizeForDedupe } from '../utils/text-utils.js';
import {
  buildChapterRefContext,
  expandAndValidateRefs,
  type ChapterRefContext,
} from './citation-validator.js';
import { computeQuestionDedupeHash, mergeExerciseBatchQuestions } from './question-deduper.js';

export interface ExerciseBatchSpec {
  batchIndex: number; // 1-based
  totalBatches: number;
  pageStart: number;
  pageEnd: number;
  segments: Segment[];
  prevTailText: string;
  nextHeadText: string;
  isAnswerBatch: boolean;
}

export function normalizeExerciseBatchSize(batchSize?: number): number {
  if (!batchSize || !Number.isFinite(batchSize)) return CHAPTER_LIMITS.defaultExerciseBatchPages;
  return Math.min(CHAPTER_LIMITS.maxExerciseBatchPages, Math.max(1, Math.round(batchSize)));
}

export function splitExercisePagesIntoBatches(params: {
  chapter: Chapter;
  pdfSegments: Segment[];
  batchSize?: number;
}): ExerciseBatchSpec[] {
  const size = normalizeExerciseBatchSize(params.batchSize);
  const ordered = [...params.pdfSegments].sort((a, b) => (a.page ?? a.index) - (b.page ?? b.index));
  if (!ordered.length) return [];

  const answerPageSet = new Set(params.chapter.answerPageNumbers ?? []);
  const chunks: Segment[][] = [];
  for (let i = 0; i < ordered.length; i += size) {
    chunks.push(ordered.slice(i, i + size));
  }

  return chunks.map((segs, idx) => {
    const startIdx = idx * size;
    const endIdx = startIdx + segs.length - 1;
    const prevSeg = startIdx > 0 ? ordered[startIdx - 1] : undefined;
    const nextSeg = endIdx + 1 < ordered.length ? ordered[endIdx + 1] : undefined;
    const prevTailText = prevSeg?.text.trim() ? prevSeg.text.trim().slice(-350) : '';
    const nextHeadText = nextSeg?.text.trim() ? nextSeg.text.trim().slice(0, 600) : '';
    const pageStart = segs[0]!.page ?? segs[0]!.index + 1;
    const pageEnd = segs[segs.length - 1]!.page ?? segs[segs.length - 1]!.index + 1;
    const isAnswerBatch =
      answerPageSet.size > 0 &&
      segs.every((s) => s.page !== undefined && answerPageSet.has(s.page));

    return {
      batchIndex: idx + 1,
      totalBatches: chunks.length,
      pageStart,
      pageEnd,
      segments: segs,
      prevTailText,
      nextHeadText,
      isAnswerBatch,
    };
  });
}

export function resolveEffectiveExerciseSolveMode(
  requested: ExerciseSolveMode | undefined,
  sources: Array<Pick<Source, 'contentMode'>>,
): 'extract_only' | 'solve_all' {
  if (requested === 'extract_only') return 'extract_only';
  if (requested === 'solve_all') return 'solve_all';
  return sources.some((s) => s.contentMode === 'answer_key') ? 'extract_only' : 'solve_all';
}

export function computeExerciseBatchInputHash(params: {
  chapter: Chapter;
  batch: ExerciseBatchSpec;
  providerModel: string;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  solveMode?: 'extract_only' | 'solve_all';
}): string {
  // Hash red line: only mix solveMode when 'extract_only' so 'solve_all' remains byte-identical to v0.2.2
  const payload: Record<string, unknown> = {
    schemaVersion: SCHEMA_VERSION,
    promptVersion: EXERCISE_PROMPT_VERSION,
    chapterId: params.chapter.id,
    batchIndex: params.batch.batchIndex,
    pageStart: params.batch.pageStart,
    pageEnd: params.batch.pageEnd,
    providerModel: params.providerModel,
    pureTextMode: params.pureTextMode,
    prevTailHash: params.batch.prevTailText ? sha256Hex(params.batch.prevTailText, 12) : '',
    nextHeadHash: params.batch.nextHeadText ? sha256Hex(params.batch.nextHeadText, 12) : '',
    segments: params.batch.segments.map((s) => ({
      id: s.id,
      pageKind: s.pageKind,
      manual: Boolean(s.isManualOverride),
      vlmOk:
        s.page !== undefined && params.vlmVerifiedPages
          ? params.vlmVerifiedPages.has(`${s.sourceId}:${s.page}`)
          : undefined,
      text: s.text,
    })),
  };
  if (params.solveMode === 'extract_only') {
    payload.solveMode = 'extract_only';
  }
  return sha256Hex(JSON.stringify(payload), 16);
}

export function computeExerciseChapterInputHash(
  batchSize: number,
  orderedBatchHashes: string[],
): string {
  return sha256Hex(
    JSON.stringify({
      kind: 'exercise',
      promptVersion: EXERCISE_PROMPT_VERSION,
      batchSize: normalizeExerciseBatchSize(batchSize),
      batches: orderedBatchHashes,
    }),
    16,
  );
}

export const EXERCISE_SYSTEM_PROMPT = [
  '你是严谨的大学课程习题无损拆解专家。请仅输出完整合法 JSON，无损提取给定页码范围内的每一道原题与解析，绝不遗漏、绝不强行编造讲义大纲。',
  '1. 正文使用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写（如 \\\\frac）。',
  '2. 跨页归属规则：仅提取「题干起始位置落在当前批次页码范围内」的完整题目；若某题题干从本批末尾延伸至 [下页衔接参考]，请结合下页参考补全该题；若某题题干明显起始于 [上页衔接参考]，不要重复提取。',
  '3. 无题量上限：当前批次有多少道原题就提取多少道（包括多小题拆题或题组），保留原题号 sourceNumber（如 "习题1-24"、"例1-1"、"3"）。',
  '4. 答案规则：优先保留原书答案与原解答；若原书未提供答案，请完整求解并将 answerInferred 设为 true；若当前页是集中参考答案页，请同时把题号与答案填入 answerEntries[{sourceNumber,answer,refs}]。',
  '5. 每道题和每条易错点/公式必须填 refs 数组，且只能引用输入给定的短号（如 ["P19"]），严禁编造编号；choice 题必须含至少 2 个 options。',
  '6. JSON 键：questions[{sourceNumber,answerInferred,type,difficulty,stem,options,answer,explanation,diagram?,refs}], answerEntries[{sourceNumber,answer,refs}], questionTypes[string], pitfalls[{text,refs}], formulas[{name,latex,variables,conditions,refs}]；type 仅限 "choice" | "fill_blank" | "short_answer" | "calculation"，difficulty 仅限 "easy" | "medium" | "hard"。',
  `7. ${DIAGRAM_PROMPT_GUIDANCE}`,
].join('\n');

export const EXERCISE_EXTRACT_ONLY_SYSTEM_PROMPT = [
  '你是严谨的大学课程习题「纯无损拆题」专家（仅提取原题，禁止盲解）。请仅输出完整合法 JSON，忠实提取给定页码范围内的每一道原题，绝不遗漏、绝不擅自求解无答案题。',
  '1. 正文使用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写（如 \\\\frac）。',
  '2. 跨页归属规则：仅提取「题干起始位置落在当前批次页码范围内」的完整题目；若某题题干从本批末尾延伸至 [下页衔接参考]，请结合下页参考补全该题干；若某题题干明显起始于 [上页衔接参考]，不要重复提取。',
  '3. 无题量上限：当前批次有多少道原题就提取多少道，准确保留原题号 sourceNumber（如 "习题4-20"、"12"、"一、1"）。',
  '4. 严禁求解规则：若原页明确印有该题的答案或解析，则原样摘录到 answer 与 explanation，answerInferred 设为 false；若原页未印答案，严禁从头推导或猜答！必须置 answer 为 ""（空字符串）、explanation 为 ""、answerInferred 为 false！若当前页是集中参考答案页，请把题号与答案填入 answerEntries[{sourceNumber,answer,refs}]。',
  '5. 每道题必须填 refs 数组且只能引用输入给定的短号（如 ["P19"]）；choice 题必须含至少 2 个 options；严禁输出 ASCII 字符画。',
  '6. JSON 键：questions[{sourceNumber,answerInferred,type,difficulty,stem,options,answer,explanation,refs}], answerEntries[{sourceNumber,answer,refs}], questionTypes[string], pitfalls[{text,refs}], formulas[{name,latex,variables,conditions,refs}]；type 仅限 "choice" | "fill_blank" | "short_answer" | "calculation"，difficulty 仅限 "easy" | "medium" | "hard"。',
].join('\n');

export type ParsedExerciseBatchPayload = LLMExerciseBatchOutput | LLMExerciseExtractOnlyOutput;

export function buildExerciseBatchPrompt(params: {
  ctx: ChapterRefContext;
  batch: ExerciseBatchSpec;
  concise: boolean;
  solveMode?: 'extract_only' | 'solve_all';
}): string {
  const { ctx, batch, concise, solveMode } = params;
  const lines = [
    `# 习题章节：${ctx.chapter.title}${ctx.chapter.parentTitle ? `（${ctx.chapter.parentTitle}）` : ''}`,
    `当前批次：第 ${batch.batchIndex}/${batch.totalBatches} 批（覆盖 p.${batch.pageStart}–p.${batch.pageEnd}）`,
    `模式：${ctx.pureTextMode ? '纯文本模式(无VLM)' : '多模态模式'}${solveMode === 'extract_only' ? '；拆题策略：仅提取原题（严禁求解无答案题）' : ''}${batch.isAnswerBatch ? '；本批为集中参考答案页，请将全部答案提取至 answerEntries' : ''}`,
  ];
  if (concise) {
    lines.push(
      solveMode === 'extract_only'
        ? '[精简模式] 本页题目密集，请 100% 保留每道原题题干、选项、题号与原页已有答案，无答案题置空字符串以确保 JSON 完整闭合。'
        : '[精简解析模式] 本页题目密集，请 100% 保留每道原题题干、选项、题号与准确答案，解析精炼为 1-3 步关键推导以确保 JSON 完整闭合。',
    );
  }
  if (batch.prevTailText) {
    lines.push(
      `\n## [上页衔接参考（只读，不要重复提取从上页开始的完整题）]\n${batch.prevTailText}`,
    );
  }
  lines.push('\n## 本批待拆解 PDF 页面（短号 P*）');
  for (const ref of ctx.pdfRefs) {
    const seg = ctx.refMap.get(ref.toUpperCase())!.segment;
    lines.push(
      `[${ref}] ${seg.text.trim() || `[无文本层，类型=${seg.pageKind ?? 'scanned'}，勿编造]`}`,
    );
  }
  if (batch.nextHeadText) {
    lines.push(
      `\n## [下页衔接参考（只读，仅用于补全本批末尾跨页截断的题干/解答）]\n${batch.nextHeadText}`,
    );
  }
  lines.push(
    solveMode === 'extract_only'
      ? '\n请仅无损提取原题（不求解无答案题）并仅输出完整合法 JSON。'
      : '\n请无损逐题拆解并仅输出完整合法 JSON。',
  );
  return lines.join('\n');
}

export const EXERCISE_MULTIPAGE_SATURATION_QUESTIONS = 40;
export const EXERCISE_MULTIPAGE_SATURATION_ANSWERS = 60;

export interface ExerciseSubPageCacheEntry {
  inputHash: string;
  parsed: ParsedExerciseBatchPayload;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  currency: Currency;
  attempts: number;
}

export interface ExerciseSubPageCache {
  load: (page: number) => Promise<ExerciseSubPageCacheEntry | null>;
  save: (page: number, entry: ExerciseSubPageCacheEntry) => Promise<void>;
}

interface SubCallOutcome {
  parsed: ParsedExerciseBatchPayload;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  currency: Currency;
  attempts: number;
}

type SubCallUsage = Omit<SubCallOutcome, 'parsed' | 'model'>;

class ExerciseSubCallTruncatedError extends Error {
  readonly code: 'MULTI_PAGE_LENGTH' | 'SINGLE_PAGE_LENGTH';
  readonly usage: SubCallUsage;

  constructor(
    code: 'MULTI_PAGE_LENGTH' | 'SINGLE_PAGE_LENGTH',
    message: string,
    usage: SubCallUsage,
  ) {
    super(message);
    this.code = code;
    this.usage = usage;
  }
}

const PROBLEM_SPLIT_ANCHOR_RE =
  /^\s*(?:(?:习题|练习题?|思考题|自测题|题|例)\s*\d|[（(]?\d{1,3}\s*[）).、．:：\-–—]|[①②③④⑤⑥⑦⑧⑨⑩]|[一二三四五六七八九十]+[、.．])/;

const EXPLICIT_MAJOR_PROBLEM_LINE_RE =
  /^\s*(?:#{1,4}\s*|\*{1,2})?(?:习题|练习题?|思考题|自测题)\s*\d+(?:[-–—.]\d+)?(?![0-9a-zA-Z])/;

const INLINE_ANSWER_LINE_RE =
  /(?:^|\n)\s*(?:#{1,4}\s*|\*{1,2})?(?:答|答案|参考答案|解|解答|解析|证明|【解】|【答案】|【解析】)\s*[:：]/m;

const CROSS_PROBLEM_BACKREF_RE = /(?:续上题|承上题|接上题|同上题|如上题|根据以上|根据上述)/;

const STANDALONE_HEADING_LINE_RE = /^\s*(?:[◆●■★☆▪▸▶]|【[^】]{1,36}】|#{1,4}\s+\S)/;

const PAGE_FOOTER_LINE_RE = /^\s*[~～\-—]+\s*\d{1,4}\s*[~～\-—]+\s*$/;

/**
 * Splits a page of unanswered multi-problem exercises into independent per-problem chunks
 * (one LLM conversation per problem) so thinking models don't exhaust maxOutputTokens solving
 * multiple heavy problems in one turn and problems can run in parallel.
 * Returns null if the page has inline answers, <2 major problems, tiny stubs, or back-references.
 */
export function splitExercisePageIntoProblemChunks(text: string): string[] | null {
  const trimmed = text.trim();
  if (trimmed.length < 180) return null;
  if (INLINE_ANSWER_LINE_RE.test(trimmed)) return null;

  const lines = trimmed.split(/\r?\n/);
  const problemStartLines: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (EXPLICIT_MAJOR_PROBLEM_LINE_RE.test(lines[i]!)) {
      problemStartLines.push(i);
    }
  }
  if (problemStartLines.length < 2) return null;

  const splitStarts = [0];
  for (let k = 1; k < problemStartLines.length; k++) {
    let start = problemStartLines[k]!;
    let probe = start - 1;
    while (probe > problemStartLines[k - 1]! && lines[probe]!.trim() === '') {
      probe--;
    }
    if (
      probe > problemStartLines[k - 1]! &&
      STANDALONE_HEADING_LINE_RE.test(lines[probe]!) &&
      lines[probe]!.trim().length <= 48
    ) {
      start = probe;
    }
    splitStarts.push(start);
  }

  const chunks: string[] = [];
  for (let i = 0; i < splitStarts.length; i++) {
    const from = splitStarts[i]!;
    const to = i + 1 < splitStarts.length ? splitStarts[i + 1]! : lines.length;
    const chunkText = lines
      .slice(from, to)
      .filter((ln) => !PAGE_FOOTER_LINE_RE.test(ln))
      .join('\n')
      .trim();
    if (!chunkText) return null;
    chunks.push(chunkText);
  }

  if (chunks.length < 2) return null;
  const avgLen = chunks.reduce((acc, c) => acc + c.length, 0) / chunks.length;
  if (avgLen < 70) return null;
  if (chunks.slice(1).some((c) => CROSS_PROBLEM_BACKREF_RE.test(c))) return null;
  return chunks;
}

function countUnansweredMajorProblemsOnPage(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length < 120 || INLINE_ANSWER_LINE_RE.test(trimmed)) return 0;
  let count = 0;
  for (const line of trimmed.split(/\r?\n/)) {
    if (EXPLICIT_MAJOR_PROBLEM_LINE_RE.test(line)) count++;
  }
  return count;
}

function shouldPreSplitMultiPageBatch(chapter: Chapter, batch: ExerciseBatchSpec): boolean {
  if (batch.segments.length <= 1) return false;
  if (batch.isAnswerBatch) return false;
  if (chapter.answerPageNumbers && chapter.answerPageNumbers.length > 0) return false;

  let totalUnanswered = 0;
  let pagesWithUnanswered = 0;
  for (const seg of batch.segments) {
    if (splitExercisePageIntoProblemChunks(seg.text)) return true;
    const cnt = countUnansweredMajorProblemsOnPage(seg.text);
    if (cnt > 0) {
      totalUnanswered += cnt;
      pagesWithUnanswered++;
    }
  }
  return totalUnanswered >= 2 && pagesWithUnanswered >= 2;
}

async function mapSettledWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  workerFn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length));
  if (limit <= 1) {
    for (let i = 0; i < items.length; i++) {
      try {
        results[i] = { status: 'fulfilled', value: await workerFn(items[i]!, i) };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
    return results;
  }

  let cursor = 0;
  const runner = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        results[idx] = { status: 'fulfilled', value: await workerFn(items[idx]!, idx) };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, runner));
  return results;
}

export type ExerciseProgressReporter = (
  message: string,
  level?: 'info' | 'warn',
) => Promise<void> | void;

/** Split an ultra-dense single page into two balanced chunks along a problem-number or line boundary. */
export function splitDenseExercisePageText(text: string): [string, string] | null {
  const trimmed = text.trim();
  if (trimmed.length < 120) return null;

  const lines = trimmed.split(/\r?\n/);
  const totalLen = trimmed.length;
  const half = totalLen / 2;

  if (lines.length >= 4) {
    let bestAnchorIdx = -1;
    let bestAnchorDist = Number.POSITIVE_INFINITY;
    let bestLineIdx = -1;
    let bestLineDist = Number.POSITIVE_INFINITY;
    let offset = 0;

    for (let i = 0; i < lines.length; i++) {
      if (i > 0) {
        const dist = Math.abs(offset - half);
        if (dist < bestLineDist) {
          bestLineDist = dist;
          bestLineIdx = i;
        }
        if (
          offset >= totalLen * 0.25 &&
          offset <= totalLen * 0.75 &&
          PROBLEM_SPLIT_ANCHOR_RE.test(lines[i]!) &&
          dist < bestAnchorDist
        ) {
          bestAnchorDist = dist;
          bestAnchorIdx = i;
        }
      }
      offset += lines[i]!.length + 1;
    }

    const splitIdx = bestAnchorIdx !== -1 ? bestAnchorIdx : bestLineIdx;
    if (splitIdx > 0 && splitIdx < lines.length) {
      const left = lines.slice(0, splitIdx).join('\n').trim();
      const right = lines.slice(splitIdx).join('\n').trim();
      if (left.length > 0 && right.length > 0) return [left, right];
    }
  }

  const mid = Math.floor(totalLen / 2);
  let cut = trimmed.lastIndexOf('\n', mid);
  if (cut < totalLen * 0.25) cut = trimmed.lastIndexOf(' ', mid);
  if (cut < totalLen * 0.25) cut = mid;
  const left = trimmed.slice(0, cut).trim();
  const right = trimmed.slice(cut).trim();
  return left.length > 0 && right.length > 0 ? [left, right] : null;
}

async function runExerciseSubCall(params: {
  courseId: string;
  chapter: Chapter;
  batch: ExerciseBatchSpec;
  ctx: ChapterRefContext;
  llm: LLMProvider;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
  unitKey: string;
  solveMode?: 'extract_only' | 'solve_all';
  conciseFirst?: boolean;
  chunkNote?: string;
  signal?: AbortSignal;
}): Promise<SubCallOutcome> {
  let lastError: unknown;
  let sawSinglePageLength = false;
  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  let currency: Currency = 'CNY';
  const isExtractOnly = params.solveMode === 'extract_only';

  for (let attempt = 1; attempt <= 2; attempt++) {
    const concise = Boolean(params.conciseFirst) || attempt === 2;
    const basePrompt = buildExerciseBatchPrompt({
      ctx: params.ctx,
      batch: params.batch,
      concise,
      solveMode: params.solveMode,
    });
    const withChunk = params.chunkNote ? `${basePrompt}\n\n${params.chunkNote}` : basePrompt;
    const userPrompt =
      attempt === 1
        ? withChunk
        : `${withChunk}\n\n[重试提示] 上次输出失败（${String(lastError)}），请确保合法闭合 JSON 且保留全部原题。`;
    const effectiveMaxTokens =
      attempt === 2
        ? Math.min(16384, Math.round(params.maxOutputTokens * 1.5))
        : params.maxOutputTokens;

    const res = await params.llm.completeJson({
      systemPrompt: isExtractOnly ? EXERCISE_EXTRACT_ONLY_SYSTEM_PROMPT : EXERCISE_SYSTEM_PROMPT,
      userPrompt,
      jsonMode: params.jsonMode,
      maxOutputTokens: effectiveMaxTokens,
      signal: params.signal,
      meta: {
        courseId: params.courseId,
        chapterId: params.chapter.id,
        chapterTitle: params.chapter.title,
        hasAlignment: false,
        pdfRefs: params.ctx.pdfRefs,
        transcriptRefs: [],
        textRefs: [],
        taskKind: 'exercise_batch',
        exerciseSolveMode: params.solveMode ?? 'solve_all',
        unitKey: params.unitKey,
        batchIndex: params.batch.batchIndex,
        pageRange: { start: params.batch.pageStart, end: params.batch.pageEnd },
      },
    });
    totalIn += res.inputTokens;
    totalOut += res.outputTokens;
    totalCost = Math.round((totalCost + res.estimatedCost) * 10000) / 10000;
    currency = res.currency;

    if (res.finishReason === 'length') {
      // For multi-page batches, immediately escalate to Tier-2 single-page subdivision
      if (params.batch.segments.length > 1) {
        throw new ExerciseSubCallTruncatedError(
          'MULTI_PAGE_LENGTH',
          'LENGTH_TRUNCATED_MULTI_PAGE',
          {
            inputTokens: totalIn,
            outputTokens: totalOut,
            estimatedCost: totalCost,
            currency,
            attempts: attempt,
          },
        );
      }
      sawSinglePageLength = true;
      lastError = new Error('单页拆题输出触发长度截断 (finish_reason=length)');
      continue;
    }

    try {
      const parsed = isExtractOnly
        ? LLMExerciseExtractOnlyOutputSchema.parse(repairAndParseJson(res.content))
        : LLMExerciseBatchOutputSchema.parse(repairAndParseJson(res.content));
      // Treat multi-page dense output saturation like length truncation -> subdivide to single pages
      if (
        params.batch.segments.length > 1 &&
        (parsed.questions.length >= EXERCISE_MULTIPAGE_SATURATION_QUESTIONS ||
          parsed.answerEntries.length >= EXERCISE_MULTIPAGE_SATURATION_ANSWERS)
      ) {
        throw new ExerciseSubCallTruncatedError('MULTI_PAGE_LENGTH', 'SATURATED_MULTI_PAGE', {
          inputTokens: totalIn,
          outputTokens: totalOut,
          estimatedCost: totalCost,
          currency,
          attempts: attempt,
        });
      }
      return {
        parsed,
        model: res.model,
        inputTokens: totalIn,
        outputTokens: totalOut,
        estimatedCost: totalCost,
        currency,
        attempts: attempt,
      };
    } catch (err) {
      if (err instanceof ExerciseSubCallTruncatedError) throw err;
      lastError = err;
    }
  }

  if (sawSinglePageLength && params.batch.segments.length === 1) {
    throw new ExerciseSubCallTruncatedError(
      'SINGLE_PAGE_LENGTH',
      `习题批 ${params.unitKey}（p.${params.batch.pageStart}）单页持续触发长度截断`,
      {
        inputTokens: totalIn,
        outputTokens: totalOut,
        estimatedCost: totalCost,
        currency,
        attempts: 2,
      },
    );
  }

  throw new Error(
    `习题批 ${params.unitKey}（p.${params.batch.pageStart}–p.${params.batch.pageEnd}）拆题失败：${String(lastError)}`,
  );
}

/**
 * Extract a single exercise page with Tier-2 concise retry and Tier-3 recursive intra-page chunking
 * when a single ultra-dense page (e.g., 100-entry answer sheet) repeatedly triggers finish_reason=length.
 */
async function extractSingleExercisePage(params: {
  courseId: string;
  chapter: Chapter;
  singleBatch: ExerciseBatchSpec;
  segment: Segment;
  modality: CourseModality;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  sources: Source[];
  segmentMap: Map<string, Segment>;
  llm: LLMProvider;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
  unitKey: string;
  solveMode?: 'extract_only' | 'solve_all';
  conciseFirst?: boolean;
  chunkNote?: string;
  depth?: number;
  allowProblemPreSplit?: boolean;
  subConcurrency?: number;
  onProgress?: ExerciseProgressReporter;
  signal?: AbortSignal;
}): Promise<SubCallOutcome> {
  const depth = params.depth ?? 0;

  // Proactively split unanswered multi-problem pages into independent per-problem conversations
  // (only in solve_all mode; extract_only does not solve so full pages stay fast and cheap)
  if (
    depth === 0 &&
    params.solveMode !== 'extract_only' &&
    params.allowProblemPreSplit !== false &&
    !params.singleBatch.isAnswerBatch &&
    !(params.chapter.answerPageNumbers && params.chapter.answerPageNumbers.length > 0)
  ) {
    const problemChunks = splitExercisePageIntoProblemChunks(params.segment.text);
    if (problemChunks) {
      await params.onProgress?.(
        `单页按题拆解 ${params.unitKey}（p.${params.singleBatch.pageStart}）：拆为 ${problemChunks.length} 道独立单题对话${(params.subConcurrency ?? 1) > 1 ? '并行' : ''}求解`,
        'info',
      );
      const settled = await mapSettledWithConcurrency(
        problemChunks,
        params.subConcurrency ?? 1,
        async (chunkText, ci) => {
          const partSeg: Segment = { ...params.segment, text: chunkText };
          const partBatch: ExerciseBatchSpec = {
            ...params.singleBatch,
            segments: [partSeg],
            prevTailText: ci === 0 ? params.singleBatch.prevTailText : '',
            nextHeadText: ci + 1 === problemChunks.length ? params.singleBatch.nextHeadText : '',
          };
          const out = await extractSingleExercisePage({
            ...params,
            singleBatch: partBatch,
            segment: partSeg,
            unitKey: `${params.unitKey}_q${ci + 1}`,
            chunkNote: `[单题独立拆解 第 ${ci + 1}/${problemChunks.length} 题] 本页含多道无答案大题，当前仅无损提取并求解本段中的原题，严禁编造或遗漏。`,
            allowProblemPreSplit: false,
            depth: 0,
          });
          await params.onProgress?.(
            `完成单题 ${params.unitKey}_q${ci + 1}（p.${params.singleBatch.pageStart}，${ci + 1}/${problemChunks.length}）：提取 ${out.parsed.questions.length} 题，Token ${out.inputTokens}/${out.outputTokens}`,
            'info',
          );
          return out;
        },
      );

      let sumIn = 0;
      let sumOut = 0;
      let sumCost = 0;
      let sumAttempts = 0;
      let currency: Currency = 'CNY';
      let lastModel = params.llm.modelName;
      const mergedParsed: ParsedExerciseBatchPayload = {
        questions: [],
        answerEntries: [],
        questionTypes: [],
        pitfalls: [],
        formulas: [],
      };

      for (const r of settled) {
        if (r.status === 'rejected') throw r.reason;
      }
      for (const r of settled) {
        if (r.status !== 'fulfilled') continue;
        const subOut = r.value;
        sumIn += subOut.inputTokens;
        sumOut += subOut.outputTokens;
        sumCost = Math.round((sumCost + subOut.estimatedCost) * 10000) / 10000;
        sumAttempts += subOut.attempts;
        currency = subOut.currency;
        lastModel = subOut.model;
        mergedParsed.questions.push(...subOut.parsed.questions);
        mergedParsed.answerEntries.push(...subOut.parsed.answerEntries);
        mergedParsed.questionTypes.push(...subOut.parsed.questionTypes);
        mergedParsed.pitfalls.push(...subOut.parsed.pitfalls);
        mergedParsed.formulas.push(...subOut.parsed.formulas);
      }
      return {
        parsed: mergedParsed,
        model: lastModel,
        inputTokens: sumIn,
        outputTokens: sumOut,
        estimatedCost: sumCost,
        currency,
        attempts: Math.max(1, sumAttempts),
      };
    }
  }

  const subSegMap = new Map(params.segmentMap);
  subSegMap.set(params.segment.id, params.segment);
  const singleCtx = buildChapterRefContext({
    chapter: { ...params.chapter, pdfSegmentIds: [params.segment.id], transcriptSegmentIds: [] },
    modality: params.modality,
    pureTextMode: params.pureTextMode,
    vlmVerifiedPages: params.vlmVerifiedPages,
    sources: params.sources,
    segmentMap: subSegMap,
  });

  try {
    return await runExerciseSubCall({
      courseId: params.courseId,
      chapter: params.chapter,
      batch: params.singleBatch,
      ctx: singleCtx,
      llm: params.llm,
      jsonMode: params.jsonMode,
      maxOutputTokens: params.maxOutputTokens,
      unitKey: params.unitKey,
      solveMode: params.solveMode,
      conciseFirst: params.conciseFirst,
      chunkNote: params.chunkNote,
      signal: params.signal,
    });
  } catch (err) {
    if (
      !(err instanceof ExerciseSubCallTruncatedError) ||
      err.code !== 'SINGLE_PAGE_LENGTH' ||
      depth >= 3
    ) {
      throw err;
    }

    const parts = splitDenseExercisePageText(params.segment.text);
    if (!parts) {
      throw err;
    }

    await params.onProgress?.(
      `单页 ${params.unitKey}（p.${params.singleBatch.pageStart}）触及输出上限，自动按题号二分拆解（第 ${depth + 1} 层）…`,
      'warn',
    );

    const boostedMaxTokens = Math.min(16384, Math.round(params.maxOutputTokens * 1.5));
    let sumIn = err.usage.inputTokens;
    let sumOut = err.usage.outputTokens;
    let sumCost = err.usage.estimatedCost;
    let sumAttempts = err.usage.attempts;
    let currency: Currency = err.usage.currency;
    let lastModel = params.llm.modelName;

    const mergedParsed: ParsedExerciseBatchPayload = {
      questions: [],
      answerEntries: [],
      questionTypes: [],
      pitfalls: [],
      formulas: [],
    };

    const settledParts = await mapSettledWithConcurrency(
      parts,
      params.subConcurrency ?? 1,
      async (partText, pi) => {
        const partSeg: Segment = { ...params.segment, text: partText };
        const partBatch: ExerciseBatchSpec = {
          ...params.singleBatch,
          segments: [partSeg],
          prevTailText: pi === 0 ? params.singleBatch.prevTailText : parts[pi - 1]!.slice(-350),
          nextHeadText:
            pi + 1 < parts.length ? parts[pi + 1]!.slice(0, 600) : params.singleBatch.nextHeadText,
        };
        return extractSingleExercisePage({
          ...params,
          singleBatch: partBatch,
          segment: partSeg,
          maxOutputTokens: boostedMaxTokens,
          unitKey: `${params.unitKey}_c${pi + 1}`,
          conciseFirst: true,
          allowProblemPreSplit: false,
          chunkNote: `[页内分段拆解 第 ${pi + 1}/${parts.length} 段] 本页题目/答案极密集，请仅无损提取本段原文内的题目与答案条目，严禁遗漏。`,
          depth: depth + 1,
        });
      },
    );

    for (const r of settledParts) {
      if (r.status === 'rejected') throw r.reason;
    }
    for (const r of settledParts) {
      if (r.status !== 'fulfilled') continue;
      const subOut = r.value;
      sumIn += subOut.inputTokens;
      sumOut += subOut.outputTokens;
      sumCost = Math.round((sumCost + subOut.estimatedCost) * 10000) / 10000;
      sumAttempts += subOut.attempts;
      currency = subOut.currency;
      lastModel = subOut.model;

      mergedParsed.questions.push(...subOut.parsed.questions);
      mergedParsed.answerEntries.push(...subOut.parsed.answerEntries);
      mergedParsed.questionTypes.push(...subOut.parsed.questionTypes);
      mergedParsed.pitfalls.push(...subOut.parsed.pitfalls);
      mergedParsed.formulas.push(...subOut.parsed.formulas);
    }

    return {
      parsed: mergedParsed,
      model: lastModel,
      inputTokens: sumIn,
      outputTokens: sumOut,
      estimatedCost: sumCost,
      currency,
      attempts: sumAttempts,
    };
  }
}

export function materializeExerciseBatchOutput(params: {
  courseId: string;
  chapter: Chapter;
  batch: ExerciseBatchSpec;
  parsed: ParsedExerciseBatchPayload;
  ctx: ChapterRefContext;
  inputHash: string;
  hashModel: string;
  providerModel: string;
  solveMode?: 'extract_only' | 'solve_all';
  usage: {
    inputTokens: number;
    outputTokens: number;
    estimatedCost: number;
    currency: Currency;
    attempts: number;
  };
  generatedAt?: string;
}): ExerciseBatchArtifact {
  const {
    courseId,
    chapter,
    batch,
    parsed,
    ctx,
    inputHash,
    hashModel,
    providerModel,
    solveMode,
    usage,
  } = params;
  const now = params.generatedAt ?? new Date().toISOString();
  const cite = (refs: string[], isFormula = false) =>
    expandAndValidateRefs(refs, ctx, { isFormula });

  const usedIds = new Set<string>();
  const questions: Question[] = parsed.questions.map((q) => {
    const c = cite(q.refs, q.type === 'calculation');
    const isExtractOnly = solveMode === 'extract_only';
    const rawAns = (q.answer ?? '').trim();
    const rawExp = (q.explanation ?? '').trim();

    let answer = rawAns;
    let explanation = rawExp;
    let answerInferred = q.answerInferred;
    let answerStatus: Question['answerStatus'];

    if (isExtractOnly) {
      // Strictly never keep model-inferred or unmarked answers as official in extract_only mode
      if (!rawAns || q.answerInferred !== false) {
        answer = '';
        explanation = '';
        answerInferred = false;
        answerStatus = 'pending';
      } else {
        answer = rawAns;
        explanation = rawExp;
        answerInferred = false;
        answerStatus = 'official';
      }
    } else {
      // In solve_all mode, only explicitly marked answerInferred === false counts as printed official answer
      const inferred = q.answerInferred !== false;
      answerInferred = inferred;
      answerStatus = !rawAns ? 'pending' : inferred ? 'inferred' : 'official';
    }

    const dedupeHash = computeQuestionDedupeHash(
      q.stem,
      answer,
      q.type === 'choice' ? q.options : undefined,
    );
    const baseId = `${chapter.id}_ex_${dedupeHash.slice(0, 10)}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}_${suffix++}`;
    }
    usedIds.add(id);
    return {
      id,
      courseId,
      chapterId: chapter.id,
      sourceNumber: q.sourceNumber?.trim() || undefined,
      answerInferred,
      answerStatus,
      ...(q.diagram ? { diagram: q.diagram } : {}),
      type: q.type,
      difficulty: q.difficulty,
      stem: q.stem,
      options: q.type === 'choice' ? q.options : undefined,
      answer,
      explanation,
      citations: c.citations,
      inferred: c.inferred,
      confidence: answerInferred ? 'low' : c.confidence,
      dedupeHash,
    };
  });

  const answerEntries: ExerciseAnswerEntry[] = parsed.answerEntries.map((ae) => ({
    sourceNumber: ae.sourceNumber.trim(),
    answer: ae.answer.trim(),
    citations: cite(ae.refs).citations,
  }));

  const pitfalls: CitedPoint[] = parsed.pitfalls.map((p) => ({ text: p.text, ...cite(p.refs) }));
  const formulas: FormulaItem[] = parsed.formulas.map((f, i) => ({
    id: `${chapter.id}_b${batch.batchIndex}_f${i + 1}`,
    name: f.name,
    latex: f.latex,
    variables: f.variables,
    conditions: f.conditions,
    ...cite(f.refs, true),
  }));

  return ExerciseBatchArtifactSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    promptVersion: EXERCISE_PROMPT_VERSION,
    inputHash,
    hashModel,
    courseId,
    chapterId: chapter.id,
    batchIndex: batch.batchIndex,
    totalBatches: batch.totalBatches,
    pageStart: batch.pageStart,
    pageEnd: batch.pageEnd,
    providerModel,
    generatedAt: now,
    usage,
    questions,
    answerEntries,
    questionTypes: [...new Set(parsed.questionTypes.map((t) => t.trim()).filter(Boolean))],
    pitfalls,
    formulas,
  });
}

/**
 * Extract one exercise batch (default 2 pages) with 4-tier truncation fallback:
 * Tier 1: multi-page full -> Tier 2: cached single-page full -> Tier 3: concise + boosted tokens
 * -> Tier 4: recursive intra-page chunk splitting on problem-number boundaries.
 */
export async function extractExerciseBatch(params: {
  courseId: string;
  chapter: Chapter;
  batch: ExerciseBatchSpec;
  modality: CourseModality;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  sources: Source[];
  segmentMap: Map<string, Segment>;
  llm: LLMProvider;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
  inputHash: string;
  solveMode?: 'extract_only' | 'solve_all';
  subPageCache?: ExerciseSubPageCache;
  /** Max concurrent sub-page / per-problem LLM calls within this batch (default 1 for deterministic sequential order). */
  subConcurrency?: number;
  onProgress?: ExerciseProgressReporter;
  signal?: AbortSignal;
}): Promise<ExerciseBatchArtifact> {
  const { batch } = params;
  const subConcurrency = Math.max(1, Math.floor(params.subConcurrency ?? 1));
  const subChapter: Chapter = {
    ...params.chapter,
    pdfSegmentIds: batch.segments.map((s) => s.id),
    transcriptSegmentIds: [],
  };
  const ctx = buildChapterRefContext({
    chapter: subChapter,
    modality: params.modality,
    pureTextMode: params.pureTextMode,
    vlmVerifiedPages: params.vlmVerifiedPages,
    sources: params.sources,
    segmentMap: params.segmentMap,
  });

  const hasReadableText = batch.segments.some((s) => s.text.trim().length > 0);
  if (!hasReadableText) {
    return materializeExerciseBatchOutput({
      courseId: params.courseId,
      chapter: params.chapter,
      batch,
      parsed: { questions: [], answerEntries: [], questionTypes: [], pitfalls: [], formulas: [] },
      ctx,
      inputHash: params.inputHash,
      hashModel: params.llm.modelName,
      providerModel: 'skipped-unreadable-scan',
      solveMode: params.solveMode,
      usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, currency: 'CNY', attempts: 1 },
    });
  }

  const unitKey = `exercise_batch:${params.chapter.id}:b${String(batch.batchIndex).padStart(2, '0')}`;

  if (batch.segments.length === 1) {
    const out = await extractSingleExercisePage({
      courseId: params.courseId,
      chapter: params.chapter,
      singleBatch: batch,
      segment: batch.segments[0]!,
      modality: params.modality,
      pureTextMode: params.pureTextMode,
      vlmVerifiedPages: params.vlmVerifiedPages,
      sources: params.sources,
      segmentMap: params.segmentMap,
      llm: params.llm,
      jsonMode: params.jsonMode,
      maxOutputTokens: params.maxOutputTokens,
      unitKey,
      solveMode: params.solveMode,
      subConcurrency,
      onProgress: params.onProgress,
      signal: params.signal,
    });
    return materializeExerciseBatchOutput({
      courseId: params.courseId,
      chapter: params.chapter,
      batch,
      parsed: out.parsed,
      ctx,
      inputHash: params.inputHash,
      hashModel: params.llm.modelName,
      providerModel: out.model,
      solveMode: params.solveMode,
      usage: {
        inputTokens: out.inputTokens,
        outputTokens: out.outputTokens,
        estimatedCost: out.estimatedCost,
        currency: out.currency,
        attempts: out.attempts,
      },
    });
  }

  // If a prior retry already cached at least one single-page result for this batch's inputHash,
  // skip straight to Tier-2 single-page completion so already-paid pages are never re-billed!
  let hasCachedSubPage = false;
  if (params.subPageCache) {
    for (const seg of batch.segments) {
      const pNum = seg.page ?? seg.index + 1;
      const hit = await params.subPageCache.load(pNum);
      if (hit && hit.inputHash === params.inputHash) {
        hasCachedSubPage = true;
        break;
      }
    }
  }

  const preSplitUnanswered =
    !hasCachedSubPage &&
    params.solveMode !== 'extract_only' &&
    shouldPreSplitMultiPageBatch(params.chapter, batch);
  if (preSplitUnanswered) {
    await params.onProgress?.(
      `习题批 ${unitKey}（p.${batch.pageStart}–p.${batch.pageEnd}）含多道无答案大题，跳过整批直拆单页/单题${subConcurrency > 1 ? '并行' : ''}求解`,
      'info',
    );
  }

  let priorUsage: SubCallUsage | undefined;
  if (!hasCachedSubPage && !preSplitUnanswered) {
    try {
      const out = await runExerciseSubCall({
        courseId: params.courseId,
        chapter: params.chapter,
        batch,
        ctx,
        llm: params.llm,
        jsonMode: params.jsonMode,
        maxOutputTokens: params.maxOutputTokens,
        unitKey,
        solveMode: params.solveMode,
        signal: params.signal,
      });
      return materializeExerciseBatchOutput({
        courseId: params.courseId,
        chapter: params.chapter,
        batch,
        parsed: out.parsed,
        ctx,
        inputHash: params.inputHash,
        hashModel: params.llm.modelName,
        providerModel: out.model,
        solveMode: params.solveMode,
        usage: {
          inputTokens: out.inputTokens,
          outputTokens: out.outputTokens,
          estimatedCost: out.estimatedCost,
          currency: out.currency,
          attempts: out.attempts,
        },
      });
    } catch (err) {
      if (!(err instanceof ExerciseSubCallTruncatedError) || err.code !== 'MULTI_PAGE_LENGTH') {
        throw err;
      }
      priorUsage = err.usage;
      await params.onProgress?.(
        `习题批 ${unitKey}（p.${batch.pageStart}–p.${batch.pageEnd}）整批触及上限（${err.usage.outputTokens} tok），自动降级为逐页/单题${subConcurrency > 1 ? '并行' : ''}拆解`,
        'warn',
      );
    }
  }

  // Tier 2 -> Tier 3 -> Tier 4: Subdivide into single-page sub-calls with per-page persistence & per-problem / intra-page chunking
  let sumIn = priorUsage?.inputTokens ?? 0;
  let sumOut = priorUsage?.outputTokens ?? 0;
  let sumCost = priorUsage?.estimatedCost ?? 0;
  let sumAttempts = priorUsage?.attempts ?? 0;
  let currency: Currency = priorUsage?.currency ?? 'CNY';
  let lastModel = params.llm.modelName;

  const mergedParsed: ParsedExerciseBatchPayload = {
    questions: [],
    answerEntries: [],
    questionTypes: [],
    pitfalls: [],
    formulas: [],
  };

  const settledPages = await mapSettledWithConcurrency(
    batch.segments,
    subConcurrency,
    async (seg, si): Promise<SubCallOutcome> => {
      const pNum = seg.page ?? seg.index + 1;
      const cachedPage = params.subPageCache ? await params.subPageCache.load(pNum) : null;
      if (cachedPage && cachedPage.inputHash === params.inputHash) {
        await params.onProgress?.(
          `跳过已完成单页 ${unitKey}_p${pNum}（复用单页缓存，${cachedPage.parsed.questions.length} 题）`,
          'info',
        );
        return {
          parsed: cachedPage.parsed,
          model: cachedPage.model,
          inputTokens: cachedPage.inputTokens,
          outputTokens: cachedPage.outputTokens,
          estimatedCost: cachedPage.estimatedCost,
          currency: cachedPage.currency,
          attempts: cachedPage.attempts,
        };
      }

      const singleBatch: ExerciseBatchSpec = {
        ...batch,
        pageStart: pNum,
        pageEnd: pNum,
        segments: [seg],
        prevTailText:
          si === 0 ? batch.prevTailText : batch.segments[si - 1]!.text.trim().slice(-350),
        nextHeadText:
          si + 1 < batch.segments.length
            ? batch.segments[si + 1]!.text.trim().slice(0, 600)
            : batch.nextHeadText,
      };
      const subOut = await extractSingleExercisePage({
        courseId: params.courseId,
        chapter: params.chapter,
        singleBatch,
        segment: seg,
        modality: params.modality,
        pureTextMode: params.pureTextMode,
        vlmVerifiedPages: params.vlmVerifiedPages,
        sources: params.sources,
        segmentMap: params.segmentMap,
        llm: params.llm,
        jsonMode: params.jsonMode,
        maxOutputTokens: params.maxOutputTokens,
        unitKey: `${unitKey}_p${pNum}`,
        solveMode: params.solveMode,
        subConcurrency,
        onProgress: params.onProgress,
        signal: params.signal,
      });
      await params.subPageCache?.save(pNum, {
        inputHash: params.inputHash,
        parsed: subOut.parsed,
        model: subOut.model,
        inputTokens: subOut.inputTokens,
        outputTokens: subOut.outputTokens,
        estimatedCost: subOut.estimatedCost,
        currency: subOut.currency,
        attempts: subOut.attempts,
      });
      await params.onProgress?.(
        `单页落盘 ${unitKey}_p${pNum}：提取 ${subOut.parsed.questions.length} 题，Token ${subOut.inputTokens}/${subOut.outputTokens}`,
        'info',
      );
      return subOut;
    },
  );

  for (const r of settledPages) {
    if (r.status === 'rejected') throw r.reason;
  }
  for (const r of settledPages) {
    if (r.status !== 'fulfilled') continue;
    const subOut = r.value;
    sumIn += subOut.inputTokens;
    sumOut += subOut.outputTokens;
    sumCost = Math.round((sumCost + subOut.estimatedCost) * 10000) / 10000;
    sumAttempts += subOut.attempts;
    currency = subOut.currency;
    lastModel = subOut.model;

    mergedParsed.questions.push(...subOut.parsed.questions);
    mergedParsed.answerEntries.push(...subOut.parsed.answerEntries);
    mergedParsed.questionTypes.push(...subOut.parsed.questionTypes);
    mergedParsed.pitfalls.push(...subOut.parsed.pitfalls);
    mergedParsed.formulas.push(...subOut.parsed.formulas);
  }

  return materializeExerciseBatchOutput({
    courseId: params.courseId,
    chapter: params.chapter,
    batch,
    parsed: mergedParsed,
    ctx,
    inputHash: params.inputHash,
    hashModel: params.llm.modelName,
    providerModel: lastModel,
    solveMode: params.solveMode,
    usage: {
      inputTokens: sumIn,
      outputTokens: sumOut,
      estimatedCost: sumCost,
      currency,
      attempts: Math.max(1, sumAttempts),
    },
  });
}

/**
 * Deterministically assemble final ChapterNotesJSON + ChapterQuestionsArtifact from exact ordered batches
 * (zero extra LLM calls, never fabricating empty lecture outlines).
 */
export function assembleExerciseChapter(params: {
  courseId: string;
  chapter: Chapter;
  batches: ExerciseBatchArtifact[];
  totalBatches: number;
  failedBatchIndices?: number[];
  batchSize: number;
  chapterInputHash: string;
  hashModel: string;
  solveMode?: 'extract_only' | 'solve_all';
}): { notes: ChapterNotesJSON; questionsArtifact: ChapterQuestionsArtifact } {
  const ordered = [...params.batches].sort((a, b) => a.batchIndex - b.batchIndex);
  const mergedQuestions = mergeExerciseBatchQuestions({
    batches: ordered.map((b) => ({
      batchIndex: b.batchIndex,
      pageStart: b.pageStart,
      pageEnd: b.pageEnd,
      questions: b.questions,
      answerEntries: b.answerEntries,
    })),
  });
  // Assign batch-order-independent deterministic IDs keyed by chapterId + stem/options hash
  const chapterUsedIds = new Set<string>();
  const questions: Question[] = mergedQuestions.map((q) => {
    const hash = q.dedupeHash || computeQuestionDedupeHash(q.stem, q.answer, q.options);
    const baseId = `${params.chapter.id}_ex_${hash.slice(0, 10)}`;
    let id = baseId;
    let suffix = 2;
    while (chapterUsedIds.has(id)) {
      id = `${baseId}_${suffix++}`;
    }
    chapterUsedIds.add(id);
    return { ...q, id, dedupeHash: hash };
  });

  // Deduplicate questionTypes, pitfalls, and formulas across batches
  const questionTypes: string[] = [];
  const seenTypes = new Set<string>();
  const pitfalls: CitedPoint[] = [];
  const seenPitfalls = new Set<string>();
  const formulas: FormulaItem[] = [];
  const seenFormulas = new Set<string>();

  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCost = 0;
  let attempts = 0;
  let currency: Currency = 'CNY';
  let providerModel = params.hashModel;

  for (const b of ordered) {
    inputTokens += b.usage.inputTokens;
    outputTokens += b.usage.outputTokens;
    estimatedCost = Math.round((estimatedCost + b.usage.estimatedCost) * 10000) / 10000;
    attempts += b.usage.attempts ?? 1;
    currency = b.usage.currency;
    if (b.providerModel !== 'skipped-unreadable-scan') providerModel = b.providerModel;

    for (const qt of b.questionTypes) {
      const norm = normalizeForDedupe(qt);
      if (norm && !seenTypes.has(norm)) {
        seenTypes.add(norm);
        questionTypes.push(qt);
      }
    }
    for (const pf of b.pitfalls) {
      const norm = normalizeForDedupe(pf.text);
      if (norm && !seenPitfalls.has(norm)) {
        seenPitfalls.add(norm);
        pitfalls.push(pf);
      }
    }
    for (const f of b.formulas) {
      const norm = normalizeForDedupe(`${f.name}|${f.latex}`);
      if (norm && !seenFormulas.has(norm)) {
        seenFormulas.add(norm);
        formulas.push({ ...f, id: `${params.chapter.id}_f${formulas.length + 1}` });
      }
    }
  }

  const allSkippedScan =
    ordered.length > 0 && ordered.every((b) => b.providerModel === 'skipped-unreadable-scan');
  if (allSkippedScan) providerModel = 'skipped-unreadable-scan';

  const pageSpan =
    params.chapter.pageStart && params.chapter.pageEnd
      ? `p.${params.chapter.pageStart}–p.${params.chapter.pageEnd}`
      : '本章';
  const failedIndices = params.failedBatchIndices ?? [];
  const typeDesc = questionTypes.length
    ? `，高频题型覆盖：${questionTypes.slice(0, 6).join('、')}`
    : '';
  const overview = allSkippedScan
    ? `本习题章全部页面暂无可读文本层（${SCAN_PAGE_WARNING_TEXT}），已跳过付费模型调用。`
    : `本节为习题拆解章（${pageSpan}，共 ${ordered.length}/${params.totalBatches} 批），无损提取 ${questions.length} 道原题${typeDesc}。请前往「刷题」标签页逐题练习与标记错题。`;

  const firstQuestionCite = questions[0]?.citations ?? [
    { kind: 'inferred' as const, label: '推断', confidence: 'low' as const },
  ];
  const keyTakeaways: CitedPoint[] = questionTypes.slice(0, 6).map((qt) => ({
    text: `高频题型：${qt}`,
    citations: firstQuestionCite,
    inferred: firstQuestionCite.every((c) => c.kind === 'inferred'),
    confidence: firstQuestionCite.some((c) => c.confidence === 'low') ? 'low' : 'high',
  }));

  const warnings = [...params.chapter.warnings.map((w) => w.message)];
  if (failedIndices.length) {
    warnings.push(
      `第 ${failedIndices.join('、')} 批拆题失败，已完成批次已保留；重试任务将自动仅补跑失败批次。`,
    );
  }
  if (allSkippedScan && !warnings.length) {
    warnings.push(SCAN_PAGE_WARNING_TEXT);
  }

  const now = new Date().toISOString();
  const notes = ChapterNotesJSONSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    promptVersion: EXERCISE_PROMPT_VERSION,
    inputHash: params.chapterInputHash,
    hashModel: params.hashModel,
    chapterKind: 'exercise',
    exerciseMeta: {
      totalBatches: params.totalBatches,
      completedBatches: ordered.length,
      batchSize: normalizeExerciseBatchSize(params.batchSize),
      extractedCount: questions.length,
      questionTypes: questionTypes.slice(0, 12),
      failedBatches: failedIndices.length ? failedIndices : undefined,
      solveMode: params.solveMode === 'extract_only' ? 'extract_only' : undefined,
    },
    courseId: params.courseId,
    chapterId: params.chapter.id,
    chapterTitle: params.chapter.title,
    generatedAt: now,
    providerModel,
    usage: {
      inputTokens,
      outputTokens,
      estimatedCost,
      currency,
      attempts: Math.max(1, attempts),
    },
    summary: {
      overview,
      keyTakeaways,
      examFocus: pitfalls.slice(0, 4),
    },
    formulas,
    full: {
      concepts: [],
      derivations: [],
      examples: [],
      pitfalls,
    },
    supplements: [],
    warnings,
  });

  const questionsArtifact = ChapterQuestionsArtifactSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    inputHash: params.chapterInputHash,
    hashModel: params.hashModel,
    courseId: params.courseId,
    chapterId: params.chapter.id,
    generatedAt: now,
    questions,
  });

  return { notes, questionsArtifact };
}
