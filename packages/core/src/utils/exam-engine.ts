/**
 * Pure timed mock exam generation, grading, mastery mapping, and Markdown paper export engine.
 * Browser & Node safe — MUST NEVER import Node built-ins so both backend persistence and
 * read-only demo browser mode share one exact implementation via `@course-notes/core/shared`.
 */
import type {
  Chapter,
  ConfidenceLevel,
  ExamChapterScore,
  ExamOriginFilter,
  ExamOutcome,
  ExamPaper,
  ExamPaperQuestionSnapshot,
  ExamPoolFilter,
  ExamQuestionResult,
  ExamSessionRecord,
  ExamTypeMix,
  MasteryStatus,
  Question,
  QuestionMasteryEntry,
  QuestionType,
} from '../types/schemas.js';
import { formatChapterBreadcrumb } from './chapter-groups.js';
import { resolveQuestionOrigin } from './diagram-utils.js';
import { filterQuestionsByMastery, stripMathDelimiters } from './quiz-utils.js';
import {
  mathAwareContainmentRatio,
  normalizeForDedupe,
  normalizeMathPreservingForDedupe,
} from './text-utils.js';

export const EXAM_MIN_COUNT = 1 as const;
export const EXAM_MAX_COUNT = 60 as const;

export const DEFAULT_EXAM_POINTS_BY_TYPE: Record<QuestionType, number> = {
  choice: 5,
  fill_blank: 5,
  short_answer: 10,
  calculation: 15,
};

const QUESTION_TYPE_ORDER: readonly QuestionType[] = [
  'choice',
  'fill_blank',
  'short_answer',
  'calculation',
];

const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  choice: '选择题',
  fill_blank: '填空题',
  short_answer: '简答题',
  calculation: '计算/证明题',
};

const DIFFICULTY_LABELS: Record<Question['difficulty'], string> = {
  easy: '基础',
  medium: '进阶',
  hard: '综合',
};

export interface GenerateMockExamPaperParams {
  courseId: string;
  courseTitle?: string;
  title?: string;
  chapters?: Array<
    Pick<Chapter, 'id' | 'index' | 'title' | 'parentTitle' | 'sourceGroupTitle' | 'kind'>
  >;
  questions: Question[];
  masteryMap?: Record<string, QuestionMasteryEntry>;
  chapterIds?: string[];
  origin?: ExamOriginFilter;
  pool?: ExamPoolFilter;
  count?: number;
  typeMix?: ExamTypeMix;
  durationMinutes?: number;
  seed?: string | number;
  pointsByType?: Partial<Record<QuestionType, number>>;
  nowMs?: number;
  paperId?: string;
}

export interface ExamQuestionResponseInput {
  questionId: string;
  userAnswer?: string;
  manualOutcome?: Exclude<ExamOutcome, 'pending_review'>;
}

export interface GradeExamSubmissionOptions {
  startedAt?: string;
  submittedAt?: string;
  elapsedSec?: number;
  chapterTitleById?: Record<string, string>;
  sessionId?: string;
  submissionId?: string;
  masterySynced?: boolean;
}

export interface ExamAutoGradeSuggestion {
  outcome: ExamOutcome;
  confidence: ConfidenceLevel;
  needsManualReview: boolean;
  reason: string;
  matchedRatio?: number;
}

export interface GradedExamSubmission {
  record: ExamSessionRecord;
  results: ExamQuestionResult[];
  chapterScores: ExamChapterScore[];
  weakChapterIds: string[];
  pendingReviewCount: number;
  totalPoints: number;
  earnedPoints: number;
  scorePercent: number;
  accuracy: number;
  elapsedSec: number;
}

export type ExamMarkdownMode = 'blank_paper' | 'answer_key' | 'combined';

// ---------------------------------------------------------------------------
// Deterministic FNV-1a + Mulberry32 PRNG (pure JS, zero Node crypto)
// ---------------------------------------------------------------------------

function hashStringToUint32(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function createSeededRng(seedStr: string): () => number {
  let state = hashStringToUint32(seedStr) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Math-structure-preserving dedupe key for exam sampling.
 * Uses actual normalized stem + options content (preserving `{}`/`()`/`^`/`_` and case)
 * rather than trusting legacy `dedupeHash` alone, so distinct formulas like `\frac{1}{23}`
 * and `\frac{12}{3}` or `f(x)` and `fx` are NEVER falsely collapsed.
 */
function questionDedupeKey(q: Pick<Question, 'dedupeHash' | 'stem' | 'options'>): string {
  const normStem = normalizeMathPreservingForDedupe(q.stem ?? '');
  if (normStem) {
    const optsPart = q.options?.length
      ? `|${q.options.map((o) => normalizeMathPreservingForDedupe(o)).join(';')}`
      : '';
    return `math:${normStem}${optsPart}`;
  }
  if (q.dedupeHash?.trim()) return `hash:${q.dedupeHash.trim()}`;
  return '';
}

function scaleQuotasLargestRemainder(
  quotas: Record<QuestionType, number>,
  maxTotal: number,
): Record<QuestionType, number> {
  const total = QUESTION_TYPE_ORDER.reduce((sum, t) => sum + quotas[t], 0);
  if (total <= maxTotal || total <= 0) return { ...quotas };

  const scaled: Record<QuestionType, number> = {
    choice: 0,
    fill_blank: 0,
    short_answer: 0,
    calculation: 0,
  };
  const remainders: Array<{ type: QuestionType; rem: number; orig: number }> = [];
  let assigned = 0;

  for (const t of QUESTION_TYPE_ORDER) {
    if (quotas[t] <= 0) continue;
    const exact = (quotas[t] * maxTotal) / total;
    const floored = Math.floor(exact);
    scaled[t] = floored;
    assigned += floored;
    remainders.push({ type: t, rem: exact - floored, orig: quotas[t] });
  }

  remainders.sort(
    (a, b) =>
      b.rem - a.rem ||
      b.orig - a.orig ||
      QUESTION_TYPE_ORDER.indexOf(a.type) - QUESTION_TYPE_ORDER.indexOf(b.type),
  );
  let left = maxTotal - assigned;
  for (let i = 0; i < remainders.length && left > 0; i++) {
    scaled[remainders[i]!.type]++;
    left--;
  }
  return scaled;
}

function resolvePointsTable(raw?: Partial<Record<QuestionType, number>>): {
  table: Record<QuestionType, number>;
  custom?: Partial<Record<QuestionType, number>>;
} {
  const table: Record<QuestionType, number> = { ...DEFAULT_EXAM_POINTS_BY_TYPE };
  let hasCustom = false;
  const custom: Partial<Record<QuestionType, number>> = {};
  if (raw) {
    for (const t of QUESTION_TYPE_ORDER) {
      const v = raw[t];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1000) {
        const rounded = Math.round(v * 100) / 100;
        table[t] = rounded;
        custom[t] = rounded;
        hasCustom = true;
      }
    }
  }
  return { table, ...(hasCustom ? { custom } : {}) };
}

function selectChapterBalanced(
  candidates: Question[],
  limit: number,
  rng: () => number,
  existingChapterCounts: Map<string, number>,
): Question[] {
  if (limit <= 0 || candidates.length === 0) return [];

  const buckets = new Map<string, Question[]>();
  for (const q of candidates) {
    const list = buckets.get(q.chapterId) ?? [];
    list.push(q);
    buckets.set(q.chapterId, list);
  }

  // Sort bucket keys deterministically before touching rng so input order never perturbs draws
  const sortedChapterKeys = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
  for (const chId of sortedChapterKeys) {
    shuffleInPlace(buckets.get(chId)!, rng);
  }

  // Assign random tie-break per chapter so balanced round-robin is unbiased across chapters
  const tieBreak = new Map<string, number>();
  for (const chId of sortedChapterKeys) {
    tieBreak.set(chId, rng());
  }

  const picked: Question[] = [];
  const localCounts = new Map<string, number>(existingChapterCounts);

  while (picked.length < limit && buckets.size > 0) {
    const chapterOrder = [...buckets.keys()].sort(
      (a, b) =>
        (localCounts.get(a) ?? 0) - (localCounts.get(b) ?? 0) ||
        (tieBreak.get(a) ?? 0) - (tieBreak.get(b) ?? 0),
    );
    let pickedInRound = false;
    for (const chId of chapterOrder) {
      if (picked.length >= limit) break;
      const list = buckets.get(chId);
      if (!list || list.length === 0) {
        buckets.delete(chId);
        continue;
      }
      const next = list.shift()!;
      picked.push(next);
      localCounts.set(chId, (localCounts.get(chId) ?? 0) + 1);
      pickedInRound = true;
      if (list.length === 0) buckets.delete(chId);
    }
    if (!pickedInRound) break;
  }

  return picked;
}

/**
 * Generate a chapter-balanced, deduplicated timed mock exam paper.
 * Supports chapter scope, origin filter (`book` / `ai_generated`), mastery pool (`needs_review`,
 * `due_today`, `unmarked`, `all`), strict `typeMix` quotas or total `count` (1–60), and deterministic `seed`.
 */
export function generateMockExamPaper(params: GenerateMockExamPaperParams): ExamPaper {
  const nowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const origin: ExamOriginFilter = params.origin ?? 'all';
  const pool: ExamPoolFilter = params.pool ?? 'all';

  const typeMix = params.typeMix;
  const hasExplicitTypeMix = Boolean(
    typeMix &&
    QUESTION_TYPE_ORDER.some((t) => typeof typeMix[t] === 'number' && Number.isFinite(typeMix[t]!)),
  );

  let effectiveQuotas: Record<QuestionType, number> | null = null;
  let effectiveTypeMixConfig: ExamTypeMix | undefined;
  let targetCount: number;

  if (hasExplicitTypeMix && typeMix) {
    const rawQuotas: Record<QuestionType, number> = {
      choice: 0,
      fill_blank: 0,
      short_answer: 0,
      calculation: 0,
    };
    for (const t of QUESTION_TYPE_ORDER) {
      const v = typeMix[t];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        rawQuotas[t] = Math.floor(v);
      }
    }
    const rawSum = QUESTION_TYPE_ORDER.reduce((sum, t) => sum + rawQuotas[t], 0);
    if (rawSum === 0) {
      effectiveQuotas = rawQuotas;
      targetCount = 0;
    } else {
      const scaled = scaleQuotasLargestRemainder(rawQuotas, EXAM_MAX_COUNT);
      effectiveQuotas = scaled;
      targetCount = QUESTION_TYPE_ORDER.reduce((sum, t) => sum + scaled[t], 0);
      const cleanMix: ExamTypeMix = {};
      for (const t of QUESTION_TYPE_ORDER) {
        if (typeMix[t] !== undefined || scaled[t] > 0) {
          cleanMix[t] = scaled[t];
        }
      }
      effectiveTypeMixConfig = cleanMix;
    }
  } else {
    const rawTargetCount =
      params.count !== undefined && Number.isFinite(params.count) ? Math.floor(params.count) : 10;
    targetCount = Math.min(EXAM_MAX_COUNT, Math.max(EXAM_MIN_COUNT, rawTargetCount));
  }

  const chapterMap = new Map((params.chapters ?? []).map((c) => [c.id, c]));
  const chapterIndexMap = new Map(
    (params.chapters ?? []).map((c, idx) => [c.id, c.index ?? idx + 1]),
  );

  // 1. Scope filter: chapterIds (ignore whitespace-only entries so `['   ']` falls back to full course)
  const cleanedChapterIds = (params.chapterIds ?? []).map((c) => c.trim()).filter(Boolean);
  const chapterScope = cleanedChapterIds.length > 0 ? new Set(cleanedChapterIds) : null;

  let filtered = chapterScope
    ? params.questions.filter((q) => chapterScope.has(q.chapterId))
    : [...params.questions];

  // 2. Origin filter: all | book | ai_generated
  if (origin !== 'all') {
    filtered = filtered.filter((q) => {
      const chKind = chapterMap.get(q.chapterId)?.kind;
      return resolveQuestionOrigin(q, chKind) === origin;
    });
  }

  // 3. Mastery pool filter: all | needs_review | due_today | unmarked
  if (pool !== 'all') {
    filtered = filterQuestionsByMastery(filtered, params.masteryMap ?? {}, pool, nowMs);
  }

  // 4. Sort canonically by ID BEFORE dedupe & seeded shuffle so input array order never changes results
  filtered.sort((a, b) => a.id.localeCompare(b.id));

  // 5. Math-structure-preserving dedupe so the paper NEVER contains duplicates nor collides distinct formulas
  const seenKeys = new Set<string>();
  const dedupedPool: Question[] = [];
  for (const q of filtered) {
    const key = questionDedupeKey(q);
    if (key && seenKeys.has(key)) continue;
    if (key) seenKeys.add(key);
    dedupedPool.push(q);
  }

  const normalizedSeed =
    params.seed !== undefined && String(params.seed).trim().length > 0
      ? String(params.seed).trim()
      : `${nowMs.toString(36)}-${hashStringToUint32(`${params.courseId}:${dedupedPool.length}:${nowMs}`).toString(16)}`;
  const rng = createSeededRng(normalizedSeed);

  const selected: Question[] = [];
  const pickedKeys = new Set<string>();
  const chapterPickCounts = new Map<string, number>();
  const shortfallByType: Partial<Record<QuestionType, number>> = {};

  const recordPicks = (items: Question[]) => {
    for (const q of items) {
      const key = questionDedupeKey(q);
      if (key && pickedKeys.has(key)) continue;
      if (key) pickedKeys.add(key);
      selected.push(q);
      chapterPickCounts.set(q.chapterId, (chapterPickCounts.get(q.chapterId) ?? 0) + 1);
    }
  };

  if (effectiveQuotas) {
    // Strict quota mode: NEVER exceed any type's quota and NEVER backfill 0-quota types!
    for (const qType of QUESTION_TYPE_ORDER) {
      const quota = effectiveQuotas[qType];
      if (quota <= 0) continue;
      const typeCandidates = dedupedPool.filter(
        (q) => q.type === qType && !pickedKeys.has(questionDedupeKey(q)),
      );
      const picks = selectChapterBalanced(typeCandidates, quota, rng, chapterPickCounts);
      recordPicks(picks);
      if (picks.length < quota) {
        shortfallByType[qType] = quota - picks.length;
      }
    }
  } else {
    const picks = selectChapterBalanced(dedupedPool, targetCount, rng, chapterPickCounts);
    recordPicks(picks);
  }

  // Order final exam paper cleanly: question type section -> chapter order -> stable selection order
  const typeRank = (t: QuestionType): number => QUESTION_TYPE_ORDER.indexOf(t);
  const indexedSelected = selected.map((q, idx) => ({ q, idx }));
  indexedSelected.sort((a, b) => {
    const tr = typeRank(a.q.type) - typeRank(b.q.type);
    if (tr !== 0) return tr;
    const chA = chapterIndexMap.get(a.q.chapterId) ?? 9999;
    const chB = chapterIndexMap.get(b.q.chapterId) ?? 9999;
    if (chA !== chB) return chA - chB;
    return a.idx - b.idx;
  });

  const { table: pointsTable, custom: customPointsByType } = resolvePointsTable(
    params.pointsByType,
  );

  const snapshots: ExamPaperQuestionSnapshot[] = indexedSelected.map(({ q }, i) => {
    const ch = chapterMap.get(q.chapterId);
    const chapterTitle = ch ? formatChapterBreadcrumb(ch) : undefined;
    return {
      order: i + 1,
      questionId: q.id,
      chapterId: q.chapterId,
      ...(chapterTitle ? { chapterTitle } : {}),
      dedupeHash: q.dedupeHash || questionDedupeKey(q),
      ...(q.sourceNumber ? { sourceNumber: q.sourceNumber } : {}),
      ...(q.variantOfQuestionId ? { variantOfQuestionId: q.variantOfQuestionId } : {}),
      ...(q.variantOfLabel ? { variantOfLabel: q.variantOfLabel } : {}),
      type: q.type,
      difficulty: q.difficulty,
      points: pointsTable[q.type],
      stem: q.stem,
      ...(q.type === 'choice' && q.options ? { options: [...q.options] } : {}),
      answer: q.answer,
      explanation: q.explanation,
      ...(q.stemImageIds?.length ? { stemImageIds: [...q.stemImageIds] } : {}),
      citations: q.citations,
    };
  });

  const totalPoints = round2(snapshots.reduce((sum, q) => sum + q.points, 0));
  const durationMinutes =
    params.durationMinutes !== undefined && Number.isFinite(params.durationMinutes)
      ? Math.min(360, Math.max(1, Math.round(params.durationMinutes)))
      : Math.min(180, Math.max(10, snapshots.length * 3));

  const sortedScopeIds = chapterScope ? [...chapterScope].sort() : [];
  const configFingerprint = JSON.stringify({
    durationMinutes,
    pointsTable,
    origin,
    pool,
    chapterIds: sortedScopeIds,
    typeMix: effectiveTypeMixConfig ?? null,
    questionIds: snapshots.map((q) => q.questionId),
  });
  const paperHash = hashStringToUint32(`${params.courseId}:${normalizedSeed}:${configFingerprint}`)
    .toString(16)
    .padStart(8, '0');
  const paperId = params.paperId?.trim() || `paper_${paperHash}`;

  const poolTag =
    pool === 'needs_review'
      ? '错题/待复习专练'
      : pool === 'due_today'
        ? '今日到期复习卷'
        : pool === 'unmarked'
          ? '新题摸底卷'
          : '全真模拟卷';
  const defaultTitle = params.courseTitle?.trim()
    ? `${params.courseTitle.trim()} · ${poolTag}`
    : `考前模拟卷 · ${poolTag}`;

  const hasShortfall = Object.keys(shortfallByType).length > 0;
  const configCount = Math.min(EXAM_MAX_COUNT, Math.max(EXAM_MIN_COUNT, targetCount || 1));

  return {
    id: paperId,
    courseId: params.courseId,
    title: params.title?.trim() || defaultTitle,
    createdAt,
    durationMinutes,
    seed: normalizedSeed,
    config: {
      ...(sortedScopeIds.length > 0 ? { chapterIds: sortedScopeIds } : {}),
      origin,
      pool,
      count: configCount,
      ...(effectiveTypeMixConfig ? { typeMix: effectiveTypeMixConfig } : {}),
      ...(pool === 'due_today' ? { asOfIso: createdAt } : {}),
      ...(customPointsByType ? { pointsByType: customPointsByType } : {}),
    },
    availablePoolCount: dedupedPool.length,
    ...(hasShortfall ? { shortfallByType } : {}),
    totalPoints,
    questionCount: snapshots.length,
    questions: snapshots,
  };
}

// ---------------------------------------------------------------------------
// Objective Auto-Grading Suggestion & Full Exam Grading
// ---------------------------------------------------------------------------

const CHOICE_OPTION_PREFIX_RE = /^([A-Ha-h])\s*[.、．)）:：]\s*(.*)$/;
const MULTI_CHOICE_PREFIX_SCAN_RE = /(?:^|[\s,，、;；/|&+和与及])\s*([A-Ha-h])\s*[.、．)）:：]/g;

function normalizeChoiceWrapper(raw: string): string {
  let s = stripMathDelimiters(raw.normalize('NFKC').trim())
    .replace(/^(?:答案|参考答案|正确答案|选项|选择|选)\s*[:：]?\s*/i, '')
    .trim();
  while (
    (s.startsWith('【') && s.endsWith('】')) ||
    (s.startsWith('[') && s.endsWith(']')) ||
    (s.startsWith('(') && s.endsWith(')'))
  ) {
    s = stripMathDelimiters(s.slice(1, -1).trim());
  }
  return s.replace(/[。．.,，、;；]+$/, '').trim();
}

export function extractChoiceLetters(raw: string, options?: string[]): string[] | null {
  const nfkcRaw = raw.normalize('NFKC').trim();
  const cleaned = normalizeChoiceWrapper(nfkcRaw);
  if (!cleaned) return null;

  // 1. Multi-option prefixed answers like "A. 甲，B. 乙" or "A) 连续 和 B) 可导"
  const prefixedLetters = new Set<string>();
  MULTI_CHOICE_PREFIX_SCAN_RE.lastIndex = 0;
  let scanMatch: RegExpExecArray | null;
  while ((scanMatch = MULTI_CHOICE_PREFIX_SCAN_RE.exec(cleaned)) !== null) {
    prefixedLetters.add(scanMatch[1]!.toUpperCase());
  }
  if (prefixedLetters.size >= 2) {
    return [...prefixedLetters].sort();
  }

  // 2. Single choice letter with optional brackets/punctuation: "a", "A.", "A。", "$A$", "Ａ", "【A】", "(A)"
  const single = /^[[(【]?\s*([A-Ha-h])\s*[\])】]?[.、．:：)）]?$/.exec(cleaned);
  if (single) return [single[1]!.toUpperCase()];

  // 3. Multi-choice letters with separators or Chinese connectors: "A, B", "A和B", "A 与 B", "a、c", "A/C"
  const multiSep = /^([A-Ha-h](?:(?:\s*[,、;/|&+和与及]\s*|\s+)[A-Ha-h])+)$/.exec(cleaned);
  if (multiSep) {
    const letters = [...new Set(multiSep[1]!.toUpperCase().match(/[A-H]/g) ?? [])].sort();
    return letters.length ? letters : null;
  }

  // 4. Compact multi-choice letters: "AB", "AC", "BCD" (trailing 。 already stripped)
  if (/^[A-Ha-h]{2,8}$/.test(cleaned)) {
    const letters = [...new Set(cleaned.toUpperCase().split(''))].sort();
    return letters.length ? letters : null;
  }

  // 5. Single option text with prefix: "A. 连续且可导" (guaranteed no 2nd prefixed option)
  const prefixed = CHOICE_OPTION_PREFIX_RE.exec(cleaned);
  if (prefixed) return [prefixed[1]!.toUpperCase()];

  // 6. Fallback: match against option body text
  if (options && options.length >= 2) {
    const normInput = normalizeForDedupe(cleaned);
    const mathInput = normalizeMathPreservingForDedupe(cleaned);
    for (let i = 0; i < options.length; i++) {
      const opt = options[i]!.normalize('NFKC').trim();
      const m = CHOICE_OPTION_PREFIX_RE.exec(opt);
      const letter = m ? m[1]!.toUpperCase() : String.fromCharCode(65 + i);
      const optBody = m ? m[2]!.trim() : opt;
      const optBodyClean = normalizeChoiceWrapper(optBody);
      if (
        normalizeForDedupe(opt) === normInput ||
        (optBodyClean &&
          (normalizeForDedupe(optBodyClean) === normInput ||
            normalizeMathPreservingForDedupe(optBodyClean) === mathInput))
      ) {
        return [letter];
      }
    }
  }
  return null;
}

function stripAllMathDelimiters(raw: string): string {
  return raw
    .replace(/\$\$/g, '')
    .replace(/\\\[|\\\]|\\\(|\\\)/g, '')
    .replace(/(?<!\\)\$/g, '');
}

function normalizeShortTextAnswer(raw: string): string {
  const s = stripAllMathDelimiters(raw.normalize('NFKC'))
    .replace(/[\u2212\u2013\u2014\uFF0D]/g, '-')
    .replace(/\\(?:dfrac|tfrac|cfrac)\b/g, '\\frac')
    .replace(/\\(?:left|right)(?=[.()[\]{}|\\])/g, '')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle)\b/g, '')
    .replace(/\\(?:quad|qquad)\b/g, '')
    .replace(/\\[,;! ]/g, '')
    .replace(/\\frac\s*([0-9])\s*([0-9])/g, '\\frac{$1}{$2}')
    .replace(/\^\{([a-zA-Z0-9])\}/g, '^$1')
    .replace(/_\{([a-zA-Z0-9])\}/g, '_$1')
    .replace(/\s+/g, '');
  return s.replace(/(?<!\d)[。．.]+$/, '');
}

interface ParsedNumeric {
  value: number;
  decimalPlaces: number | null;
  isFraction: boolean;
}

function countDecimalPlaces(numStr: string): number | null {
  const dot = numStr.indexOf('.');
  if (dot < 0) return null;
  const fracPart = numStr.slice(dot + 1).replace(/[^0-9].*$/, '');
  return fracPart.length;
}

function parseSimpleNumeric(raw: string): ParsedNumeric | null {
  const s = normalizeShortTextAnswer(raw)
    .replace(/^-\\frac\{([^}]+)\}\{([^}]+)\}$/, '-($1)/($2)')
    .replace(/^\\frac\{([^}]+)\}\{([^}]+)\}$/, '($1)/($2)');

  // Fraction: a/b or -(a)/(b) or (a)/(b)
  const frac = /^(-?)\(?(-?(?:\d+\.?\d*|\.\d+))\)?\/\(?(-?(?:\d+\.?\d*|\.\d+))\)?$/.exec(s);
  if (frac) {
    const sign = frac[1] === '-' ? -1 : 1;
    const num = Number(frac[2]);
    const den = Number(frac[3]);
    if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
      return { value: (sign * num) / den, decimalPlaces: null, isFraction: true };
    }
  }

  // Scientific notation: 1.5e-3, 1.5*10^-3, 1.5\times10^{-3}, 1.5×10^-3
  const sciLatex = /^(-?(?:\d+\.?\d*|\.\d+))(?:\\times|\\cdot|\*|×)10\^\{?(-?\d+)\}?$/i.exec(s);
  if (sciLatex) {
    const mantissa = Number(sciLatex[1]);
    const exp = Number.parseInt(sciLatex[2]!, 10);
    const val = mantissa * Math.pow(10, exp);
    if (Number.isFinite(val)) {
      return { value: val, decimalPlaces: null, isFraction: false };
    }
  }

  if (/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) {
      const hasExp = /e/i.test(s);
      return {
        value: n,
        decimalPlaces: hasExp ? null : countDecimalPlaces(s),
        isFraction: false,
      };
    }
  }
  return null;
}

function compareNumericAnswers(
  userRaw: string,
  refRaw: string,
): 'exact' | 'rounded' | 'different' | null {
  const numU = parseSimpleNumeric(userRaw);
  const numR = parseSimpleNumeric(refRaw);
  if (!numU || !numR) return null;

  const diff = Math.abs(numU.value - numR.value);
  if (numR.value === 0) {
    return diff <= 1e-12 ? 'exact' : 'different';
  }

  const tol = 1e-9 + 1e-6 * Math.abs(numR.value);
  if (diff <= tol) return 'exact';

  // Decimal rounding match for non-terminating fractions (e.g. \frac{1}{3} vs 0.333)
  if (numR.isFraction && numU.decimalPlaces !== null && numU.decimalPlaces >= 2) {
    const roundedRef = Number(numR.value.toFixed(numU.decimalPlaces));
    if (Math.abs(numU.value - roundedRef) <= 1e-12) {
      return numU.decimalPlaces >= 3 ? 'exact' : 'rounded';
    }
  }
  return 'different';
}

function looksLikeComplexMathExpression(raw: string): boolean {
  const stripped = stripAllMathDelimiters(raw.normalize('NFKC')).trim();
  if (!stripped) return false;
  if (
    /\\[a-zA-Z]+|[\^_{}=+/×÷√∫∑∏∞π]|(?:\b(?:sin|cos|tan|cot|sec|csc|ln|log|exp|lim|sqrt|det|rank|tr)\b)/i.test(
      stripped,
    )
  ) {
    return true;
  }
  // Single or multi-variable algebraic terms like 2x, f(x), x-1
  if (/[a-zA-Z]\s*\(|[0-9][a-zA-Z]|[a-zA-Z]\s*[-+*/^]\s*[a-zA-Z0-9]/.test(stripped)) {
    return true;
  }
  return false;
}

function isShortBlankPartMatch(userPart: string, refPart: string): boolean {
  const normUser = normalizeShortTextAnswer(userPart);
  const normRef = normalizeShortTextAnswer(refPart);
  if (!normUser || !normRef) return false;
  if (normUser === normRef) return true;
  // Plain ASCII words (no math macros or mixed-case math variables) allow case-insensitive match
  if (
    /^[a-zA-Z0-9\u4e00-\u9fff]+$/.test(normUser) &&
    /^[a-zA-Z0-9\u4e00-\u9fff]+$/.test(normRef) &&
    normUser.length >= 2 &&
    normUser.toLowerCase() === normRef.toLowerCase()
  ) {
    return true;
  }
  return compareNumericAnswers(userPart, refPart) === 'exact';
}

/**
 * Split multi-blank answers ONLY on explicit separators (`;`, `；`, `\n`) outside
 * math delimiters (`$...$`, `\(...\)`) and bracket/brace groups (`{}`, `()`, `[]`),
 * preserving coordinates `(1, 2)` and inline Chinese clauses (`连续、可导`).
 */
export function splitBlanksOutsideMath(raw: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let inInlineDollar = false;
  let inDisplayDollar = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    const prev = i > 0 ? raw[i - 1] : '';

    if (ch === '$' && prev !== '\\') {
      if (next === '$' && !inInlineDollar) {
        inDisplayDollar = !inDisplayDollar;
        buf += '$$';
        i++;
        continue;
      }
      if (!inDisplayDollar) {
        inInlineDollar = !inInlineDollar;
      }
      buf += ch;
      continue;
    }

    if (ch === '{' && prev !== '\\') braceDepth++;
    else if (ch === '}' && prev !== '\\' && braceDepth > 0) braceDepth--;
    else if ((ch === '(' || ch === '（') && prev !== '\\') parenDepth++;
    else if ((ch === ')' || ch === '）') && prev !== '\\' && parenDepth > 0) parenDepth--;
    else if (ch === '[' && prev !== '\\') bracketDepth++;
    else if (ch === ']' && prev !== '\\' && bracketDepth > 0) bracketDepth--;

    const atTopLevel =
      !inInlineDollar &&
      !inDisplayDollar &&
      braceDepth === 0 &&
      parenDepth === 0 &&
      bracketDepth === 0;

    if (atTopLevel && (ch === ';' || ch === '；' || ch === '\n' || ch === '\r')) {
      const trimmed = buf.trim();
      if (trimmed) parts.push(trimmed);
      buf = '';
      continue;
    }
    buf += ch;
  }

  const tail = buf.trim();
  if (tail) parts.push(tail);
  return parts;
}

/** Maximum bipartite matching (Kuhn's augmenting path) for unordered multi-blank answers. */
function maxBipartiteBlankMatches(userParts: string[], refParts: string[]): number {
  const nU = Math.min(userParts.length, 30);
  const nR = Math.min(refParts.length, 30);
  const adj: number[][] = [];
  for (let u = 0; u < nU; u++) {
    const edges: number[] = [];
    for (let r = 0; r < nR; r++) {
      if (isShortBlankPartMatch(userParts[u]!, refParts[r]!)) {
        edges.push(r);
      }
    }
    adj.push(edges);
  }

  const matchR = new Array<number>(nR).fill(-1);
  const tryAugment = (u: number, visited: boolean[]): boolean => {
    for (const r of adj[u]!) {
      if (visited[r]) continue;
      visited[r] = true;
      if (matchR[r] === -1 || tryAugment(matchR[r]!, visited)) {
        matchR[r] = u;
        return true;
      }
    }
    return false;
  };

  let matched = 0;
  for (let u = 0; u < nU; u++) {
    if (tryAugment(u, new Array<boolean>(nR).fill(false))) {
      matched++;
    }
  }
  return matched;
}

/**
 * Suggest an automatic grading outcome for a single question response.
 * Strictly separates high-confidence objective grading from subjective / uncertain answers:
 * subjective questions (`short_answer`, `calculation`), long fill-blanks, fuzzy matches, and
 * unverified LaTeX expressions ALWAYS return `outcome: 'pending_review'` (`needsManualReview: true`)
 * so they NEVER receive automatic 50% or 100% credit or pollute SM-2 mastery without explicit user confirmation.
 */
export function suggestExamQuestionOutcome(
  question: Pick<ExamPaperQuestionSnapshot, 'type' | 'answer' | 'options'>,
  userAnswer?: string,
): ExamAutoGradeSuggestion {
  const trimmedUser = userAnswer?.trim() ?? '';
  if (!trimmedUser) {
    return {
      outcome: 'unanswered',
      confidence: 'high',
      needsManualReview: false,
      reason: '未作答',
    };
  }

  const trimmedRef = question.answer.trim();
  if (!trimmedRef) {
    return {
      outcome: 'pending_review',
      confidence: 'low',
      needsManualReview: true,
      reason: '该题暂无标准参考答案，请对照课堂笔记手动判定',
    };
  }

  if (question.type === 'choice') {
    const userLetters = extractChoiceLetters(trimmedUser, question.options);
    const refLetters = extractChoiceLetters(trimmedRef, question.options);
    if (userLetters && refLetters) {
      const sameExact =
        userLetters.length === refLetters.length &&
        userLetters.every((l, i) => l === refLetters[i]);
      if (sameExact) {
        return {
          outcome: 'correct',
          confidence: 'high',
          needsManualReview: false,
          reason: '选项匹配正确',
          matchedRatio: 1,
        };
      }
      if (refLetters.length > 1) {
        const refSet = new Set(refLetters);
        const allValid = userLetters.every((l) => refSet.has(l));
        if (allValid && userLetters.length > 0 && userLetters.length < refLetters.length) {
          return {
            outcome: 'partial',
            confidence: 'high',
            needsManualReview: false,
            matchedRatio: round4(userLetters.length / refLetters.length),
            reason: `多选题选对 ${userLetters.length}/${refLetters.length} 个正确选项（漏选）`,
          };
        }
      }
      return {
        outcome: 'wrong',
        confidence: 'high',
        needsManualReview: false,
        reason: `所选 ${userLetters.join('')} 与参考答案 ${refLetters.join('')} 不一致`,
        matchedRatio: 0,
      };
    }
    return {
      outcome: 'pending_review',
      confidence: 'low',
      needsManualReview: true,
      reason: '无法可靠解析选项字母，请对照参考答案手动判定',
    };
  }

  if (question.type === 'fill_blank') {
    if (isShortBlankPartMatch(trimmedUser, trimmedRef)) {
      return {
        outcome: 'correct',
        confidence: 'high',
        needsManualReview: false,
        reason: '填空答案匹配正确',
        matchedRatio: 1,
      };
    }

    const numCmp = compareNumericAnswers(trimmedUser, trimmedRef);
    if (numCmp === 'rounded') {
      return {
        outcome: 'pending_review',
        confidence: 'low',
        needsManualReview: true,
        reason: '作答为参考分数的近似小数，请核对有效数字要求后手动判定',
      };
    }

    // Multi-blank comparison (outside math delimiters, with proportional ratio & unordered matching)
    const userParts = splitBlanksOutsideMath(trimmedUser);
    const refParts = splitBlanksOutsideMath(trimmedRef);
    if (refParts.length > 1) {
      let posMatched = 0;
      if (userParts.length === refParts.length) {
        for (let i = 0; i < refParts.length; i++) {
          if (isShortBlankPartMatch(userParts[i]!, refParts[i]!)) posMatched++;
        }
      }
      if (posMatched === refParts.length) {
        return {
          outcome: 'correct',
          confidence: 'high',
          needsManualReview: false,
          reason: '全部空格答案匹配正确',
          matchedRatio: 1,
        };
      }
      const bipartiteMatched = maxBipartiteBlankMatches(userParts, refParts);
      if (userParts.length === refParts.length && bipartiteMatched === refParts.length) {
        return {
          outcome: 'correct',
          confidence: 'high',
          needsManualReview: false,
          reason: '全部空格答案匹配正确（无序集合等价）',
          matchedRatio: 1,
        };
      }
      const bestMatched = Math.max(posMatched, bipartiteMatched);
      if (bestMatched > 0 && bestMatched < refParts.length) {
        return {
          outcome: 'partial',
          confidence: 'high',
          needsManualReview: false,
          matchedRatio: round4(bestMatched / refParts.length),
          reason: `答对 ${bestMatched}/${refParts.length} 个空，已按答对比例折算分值`,
        };
      }
    }

    if (numCmp === 'different') {
      return {
        outcome: 'wrong',
        confidence: 'high',
        needsManualReview: false,
        reason: '数值结果与参考答案不一致',
        matchedRatio: 0,
      };
    }

    const normUser = normalizeShortTextAnswer(trimmedUser);
    const normRef = normalizeShortTextAnswer(trimmedRef);
    if (normRef.length > 40) {
      return {
        outcome: 'pending_review',
        confidence: 'low',
        needsManualReview: true,
        reason: '参考填空答案较长，请对照参考解析手动判定',
      };
    }
    if (
      normUser.length >= 2 &&
      normRef.length >= 2 &&
      ((normRef.includes(normUser) && normUser.length / normRef.length >= 0.65) ||
        (normUser.includes(normRef) && normRef.length / normUser.length >= 0.65) ||
        mathAwareContainmentRatio(trimmedUser, trimmedRef) >= 0.75)
    ) {
      return {
        outcome: 'pending_review',
        confidence: 'low',
        needsManualReview: true,
        reason: '作答与参考填空相近，请人工复核后手动判定',
      };
    }
    if (looksLikeComplexMathExpression(trimmedUser) || looksLikeComplexMathExpression(trimmedRef)) {
      return {
        outcome: 'pending_review',
        confidence: 'low',
        needsManualReview: true,
        reason: '含数学表达式或潜在等价变形，请对照参考答案手动判定',
      };
    }
    return {
      outcome: 'wrong',
      confidence: 'high',
      needsManualReview: false,
      reason: '与参考填空答案不一致，可按需手动改判',
      matchedRatio: 0,
    };
  }

  // Subjective questions (`short_answer` / `calculation`): ALWAYS require explicit manual confirmation!
  if (isShortBlankPartMatch(trimmedUser, trimmedRef)) {
    return {
      outcome: 'pending_review',
      confidence: 'medium',
      needsManualReview: true,
      reason: '结论与参考答案接近，请复核推导步骤后手动点击「对 / 半对 / 错」',
    };
  }
  return {
    outcome: 'pending_review',
    confidence: 'low',
    needsManualReview: true,
    reason: '主观/计算题请对照参考解析逐题手动判定（对 / 半对 / 错）',
  };
}

/** Map an exam question outcome to TraceNote 3-state mastery (`unanswered` & `pending_review` leave mastery unchanged). */
export function mapExamOutcomeToMastery(outcome: ExamOutcome): MasteryStatus | null {
  if (outcome === 'correct') return 'mastered';
  if (outcome === 'partial') return 'review';
  if (outcome === 'wrong') return 'wrong';
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function normalizeResponsesMap(
  responses:
    ExamQuestionResponseInput[] | Record<string, ExamQuestionResponseInput | string | undefined>,
): Map<string, ExamQuestionResponseInput> {
  const map = new Map<string, ExamQuestionResponseInput>();
  if (!responses || typeof responses !== 'object') return map;
  if (Array.isArray(responses)) {
    for (const item of responses) {
      if (!item?.questionId) continue;
      map.set(item.questionId, item);
    }
    return map;
  }
  for (const [questionId, val] of Object.entries(responses)) {
    if (typeof val === 'string') {
      map.set(questionId, { questionId, userAnswer: val });
    } else if (val && typeof val === 'object') {
      map.set(questionId, { ...val, questionId: val.questionId || questionId });
    }
  }
  return map;
}

/**
 * Grade a mock exam submission combining objective auto-suggestions with optional per-question
 * manual confirmations (`correct` | `partial` | `wrong` | `unanswered`), returning full score totals,
 * pending-review count, accuracy, per-chapter breakdown (including `answeredPoints`), weak chapter list,
 * and a persistable `ExamSessionRecord`.
 */
export function gradeExamSubmission(
  paper: ExamPaper,
  responses:
    ExamQuestionResponseInput[] | Record<string, ExamQuestionResponseInput | string | undefined>,
  options: GradeExamSubmissionOptions = {},
): GradedExamSubmission {
  const respMap = normalizeResponsesMap(responses);
  const nowIso = new Date().toISOString();
  const submittedAt = options.submittedAt ?? nowIso;
  const submittedMs = Date.parse(submittedAt);
  const startedAt = options.startedAt ?? paper.createdAt ?? submittedAt;
  const startedMs = Date.parse(startedAt);

  const computedElapsed =
    Number.isFinite(submittedMs) && Number.isFinite(startedMs) && submittedMs >= startedMs
      ? Math.round((submittedMs - startedMs) / 1000)
      : 0;
  const elapsedSec =
    options.elapsedSec !== undefined &&
    Number.isFinite(options.elapsedSec) &&
    options.elapsedSec >= 0
      ? Math.round(options.elapsedSec)
      : computedElapsed;

  const results: ExamQuestionResult[] = [];
  const chapterAcc = new Map<
    string,
    {
      chapterId: string;
      chapterTitle: string;
      totalQuestions: number;
      answeredQuestions: number;
      correctCount: number;
      partialCount: number;
      wrongCount: number;
      unansweredCount: number;
      totalPoints: number;
      answeredPoints: number;
      earnedPoints: number;
    }
  >();

  let correctCount = 0;
  let partialCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let pendingReviewCount = 0;
  let totalPoints = 0;
  let earnedPoints = 0;

  for (const q of paper.questions) {
    const resp = respMap.get(q.questionId);
    const userAnswer = resp?.userAnswer?.trim() ? resp.userAnswer.trim() : undefined;
    const suggestion = suggestExamQuestionOutcome(q, userAnswer);

    const hasManual =
      resp?.manualOutcome === 'correct' ||
      resp?.manualOutcome === 'partial' ||
      resp?.manualOutcome === 'wrong' ||
      resp?.manualOutcome === 'unanswered';
    const outcome: ExamOutcome = hasManual ? resp!.manualOutcome! : suggestion.outcome;
    const needsManualReview = !hasManual && suggestion.needsManualReview;
    const manuallyOverridden = hasManual && resp!.manualOutcome !== suggestion.outcome;

    let earned = 0;
    if (outcome === 'correct') {
      earned = q.points;
    } else if (outcome === 'partial') {
      const ratio =
        !hasManual && suggestion.matchedRatio !== undefined ? suggestion.matchedRatio : 0.5;
      earned = round2(q.points * ratio);
    } else {
      // 'wrong' | 'unanswered' | 'pending_review' -> 0 points until confirmed
      earned = 0;
    }

    totalPoints = round2(totalPoints + q.points);
    earnedPoints = round2(earnedPoints + earned);

    if (outcome === 'correct') correctCount++;
    else if (outcome === 'partial') partialCount++;
    else if (outcome === 'wrong') wrongCount++;
    else if (outcome === 'pending_review') pendingReviewCount++;
    else unansweredCount++;

    results.push({
      questionId: q.questionId,
      chapterId: q.chapterId,
      dedupeHash: q.dedupeHash,
      type: q.type,
      points: q.points,
      earnedPoints: earned,
      ...(userAnswer !== undefined ? { userAnswer } : {}),
      outcome,
      autoSuggestedOutcome: suggestion.outcome,
      autoConfidence: suggestion.confidence,
      autoReason: suggestion.reason,
      ...(needsManualReview ? { needsManualReview: true } : {}),
      ...(suggestion.matchedRatio !== undefined ? { matchedRatio: suggestion.matchedRatio } : {}),
      ...(manuallyOverridden ? { manuallyOverridden: true } : {}),
    });

    const chTitle = options.chapterTitleById?.[q.chapterId] ?? q.chapterTitle ?? q.chapterId;
    const bucket = chapterAcc.get(q.chapterId) ?? {
      chapterId: q.chapterId,
      chapterTitle: chTitle,
      totalQuestions: 0,
      answeredQuestions: 0,
      correctCount: 0,
      partialCount: 0,
      wrongCount: 0,
      unansweredCount: 0,
      totalPoints: 0,
      answeredPoints: 0,
      earnedPoints: 0,
    };
    bucket.totalQuestions++;
    if (outcome !== 'unanswered') {
      bucket.answeredQuestions++;
      bucket.answeredPoints = round2(bucket.answeredPoints + q.points);
    }
    if (outcome === 'correct') bucket.correctCount++;
    else if (outcome === 'partial') bucket.partialCount++;
    else if (outcome === 'wrong') bucket.wrongCount++;
    else if (outcome === 'unanswered') bucket.unansweredCount++;
    bucket.totalPoints = round2(bucket.totalPoints + q.points);
    bucket.earnedPoints = round2(bucket.earnedPoints + earned);
    chapterAcc.set(q.chapterId, bucket);
  }

  const totalQuestions = paper.questions.length;
  const answeredCount = totalQuestions - unansweredCount;
  const scorePercent = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 1000) / 10 : 0;
  const accuracy = totalQuestions > 0 ? round4(correctCount / totalQuestions) : 0;

  const chapterScores: ExamChapterScore[] = [...chapterAcc.values()]
    .map((b) => ({
      ...b,
      accuracy: b.totalQuestions > 0 ? round4(b.correctCount / b.totalQuestions) : 0,
      scoreRate: b.totalPoints > 0 ? round4(b.earnedPoints / b.totalPoints) : 0,
    }))
    .sort(
      (a, b) =>
        a.scoreRate - b.scoreRate ||
        b.wrongCount - a.wrongCount ||
        b.partialCount - a.partialCount ||
        a.chapterId.localeCompare(b.chapterId),
    );

  const weakChapterIds = chapterScores
    .filter((c) => c.wrongCount > 0 || c.partialCount > 0 || c.scoreRate < 0.7)
    .map((c) => c.chapterId);

  const sessionHash = hashStringToUint32(
    `${paper.courseId}:${paper.id}:${submittedAt}:${earnedPoints}`,
  )
    .toString(16)
    .padStart(8, '0');
  const sessionId = options.sessionId?.trim() || `exam_${sessionHash}`;

  const record: ExamSessionRecord = {
    id: sessionId,
    ...(options.submissionId?.trim() ? { submissionId: options.submissionId.trim() } : {}),
    courseId: paper.courseId,
    paperId: paper.id,
    title: paper.title,
    startedAt: Number.isFinite(startedMs) ? new Date(startedMs).toISOString() : submittedAt,
    submittedAt: Number.isFinite(submittedMs) ? new Date(submittedMs).toISOString() : nowIso,
    durationMinutes: paper.durationMinutes,
    elapsedSec,
    totalQuestions,
    answeredCount,
    correctCount,
    partialCount,
    wrongCount,
    unansweredCount,
    ...(pendingReviewCount > 0 ? { pendingReviewCount } : {}),
    totalPoints,
    earnedPoints,
    scorePercent,
    accuracy,
    chapterScores,
    weakChapterIds,
    results,
    masterySynced: options.masterySynced ?? false,
    ...(paper.seed ? { seed: paper.seed } : {}),
    config: paper.config,
  };

  return {
    record,
    results,
    chapterScores,
    weakChapterIds,
    pendingReviewCount,
    totalPoints,
    earnedPoints,
    scorePercent,
    accuracy,
    elapsedSec,
  };
}

// ---------------------------------------------------------------------------
// Printable Markdown Export (Blank Paper / Answer Key / Combined)
// ---------------------------------------------------------------------------

function formatPaperCitations(q: ExamPaperQuestionSnapshot): string {
  const labels = q.citations.map((c) => c.label.trim()).filter(Boolean);
  return labels.length ? labels.map((l) => `\`[${l}]\``).join(' ') : '';
}

function renderBlankPaperLines(paper: ExamPaper): string[] {
  const lines: string[] = [
    `# ${paper.title}`,
    '',
    `- **总题数**：${paper.questionCount} 题 · **总分**：${paper.totalPoints} 分 · **建议用时**：${paper.durationMinutes} 分钟`,
    ...(paper.seed ? [`- **试卷编号 / 随机种子**：\`${paper.id}\` / \`${paper.seed}\``] : []),
    `- **姓名**：________________  **日期**：________________  **得分**：______ / ${paper.totalPoints}`,
    '',
    '---',
    '',
  ];

  if (!paper.questions.length) {
    lines.push('*（当前试卷暂无题目）*', '');
    return lines;
  }

  for (const q of paper.questions) {
    const headerParts = [
      `### 第 ${q.order} 题`,
      q.sourceNumber ? `（原题 ${q.sourceNumber}）` : '',
      `[${QUESTION_TYPE_LABELS[q.type]} · ${DIFFICULTY_LABELS[q.difficulty]} · ${q.points} 分]`,
    ].filter(Boolean);
    lines.push(headerParts.join(' '), '');
    if (q.chapterTitle) {
      lines.push(`*所属章节：${q.chapterTitle}*`, '');
    }
    lines.push(q.stem.trim(), '');

    if (q.stemImageIds?.length) {
      lines.push(`*原书题图*：${q.stemImageIds.map((id) => `\`${id}\``).join('、')}`, '');
    }

    if (q.type === 'choice' && q.options?.length) {
      for (const opt of q.options) {
        lines.push(`- ${opt.trim()}`);
      }
      lines.push('', '**作答**：（ &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; ）', '');
    } else if (q.type === 'fill_blank') {
      lines.push('**作答**：________________________________________', '');
    } else {
      lines.push('**解 / 答**：', '', '&nbsp;', '', '&nbsp;', '', '&nbsp;', '');
    }
  }

  return lines;
}

function renderAnswerKeyLines(paper: ExamPaper, includeTopTitle: boolean): string[] {
  const lines: string[] = [];
  if (includeTopTitle) {
    lines.push(
      `# ${paper.title} · 参考答案与解析`,
      '',
      `- **对应试卷**：\`${paper.id}\` · **总题数**：${paper.questionCount} 题 · **总分**：${paper.totalPoints} 分`,
      '',
      '---',
      '',
    );
  } else {
    lines.push('---', '', '## 参考答案与解析', '');
  }

  if (!paper.questions.length) {
    lines.push('*（暂无答案条目）*', '');
    return lines;
  }

  for (const q of paper.questions) {
    const cites = formatPaperCitations(q);
    const titleParts = [
      `### 第 ${q.order} 题`,
      q.sourceNumber ? `（${q.sourceNumber}）` : '',
      `[${q.points} 分]`,
      cites,
    ].filter(Boolean);
    lines.push(titleParts.join(' '), '');
    if (q.chapterTitle) {
      lines.push(`- **章节**：${q.chapterTitle}`);
    }
    lines.push(
      `- **参考答案**：${q.answer.trim() ? q.answer.trim() : '*（原书未附标准答案，待解答）*'}`,
    );
    if (q.explanation.trim()) {
      lines.push(`- **详细解析**：${q.explanation.trim()}`);
    }
    lines.push('');
  }

  return lines;
}

/**
 * Export a mock exam paper to clean, printable Markdown:
 * - `'blank_paper'`: strictly omits answers and explanations, preserves numbering, points, options,
 *   stem image annotations, and student answer workspace.
 * - `'answer_key'`: standalone answer & explanation sheet with page citations.
 * - `'combined'`: blank paper followed by the complete answer key.
 */
export function exportExamPaperToMarkdown(paper: ExamPaper, mode: ExamMarkdownMode): string {
  let lines: string[];
  if (mode === 'blank_paper') {
    lines = renderBlankPaperLines(paper);
  } else if (mode === 'answer_key') {
    lines = renderAnswerKeyLines(paper, true);
  } else {
    lines = [...renderBlankPaperLines(paper), ...renderAnswerKeyLines(paper, false)];
  }
  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}
