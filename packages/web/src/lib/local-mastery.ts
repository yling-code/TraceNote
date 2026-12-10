import {
  buildMasteryHashIndex,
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
            typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date(0).toISOString(),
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
    nextMap[question.id] = {
      questionId: question.id,
      chapterId: question.chapterId,
      dedupeHash: question.dedupeHash,
      status,
      attempts: (prev?.attempts ?? 0) + 1,
      lastAnswer: lastAnswer !== undefined ? lastAnswer.slice(0, 500) : prev?.lastAnswer,
      updatedAt: new Date().toISOString(),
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
): Record<string, QuestionMasteryEntry> {
  return updateLocalQuestionMasteryWithStatus(courseId, question, status, lastAnswer).items;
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
