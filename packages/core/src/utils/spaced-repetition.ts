/**
 * Pure SM-2 spaced repetition / Ebbinghaus forgetting-curve scheduler (browser & Node safe).
 * MUST NEVER import Node built-ins so both backend persistence and readonly browser localStorage share one source of truth.
 */
import type { MasteryStatus, Question, QuestionMasteryEntry } from '../types/schemas.js';

export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const SM2_DEFAULT_EASE_FACTOR = 2.5;
export const SM2_MIN_EASE_FACTOR = 1.3;
export const SM2_MAX_EASE_FACTOR = 3.0;
export const SM2_MAX_INTERVAL_DAYS = 180;
/** Cooldown window preventing rapid duplicate clicks on `wrong` from draining easeFactor to 1.3. */
export const SM2_WRONG_DEDUP_COOLDOWN_MS = 60 * 1000;

/**
 * Legacy compatibility thresholds for pre-v0.4.0 `mastery.jsonl` entries lacking `nextReviewAt`:
 * - `wrong`: always immediately due (`+0` days)
 * - `review`: due at `updatedAt + 1 day`
 * - `mastered`: NOT marked immediately due (avoids flooding upgrading users with hundreds of old mastered cards);
 *   tracked separately in `DueReviewSummary.legacyMasteredCount` and seamlessly upgraded with an explicit
 *   `nextReviewAt` as soon as the user reviews or re-marks the card in v0.4.0+.
 */
export const LEGACY_REVIEW_INTERVAL_DAYS = 1;
export const LEGACY_MASTERED_INTERVAL_DAYS = 3;

const ISO_DATETIME_WITH_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/i;

export function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export interface SpacedRepetitionState {
  intervalDays: number;
  easeFactor: number;
  repetitions: number;
  nextReviewAt: string;
  lastReviewedAt: string;
}

export interface ComputeNextReviewOptions {
  /** When false, preserves existing schedule on non-due same-status metadata updates. */
  incrementAttempt?: boolean;
}

export interface DueReviewItem {
  questionId: string;
  chapterId: string;
  status: MasteryStatus;
  /** `'urgent'` for due `wrong`/`review` items; `'consolidation'` for due `mastered` items. */
  bucket: 'urgent' | 'consolidation';
  nextReviewAt: string;
  /** Milliseconds elapsed past `nextReviewAt` (>= 0 when due). */
  overdueMs: number;
  /** Non-negative rounded overdue days. */
  overdueDays: number;
  intervalDays: number;
  easeFactor: number;
  repetitions: number;
}

export interface DueReviewSummary {
  /** Total questions currently due as of `nowMs` (excludes unscheduled legacy `mastered` cards). */
  totalDue: number;
  /** Due `wrong` + due `review` questions requiring urgent remediation. */
  dueNeedsReview: number;
  /** Due `wrong` question count. */
  dueWrong: number;
  /** Due `review` question count. */
  dueReview: number;
  /** Due `mastered` question count (SM-2 scheduled consolidation). */
  dueConsolidation: number;
  /** Count of pre-v0.4.0 legacy `mastered` cards lacking `nextReviewAt` (excluded from `totalDue` to prevent upgrade flood). */
  legacyMasteredCount: number;
  /** Earliest upcoming `nextReviewAt` among tracked non-due questions, if any. */
  nextUpcomingAt?: string;
  /** Due question IDs sorted by urgency: wrong -> review -> mastered, then most overdue first. */
  orderedQuestionIds: string[];
  /** Detailed due records in the same urgency order. */
  items: DueReviewItem[];
}

/** Clamp and round easeFactor into `[1.3, 3.0]` — shared across scheduler, schema readers, and localStorage. */
export function clampEaseFactor(ef: number): number {
  if (!Number.isFinite(ef)) return SM2_DEFAULT_EASE_FACTOR;
  const clamped = Math.min(SM2_MAX_EASE_FACTOR, Math.max(SM2_MIN_EASE_FACTOR, ef));
  return Math.round(clamped * 100) / 100;
}

/**
 * Parse an ISO-8601 timestamp string that MUST carry an explicit timezone offset (`Z` or `±HH:MM`).
 * Rejects offset-less local timestamps, bare dates, and empty/corrupted strings so scheduling never
 * silently depends on host timezone.
 */
export function parseStrictIsoTimestampMs(iso?: string): number | null {
  if (typeof iso !== 'string') return null;
  const trimmed = iso.trim();
  const match = ISO_DATETIME_WITH_OFFSET_RE.exec(trimmed);
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const hour = Number.parseInt(match[4]!, 10);
  const minute = Number.parseInt(match[5]!, 10);
  const second = Number.parseInt(match[6]!, 10);
  if (!isValidCalendarYmd(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (match[7] !== undefined && match[8] !== undefined) {
    const offH = Number.parseInt(match[7], 10);
    const offM = Number.parseInt(match[8], 10);
    if (offH > 14 || offM > 59) return null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Compute next SM-2 scheduling state when a question's mastery status is recorded.
 *
 * Anti-inflation & due-gating rules:
 * - `mastered`: ONLY advances `repetitions` & `intervalDays` (`1 -> 3 -> round(prev * ef)`, cap 180d)
 *   when transitioning from a non-mastered/new/legacy entry OR when the previous `mastered` entry is actually due
 *   (`isQuestionDueForReview(prev, nowMs)`). Early/duplicate clicks while not due preserve the existing schedule!
 * - `review`: if already `review` and not due yet, preserves the existing schedule without further docking `easeFactor`;
 *   otherwise resets `repetitions = 0`, `intervalDays = 1`, `easeFactor -= 0.14` (min 1.3), `nextReviewAt = now + 1d`.
 * - `wrong`: if already `wrong` (with SM-2 state) and re-clicked within `SM2_WRONG_DEDUP_COOLDOWN_MS` (60s)
 *   or `incrementAttempt === false`, preserves existing `easeFactor` without draining to 1.3;
 *   otherwise sets `repetitions = 0`, `intervalDays = 0`, `easeFactor -= 0.2` (min 1.3), `nextReviewAt = now`.
 */
export function computeNextReviewState(
  prevEntry:
    | Pick<
        QuestionMasteryEntry,
        | 'status'
        | 'intervalDays'
        | 'easeFactor'
        | 'repetitions'
        | 'nextReviewAt'
        | 'lastReviewedAt'
        | 'updatedAt'
      >
    | undefined
    | null,
  newStatus: MasteryStatus,
  nowIso: string = new Date().toISOString(),
  options?: ComputeNextReviewOptions,
): SpacedRepetitionState {
  const parsedNow = parseStrictIsoTimestampMs(nowIso);
  const nowMs = parsedNow ?? Date.now();
  const lastReviewedAt =
    parsedNow !== null ? new Date(parsedNow).toISOString() : new Date(nowMs).toISOString();

  const prevEase =
    typeof prevEntry?.easeFactor === 'number' && Number.isFinite(prevEntry.easeFactor)
      ? clampEaseFactor(prevEntry.easeFactor)
      : SM2_DEFAULT_EASE_FACTOR;

  const prevReps =
    typeof prevEntry?.repetitions === 'number' && Number.isFinite(prevEntry.repetitions)
      ? Math.max(0, Math.floor(prevEntry.repetitions))
      : prevEntry?.status === 'mastered'
        ? 1
        : 0;

  const prevInterval =
    typeof prevEntry?.intervalDays === 'number' && Number.isFinite(prevEntry.intervalDays)
      ? Math.max(0, prevEntry.intervalDays)
      : prevEntry?.status === 'mastered'
        ? 1
        : prevEntry?.status === 'review'
          ? 1
          : 0;

  const prevNextReviewMs = parseStrictIsoTimestampMs(prevEntry?.nextReviewAt);
  const prevAnchorMs =
    parseStrictIsoTimestampMs(prevEntry?.lastReviewedAt) ??
    parseStrictIsoTimestampMs(prevEntry?.updatedAt);
  const prevIsDue = prevEntry ? isQuestionDueForReview(prevEntry, nowMs) : false;

  // Idempotent preservation helper when a card is re-submitted with the same status before being due
  const preservePrevState = (fallbackInterval: number): SpacedRepetitionState => {
    const keptInterval =
      typeof prevEntry?.intervalDays === 'number' && Number.isFinite(prevEntry.intervalDays)
        ? Math.max(0, prevEntry.intervalDays)
        : fallbackInterval;
    const keptNextIso =
      prevNextReviewMs !== null
        ? new Date(prevNextReviewMs).toISOString()
        : new Date(nowMs + keptInterval * MS_PER_DAY).toISOString();
    const keptLastIso =
      prevAnchorMs !== null ? new Date(prevAnchorMs).toISOString() : lastReviewedAt;
    return {
      intervalDays: keptInterval,
      easeFactor: prevEase,
      repetitions: prevReps,
      nextReviewAt: keptNextIso,
      lastReviewedAt: keptLastIso,
    };
  };

  if (newStatus === 'wrong') {
    const isRapidDuplicateWrong =
      prevEntry?.status === 'wrong' &&
      prevNextReviewMs !== null &&
      (options?.incrementAttempt === false ||
        (prevAnchorMs !== null &&
          nowMs >= prevAnchorMs &&
          nowMs - prevAnchorMs < SM2_WRONG_DEDUP_COOLDOWN_MS));
    if (isRapidDuplicateWrong) {
      return preservePrevState(0);
    }
    return {
      intervalDays: 0,
      easeFactor: clampEaseFactor(prevEase - 0.2),
      repetitions: 0,
      nextReviewAt: lastReviewedAt,
      lastReviewedAt,
    };
  }

  if (newStatus === 'review') {
    const isEarlyDuplicateReview =
      prevEntry?.status === 'review' &&
      prevNextReviewMs !== null &&
      (!prevIsDue || options?.incrementAttempt === false);
    if (isEarlyDuplicateReview) {
      return preservePrevState(1);
    }
    return {
      intervalDays: 1,
      easeFactor: clampEaseFactor(prevEase - 0.14),
      repetitions: 0,
      nextReviewAt: new Date(nowMs + MS_PER_DAY).toISOString(),
      lastReviewedAt,
    };
  }

  // newStatus === 'mastered'
  // Gate SM-2 progression: if already mastered with an active schedule and NOT yet due (or non-attempt update),
  // keep existing schedule untouched so repeated clicks NEVER inflate intervalDays up to 180d.
  if (
    prevEntry?.status === 'mastered' &&
    prevNextReviewMs !== null &&
    (!prevIsDue || options?.incrementAttempt === false)
  ) {
    return preservePrevState(prevInterval > 0 ? prevInterval : 1);
  }

  const repetitions = prevEntry?.status === 'mastered' ? prevReps + 1 : 1;
  const easeFactor = clampEaseFactor(prevEase + 0.1);
  let intervalDays: number;
  if (repetitions === 1) {
    intervalDays = 1;
  } else if (repetitions === 2) {
    intervalDays = 3;
  } else {
    const base = prevInterval > 0 ? prevInterval : 3;
    intervalDays = Math.min(
      SM2_MAX_INTERVAL_DAYS,
      Math.max(base + 1, Math.round(base * easeFactor)),
    );
  }

  return {
    intervalDays,
    easeFactor,
    repetitions,
    nextReviewAt: new Date(nowMs + intervalDays * MS_PER_DAY).toISOString(),
    lastReviewedAt,
  };
}

/**
 * Resolve the effective due timestamp (ms since epoch) for a mastery entry.
 * Rules:
 * 1. When `nextReviewAt` property is explicitly present: MUST parse as a strict ISO datetime with offset;
 *    an explicitly present but invalid/empty `nextReviewAt` returns `null` (never silently falls back to legacy).
 * 2. Legacy compatibility (ONLY when `nextReviewAt === undefined`, pre-v0.4.0 entries):
 *    - `wrong`: immediately due at `anchor` (or `0` if anchor timestamp invalid).
 *    - `review`: `anchor + 1 day` (`updatedAt + 1d`).
 *    - `mastered`: `null` (does NOT flood `dueReviewCount` upon upgrade; tracked in `legacyMasteredCount`).
 */
export function resolveEntryNextReviewAtMs(
  entry:
    | Pick<QuestionMasteryEntry, 'status' | 'nextReviewAt' | 'lastReviewedAt' | 'updatedAt'>
    | undefined
    | null,
): number | null {
  if (!entry) return null;
  if (entry.nextReviewAt !== undefined) {
    return parseStrictIsoTimestampMs(entry.nextReviewAt);
  }

  const anchorMs =
    parseStrictIsoTimestampMs(entry.lastReviewedAt) ?? parseStrictIsoTimestampMs(entry.updatedAt);
  if (entry.status === 'wrong') {
    return anchorMs ?? 0;
  }
  if (entry.status === 'review') {
    return anchorMs !== null ? anchorMs + LEGACY_REVIEW_INTERVAL_DAYS * MS_PER_DAY : 0;
  }
  // Legacy `mastered` without `nextReviewAt`: intentionally returns null to prevent upgrade flood
  return null;
}

/**
 * Determine whether a question's mastery entry is currently due for review at `nowMs`.
 * - Unmarked (`undefined`/`null`): `false`.
 * - Entries with explicit `nextReviewAt`: strictly `parseStrictIsoTimestampMs(nextReviewAt) <= nowMs`
 *   (explicitly corrupted `nextReviewAt` returns `false`, never legacy fallback).
 * - Legacy `wrong` (no `nextReviewAt`): always `true`.
 * - Legacy `review` (no `nextReviewAt`): `updatedAt + 1 day <= nowMs`.
 * - Legacy `mastered` (no `nextReviewAt`): `false` (upgrade-safe; enters consolidation once scheduled in v0.4.0+).
 */
export function isQuestionDueForReview(
  entry:
    | Pick<QuestionMasteryEntry, 'status' | 'nextReviewAt' | 'lastReviewedAt' | 'updatedAt'>
    | undefined
    | null,
  nowMs: number = Date.now(),
): boolean {
  if (!entry) return false;
  if (entry.nextReviewAt !== undefined) {
    const explicitMs = parseStrictIsoTimestampMs(entry.nextReviewAt);
    return explicitMs !== null && explicitMs <= nowMs;
  }
  if (entry.status === 'wrong') {
    return true;
  }
  const dueMs = resolveEntryNextReviewAtMs(entry);
  if (dueMs === null) return false;
  return dueMs <= nowMs;
}

/** Shared due-review urgency rank: `wrong` (0) -> `review` (1) -> `mastered` (2). */
export function dueStatusUrgencyRank(status: MasteryStatus): number {
  return status === 'wrong' ? 0 : status === 'review' ? 1 : 2;
}

function resolveUpdatedAtEpochMs(updatedAt: string): number {
  const strict = parseStrictIsoTimestampMs(updatedAt);
  if (strict !== null) return strict;
  const fallback = Date.parse(updatedAt);
  return Number.isFinite(fallback) ? fallback : Number.NEGATIVE_INFINITY;
}

function resolveEntryWithHashFallback(
  question: Pick<Question, 'id' | 'dedupeHash'>,
  masteryMap: Record<string, QuestionMasteryEntry>,
  hashIndex: Map<string, QuestionMasteryEntry>,
): QuestionMasteryEntry | undefined {
  const direct = masteryMap[question.id];
  if (
    direct &&
    (!direct.dedupeHash || !question.dedupeHash || direct.dedupeHash === question.dedupeHash)
  ) {
    return direct;
  }
  if (!question.dedupeHash) return undefined;
  return hashIndex.get(question.dedupeHash);
}

/**
 * Compute course-wide (or scoped) currently due review counts and urgency-sorted queue.
 * Distinguishes urgent remediation (`wrong` / `review`) from SM-2 consolidation (`mastered`)
 * and tracks unscheduled pre-v0.4.0 legacy mastered entries separately to avoid upgrade flooding.
 */
export function computeDueReviewSummary(
  questions: Array<Pick<Question, 'id' | 'chapterId' | 'dedupeHash'>>,
  masteryMap: Record<string, QuestionMasteryEntry>,
  nowMs: number = Date.now(),
): DueReviewSummary {
  const hashIndex = new Map<string, QuestionMasteryEntry>();
  for (const entry of Object.values(masteryMap)) {
    if (!entry.dedupeHash) continue;
    const prev = hashIndex.get(entry.dedupeHash);
    if (
      !prev ||
      resolveUpdatedAtEpochMs(entry.updatedAt) > resolveUpdatedAtEpochMs(prev.updatedAt)
    ) {
      hashIndex.set(entry.dedupeHash, entry);
    }
  }

  let dueWrong = 0;
  let dueReview = 0;
  let dueConsolidation = 0;
  let legacyMasteredCount = 0;
  let nextUpcomingMs: number | null = null;

  const ranked: Array<{ item: DueReviewItem; rank: number; idx: number }> = [];

  for (let idx = 0; idx < questions.length; idx++) {
    const q = questions[idx]!;
    const entry = resolveEntryWithHashFallback(q, masteryMap, hashIndex);
    if (!entry) continue;

    if (entry.status === 'mastered' && entry.nextReviewAt === undefined) {
      legacyMasteredCount++;
      continue;
    }

    const dueMs = resolveEntryNextReviewAtMs(entry);
    if (!isQuestionDueForReview(entry, nowMs)) {
      if (dueMs !== null && dueMs > nowMs && (nextUpcomingMs === null || dueMs < nextUpcomingMs)) {
        nextUpcomingMs = dueMs;
      }
      continue;
    }

    const effectiveDueMs = dueMs ?? nowMs;
    const overdueMs = Math.max(0, nowMs - effectiveDueMs);
    const overdueDays = Math.round((overdueMs / MS_PER_DAY) * 10) / 10;

    if (entry.status === 'wrong') dueWrong++;
    else if (entry.status === 'review') dueReview++;
    else dueConsolidation++;

    const item: DueReviewItem = {
      questionId: q.id,
      chapterId: q.chapterId,
      status: entry.status,
      bucket: entry.status === 'mastered' ? 'consolidation' : 'urgent',
      nextReviewAt: new Date(effectiveDueMs).toISOString(),
      overdueMs,
      overdueDays,
      intervalDays:
        typeof entry.intervalDays === 'number'
          ? entry.intervalDays
          : entry.status === 'wrong'
            ? 0
            : entry.status === 'review'
              ? LEGACY_REVIEW_INTERVAL_DAYS
              : LEGACY_MASTERED_INTERVAL_DAYS,
      easeFactor:
        typeof entry.easeFactor === 'number'
          ? clampEaseFactor(entry.easeFactor)
          : SM2_DEFAULT_EASE_FACTOR,
      repetitions:
        typeof entry.repetitions === 'number'
          ? entry.repetitions
          : entry.status === 'mastered'
            ? 1
            : 0,
    };

    ranked.push({ item, rank: dueStatusUrgencyRank(entry.status), idx });
  }

  ranked.sort((a, b) => a.rank - b.rank || b.item.overdueMs - a.item.overdueMs || a.idx - b.idx);

  const items = ranked.map((r) => r.item);
  return {
    totalDue: items.length,
    dueNeedsReview: dueWrong + dueReview,
    dueWrong,
    dueReview,
    dueConsolidation,
    legacyMasteredCount,
    ...(nextUpcomingMs !== null ? { nextUpcomingAt: new Date(nextUpcomingMs).toISOString() } : {}),
    orderedQuestionIds: items.map((i) => i.questionId),
    items,
  };
}
