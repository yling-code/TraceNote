import {
  ExamSessionRecordSchema,
  mapExamOutcomeToMastery,
  type ExamSessionRecord,
  type Question,
  type QuestionMasteryEntry,
} from '@course-notes/core/shared';
import {
  appendLocalStudyActivity,
  loadLocalMasteryMap,
  updateLocalQuestionMasteryWithStatus,
} from './local-mastery';

const MAX_LOCAL_EXAM_RECORDS = 50;

export function getLocalExamsStorageKey(courseId: string): string {
  return `tracenote:exams:v1:${courseId}`;
}

export function loadLocalExamRecords(courseId: string): ExamSessionRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getLocalExamsStorageKey(courseId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: ExamSessionRecord[] = [];
    for (const item of parsed) {
      const checked = ExamSessionRecordSchema.safeParse(item);
      if (checked.success) {
        out.push(checked.data);
      }
    }
    out.sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));
    return out;
  } catch {
    return [];
  }
}

export function saveLocalExamRecords(courseId: string, records: ExamSessionRecord[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const trimmed = [...records]
      .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt))
      .slice(0, MAX_LOCAL_EXAM_RECORDS);
    window.localStorage.setItem(getLocalExamsStorageKey(courseId), JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

export function appendLocalExamSession(params: {
  courseId: string;
  record: ExamSessionRecord;
  syncMastery: boolean;
  questions: Question[];
}): {
  records: ExamSessionRecord[];
  syncedMasteryCount: number;
  masteryMap: Record<string, QuestionMasteryEntry>;
  persisted: boolean;
  idempotentReplay?: boolean;
} {
  const { courseId, record, syncMastery, questions } = params;
  const existingList = loadLocalExamRecords(courseId);

  // Idempotency guard: prevent duplicate submission & SM-2 replay on double-click/retry
  const alreadySaved = existingList.find(
    (r) => r.id === record.id || (record.submissionId && r.submissionId === record.submissionId),
  );
  if (alreadySaved) {
    return {
      records: existingList,
      syncedMasteryCount: alreadySaved.syncedQuestionIds?.length ?? 0,
      masteryMap: loadLocalMasteryMap(courseId),
      persisted: true,
      idempotentReplay: true,
    };
  }

  let masteryMap = loadLocalMasteryMap(courseId);
  let syncedMasteryCount = 0;
  const syncedQuestionIds: string[] = [];
  let masteryPersisted = true;

  if (syncMastery) {
    const byId = new Map(questions.map((q) => [q.id, q]));
    const hashCounts = new Map<string, number>();
    for (const q of questions) {
      if (q.dedupeHash) hashCounts.set(q.dedupeHash, (hashCounts.get(q.dedupeHash) ?? 0) + 1);
    }
    const uniqueByHash = new Map<string, Question>();
    for (const q of questions) {
      if (q.dedupeHash && hashCounts.get(q.dedupeHash) === 1) {
        uniqueByHash.set(q.dedupeHash, q);
      }
    }
    const seenIds = new Set<string>();

    for (const res of record.results) {
      const status = mapExamOutcomeToMastery(res.outcome);
      if (!status) continue; // skips unanswered & pending_review!
      const q =
        byId.get(res.questionId) ?? (res.dedupeHash ? uniqueByHash.get(res.dedupeHash) : undefined);
      if (!q || seenIds.has(q.id)) continue;
      seenIds.add(q.id);
      const updated = updateLocalQuestionMasteryWithStatus(
        courseId,
        q,
        status,
        res.userAnswer,
        masteryMap,
        record.submittedAt,
        { skipActivityLog: true },
      );
      masteryMap = updated.items;
      masteryPersisted = masteryPersisted && updated.persisted;
      syncedMasteryCount++;
      syncedQuestionIds.push(q.id);
    }
  }

  const finalRecord: ExamSessionRecord = {
    ...record,
    courseId,
    masterySynced: syncMastery,
    ...(syncedQuestionIds.length > 0 ? { syncedQuestionIds } : {}),
  };
  const nextRecords = [finalRecord, ...existingList];
  const examPersisted = saveLocalExamRecords(courseId, nextRecords);

  if (examPersisted) {
    const answeredQIds = finalRecord.results
      .filter((r) => r.outcome !== 'unanswered' && r.outcome !== 'pending_review')
      .map((r) => r.questionId);
    appendLocalStudyActivity(courseId, {
      id: `act_exam_${finalRecord.id}`,
      kind: 'exam',
      at: finalRecord.submittedAt,
      examId: finalRecord.id,
      count: finalRecord.answeredCount,
      ...(answeredQIds.length > 0 ? { questionIds: answeredQIds } : {}),
    });
  }

  return {
    records: nextRecords,
    syncedMasteryCount,
    masteryMap,
    persisted: examPersisted && masteryPersisted,
  };
}

export function deleteLocalExamRecord(courseId: string, examId: string): ExamSessionRecord[] {
  const next = loadLocalExamRecords(courseId).filter((r) => r.id !== examId);
  saveLocalExamRecords(courseId, next);
  return next;
}
