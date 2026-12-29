import {
  CHAPTER_LIMITS,
  FORMULA_DENSE_WARNING_TEXT,
  SCAN_PAGE_WARNING_TEXT,
} from '../types/constants.js';
import type {
  AnkiCard,
  MasteryStatus,
  MistakeTag,
  PageRange,
  PdfPageMeta,
  Question,
  QuestionMasteryEntry,
} from '../types/schemas.js';

import {
  dueStatusUrgencyRank,
  isQuestionDueForReview,
  parseStrictIsoTimestampMs,
  resolveEntryNextReviewAtMs,
} from './spaced-repetition.js';

const CHOICE_PREFIX_RE = /^([A-Ha-h])\s*[.、．)）:：]\s*(.*)$/;
const MULTI_CHOICE_PREFIX_SCAN_RE = /(?:^|[\s,，、;；/|&+和与及])\s*([A-Ha-h])\s*[.、．)）:：]/g;

/** Shared delimiter normalizer used by both Anki export and web MathText rendering. */
export function stripMathDelimiters(raw: string): string {
  let s = raw.trim();
  while (s.length >= 2) {
    if (s.startsWith('$$') && s.endsWith('$$') && s.length >= 4) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith('\\[') && s.endsWith('\\]') && s.length >= 4) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith('\\(') && s.endsWith('\\)') && s.length >= 4) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith('$') && s.endsWith('$') && s.length >= 2) {
      s = s.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return s;
}

function normalizeChoiceTokenString(raw: string): string {
  let s = stripMathDelimiters(raw.normalize('NFKC').trim())
    .replace(/^(?:答案|参考答案|正确答案|选项|选择|选)\s*[:：]?\s*/i, '')
    .trim();
  // Strip outer matching brackets 【A】 / [A] / (A)
  while (
    (s.startsWith('【') && s.endsWith('】')) ||
    (s.startsWith('[') && s.endsWith(']')) ||
    (s.startsWith('(') && s.endsWith(')'))
  ) {
    s = stripMathDelimiters(s.slice(1, -1).trim());
  }
  return s.replace(/[。．.,，、;；]+$/, '').trim();
}

function hasMultiplePrefixedChoiceLetters(s: string): boolean {
  const letters = new Set<string>();
  MULTI_CHOICE_PREFIX_SCAN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MULTI_CHOICE_PREFIX_SCAN_RE.exec(s)) !== null) {
    letters.add(m[1]!.toUpperCase());
  }
  return letters.size >= 2;
}

/** Deterministic choice-question grading owned by core/shared (avoids prefixless first-char false positives). */
export function gradeChoiceAnswer(
  question: Pick<Question, 'answer' | 'options'>,
  selectedOption?: string,
): boolean {
  if (!selectedOption?.trim()) return false;
  const pickedRaw = selectedOption.trim();
  const ansRaw = question.answer.trim();
  if (pickedRaw === ansRaw) return true;

  const picked = normalizeChoiceTokenString(pickedRaw);
  const ans = normalizeChoiceTokenString(ansRaw);
  if (!picked || !ans) return false;
  if (picked === ans) return true;

  // Never treat multi-choice prefixed reference answers ("A. 甲，B. 乙") as single-choice "A"
  if (hasMultiplePrefixedChoiceLetters(ansRaw.normalize('NFKC'))) {
    return false;
  }

  const opts = question.options ?? [];
  const allPrefixed =
    opts.length >= 2 && opts.every((o) => CHOICE_PREFIX_RE.test(o.normalize('NFKC').trim()));
  const pickedMatch = CHOICE_PREFIX_RE.exec(pickedRaw.normalize('NFKC').trim());
  const ansMatch = CHOICE_PREFIX_RE.exec(ansRaw.normalize('NFKC').trim());

  if (allPrefixed && pickedMatch) {
    const pickedLetter = pickedMatch[1]!.toUpperCase();
    if (/^[A-Ha-h]$/.test(ans)) return pickedLetter === ans.toUpperCase();
    if (ansMatch) return pickedLetter === ansMatch[1]!.toUpperCase();
    return normalizeChoiceTokenString(pickedMatch[2]!) === ans;
  }

  if (/^[A-Ha-h]$/.test(picked) && /^[A-Ha-h]$/.test(ans)) {
    return picked.toUpperCase() === ans.toUpperCase();
  }

  // No letter prefixes on options: allow matching answer letter (A/B/C/D) only by option index
  if (/^[A-Ha-h]$/.test(ans) && opts.length >= 2) {
    const idx = ans.toUpperCase().charCodeAt(0) - 65;
    if (idx >= 0 && idx < opts.length) {
      return opts[idx]!.trim() === pickedRaw || normalizeChoiceTokenString(opts[idx]!) === picked;
    }
  }
  return picked.toLowerCase() === ans.toLowerCase();
}

/** Single source of truth for displaying current PDF page OCR/degradation warnings. */
export function resolvePdfPageWarning(
  pageMeta: PdfPageMeta | undefined,
  hasVlm: boolean,
): string | undefined {
  if (!pageMeta) return undefined;
  if (pageMeta.ocrStatus === 'manual_override' || pageMeta.manualOverride) return undefined;
  if (pageMeta.ocrStatus === 'vlm_failed') return pageMeta.warning || SCAN_PAGE_WARNING_TEXT;
  if (pageMeta.ocrStatus === 'vlm_done') return undefined;
  if (!hasVlm) {
    if (pageMeta.kind === 'scanned') return SCAN_PAGE_WARNING_TEXT;
    if (pageMeta.kind === 'formula_dense') return FORMULA_DENSE_WARNING_TEXT;
  }
  return undefined;
}

/** Parse page range expressions like "12-24, 30, 45-50" into sorted merged PageRange[]. */
export function parsePageRanges(expr: string, maxPage?: number): PageRange[] {
  const cleaned = expr.trim();
  if (!cleaned) return [];
  const tokens = cleaned
    .split(/[,，;；\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const raw: PageRange[] = [];
  for (const tok of tokens) {
    const m = /^p?(\d+)(?:\s*[-–—~]\s*p?(\d+))?$/i.exec(tok);
    if (!m) {
      throw new Error(`无效页码区间格式："${tok}"（示例：12-24, 30-35）`);
    }
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : start;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new Error(`无效页码范围："${tok}"（起始页需 >= 1 且 <= 结束页）`);
    }
    if (maxPage !== undefined && start > maxPage) {
      throw new Error(`页码区间 "${tok}" 超出总页数 ${maxPage}`);
    }
    raw.push({ start, end: maxPage !== undefined ? Math.min(end, maxPage) : end });
  }
  raw.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: PageRange[] = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end + 1) {
      last.end = Math.max(last.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

export function formatPageRanges(ranges?: PageRange[]): string {
  if (!ranges?.length) return '';
  return ranges.map((r) => (r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`)).join(', ');
}

export function isPageInRanges(page: number, ranges?: PageRange[]): boolean {
  if (!ranges?.length) return false;
  return ranges.some((r) => page >= r.start && page <= r.end);
}

/** Floating question count recommendation for lecture chapters based on effective readable characters. */
export function getRecommendedQuestionRange(charCount: number): { min: number; max: number } {
  return charCount >= CHAPTER_LIMITS.longChapterCharThreshold
    ? { ...CHAPTER_LIMITS.longChapterQuestionRange }
    : { ...CHAPTER_LIMITS.shortChapterQuestionRange };
}

export interface MasterySummary {
  total: number;
  mastered: number;
  review: number;
  wrong: number;
  /** Strictly `wrong + review` (never mixes in unmarked new questions). */
  needsReview: number;
  unmarked: number;
  unmastered: number;
}

export type MasteryFilterMode =
  | 'all'
  | 'due_today'
  | 'needs_review'
  | 'unmarked'
  | 'unmastered'
  | 'mastered'
  | 'wrong'
  | 'review';

export type FlashcardReviewMode = 'all' | 'needs_review' | 'unmarked' | 'unmastered';

export const MISTAKE_TAG_VALUES: readonly MistakeTag[] = [
  'concept',
  'formula',
  'calculation',
  'diagram',
  'approach',
] as const;

export const MISTAKE_TAG_LABELS: Record<MistakeTag, string> = {
  concept: '概念不清',
  formula: '公式不熟',
  calculation: '计算失误',
  diagram: '读图偏差',
  approach: '思路卡壳',
};

export type MistakeTagFilter = 'all' | 'untagged' | MistakeTag;

export interface MistakeTagSummary {
  totalTagged: number;
  untagged: number;
  byTag: Record<MistakeTag, number>;
}

const VALID_MISTAKE_TAG_SET = new Set<string>(MISTAKE_TAG_VALUES);

function resolveActiveMistakeTag(entry?: QuestionMasteryEntry): MistakeTag | null {
  if (!entry || entry.status === 'mastered') return null;
  if (typeof entry.mistakeTag === 'string' && VALID_MISTAKE_TAG_SET.has(entry.mistakeTag)) {
    return entry.mistakeTag as MistakeTag;
  }
  return null;
}

/**
 * Summarize mistake reason tag counts across questions (compatible with both backend mastery.jsonl
 * maps and browser readonly localStorage maps via dedupeHash-resilient lookup).
 */
export function summarizeMistakeTags(
  questions: Array<Pick<Question, 'id' | 'dedupeHash'>>,
  masteryMap: Record<string, QuestionMasteryEntry>,
): MistakeTagSummary {
  const hashIndex = buildMasteryHashIndex(masteryMap);
  const byTag: Record<MistakeTag, number> = {
    concept: 0,
    formula: 0,
    calculation: 0,
    diagram: 0,
    approach: 0,
  };
  let totalTagged = 0;
  let untagged = 0;

  for (const q of questions) {
    const entry = resolveQuestionMastery(q, masteryMap, hashIndex);
    if (!entry || (entry.status !== 'wrong' && entry.status !== 'review')) continue;
    const tag = resolveActiveMistakeTag(entry);
    if (tag) {
      byTag[tag]++;
      totalTagged++;
    } else {
      untagged++;
    }
  }

  return { totalTagged, untagged, byTag };
}

/**
 * Filter questions by mistake reason tag (`'all'`, `'untagged'`, or a specific `MistakeTag`).
 * Compatible with both backend mastery maps and browser readonly localStorage maps.
 */
export function filterQuestionsByMistakeTag<T extends Pick<Question, 'id' | 'dedupeHash'>>(
  questions: T[],
  masteryMap: Record<string, QuestionMasteryEntry>,
  tagFilter: MistakeTagFilter,
): T[] {
  if (tagFilter === 'all') return questions;
  const hashIndex = buildMasteryHashIndex(masteryMap);
  return questions.filter((q) => {
    const entry = resolveQuestionMastery(q, masteryMap, hashIndex);
    if (!entry || entry.status === 'mastered') return false;
    const tag = resolveActiveMistakeTag(entry);
    if (tagFilter === 'untagged') {
      return (entry.status === 'wrong' || entry.status === 'review') && tag === null;
    }
    return tag === tagFilter;
  });
}

function parseTimestampMsForSort(iso: string): number {
  const strict = parseStrictIsoTimestampMs(iso);
  if (strict !== null) return strict;
  const fallback = Date.parse(iso);
  return Number.isFinite(fallback) ? fallback : Number.NEGATIVE_INFINITY;
}

export function buildMasteryHashIndex(
  masteryMap: Record<string, QuestionMasteryEntry>,
): Map<string, QuestionMasteryEntry> {
  const byHash = new Map<string, QuestionMasteryEntry>();
  for (const entry of Object.values(masteryMap)) {
    if (!entry.dedupeHash) continue;
    const prev = byHash.get(entry.dedupeHash);
    if (
      !prev ||
      parseTimestampMsForSort(entry.updatedAt) > parseTimestampMsForSort(prev.updatedAt)
    ) {
      byHash.set(entry.dedupeHash, entry);
    }
  }
  return byHash;
}

/** Resolve mastery entry for a question: exact questionId (verified against dedupeHash) first, dedupeHash fallback for rebuild resilience. */
export function resolveQuestionMastery(
  question: Pick<Question, 'id' | 'dedupeHash'>,
  masteryMap: Record<string, QuestionMasteryEntry>,
  hashIndex?: Map<string, QuestionMasteryEntry>,
): QuestionMasteryEntry | undefined {
  const direct = masteryMap[question.id];
  if (
    direct &&
    (!direct.dedupeHash || !question.dedupeHash || direct.dedupeHash === question.dedupeHash)
  ) {
    return direct;
  }
  if (!question.dedupeHash) return undefined;
  const idx = hashIndex ?? buildMasteryHashIndex(masteryMap);
  return idx.get(question.dedupeHash);
}

export function summarizeMastery(
  questions: Array<Pick<Question, 'id' | 'dedupeHash'>>,
  masteryMap: Record<string, QuestionMasteryEntry>,
): MasterySummary {
  const hashIndex = buildMasteryHashIndex(masteryMap);
  let mastered = 0;
  let review = 0;
  let wrong = 0;
  let unmarked = 0;
  for (const q of questions) {
    const status: MasteryStatus | undefined = resolveQuestionMastery(
      q,
      masteryMap,
      hashIndex,
    )?.status;
    if (status === 'mastered') mastered++;
    else if (status === 'review') review++;
    else if (status === 'wrong') wrong++;
    else unmarked++;
  }
  const total = questions.length;
  return {
    total,
    mastered,
    review,
    wrong,
    needsReview: wrong + review,
    unmarked,
    unmastered: total - mastered,
  };
}

export function filterQuestionsByMastery<T extends Pick<Question, 'id' | 'dedupeHash'>>(
  questions: T[],
  masteryMap: Record<string, QuestionMasteryEntry>,
  filter: MasteryFilterMode,
  nowMs: number = Date.now(),
): T[] {
  if (filter === 'all') return questions;
  const hashIndex = buildMasteryHashIndex(masteryMap);
  if (filter === 'due_today') {
    return questions
      .map((q, idx) => {
        const entry = resolveQuestionMastery(q, masteryMap, hashIndex);
        if (!entry || !isQuestionDueForReview(entry, nowMs)) return null;
        const dueMs = resolveEntryNextReviewAtMs(entry) ?? nowMs;
        return {
          q,
          idx,
          rank: dueStatusUrgencyRank(entry.status),
          overdueMs: Math.max(0, nowMs - dueMs),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.rank - b.rank || b.overdueMs - a.overdueMs || a.idx - b.idx)
      .map((x) => x.q);
  }
  if (filter === 'needs_review') {
    return questions
      .map((q, idx) => ({
        q,
        idx,
        status: resolveQuestionMastery(q, masteryMap, hashIndex)?.status,
      }))
      .filter((x) => x.status === 'wrong' || x.status === 'review')
      .sort(
        (a, b) =>
          masteryReviewPriorityRank(a.status) - masteryReviewPriorityRank(b.status) ||
          a.idx - b.idx,
      )
      .map((x) => x.q);
  }
  return questions.filter((q) => {
    const status = resolveQuestionMastery(q, masteryMap, hashIndex)?.status;
    if (filter === 'unmarked') return status === undefined;
    if (filter === 'mastered') return status === 'mastered';
    if (filter === 'unmastered') return status !== 'mastered';
    if (filter === 'wrong') return status === 'wrong';
    if (filter === 'review') return status === 'review';
    return true;
  });
}

/** Shared review priority rank: wrong (0) -> review (1) -> unmarked (2). */
export function masteryReviewPriorityRank(status?: MasteryStatus): number {
  return status === 'wrong' ? 0 : status === 'review' ? 1 : 2;
}

/**
 * Single source of truth for filtering & ordering questions for flashcard review.
 * - `mode='needs_review'`: strictly `wrong` + `review` only (never mixes in unmarked new questions), ordered wrong -> review.
 * - `mode='unmarked'`: strictly unmarked new questions only (`status === undefined`).
 * - `mode='unmastered'` (default): all non-mastered questions, ordered wrong -> review -> unmarked stably.
 */
export function filterAndSortQuestionsForReview<T extends Pick<Question, 'id' | 'dedupeHash'>>(
  questions: T[],
  masteryMap: Record<string, QuestionMasteryEntry>,
  excludeIds?: Set<string>,
  mode: 'needs_review' | 'unmarked' | 'unmastered' = 'unmastered',
): T[] {
  const hashIndex = buildMasteryHashIndex(masteryMap);
  return questions
    .filter((q) => {
      if (excludeIds?.has(q.id)) return false;
      const st = resolveQuestionMastery(q, masteryMap, hashIndex)?.status;
      if (mode === 'needs_review') return st === 'wrong' || st === 'review';
      if (mode === 'unmarked') return st === undefined;
      return st !== 'mastered';
    })
    .map((q, idx) => ({
      q,
      idx,
      rank: masteryReviewPriorityRank(resolveQuestionMastery(q, masteryMap, hashIndex)?.status),
    }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((x) => x.q);
}

/**
 * Single source of truth for filtering & ordering already-built flashcards for review
 * (used by browser readonly demo localStorage fallback so web never duplicates core sorting rules).
 */
export function filterAndSortFlashcardsForReview(
  cards: AnkiCard[],
  masteryMap: Record<string, QuestionMasteryEntry>,
  excludeIds?: Set<string>,
  mode: 'needs_review' | 'unmarked' | 'unmastered' = 'unmastered',
): AnkiCard[] {
  const hashIndex = buildMasteryHashIndex(masteryMap);
  const resolveCardStatus = (c: AnkiCard): MasteryStatus | undefined => {
    const direct = c.questionId ? masteryMap[c.questionId] : undefined;
    if (direct) return direct.status;
    const byHash = c.questionDedupeHash ? hashIndex.get(c.questionDedupeHash) : undefined;
    return byHash?.status;
  };
  return cards
    .filter((c) => {
      if (c.kind !== 'question') return false;
      if (c.questionId && excludeIds?.has(c.questionId)) return false;
      const st = resolveCardStatus(c);
      if (mode === 'needs_review') return st === 'wrong' || st === 'review';
      if (mode === 'unmarked') return st === undefined;
      return st !== 'mastered';
    })
    .map((c, idx) => ({ c, idx, rank: masteryReviewPriorityRank(resolveCardStatus(c)) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((x) => x.c);
}

function sanitizeDeckSegment(raw: string): string {
  return raw
    .replace(/[\r\n#]+/g, ' ')
    .replace(/::+/g, ' - ')
    .trim();
}

/** Single source of truth for human-readable Anki hierarchical deck names (`课程名::章节标题`). */
export function formatAnkiDeckName(
  courseTitle: string,
  scope?: { chapterId?: string; chapterTitle?: string; parentTitle?: string },
): string {
  const base = sanitizeDeckSegment(courseTitle) || 'course-notes';
  const rawSub =
    scope?.chapterTitle?.trim() || scope?.parentTitle?.trim() || scope?.chapterId?.trim();
  const sub = rawSub ? sanitizeDeckSegment(rawSub) : '';
  return sub ? `${base}::${sub}` : base;
}
