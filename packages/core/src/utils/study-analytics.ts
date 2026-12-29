/**
 * Pure study check-in heatmap, streak calculator, and weak-chapter diagnostic engine.
 * Browser & Node safe — MUST NEVER import Node built-ins so both backend `study-activity.jsonl` +
 * `mastery.jsonl` + `exams.jsonl` analytics and readonly browser `localStorage` analytics share one source of truth.
 */
import type {
  Chapter,
  ChapterKind,
  ExamSessionRecord,
  MasteryLogRecord,
  Question,
  QuestionMasteryEntry,
  StudyActivityEvent,
} from '../types/schemas.js';
import { formatChapterBreadcrumb, getChapterParentLabels } from './chapter-groups.js';
import { buildMasteryHashIndex, resolveQuestionMastery } from './quiz-utils.js';
import {
  isQuestionDueForReview,
  isValidCalendarYmd,
  parseStrictIsoTimestampMs,
} from './spaced-repetition.js';

export const DEFAULT_HEATMAP_DAYS = 84 as const; // 12 weeks
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 min clock skew allowance

export interface StudyHeatmapDay {
  /** Local date string `YYYY-MM-DD`. */
  date: string;
  /** Effective daily study volume (practice attempts + non-duplicated exam question attempts). */
  count: number;
  /** Practice events from activity/mastery logs. */
  practiceCount: number;
  /** Number of mock exam sessions submitted on this date. */
  examCount: number;
  /** Total answered questions across mock exams submitted on this date. */
  examQuestionCount: number;
  /** Heatmap intensity bucket 0..4. */
  level: 0 | 1 | 2 | 3 | 4;
}

export type WeakChapterAction = 'drill_wrong' | 'mock_exam' | 'review_notes';

export interface ChapterMasteryDiagnostic {
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  rawTitle: string;
  chapterKind: ChapterKind;
  totalQuestions: number;
  masteredCount: number;
  reviewCount: number;
  wrongCount: number;
  needsReviewCount: number;
  unmarkedCount: number;
  practicedCount: number;
  dueCount: number;
  /** Ratio of mastered / totalQuestions (0..1). */
  masteryRate: number;
  /** Ratio of practiced / totalQuestions (0..1), separated from error weakness. */
  coverageRate: number;
  /** Ratio of wrong / totalQuestions (0..1). */
  wrongDensity: number;
  /** Ratio of (wrong + review) / totalQuestions (0..1). */
  needsReviewDensity: number;
  /** Exam questions attempted in this chapter across persisted exam sessions. */
  examAttemptedCount: number;
  /** Average score rate in mock exams for answered questions in this chapter (0..1). */
  examAvgScoreRate?: number;
  /** Composite weakness severity score (0..100, higher = more urgent; Beta-shrunk on practiced sample). */
  weaknessScore: number;
  recommendedAction: WeakChapterAction;
  recommendationText: string;
  suggestedExamCount: number;
}

export interface StudyStreakSummary {
  currentStreak: number;
  longestStreak: number;
  studiedToday: boolean;
  activeDays: number;
  totalAttempts: number;
  windowAttempts: number;
  totalExamSessions: number;
  averageExamScorePercent: number | null;
  lastStudiedAt?: string;
}

export interface CourseStudyAnalytics {
  days: number;
  todayDate: string;
  tzOffsetMinutes: number;
  timeZone?: string;
  heatmap: StudyHeatmapDay[];
  streak: StudyStreakSummary;
  overall: {
    totalQuestions: number;
    masteredCount: number;
    reviewCount: number;
    wrongCount: number;
    needsReviewCount: number;
    unmarkedCount: number;
    dueCount: number;
    masteryRate: number;
  };
  chapters: ChapterMasteryDiagnostic[];
  /** Weakest chapters ranked first based on real error/review/exam evidence (excludes purely unpracticed chapters). */
  weakChapters: ChapterMasteryDiagnostic[];
  /** Unpracticed / low-coverage chapters with zero errors, surfaced separately from weakness. */
  unpracticedChapters: ChapterMasteryDiagnostic[];
}

export interface DailyActivityEvent {
  timestampMs: number;
  /** Optional explicit local date key (`YYYY-MM-DD`) for bare-date legacy records. */
  localDateKey?: string;
  practiceDelta: number;
  examCountDelta: number;
  examQuestionDelta: number;
  effectiveDelta: number;
}

export interface CourseActivitySummaryInput {
  courseId: string;
  courseTitle: string;
  events: DailyActivityEvent[];
  examScores: number[];
  dueReviewCount?: number;
}

export interface GlobalCourseActivitySummary {
  courseId: string;
  courseTitle: string;
  totalAttempts: number;
  examCount: number;
  dueReviewCount: number;
  lastStudiedAt?: string;
}

export interface GlobalStudyAnalytics {
  days: number;
  todayDate: string;
  tzOffsetMinutes: number;
  timeZone?: string;
  heatmap: StudyHeatmapDay[];
  streak: StudyStreakSummary;
  courseCount: number;
  courses: GlobalCourseActivitySummary[];
}

/** Lenient shape allowing legacy `mastery.jsonl` rows where `at` or `updatedAt` may be missing/non-standard. */
export interface LenientMasteryLogRecord {
  op?: string;
  questionId?: string;
  chapterId?: string;
  parentTitle?: string;
  chapterIds?: string[];
  sourceExamId?: string;
  metaOnly?: boolean;
  entry?: {
    questionId?: string;
    chapterId?: string;
    status?: string;
    attempts?: number;
    updatedAt?: string;
    lastReviewedAt?: string;
  };
  at?: string;
}

export type StudyMasteryInput =
  | MasteryLogRecord[]
  | LenientMasteryLogRecord[]
  | Record<string, QuestionMasteryEntry>
  | QuestionMasteryEntry[];

export interface ComputeStudyAnalyticsParams {
  chapters: Array<
    Pick<Chapter, 'id' | 'index' | 'title' | 'parentTitle' | 'sourceGroupTitle' | 'kind'>
  >;
  questions: Array<Pick<Question, 'id' | 'chapterId' | 'dedupeHash'>>;
  masteryRecords: StudyMasteryInput;
  /** Preferred immutable append-only study activity events (immune to `mastery.jsonl` compaction). */
  activityEvents?: StudyActivityEvent[];
  /** Optional explicit latest mastery map (avoids replaying if caller already computed it). */
  currentMasteryMap?: Record<string, QuestionMasteryEntry>;
  examRecords?: ExamSessionRecord[];
  days?: number;
  nowMs?: number;
  /**
   * Optional IANA timezone identifier (e.g. `'America/New_York'`, `'Asia/Shanghai'`, `'UTC'`).
   * Preferred over fixed `tzOffsetMinutes` because it handles historical DST transitions accurately.
   */
  timeZone?: string;
  /**
   * Positive-east timezone offset in minutes (e.g. `+480` for UTC+8, `0` for UTC, `-300` for UTC-5).
   * Used when `timeZone` is omitted.
   */
  tzOffsetMinutes?: number;
}

const BARE_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const dtfCache = new Map<string, Intl.DateTimeFormat>();

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function isValidIanaTimeZone(tz?: string): tz is string {
  if (typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (dtfCache.has(trimmed)) return true;
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: trimmed,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dtfCache.set(trimmed, fmt);
    if (dtfCache.size > 64) {
      const oldest = dtfCache.keys().next().value;
      if (oldest) dtfCache.delete(oldest);
    }
    return true;
  } catch {
    return false;
  }
}

function getTimeZoneFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const trimmed = timeZone.trim();
  const cached = dtfCache.get(trimmed);
  if (cached) return cached;
  if (!isValidIanaTimeZone(trimmed)) return null;
  return dtfCache.get(trimmed) ?? null;
}

function resolveDefaultHostTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidIanaTimeZone(tz) ? tz : undefined;
  } catch {
    return undefined;
  }
}

function parseTimestampOrBareDate(
  raw?: string,
): { timestampMs: number; localDateKey?: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Strict ISO datetime with explicit timezone offset (`Z` or `±HH:MM`) & valid calendar date
  const strictMs = parseStrictIsoTimestampMs(trimmed);
  if (strictMs !== null) return { timestampMs: strictMs };

  // 2. Bare calendar date `YYYY-MM-DD`: validate round-trip and preserve directly as local date key
  //    (NEVER pass to Date.parse which shifts UTC midnight by negative offsets!)
  const bare = BARE_DATE_RE.exec(trimmed);
  if (bare) {
    const y = Number.parseInt(bare[1]!, 10);
    const m = Number.parseInt(bare[2]!, 10);
    const d = Number.parseInt(bare[3]!, 10);
    if (!isValidCalendarYmd(y, m, d)) return null;
    // Noon UTC avoids any boundary flip while `localDateKey` overrides date bucketing directly
    return {
      timestampMs: Date.UTC(y, m - 1, d, 12, 0, 0),
      localDateKey: `${bare[1]}-${bare[2]}-${bare[3]}`,
    };
  }

  // Offset-less datetimes (e.g. '2026-05-10T00:30:00') and invalid dates (e.g. '2026-02-30')
  // are rejected rather than interpreted using ambiguous host timezone.
  return null;
}

/**
 * Format epoch milliseconds into local `YYYY-MM-DD`.
 * Uses DST-accurate IANA `timeZone` when provided, otherwise falls back to positive-east `tzOffsetMinutes`.
 */
export function formatLocalDateKey(
  epochMs: number,
  tzOffsetMinutes: number,
  timeZone?: string,
): string {
  const safeEpoch = Number.isFinite(epochMs) ? epochMs : Date.now();
  if (timeZone) {
    const fmt = getTimeZoneFormatter(timeZone);
    if (fmt) {
      const parts = fmt.formatToParts(new Date(safeEpoch));
      let y = '';
      let m = '';
      let d = '';
      for (const p of parts) {
        if (p.type === 'year') y = p.value;
        else if (p.type === 'month') m = p.value;
        else if (p.type === 'day') d = p.value;
      }
      if (y && m && d) return `${y.padStart(4, '0')}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  const safeOffset = Number.isFinite(tzOffsetMinutes)
    ? Math.min(840, Math.max(-840, Math.round(tzOffsetMinutes)))
    : 0;
  const shifted = new Date(safeEpoch + safeOffset * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Shift a `YYYY-MM-DD` date key by `deltaDays` using pure UTC calendar arithmetic (DST-safe). */
export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const parts = dateKey.split('-').map((p) => Number.parseInt(p, 10));
  const y = Number.isFinite(parts[0]) ? parts[0]! : 1970;
  const m = Number.isFinite(parts[1]) ? parts[1]! : 1;
  const d = Number.isFinite(parts[2]) ? parts[2]! : 1;
  const safeDelta = Number.isFinite(deltaDays) ? Math.trunc(deltaDays) : 0;
  const ms = Date.UTC(y, m - 1, d + safeDelta);
  const dt = new Date(ms);
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

/** Map a daily activity count to intensity level `0..4`. */
export function computeHeatmapLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 10) return 3;
  return 4;
}

function isMasteryLogRecordArray(
  input: StudyMasteryInput,
): input is Array<MasteryLogRecord | LenientMasteryLogRecord> {
  if (!Array.isArray(input)) return false;
  if (input.length === 0) return true;
  const first = input[0] as unknown as Record<string, unknown>;
  return 'op' in first || 'at' in first || 'entry' in first;
}

function replayMasteryLogToMap(
  records: Array<MasteryLogRecord | LenientMasteryLogRecord>,
  chapters: Array<Pick<Chapter, 'id' | 'parentTitle' | 'sourceGroupTitle'>>,
): Record<string, QuestionMasteryEntry> {
  const parentMap = new Map(chapters.map((c) => [c.id, getChapterParentLabels(c)]));
  const items: Record<string, QuestionMasteryEntry> = {};
  for (const rec of records) {
    if (rec.op === 'set' && rec.entry && rec.entry.questionId && rec.entry.status) {
      items[rec.entry.questionId] = rec.entry as QuestionMasteryEntry;
    } else if (rec.op === 'delete' && rec.questionId) {
      delete items[rec.questionId];
    } else if (rec.op === 'reset_scope') {
      const snapshotIds = rec.chapterIds?.length ? new Set(rec.chapterIds) : null;
      if (!rec.chapterId && !rec.parentTitle && !snapshotIds) {
        for (const k of Object.keys(items)) delete items[k];
      } else {
        for (const [qid, entry] of Object.entries(items)) {
          if (rec.chapterId && entry.chapterId === rec.chapterId) {
            delete items[qid];
          } else if (snapshotIds?.has(entry.chapterId)) {
            delete items[qid];
          } else if (rec.parentTitle && parentMap.get(entry.chapterId)?.has(rec.parentTitle)) {
            delete items[qid];
          }
        }
      }
    }
  }
  return items;
}

/**
 * Extract normalized timestamped study activity events from:
 * 1) Preferred immutable append-only `activityEvents` (`study-activity.jsonl` / browser activity log), or
 * 2) Legacy fallback: `masteryRecords` + `examRecords`, deduplicated by EXPLICIT `sourceExamId` or
 *    exact `(exam.submittedAt, questionId)` membership — NEVER time-proximity guessing!
 */
export function extractCourseActivityEvents(
  masteryRecords: StudyMasteryInput,
  examRecords: ExamSessionRecord[] = [],
  activityEvents?: StudyActivityEvent[],
): DailyActivityEvent[] {
  const events: DailyActivityEvent[] = [];

  if (activityEvents && activityEvents.length > 0) {
    const seenEventIds = new Set<string>();
    const activeExamIds = new Set(examRecords.map((e) => e.id));
    const coveredExamIds = new Set<string>();

    for (const ev of activityEvents) {
      if (!ev?.id || seenEventIds.has(ev.id)) continue;
      seenEventIds.add(ev.id);
      const parsed = parseTimestampOrBareDate(ev.at);
      if (!parsed) continue;
      const count = Number.isFinite(ev.count) ? Math.max(0, Math.floor(ev.count)) : 0;

      if (ev.kind === 'exam') {
        // Skip deleted exams when examRecords list is authoritative
        if (ev.examId && !activeExamIds.has(ev.examId)) continue;
        if (ev.examId) coveredExamIds.add(ev.examId);
        events.push({
          timestampMs: parsed.timestampMs,
          ...(parsed.localDateKey ? { localDateKey: parsed.localDateKey } : {}),
          practiceDelta: 0,
          examCountDelta: 1,
          examQuestionDelta: count,
          effectiveDelta: count,
        });
      } else {
        // Skip practice events explicitly linked to an exam that's already counted
        if (ev.sourceExamId && activeExamIds.has(ev.sourceExamId)) continue;
        if (count <= 0) continue;
        events.push({
          timestampMs: parsed.timestampMs,
          ...(parsed.localDateKey ? { localDateKey: parsed.localDateKey } : {}),
          practiceDelta: count,
          examCountDelta: 0,
          examQuestionDelta: 0,
          effectiveDelta: count,
        });
      }
    }

    // Include any active exam records not yet represented in activityEvents (e.g. legacy imported exams)
    for (const exam of examRecords) {
      if (coveredExamIds.has(exam.id)) continue;
      const parsed =
        parseTimestampOrBareDate(exam.submittedAt) ?? parseTimestampOrBareDate(exam.startedAt);
      if (!parsed) continue;
      const answered = Math.max(0, Math.floor(exam.answeredCount ?? 0));
      events.push({
        timestampMs: parsed.timestampMs,
        ...(parsed.localDateKey ? { localDateKey: parsed.localDateKey } : {}),
        practiceDelta: 0,
        examCountDelta: 1,
        examQuestionDelta: answered,
        effectiveDelta: answered,
      });
    }

    return events;
  }

  // Fallback path when no separate append-only activity log is present
  const syncedQuestionIdsByExamId = new Map<string, Set<string>>();
  const masterySetByExactTs = new Map<number, Set<string>>();

  if (isMasteryLogRecordArray(masteryRecords)) {
    for (const rec of masteryRecords) {
      if (rec.op !== 'set' && rec.op !== undefined) continue;
      if (rec.metaOnly) continue;
      const parsed =
        parseTimestampOrBareDate(rec.at) ??
        parseTimestampOrBareDate(rec.entry?.lastReviewedAt) ??
        parseTimestampOrBareDate(rec.entry?.updatedAt);
      if (!parsed) continue;
      const qid = rec.questionId ?? rec.entry?.questionId;
      if (rec.sourceExamId && qid) {
        const set = syncedQuestionIdsByExamId.get(rec.sourceExamId) ?? new Set<string>();
        set.add(qid);
        syncedQuestionIdsByExamId.set(rec.sourceExamId, set);
      }
      if (qid && !parsed.localDateKey) {
        const tsSet = masterySetByExactTs.get(parsed.timestampMs) ?? new Set<string>();
        tsSet.add(qid);
        masterySetByExactTs.set(parsed.timestampMs, tsSet);
      }
      events.push({
        timestampMs: parsed.timestampMs,
        ...(parsed.localDateKey ? { localDateKey: parsed.localDateKey } : {}),
        practiceDelta: 1,
        examCountDelta: 0,
        examQuestionDelta: 0,
        effectiveDelta: 1,
      });
    }
  } else {
    // Snapshot-only map (no event log): count AT MOST 1 event per card at its latest review date
    // (NEVER multiply historical `attempts` onto a single day!)
    const entries = Array.isArray(masteryRecords)
      ? masteryRecords
      : Object.values(masteryRecords ?? {});
    for (const entry of entries) {
      const parsed =
        parseTimestampOrBareDate(entry.lastReviewedAt) ?? parseTimestampOrBareDate(entry.updatedAt);
      if (!parsed) continue;
      if (!parsed.localDateKey) {
        const tsSet = masterySetByExactTs.get(parsed.timestampMs) ?? new Set<string>();
        tsSet.add(entry.questionId);
        masterySetByExactTs.set(parsed.timestampMs, tsSet);
      }
      events.push({
        timestampMs: parsed.timestampMs,
        ...(parsed.localDateKey ? { localDateKey: parsed.localDateKey } : {}),
        practiceDelta: 1,
        examCountDelta: 0,
        examQuestionDelta: 0,
        effectiveDelta: 1,
      });
    }
  }

  for (const exam of examRecords) {
    const parsed =
      parseTimestampOrBareDate(exam.submittedAt) ?? parseTimestampOrBareDate(exam.startedAt);
    if (!parsed) continue;
    const answered = Math.max(0, Math.floor(exam.answeredCount ?? 0));

    // Deduct ONLY questions explicitly linked via `sourceExamId`, or (for pre-v0.6 legacy logs)
    // questions that belong to THIS exam's results AND match the EXACT exam submission timestamp.
    let alreadyCountedInMastery = 0;
    const explicitSynced = syncedQuestionIdsByExamId.get(exam.id);
    if (explicitSynced && explicitSynced.size > 0) {
      alreadyCountedInMastery = explicitSynced.size;
    } else if (exam.masterySynced && !parsed.localDateKey) {
      const exactTsQIds = masterySetByExactTs.get(parsed.timestampMs);
      if (exactTsQIds && exactTsQIds.size > 0 && exam.results?.length) {
        const examAnsweredQIds = new Set(
          exam.results
            .filter((r) => r.outcome !== 'unanswered' && r.outcome !== 'pending_review')
            .map((r) => r.questionId),
        );
        for (const qid of examAnsweredQIds) {
          if (exactTsQIds.has(qid)) alreadyCountedInMastery++;
        }
      }
    }

    const effectiveDelta = Math.max(0, answered - alreadyCountedInMastery);
    events.push({
      timestampMs: parsed.timestampMs,
      ...(parsed.localDateKey ? { localDateKey: parsed.localDateKey } : {}),
      practiceDelta: 0,
      examCountDelta: 1,
      examQuestionDelta: answered,
      effectiveDelta,
    });
  }

  return events;
}

function resolveTimeZoneConfig(params: {
  nowMs: number;
  timeZone?: string;
  tzOffsetMinutes?: number;
}): { timeZone?: string; tzOffsetMinutes: number } {
  const explicitTz = isValidIanaTimeZone(params.timeZone) ? params.timeZone.trim() : undefined;
  if (explicitTz) {
    const fallbackOff =
      typeof params.tzOffsetMinutes === 'number' && Number.isFinite(params.tzOffsetMinutes)
        ? Math.min(840, Math.max(-840, Math.round(params.tzOffsetMinutes)))
        : -new Date(params.nowMs).getTimezoneOffset();
    return { timeZone: explicitTz, tzOffsetMinutes: fallbackOff };
  }
  if (typeof params.tzOffsetMinutes === 'number' && Number.isFinite(params.tzOffsetMinutes)) {
    return {
      tzOffsetMinutes: Math.min(840, Math.max(-840, Math.round(params.tzOffsetMinutes))),
    };
  }
  // Neither provided -> prefer host IANA timezone (DST-accurate!) with host current offset metadata
  const hostTz = resolveDefaultHostTimeZone();
  return {
    ...(hostTz ? { timeZone: hostTz } : {}),
    tzOffsetMinutes: -new Date(params.nowMs).getTimezoneOffset(),
  };
}

function buildHeatmapAndStreaks(params: {
  events: DailyActivityEvent[];
  examScores: number[];
  days: number;
  nowMs: number;
  tzOffsetMinutes: number;
  timeZone?: string;
}): {
  todayDate: string;
  heatmap: StudyHeatmapDay[];
  streak: StudyStreakSummary;
} {
  const { events, examScores, days, nowMs, tzOffsetMinutes, timeZone } = params;
  const todayDate = formatLocalDateKey(nowMs, tzOffsetMinutes, timeZone);
  const maxAllowedTs = nowMs + MAX_FUTURE_CLOCK_SKEW_MS;

  const byDate = new Map<
    string,
    { count: number; practiceCount: number; examCount: number; examQuestionCount: number }
  >();

  let totalAttempts = 0;
  let totalExamSessions = 0;
  let lastStudiedMs: number | null = null;

  for (const ev of events) {
    if (!Number.isFinite(ev.timestampMs)) continue;
    // Reject future timestamps beyond allowed clock skew
    if (ev.timestampMs > maxAllowedTs) continue;
    const effectiveDelta = Number.isFinite(ev.effectiveDelta)
      ? Math.max(0, Math.floor(ev.effectiveDelta))
      : 0;
    const practiceDelta = Number.isFinite(ev.practiceDelta)
      ? Math.max(0, Math.floor(ev.practiceDelta))
      : 0;
    const examCountDelta = Number.isFinite(ev.examCountDelta)
      ? Math.max(0, Math.floor(ev.examCountDelta))
      : 0;
    const examQuestionDelta = Number.isFinite(ev.examQuestionDelta)
      ? Math.max(0, Math.floor(ev.examQuestionDelta))
      : 0;

    const dateKey =
      ev.localDateKey ?? formatLocalDateKey(ev.timestampMs, tzOffsetMinutes, timeZone);
    if (dateKey > todayDate) continue;

    const bucket = byDate.get(dateKey) ?? {
      count: 0,
      practiceCount: 0,
      examCount: 0,
      examQuestionCount: 0,
    };
    bucket.count += effectiveDelta;
    bucket.practiceCount += practiceDelta;
    bucket.examCount += examCountDelta;
    bucket.examQuestionCount += examQuestionDelta;
    byDate.set(dateKey, bucket);

    totalAttempts += effectiveDelta;
    totalExamSessions += examCountDelta;
    // Require real answered/practiced work (`effectiveDelta > 0` or `examQuestionDelta > 0`) for lastStudiedAt
    if (
      (effectiveDelta > 0 || examQuestionDelta > 0) &&
      (lastStudiedMs === null || ev.timestampMs > lastStudiedMs)
    ) {
      lastStudiedMs = ev.timestampMs;
    }
  }

  // Build sliding window ending on todayDate (oldest -> newest)
  const heatmap: StudyHeatmapDay[] = [];
  let windowAttempts = 0;
  for (let offset = -(days - 1); offset <= 0; offset++) {
    const date = shiftDateKey(todayDate, offset);
    const b = byDate.get(date);
    const count = b?.count ?? 0;
    windowAttempts += count;
    heatmap.push({
      date,
      count,
      practiceCount: b?.practiceCount ?? 0,
      examCount: b?.examCount ?? 0,
      examQuestionCount: b?.examQuestionCount ?? 0,
      level: computeHeatmapLevel(count),
    });
  }

  // Active check-in days require actual study work (`count > 0` or `examQuestionCount > 0`);
  // submitting a 0-answered blank exam NEVER counts as an active check-in day!
  const activeDateKeys = [...byDate.entries()]
    .filter(([date, b]) => date <= todayDate && (b.count > 0 || b.examQuestionCount > 0))
    .map(([date]) => date)
    .sort();
  const activeSet = new Set(activeDateKeys);

  const studiedToday = activeSet.has(todayDate);
  const yesterdayDate = shiftDateKey(todayDate, -1);

  let currentStreak = 0;
  if (studiedToday || activeSet.has(yesterdayDate)) {
    let cursor = studiedToday ? todayDate : yesterdayDate;
    while (activeSet.has(cursor)) {
      currentStreak++;
      cursor = shiftDateKey(cursor, -1);
    }
  }

  let longestStreak = 0;
  let run = 0;
  for (let i = 0; i < activeDateKeys.length; i++) {
    if (i === 0 || activeDateKeys[i] === shiftDateKey(activeDateKeys[i - 1]!, 1)) {
      run++;
    } else {
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
  }

  const validScores = examScores.filter((s) => Number.isFinite(s) && s >= 0 && s <= 100);
  const averageExamScorePercent =
    validScores.length > 0
      ? round1(validScores.reduce((sum, s) => sum + s, 0) / validScores.length)
      : null;

  return {
    todayDate,
    heatmap,
    streak: {
      currentStreak,
      longestStreak,
      studiedToday,
      activeDays: activeDateKeys.length,
      totalAttempts,
      windowAttempts,
      totalExamSessions,
      averageExamScorePercent,
      ...(lastStudiedMs !== null ? { lastStudiedAt: new Date(lastStudiedMs).toISOString() } : {}),
    },
  };
}

/**
 * Compute single-course study check-in heatmap, streaks, and Beta-shrunk weak-chapter diagnostics.
 * Compatible with backend `study-activity.jsonl` + `mastery.jsonl` and readonly browser `localStorage`.
 */
export function computeStudyAnalytics(params: ComputeStudyAnalyticsParams): CourseStudyAnalytics {
  const nowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const days =
    typeof params.days === 'number' && Number.isFinite(params.days)
      ? Math.min(366, Math.max(7, Math.round(params.days)))
      : DEFAULT_HEATMAP_DAYS;
  const { timeZone, tzOffsetMinutes } = resolveTimeZoneConfig({
    nowMs,
    timeZone: params.timeZone,
    tzOffsetMinutes: params.tzOffsetMinutes,
  });

  const maxAllowedTs = nowMs + MAX_FUTURE_CLOCK_SKEW_MS;
  const examRecords = (params.examRecords ?? []).filter((e) => {
    const parsed = parseTimestampOrBareDate(e.submittedAt) ?? parseTimestampOrBareDate(e.startedAt);
    return parsed !== null && parsed.timestampMs <= maxAllowedTs;
  });

  // Resolve current mastery map for chapter diagnostics
  let masteryMap: Record<string, QuestionMasteryEntry>;
  if (params.currentMasteryMap) {
    masteryMap = params.currentMasteryMap;
  } else if (isMasteryLogRecordArray(params.masteryRecords)) {
    masteryMap = replayMasteryLogToMap(params.masteryRecords, params.chapters);
  } else if (Array.isArray(params.masteryRecords)) {
    masteryMap = {};
    for (const entry of params.masteryRecords) {
      masteryMap[entry.questionId] = entry;
    }
  } else {
    masteryMap = params.masteryRecords ?? {};
  }

  const events = extractCourseActivityEvents(
    params.masteryRecords,
    examRecords,
    params.activityEvents,
  );
  // Average exam score ONLY counts exams with actual answered questions (> 0)
  const examScores = examRecords
    .filter((e) => e.totalQuestions > 0 && e.answeredCount > 0)
    .map((e) => e.scorePercent);

  const { todayDate, heatmap, streak } = buildHeatmapAndStreaks({
    events,
    examScores,
    days,
    nowMs,
    tzOffsetMinutes,
    timeZone,
  });

  // Aggregate exam chapter stats using ANSWERED points (never penalizing unanswered questions as 0)
  const examChapterStats = new Map<
    string,
    { attempted: number; answeredPoints: number; earnedPoints: number }
  >();
  for (const exam of examRecords) {
    // Pre-index answered points from results for legacy records lacking `cs.answeredPoints`
    const answeredPtsByCh = new Map<string, number>();
    if (exam.results?.length) {
      for (const r of exam.results) {
        if (r.outcome === 'unanswered' || r.outcome === 'pending_review') continue;
        answeredPtsByCh.set(r.chapterId, (answeredPtsByCh.get(r.chapterId) ?? 0) + r.points);
      }
    }
    for (const cs of exam.chapterScores ?? []) {
      if (cs.answeredQuestions <= 0) continue;
      const denom =
        typeof cs.answeredPoints === 'number' && Number.isFinite(cs.answeredPoints)
          ? cs.answeredPoints
          : (answeredPtsByCh.get(cs.chapterId) ?? cs.totalPoints);
      if (denom <= 0) continue;
      const prev = examChapterStats.get(cs.chapterId) ?? {
        attempted: 0,
        answeredPoints: 0,
        earnedPoints: 0,
      };
      prev.attempted += cs.answeredQuestions;
      prev.answeredPoints += denom;
      prev.earnedPoints += cs.earnedPoints;
      examChapterStats.set(cs.chapterId, prev);
    }
  }

  const hashIndex = buildMasteryHashIndex(masteryMap);
  const questionsByChapter = new Map<
    string,
    Array<Pick<Question, 'id' | 'chapterId' | 'dedupeHash'>>
  >();
  for (const q of params.questions) {
    const list = questionsByChapter.get(q.chapterId) ?? [];
    list.push(q);
    questionsByChapter.set(q.chapterId, list);
  }

  let overallTotal = 0;
  let overallMastered = 0;
  let overallReview = 0;
  let overallWrong = 0;
  let overallUnmarked = 0;
  let overallDue = 0;

  // Beta prior shrinkage parameters: prevents small-sample 1/1 wrong from outranking 10/20 wrong!
  const PRIOR_STRENGTH = 4;
  const PRIOR_WRONG_RATE = 0.15;
  const PRIOR_REVIEW_RATE = 0.1;

  const chapters: ChapterMasteryDiagnostic[] = params.chapters.map((ch, idx) => {
    const chQuestions = questionsByChapter.get(ch.id) ?? [];
    let masteredCount = 0;
    let reviewCount = 0;
    let wrongCount = 0;
    let unmarkedCount = 0;
    let dueCount = 0;

    for (const q of chQuestions) {
      const entry = resolveQuestionMastery(q, masteryMap, hashIndex);
      if (!entry) {
        unmarkedCount++;
        continue;
      }
      if (entry.status === 'mastered') masteredCount++;
      else if (entry.status === 'review') reviewCount++;
      else if (entry.status === 'wrong') wrongCount++;
      if (isQuestionDueForReview(entry, nowMs)) {
        dueCount++;
      }
    }

    const totalQuestions = chQuestions.length;
    const needsReviewCount = wrongCount + reviewCount;
    const practicedCount = masteredCount + reviewCount + wrongCount;
    const masteryRate = totalQuestions > 0 ? round4(masteredCount / totalQuestions) : 0;
    const coverageRate = totalQuestions > 0 ? round4(practicedCount / totalQuestions) : 0;
    const wrongDensity = totalQuestions > 0 ? round4(wrongCount / totalQuestions) : 0;
    const needsReviewDensity = totalQuestions > 0 ? round4(needsReviewCount / totalQuestions) : 0;

    overallTotal += totalQuestions;
    overallMastered += masteredCount;
    overallReview += reviewCount;
    overallWrong += wrongCount;
    overallUnmarked += unmarkedCount;
    overallDue += dueCount;

    const exStat = examChapterStats.get(ch.id);
    const examAttemptedCount = exStat?.attempted ?? 0;
    const examAvgScoreRate =
      exStat && exStat.answeredPoints > 0
        ? round4(Math.min(1, exStat.earnedPoints / exStat.answeredPoints))
        : undefined;

    let weaknessScore = 0;
    const hasWeaknessEvidence =
      wrongCount > 0 ||
      reviewCount > 0 ||
      dueCount > 0 ||
      (examAvgScoreRate !== undefined && examAttemptedCount > 0 && examAvgScoreRate < 0.7);

    if (totalQuestions > 0 && hasWeaknessEvidence) {
      // Empirical-Bayes Beta shrinkage over PRACTICED questions (excluding unpracticed items)
      const shrunkWrongRate =
        practicedCount > 0
          ? (wrongCount + PRIOR_STRENGTH * PRIOR_WRONG_RATE) / (practicedCount + PRIOR_STRENGTH)
          : 0;
      const shrunkReviewRate =
        practicedCount > 0
          ? (reviewCount + PRIOR_STRENGTH * PRIOR_REVIEW_RATE) / (practicedCount + PRIOR_STRENGTH)
          : 0;
      const shrunkDueRate = practicedCount > 0 ? dueCount / (practicedCount + 2) : 0;
      const examWeakness =
        examAvgScoreRate !== undefined && examAttemptedCount > 0
          ? (1 - examAvgScoreRate) * (examAttemptedCount / (examAttemptedCount + 2))
          : 0;
      const base =
        shrunkWrongRate * 65 + shrunkReviewRate * 28 + shrunkDueRate * 12 + examWeakness * 20;
      weaknessScore = Math.min(100, round1(base));
    }

    let recommendedAction: WeakChapterAction = 'mock_exam';
    let recommendationText = '本章掌握良好，可用限时模拟卷抽查巩固。';
    if (wrongCount > 0) {
      recommendedAction = 'drill_wrong';
      recommendationText = `含 ${wrongCount} 道错题${reviewCount > 0 ? `与 ${reviewCount} 道待复习题` : ''}，建议优先专刷错题并生成变式巩固。`;
    } else if (reviewCount > 0 || dueCount > 0) {
      recommendedAction = 'drill_wrong';
      recommendationText = `有 ${Math.max(reviewCount, dueCount)} 道题需回顾，建议回刷巩固或按本章组卷抽测。`;
    } else if (totalQuestions > 0 && practicedCount < totalQuestions) {
      recommendedAction = 'mock_exam';
      recommendationText = `尚有 ${unmarkedCount} 道未练习题，建议快速读笔记后按本章限时小测。`;
    } else if (totalQuestions === 0) {
      recommendedAction = 'review_notes';
      recommendationText = '本章暂无练习题，可先阅读笔记或追加生成习题。';
    }

    const chapterTitle = formatChapterBreadcrumb(ch);
    const suggestedExamCount =
      totalQuestions === 0
        ? 0
        : Math.min(
            totalQuestions,
            15,
            Math.max(
              Math.min(3, totalQuestions),
              needsReviewCount > 0 ? needsReviewCount : Math.min(totalQuestions, 8),
            ),
          );

    return {
      chapterId: ch.id,
      chapterIndex: ch.index ?? idx + 1,
      chapterTitle,
      rawTitle: ch.title,
      chapterKind: ch.kind ?? 'lecture',
      totalQuestions,
      masteredCount,
      reviewCount,
      wrongCount,
      needsReviewCount,
      unmarkedCount,
      practicedCount,
      dueCount,
      masteryRate,
      coverageRate,
      wrongDensity,
      needsReviewDensity,
      examAttemptedCount,
      ...(examAvgScoreRate !== undefined ? { examAvgScoreRate } : {}),
      weaknessScore,
      recommendedAction,
      recommendationText,
      suggestedExamCount,
    };
  });

  // Weak chapters ONLY admit chapters with real error / review / due / low-exam-score evidence
  const weakChapters = chapters
    .filter(
      (c) =>
        c.totalQuestions > 0 &&
        (c.wrongCount > 0 ||
          c.reviewCount > 0 ||
          c.dueCount > 0 ||
          (c.examAvgScoreRate !== undefined &&
            c.examAttemptedCount > 0 &&
            c.examAvgScoreRate < 0.7)),
    )
    .sort(
      (a, b) =>
        b.weaknessScore - a.weaknessScore ||
        b.wrongCount - a.wrongCount ||
        b.needsReviewCount - a.needsReviewCount ||
        a.masteryRate - b.masteryRate ||
        a.chapterIndex - b.chapterIndex,
    );

  // Separate list for unpracticed / coverage-gap chapters with zero errors
  const weakIdSet = new Set(weakChapters.map((c) => c.chapterId));
  const unpracticedChapters = chapters
    .filter((c) => c.totalQuestions > 0 && c.unmarkedCount > 0 && !weakIdSet.has(c.chapterId))
    .sort((a, b) => a.coverageRate - b.coverageRate || a.chapterIndex - b.chapterIndex);

  return {
    days,
    todayDate,
    tzOffsetMinutes,
    ...(timeZone ? { timeZone } : {}),
    heatmap,
    streak,
    overall: {
      totalQuestions: overallTotal,
      masteredCount: overallMastered,
      reviewCount: overallReview,
      wrongCount: overallWrong,
      needsReviewCount: overallWrong + overallReview,
      unmarkedCount: overallUnmarked,
      dueCount: overallDue,
      masteryRate: overallTotal > 0 ? round4(overallMastered / overallTotal) : 0,
    },
    chapters,
    weakChapters,
    unpracticedChapters,
  };
}

/**
 * Aggregate per-course study activity across all courses for the home page heatmap & total streak.
 */
export function aggregateGlobalStudyAnalytics(params: {
  courses: CourseActivitySummaryInput[];
  days?: number;
  nowMs?: number;
  timeZone?: string;
  tzOffsetMinutes?: number;
}): GlobalStudyAnalytics {
  const nowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const days =
    typeof params.days === 'number' && Number.isFinite(params.days)
      ? Math.min(366, Math.max(7, Math.round(params.days)))
      : DEFAULT_HEATMAP_DAYS;
  const { timeZone, tzOffsetMinutes } = resolveTimeZoneConfig({
    nowMs,
    timeZone: params.timeZone,
    tzOffsetMinutes: params.tzOffsetMinutes,
  });

  const maxAllowedTs = nowMs + MAX_FUTURE_CLOCK_SKEW_MS;
  const allEvents: DailyActivityEvent[] = [];
  const allExamScores: number[] = [];
  const courseSummaries: GlobalCourseActivitySummary[] = [];

  for (const c of params.courses) {
    let courseAttempts = 0;
    let courseExamCount = 0;
    let lastMs: number | null = null;
    for (const ev of c.events) {
      if (!Number.isFinite(ev.timestampMs) || ev.timestampMs > maxAllowedTs) continue;
      allEvents.push(ev);
      const eff = Number.isFinite(ev.effectiveDelta)
        ? Math.max(0, Math.floor(ev.effectiveDelta))
        : 0;
      const exCnt = Number.isFinite(ev.examCountDelta)
        ? Math.max(0, Math.floor(ev.examCountDelta))
        : 0;
      const exQ = Number.isFinite(ev.examQuestionDelta)
        ? Math.max(0, Math.floor(ev.examQuestionDelta))
        : 0;
      courseAttempts += eff;
      courseExamCount += exCnt;
      if ((eff > 0 || exQ > 0) && (lastMs === null || ev.timestampMs > lastMs)) {
        lastMs = ev.timestampMs;
      }
    }
    allExamScores.push(...c.examScores);
    courseSummaries.push({
      courseId: c.courseId,
      courseTitle: c.courseTitle,
      totalAttempts: courseAttempts,
      examCount: courseExamCount,
      dueReviewCount: c.dueReviewCount ?? 0,
      ...(lastMs !== null ? { lastStudiedAt: new Date(lastMs).toISOString() } : {}),
    });
  }

  courseSummaries.sort(
    (a, b) =>
      b.totalAttempts - a.totalAttempts ||
      b.dueReviewCount - a.dueReviewCount ||
      a.courseTitle.localeCompare(b.courseTitle),
  );

  const { todayDate, heatmap, streak } = buildHeatmapAndStreaks({
    events: allEvents,
    examScores: allExamScores,
    days,
    nowMs,
    tzOffsetMinutes,
    timeZone,
  });

  return {
    days,
    todayDate,
    tzOffsetMinutes,
    ...(timeZone ? { timeZone } : {}),
    heatmap,
    streak,
    courseCount: params.courses.length,
    courses: courseSummaries,
  };
}
