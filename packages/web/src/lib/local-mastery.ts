import {
  buildMasteryHashIndex,
  clampEaseFactor,
  computeNextReviewState,
  isQuestionDueForReview,
  parseStrictIsoTimestampMs,
  resolveQuestionMastery,
  type MasteryStatus,
  type Question,
  type QuestionMasteryEntry,
} from '@course-notes/core/shared';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function createSafeRecord(): Record<string, QuestionMasteryEntry> {
  return Object.create(null) as Record<string, QuestionMasteryEntry>;
}

function isSafeKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_KEYS.has(key);
}

export function getLocalMasteryStorageKey(courseId: string): string {
  return `tracenote:mastery:v1:${courseId}`;
}

export function loadLocalMasteryMap(courseId: string): Record<string, QuestionMasteryEntry> {
  if (typeof window === 'undefined') return createSafeRecord();
  try {
    const raw = window.localStorage.getItem(getLocalMasteryStorageKey(courseId));
    if (!raw) return createSafeRecord();
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return createSafeRecord();
    const result = createSafeRecord();
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isSafeKey(k) || !v || typeof v !== 'object') continue;
      const entry = v as Partial<QuestionMasteryEntry>;
      if (entry.status === 'mastered' || entry.status === 'review' || entry.status === 'wrong') {
        const validUpdatedAtMs = parseStrictIsoTimestampMs(entry.updatedAt);
        const validNextReviewMs = parseStrictIsoTimestampMs(entry.nextReviewAt);
        const validLastReviewedMs = parseStrictIsoTimestampMs(entry.lastReviewedAt);
        result[k] = {
          questionId:
            typeof entry.questionId === 'string' && isSafeKey(entry.questionId)
              ? entry.questionId
              : k,
          chapterId: typeof entry.chapterId === 'string' ? entry.chapterId : '',
          dedupeHash: typeof entry.dedupeHash === 'string' ? entry.dedupeHash : undefined,
          status: entry.status,
          attempts: typeof entry.attempts === 'number' && entry.attempts >= 0 ? entry.attempts : 1,
          lastAnswer: typeof entry.lastAnswer === 'string' ? entry.lastAnswer : undefined,
          updatedAt:
            validUpdatedAtMs !== null
              ? new Date(validUpdatedAtMs).toISOString()
              : new Date(0).toISOString(),
          ...(typeof entry.intervalDays === 'number' &&
          Number.isFinite(entry.intervalDays) &&
          entry.intervalDays >= 0
            ? { intervalDays: entry.intervalDays }
            : {}),
          ...(typeof entry.easeFactor === 'number' && Number.isFinite(entry.easeFactor)
            ? { easeFactor: clampEaseFactor(entry.easeFactor) }
            : {}),
          ...(typeof entry.repetitions === 'number' &&
          Number.isFinite(entry.repetitions) &&
          entry.repetitions >= 0
            ? { repetitions: Math.floor(entry.repetitions) }
            : {}),
          ...(validNextReviewMs !== null
            ? { nextReviewAt: new Date(validNextReviewMs).toISOString() }
            : {}),
          ...(validLastReviewedMs !== null
            ? { lastReviewedAt: new Date(validLastReviewedMs).toISOString() }
            : {}),
        };
      }
    }
    return result;
  } catch {
    return createSafeRecord();
  }
}

export function saveLocalMasteryMap(
  courseId: string,
  map: Record<string, QuestionMasteryEntry>,
): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(getLocalMasteryStorageKey(courseId), JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function updateLocalQuestionMasteryWithStatus(
  courseId: string,
  question: Pick<Question, 'id' | 'chapterId' | 'dedupeHash'>,
  status: MasteryStatus | null,
  lastAnswer?: string,
  baseMap?: Record<string, QuestionMasteryEntry>,
  nowIso: string = new Date().toISOString(),
  options?: { incrementAttempt?: boolean },
): { items: Record<string, QuestionMasteryEntry>; persisted: boolean } {
  const prevMap = baseMap
    ? Object.assign(createSafeRecord(), baseMap)
    : loadLocalMasteryMap(courseId);
  const hashIndex = buildMasteryHashIndex(prevMap);
  const prev = resolveQuestionMastery(question, prevMap, hashIndex);
  const nextMap = Object.assign(createSafeRecord(), prevMap);

  if (status === null) {
    if (isSafeKey(question.id)) delete nextMap[question.id];
    if (prev && prev.questionId !== question.id && isSafeKey(prev.questionId)) {
      delete nextMap[prev.questionId];
    }
  } else if (isSafeKey(question.id)) {
    const nowMs = parseStrictIsoTimestampMs(nowIso) ?? Date.now();
    const sm2 = computeNextReviewState(prev, status, nowIso, options);
    const sameStatusNotDue =
      Boolean(prev) &&
      prev!.status === status &&
      prev!.nextReviewAt !== undefined &&
      !isQuestionDueForReview(prev, nowMs);
    const nextAttempts =
      options?.incrementAttempt === false || sameStatusNotDue
        ? (prev?.attempts ?? 1)
        : (prev?.attempts ?? 0) + 1;
    if (prev && prev.questionId !== question.id && isSafeKey(prev.questionId)) {
      delete nextMap[prev.questionId];
    }
    nextMap[question.id] = {
      questionId: question.id,
      chapterId: question.chapterId,
      dedupeHash: question.dedupeHash,
      status,
      attempts: nextAttempts,
      lastAnswer: lastAnswer !== undefined ? lastAnswer.slice(0, 500) : prev?.lastAnswer,
      updatedAt: sm2.lastReviewedAt,
      ...sm2,
    };
  }
  const persisted = saveLocalMasteryMap(courseId, nextMap);
  return { items: nextMap, persisted };
}

export function updateLocalQuestionMastery(
  courseId: string,
  question: Pick<Question, 'id' | 'chapterId' | 'dedupeHash'>,
  status: MasteryStatus | null,
  lastAnswer?: string,
  nowIso?: string,
): Record<string, QuestionMasteryEntry> {
  return updateLocalQuestionMasteryWithStatus(
    courseId,
    question,
    status,
    lastAnswer,
    undefined,
    nowIso,
  ).items;
}

export function clearLocalMasteryScopeWithStatus(
  courseId: string,
  allowedChapterIds?: Set<string> | null,
): { items: Record<string, QuestionMasteryEntry>; persisted: boolean } {
  if (!allowedChapterIds) {
    const empty = createSafeRecord();
    const persisted = saveLocalMasteryMap(courseId, empty);
    return { items: empty, persisted };
  }
  const prevMap = loadLocalMasteryMap(courseId);
  const nextMap = createSafeRecord();
  for (const [k, v] of Object.entries(prevMap)) {
    if (isSafeKey(k) && !allowedChapterIds.has(v.chapterId)) {
      nextMap[k] = v;
    }
  }
  const persisted = saveLocalMasteryMap(courseId, nextMap);
  return { items: nextMap, persisted };
}

export function clearLocalMasteryScope(
  courseId: string,
  allowedChapterIds?: Set<string> | null,
): Record<string, QuestionMasteryEntry> {
  return clearLocalMasteryScopeWithStatus(courseId, allowedChapterIds).items;
}
