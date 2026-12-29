import {
  MistakeTagSchema,
  StudyActivityEventSchema,
  buildMasteryHashIndex,
  clampEaseFactor,
  computeNextReviewState,
  isQuestionDueForReview,
  parseStrictIsoTimestampMs,
  resolveQuestionMastery,
  type MasteryStatus,
  type MistakeTag,
  type Question,
  type QuestionMasteryEntry,
  type StudyActivityEvent,
} from '@course-notes/core/shared';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_LOCAL_ACTIVITY_EVENTS = 4000;

function createSafeRecord(): Record<string, QuestionMasteryEntry> {
  return Object.create(null) as Record<string, QuestionMasteryEntry>;
}

function isSafeKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_KEYS.has(key);
}

export function getLocalMasteryStorageKey(courseId: string): string {
  return `tracenote:mastery:v1:${courseId}`;
}

export function getLocalActivityStorageKey(courseId: string): string {
  return `tracenote:activity:v1:${courseId}`;
}

export function loadLocalStudyActivity(courseId: string): StudyActivityEvent[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getLocalActivityStorageKey(courseId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: StudyActivityEvent[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const checked = StudyActivityEventSchema.safeParse(item);
      if (checked.success && !seen.has(checked.data.id)) {
        seen.add(checked.data.id);
        out.push(checked.data);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function appendLocalStudyActivity(courseId: string, event: StudyActivityEvent): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const checked = StudyActivityEventSchema.safeParse(event);
    if (!checked.success) return false;
    const prev = loadLocalStudyActivity(courseId);
    if (prev.some((e) => e.id === checked.data.id)) return true;
    const next = [...prev, checked.data].slice(-MAX_LOCAL_ACTIVITY_EVENTS);
    window.localStorage.setItem(getLocalActivityStorageKey(courseId), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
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
        const parsedTag =
          entry.status !== 'mastered' ? MistakeTagSchema.safeParse(entry.mistakeTag) : null;
        result[k] = {
          questionId:
            typeof entry.questionId === 'string' && isSafeKey(entry.questionId)
              ? entry.questionId
              : k,
          chapterId: typeof entry.chapterId === 'string' ? entry.chapterId : '',
          dedupeHash: typeof entry.dedupeHash === 'string' ? entry.dedupeHash : undefined,
          status: entry.status,
          ...(parsedTag?.success ? { mistakeTag: parsedTag.data } : {}),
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
  options?: {
    incrementAttempt?: boolean;
    skipActivityLog?: boolean;
    mistakeTag?: MistakeTag | null;
  },
): { items: Record<string, QuestionMasteryEntry>; persisted: boolean } {
  // Always read latest localStorage first so cross-tab concurrent writes are NEVER overwritten by a stale React snapshot;
  // only fall back to baseMap for keys absent in storage (e.g. restricted incognito browsers).
  const latestStored = loadLocalMasteryMap(courseId);
  const prevMap = createSafeRecord();
  if (baseMap) {
    for (const [k, v] of Object.entries(baseMap)) {
      if (isSafeKey(k)) prevMap[k] = v;
    }
  }
  for (const [k, v] of Object.entries(latestStored)) {
    if (isSafeKey(k)) prevMap[k] = v;
  }
  const hashIndex = buildMasteryHashIndex(prevMap);
  const prev = resolveQuestionMastery(question, prevMap, hashIndex);
  const nextMap = Object.assign(createSafeRecord(), prevMap);
  let shouldLogActivity = false;
  const parsedNowMs = parseStrictIsoTimestampMs(nowIso);
  const safeNowIso =
    parsedNowMs !== null ? new Date(parsedNowMs).toISOString() : new Date().toISOString();

  if (status === null) {
    if (isSafeKey(question.id)) delete nextMap[question.id];
    if (prev && prev.questionId !== question.id && isSafeKey(prev.questionId)) {
      delete nextMap[prev.questionId];
    }
  } else if (isSafeKey(question.id)) {
    const resolvedTag: MistakeTag | undefined =
      status === 'mastered'
        ? undefined
        : options?.mistakeTag === null
          ? undefined
          : options?.mistakeTag !== undefined
            ? options.mistakeTag
            : (prev?.mistakeTag ?? undefined);
    const isTagOnlyEdit =
      Boolean(prev) &&
      prev!.status === status &&
      options?.mistakeTag !== undefined &&
      lastAnswer === undefined &&
      options?.incrementAttempt !== true;

    if (prev && prev.questionId !== question.id && isSafeKey(prev.questionId)) {
      delete nextMap[prev.questionId];
    }

    if (isTagOnlyEdit && prev) {
      const nextEntry: QuestionMasteryEntry = {
        ...prev,
        questionId: question.id,
        chapterId: question.chapterId,
        dedupeHash: question.dedupeHash,
        status,
      };
      if (resolvedTag) nextEntry.mistakeTag = resolvedTag;
      else delete nextEntry.mistakeTag;
      nextMap[question.id] = nextEntry;
    } else {
      const nowMs = parsedNowMs ?? Date.now();
      const sm2 = computeNextReviewState(prev, status, safeNowIso, options);
      const sameStatusNotDue =
        Boolean(prev) &&
        prev!.status === status &&
        prev!.nextReviewAt !== undefined &&
        !isQuestionDueForReview(prev, nowMs);
      const prevAnchorIso = prev?.lastReviewedAt ?? prev?.updatedAt;
      const sm2Preserved =
        Boolean(prev) &&
        prev!.status === status &&
        prevAnchorIso === sm2.lastReviewedAt &&
        prev!.nextReviewAt === sm2.nextReviewAt &&
        prev!.easeFactor === sm2.easeFactor &&
        prev!.repetitions === sm2.repetitions &&
        prev!.intervalDays === sm2.intervalDays;
      const nextAttempts =
        options?.incrementAttempt === false || sameStatusNotDue || sm2Preserved
          ? (prev?.attempts ?? 1)
          : (prev?.attempts ?? 0) + 1;
      nextMap[question.id] = {
        questionId: question.id,
        chapterId: question.chapterId,
        dedupeHash: question.dedupeHash,
        status,
        ...(resolvedTag ? { mistakeTag: resolvedTag } : {}),
        attempts: nextAttempts,
        lastAnswer: lastAnswer !== undefined ? lastAnswer.slice(0, 500) : prev?.lastAnswer,
        updatedAt: sm2.lastReviewedAt,
        ...sm2,
      };
      if (
        !options?.skipActivityLog &&
        options?.incrementAttempt !== false &&
        !sameStatusNotDue &&
        !sm2Preserved
      ) {
        shouldLogActivity = true;
      }
    }
  }
  const persisted = saveLocalMasteryMap(courseId, nextMap);
  if (persisted && shouldLogActivity && status !== null) {
    appendLocalStudyActivity(courseId, {
      id: `act_loc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      kind: 'practice',
      at: safeNowIso,
      questionId: question.id,
      chapterId: question.chapterId,
      count: 1,
      status,
    });
  }
  return { items: nextMap, persisted };
}

export function updateLocalQuestionMastery(
  courseId: string,
  question: Pick<Question, 'id' | 'chapterId' | 'dedupeHash'>,
  status: MasteryStatus | null,
  lastAnswer?: string,
  nowIso?: string,
  mistakeTag?: MistakeTag | null,
): Record<string, QuestionMasteryEntry> {
  return updateLocalQuestionMasteryWithStatus(
    courseId,
    question,
    status,
    lastAnswer,
    undefined,
    nowIso,
    mistakeTag !== undefined ? { mistakeTag } : undefined,
  ).items;
}

export function updateLocalQuestionMistakeTag(
  courseId: string,
  question: Pick<Question, 'id' | 'chapterId' | 'dedupeHash'>,
  mistakeTag: MistakeTag | null,
  baseMap?: Record<string, QuestionMasteryEntry>,
  nowIso?: string,
): { items: Record<string, QuestionMasteryEntry>; persisted: boolean } {
  const latestStored = loadLocalMasteryMap(courseId);
  const prevMap = createSafeRecord();
  if (baseMap) {
    for (const [k, v] of Object.entries(baseMap)) {
      if (isSafeKey(k)) prevMap[k] = v;
    }
  }
  for (const [k, v] of Object.entries(latestStored)) {
    if (isSafeKey(k)) prevMap[k] = v;
  }
  const hashIndex = buildMasteryHashIndex(prevMap);
  const prev = resolveQuestionMastery(question, prevMap, hashIndex);
  if (!prev || prev.status === 'mastered') {
    return { items: prevMap, persisted: true };
  }
  return updateLocalQuestionMasteryWithStatus(
    courseId,
    question,
    prev.status,
    undefined,
    prevMap,
    nowIso,
    { mistakeTag },
  );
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
