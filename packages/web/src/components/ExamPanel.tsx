'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  DEFAULT_HEATMAP_DAYS,
  computeStudyAnalytics,
  exportExamPaperToMarkdown,
  filterQuestionsByMastery,
  formatChapterBreadcrumb,
  generateMockExamPaper,
  gradeExamSubmission,
  resolveQuestionOrigin,
  type Chapter,
  type Citation,
  type CourseStudyAnalytics,
  type ExamMarkdownMode,
  type ExamOriginFilter,
  type ExamOutcome,
  type ExamPaper,
  type ExamPoolFilter,
  type ExamQuestionResponseInput,
  type ExamSessionRecord,
  type Question,
  type QuestionMasteryEntry,
  type Source,
  type StudyActivityEvent,
} from '@course-notes/core/shared';
import {
  appendLocalExamSession,
  deleteLocalExamRecord,
  getLocalExamsStorageKey,
  loadLocalExamRecords,
} from '@/lib/local-exams';
import {
  getLocalActivityStorageKey,
  getLocalMasteryStorageKey,
  loadLocalMasteryMap,
  loadLocalStudyActivity,
} from '@/lib/local-mastery';
import { IconClock, IconDownload, IconFlag, IconPrint } from './BrandIcons';
import { CitationBadgeList } from './CitationBadge';
import { MathText } from './MathText';
import { MediaLightbox } from './PdfPageInlinePreview';
import { CourseWeakChaptersCard } from './StudyAnalyticsCard';

type ExamStage = 'config' | 'taking' | 'review';
type ExamSourcePreset = 'all' | 'book' | 'needs_review' | 'unmarked';

const TYPE_LABEL: Record<Question['type'], string> = {
  choice: '选择题',
  fill_blank: '填空题',
  short_answer: '简答题',
  calculation: '计算/证明题',
};

const DIFF_LABEL: Record<Question['difficulty'], string> = {
  easy: '基础',
  medium: '进阶',
  hard: '综合',
};

function formatDurationClock(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatReadableElapsed(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins === 0) return `${secs} 秒`;
  return `${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
}

function formatShortDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function mapSourcePreset(preset: ExamSourcePreset): {
  origin: ExamOriginFilter;
  pool: ExamPoolFilter;
} {
  if (preset === 'book') return { origin: 'book', pool: 'all' };
  if (preset === 'needs_review') return { origin: 'all', pool: 'needs_review' };
  if (preset === 'unmarked') return { origin: 'all', pool: 'unmarked' };
  return { origin: 'all', pool: 'all' };
}

export function ExamPanel({
  courseId,
  courseTitle,
  chapters,
  sources,
  readOnlyDemo = false,
  onJump,
  onDrillChapterInQuiz,
  onExamOrMasteryChanged,
}: {
  courseId: string;
  courseTitle: string;
  chapters: Chapter[];
  sources?: Source[];
  readOnlyDemo?: boolean;
  onJump: (c: Citation) => void;
  onDrillChapterInQuiz: (chapterId: string, filter: 'needs_review' | 'all') => void;
  onExamOrMasteryChanged?: () => Promise<void> | void;
}) {
  const [stage, setStage] = useState<ExamStage>('config');

  // Loaded course questions, mastery, history & analytics
  const [questions, setQuestions] = useState<Question[]>([]);
  const [masteryMap, setMasteryMap] = useState<Record<string, QuestionMasteryEntry>>({});
  const [localActivityEvents, setLocalActivityEvents] = useState<StudyActivityEvent[]>([]);
  const [examHistory, setExamHistory] = useState<ExamSessionRecord[]>([]);
  const [serverAnalytics, setServerAnalytics] = useState<CourseStudyAnalytics | null>(null);
  const [loadingInit, setLoadingInit] = useState(true);

  // Stage 1: Paper Configuration State
  const [scopeMode, setScopeMode] = useState<'all' | 'selected'>('all');
  const [selectedChapterIds, setSelectedChapterIds] = useState<string[]>([]);
  const [sourcePreset, setSourcePreset] = useState<ExamSourcePreset>('all');
  const [countPreset, setCountPreset] = useState<5 | 10 | 15 | 20 | 'custom'>(10);
  const [customCount, setCustomCount] = useState<number>(12);
  // 0 = unlimited; 30 | 60 | 90 = timed countdown minutes
  const [durationChoice, setDurationChoice] = useState<0 | 30 | 60 | 90>(30);
  const [generating, setGenerating] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  // Stage 2: Immersive Answering State
  const [activePaper, setActivePaper] = useState<ExamPaper | null>(null);
  const [activeUnlimited, setActiveUnlimited] = useState(false);
  const [startedAtIso, setStartedAtIso] = useState<string>('');
  const [startedAtMs, setStartedAtMs] = useState<number>(0);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [userAnswers, setUserAnswers] = useState<Record<string, string>>({});
  const [flaggedMap, setFlaggedMap] = useState<Record<string, boolean>>({});
  const [currentOrder, setCurrentOrder] = useState<number>(1);
  const [zoomedStemImage, setZoomedStemImage] = useState<{ url: string; title: string } | null>(
    null,
  );

  // Stage 3: Diagnostic Review & Persistence State
  const [submittedAtIso, setSubmittedAtIso] = useState<string>('');
  const [submissionId, setSubmissionId] = useState<string>('');
  const [manualOutcomes, setManualOutcomes] = useState<
    Record<string, Exclude<ExamOutcome, 'pending_review'>>
  >({});
  const [syncMastery, setSyncMastery] = useState<boolean>(true);
  const [submittingRecord, setSubmittingRecord] = useState(false);
  const [savedSessionInfo, setSavedSessionInfo] = useState<{
    examId: string;
    syncedCount: number;
    masterySynced: boolean;
  } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [deletingExamId, setDeletingExamId] = useState<string | null>(null);

  // Dedicated print state (`blank_paper` | `answer_key` | `combined`)
  const [printPaper, setPrintPaper] = useState<ExamPaper | null>(null);
  const [printMode, setPrintMode] = useState<ExamMarkdownMode>('blank_paper');

  const unitLabel = useMemo(() => {
    const pdfCount = (sources ?? []).filter(
      (s) => s.kind === 'pdf' && s.contentMode !== 'answer_key',
    ).length;
    return pdfCount >= 2 ? '节' : '章';
  }, [sources]);

  const chapterTitleById = useMemo(() => {
    const out: Record<string, string> = {};
    for (const ch of chapters) {
      out[ch.id] = formatChapterBreadcrumb(ch);
    }
    return out;
  }, [chapters]);

  const chapterKindById = useMemo(
    () => new Map(chapters.map((c) => [c.id, c.kind ?? ('lecture' as const)])),
    [chapters],
  );

  const loadWorkspaceData = useCallback(async () => {
    setLoadingInit(true);
    try {
      const tz = -new Date().getTimezoneOffset();
      const ianaTz =
        typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || '' : '';
      if (readOnlyDemo) {
        const qRes = await fetch(`/api/courses/${encodeURIComponent(courseId)}?view=questions`);
        const qData = qRes.ok
          ? ((await qRes.json()) as { questions?: Question[] })
          : { questions: [] };
        setQuestions(qData.questions ?? []);
        setMasteryMap(loadLocalMasteryMap(courseId));
        setLocalActivityEvents(loadLocalStudyActivity(courseId));
        setExamHistory(loadLocalExamRecords(courseId));
        setServerAnalytics(null);
      } else {
        const anParams = new URLSearchParams({
          days: String(DEFAULT_HEATMAP_DAYS),
          tzOffsetMinutes: String(tz),
        });
        if (ianaTz) anParams.set('timeZone', ianaTz);
        const [qRes, exRes, anRes] = await Promise.all([
          fetch(`/api/courses/${encodeURIComponent(courseId)}?view=questions`),
          fetch(`/api/courses/${encodeURIComponent(courseId)}/exams`),
          fetch(`/api/courses/${encodeURIComponent(courseId)}/analytics?${anParams.toString()}`),
        ]);
        if (qRes.ok) {
          const qData = (await qRes.json()) as {
            questions?: Question[];
            mastery?: Record<string, QuestionMasteryEntry>;
          };
          setQuestions(qData.questions ?? []);
          setMasteryMap(qData.mastery ?? {});
        }
        if (exRes.ok) {
          const exData = (await exRes.json()) as { exams?: ExamSessionRecord[] };
          setExamHistory(exData.exams ?? []);
        }
        if (anRes.ok) {
          const anData = (await anRes.json()) as CourseStudyAnalytics;
          setServerAnalytics(anData);
        }
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingInit(false);
    }
  }, [courseId, readOnlyDemo]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Cross-tab localStorage sync in read-only demo
  useEffect(() => {
    if (!readOnlyDemo) return;
    const mKey = getLocalMasteryStorageKey(courseId);
    const eKey = getLocalExamsStorageKey(courseId);
    const aKey = getLocalActivityStorageKey(courseId);
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === mKey || e.key === eKey || e.key === aKey) {
        setMasteryMap(loadLocalMasteryMap(courseId));
        setLocalActivityEvents(loadLocalStudyActivity(courseId));
        setExamHistory(loadLocalExamRecords(courseId));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [courseId, readOnlyDemo]);

  const effectiveAnalytics = useMemo<CourseStudyAnalytics>(() => {
    if (!readOnlyDemo && serverAnalytics) {
      return serverAnalytics;
    }
    const ianaTz =
      typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined;
    return computeStudyAnalytics({
      chapters,
      questions,
      masteryRecords: masteryMap,
      ...(localActivityEvents.length > 0 ? { activityEvents: localActivityEvents } : {}),
      currentMasteryMap: masteryMap,
      examRecords: examHistory,
      days: DEFAULT_HEATMAP_DAYS,
      timeZone: ianaTz,
    });
  }, [
    readOnlyDemo,
    serverAnalytics,
    chapters,
    questions,
    masteryMap,
    localActivityEvents,
    examHistory,
  ]);

  const questionCountByChapter = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of questions) {
      map.set(q.chapterId, (map.get(q.chapterId) ?? 0) + 1);
    }
    return map;
  }, [questions]);

  const scopedQuestions = useMemo(() => {
    if (scopeMode === 'all') return questions;
    if (selectedChapterIds.length === 0) return [];
    const set = new Set(selectedChapterIds);
    return questions.filter((q) => set.has(q.chapterId));
  }, [questions, scopeMode, selectedChapterIds]);

  const presetCandidateCounts = useMemo(() => {
    const bookList = scopedQuestions.filter(
      (q) => resolveQuestionOrigin(q, chapterKindById.get(q.chapterId)) === 'book',
    );
    const needsReviewList = filterQuestionsByMastery(scopedQuestions, masteryMap, 'needs_review');
    const unmarkedList = filterQuestionsByMastery(scopedQuestions, masteryMap, 'unmarked');
    return {
      all: scopedQuestions.length,
      book: bookList.length,
      needs_review: needsReviewList.length,
      unmarked: unmarkedList.length,
    };
  }, [scopedQuestions, chapterKindById, masteryMap]);

  const availableCandidateCount = presetCandidateCounts[sourcePreset];
  const resolvedTargetCount = useMemo(() => {
    const raw = countPreset === 'custom' ? customCount : countPreset;
    return Math.min(60, Math.max(1, Math.floor(Number.isFinite(raw) ? raw : 10)));
  }, [countPreset, customCount]);

  // Countdown / elapsed clock while in 'taking' stage
  const finishExamRef = useRef<() => void>(() => undefined);

  const handleFinishTaking = useCallback(() => {
    if (!activePaper) return;
    const now = Date.now();
    const finalElapsed =
      startedAtMs > 0 ? Math.max(1, Math.round((now - startedAtMs) / 1000)) : elapsedSec;
    setElapsedSec(finalElapsed);
    setSubmittedAtIso(new Date(now).toISOString());
    setSubmissionId(`sub_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`);
    setManualOutcomes({});
    setSavedSessionInfo(null);
    setSubmitError(null);
    setPrintPaper(activePaper);
    setStage('review');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [activePaper, startedAtMs, elapsedSec]);

  useEffect(() => {
    finishExamRef.current = handleFinishTaking;
  }, [handleFinishTaking]);

  useEffect(() => {
    if (stage !== 'taking' || !activePaper || startedAtMs <= 0) return;
    const tick = () => {
      const sec = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
      setElapsedSec(sec);
      if (!activeUnlimited) {
        const limitSec = activePaper.durationMinutes * 60;
        if (sec >= limitSec) {
          finishExamRef.current();
        }
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [stage, activePaper, startedAtMs, activeUnlimited]);

  const handlePickWeakestThree = () => {
    const weakIds = effectiveAnalytics.weakChapters.slice(0, 3).map((c) => c.chapterId);
    const fallbackIds = chapters
      .filter((c) => (questionCountByChapter.get(c.id) ?? 0) > 0)
      .slice(0, 3)
      .map((c) => c.id);
    const picked = weakIds.length > 0 ? weakIds : fallbackIds;
    setScopeMode('selected');
    setSelectedChapterIds(picked);
    setConfigError(null);
    setConfigNotice(
      weakIds.length > 0
        ? `已自动勾选最薄弱的 ${weakIds.length} 个${unitLabel}。`
        : `当前暂无错题记录，已默认选中前 ${picked.length} 个有题${unitLabel}。`,
    );
  };

  const buildPaperFromOptions = async (overrideOpts?: {
    chapterIds?: string[];
    count?: number;
    preset?: ExamSourcePreset;
  }): Promise<ExamPaper> => {
    const effectiveChapterIds =
      overrideOpts?.chapterIds ?? (scopeMode === 'selected' ? selectedChapterIds : undefined);
    const { origin, pool } = mapSourcePreset(overrideOpts?.preset ?? sourcePreset);
    const count = overrideOpts?.count ?? resolvedTargetCount;
    const effectiveDuration =
      durationChoice > 0 ? durationChoice : Math.min(180, Math.max(15, count * 3));

    if (!readOnlyDemo) {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/exams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate',
          chapterIds: effectiveChapterIds?.length ? effectiveChapterIds : undefined,
          origin,
          pool,
          count,
          durationMinutes: effectiveDuration,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        paper?: ExamPaper;
        error?: string;
      };
      if (!res.ok || !data.paper) {
        throw new Error(data.error || '生成模拟试卷失败');
      }
      return data.paper;
    }

    return generateMockExamPaper({
      courseId,
      courseTitle,
      chapters,
      questions,
      masteryMap,
      chapterIds: effectiveChapterIds?.length ? effectiveChapterIds : undefined,
      origin,
      pool,
      count,
      durationMinutes: effectiveDuration,
    });
  };

  const launchTakingWithPaper = (paper: ExamPaper, unlimited: boolean) => {
    if (paper.questions.length === 0) {
      setConfigError('所选范围与来源下没有可用题目，请调整章节范围或题源筛选。');
      return;
    }
    const now = Date.now();
    setActivePaper(paper);
    setPrintPaper(paper);
    setActiveUnlimited(unlimited);
    setStartedAtMs(now);
    setStartedAtIso(new Date(now).toISOString());
    setElapsedSec(0);
    setUserAnswers({});
    setFlaggedMap({});
    setCurrentOrder(1);
    setManualOutcomes({});
    setSavedSessionInfo(null);
    setSubmitError(null);
    setStage('taking');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleStartExam = async (overrideOpts?: {
    chapterIds?: string[];
    count?: number;
    preset?: ExamSourcePreset;
  }) => {
    if (generating) return;
    if (!overrideOpts && scopeMode === 'selected' && selectedChapterIds.length === 0) {
      setConfigError(`请至少勾选 1 个${unitLabel}，或切换回「全课」。`);
      return;
    }
    setGenerating(true);
    setConfigError(null);
    setConfigNotice(null);
    try {
      const paper = await buildPaperFromOptions(overrideOpts);
      launchTakingWithPaper(paper, durationChoice === 0);
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const triggerPaperPrint = (paper: ExamPaper, mode: ExamMarkdownMode) => {
    flushSync(() => {
      setPrintPaper(paper);
      setPrintMode(mode);
    });
    window.print();
  };

  const handleDirectGenerateAndPrint = async () => {
    if (generating) return;
    if (scopeMode === 'selected' && selectedChapterIds.length === 0) {
      setConfigError(`请至少勾选 1 个${unitLabel}，或切换回「全课」。`);
      return;
    }
    setGenerating(true);
    setConfigError(null);
    setConfigNotice(null);
    try {
      const paper = await buildPaperFromOptions();
      if (paper.questions.length === 0) {
        setConfigError('所选范围下没有可打印的题目，请调整组卷条件。');
        return;
      }
      triggerPaperPrint(paper, 'combined');
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadPaperMarkdown = (paper: ExamPaper, mode: ExamMarkdownMode) => {
    const md = exportExamPaperToMarkdown(paper, mode);
    const safeName =
      (courseTitle || courseId).replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40) || courseId;
    const suffix =
      mode === 'blank_paper'
        ? '_空白模拟卷.md'
        : mode === 'answer_key'
          ? '_模拟卷参考答案.md'
          : '_模拟卷含答案解析.md';
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}${suffix}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // Live graded submission in Stage 3 ('review')
  const responseInputs = useMemo<ExamQuestionResponseInput[]>(() => {
    if (!activePaper) return [];
    return activePaper.questions.map((q) => ({
      questionId: q.questionId,
      userAnswer: userAnswers[q.questionId],
      ...(manualOutcomes[q.questionId] ? { manualOutcome: manualOutcomes[q.questionId] } : {}),
    }));
  }, [activePaper, userAnswers, manualOutcomes]);

  const liveGraded = useMemo(() => {
    if (!activePaper || stage !== 'review') return null;
    return gradeExamSubmission(activePaper, responseInputs, {
      startedAt: startedAtIso || activePaper.createdAt,
      submittedAt: submittedAtIso || new Date().toISOString(),
      elapsedSec,
      chapterTitleById,
      submissionId: submissionId || undefined,
      masterySynced: syncMastery,
    });
  }, [
    activePaper,
    stage,
    responseInputs,
    startedAtIso,
    submittedAtIso,
    elapsedSec,
    chapterTitleById,
    submissionId,
    syncMastery,
  ]);

  const handleSaveExamResult = async () => {
    if (!activePaper || !liveGraded || submittingRecord || savedSessionInfo) return;
    if (liveGraded.pendingReviewCount > 0) {
      setSubmitError(
        `尚有 ${liveGraded.pendingReviewCount} 道主观或待复核题未手动判定，请逐题点击「对 / 半对 / 错」确认后再提交保存。`,
      );
      return;
    }
    setSubmittingRecord(true);
    setSubmitError(null);
    try {
      if (!readOnlyDemo) {
        const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'submit',
            paperId: activePaper.id,
            submissionId: submissionId || undefined,
            responses: responseInputs,
            startedAt: startedAtIso || activePaper.createdAt,
            submittedAt: submittedAtIso || new Date().toISOString(),
            elapsedSec,
            syncMastery,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          record?: ExamSessionRecord;
          syncedMasteryCount?: number;
          error?: string;
        };
        if (!res.ok || !data.record) {
          throw new Error(data.error || '提交保存模考记录失败');
        }
        setSavedSessionInfo({
          examId: data.record.id,
          syncedCount: data.syncedMasteryCount ?? 0,
          masterySynced: Boolean(data.record.masterySynced),
        });
        await loadWorkspaceData();
        await onExamOrMasteryChanged?.();
        return;
      }

      // Read-only demo localStorage persistence path (strictly gated on readOnlyDemo)
      const localRes = appendLocalExamSession({
        courseId,
        record: liveGraded.record,
        syncMastery,
        questions,
      });
      setExamHistory(localRes.records);
      setMasteryMap(localRes.masteryMap);
      setLocalActivityEvents(loadLocalStudyActivity(courseId));
      setSavedSessionInfo({
        examId: liveGraded.record.id,
        syncedCount: localRes.syncedMasteryCount,
        masterySynced: syncMastery,
      });
      await onExamOrMasteryChanged?.();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingRecord(false);
    }
  };

  const handleDeleteExamRecord = async (examId: string) => {
    if (deletingExamId) return;
    setDeletingExamId(examId);
    try {
      if (readOnlyDemo) {
        const next = deleteLocalExamRecord(courseId, examId);
        setExamHistory(next);
        return;
      }
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/exams?examId=${encodeURIComponent(examId)}`,
        { method: 'DELETE' },
      );
      if (res.ok) {
        await loadWorkspaceData();
        await onExamOrMasteryChanged?.();
      }
    } finally {
      setDeletingExamId(null);
    }
  };

  const jumpToExamQuestion = (order: number) => {
    setCurrentOrder(order);
    if (typeof document !== 'undefined') {
      const el = document.getElementById(`exam-q-${order}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const toggleQuestionFlag = (questionId: string) => {
    setFlaggedMap((prev) => ({ ...prev, [questionId]: !prev[questionId] }));
  };

  const answeredInTakingCount = useMemo(() => {
    if (!activePaper) return 0;
    return activePaper.questions.filter((q) => (userAnswers[q.questionId] ?? '').trim().length > 0)
      .length;
  }, [activePaper, userAnswers]);

  const flaggedInTakingCount = useMemo(() => {
    if (!activePaper) return 0;
    return activePaper.questions.filter((q) => Boolean(flaggedMap[q.questionId])).length;
  }, [activePaper, flaggedMap]);

  const remainingSec = useMemo(() => {
    if (!activePaper || activeUnlimited) return null;
    return Math.max(0, activePaper.durationMinutes * 60 - elapsedSec);
  }, [activePaper, activeUnlimited, elapsedSec]);

  const renderExamHistoryList = () => (
    <section
      className="surface-sheet stack no-print"
      style={{ gap: 12, padding: '16px 20px' }}
      aria-label="本课历史模考成绩列表"
      data-testid="exam-history-section"
    >
      <div className="row-between">
        <div className="row" style={{ gap: 8 }}>
          <strong style={{ fontSize: 14.5 }}>历史模考记录</strong>
          <span className="tag mono num">{examHistory.length} 场</span>
        </div>
        {readOnlyDemo && (
          <span className="muted" style={{ fontSize: 12 }}>
            当前记录保存在本机浏览器
          </span>
        )}
      </div>

      {examHistory.length === 0 ? (
        <div className="muted" style={{ fontSize: 13 }}>
          暂无历史模考成绩。完成交卷自评并点击保存后，历次得分与薄弱章趋势将记录于此。
        </div>
      ) : (
        <div className="stack" style={{ gap: 8 }} data-testid="exam-history-list">
          {examHistory.map((rec) => (
            <div
              key={rec.id}
              className="row-between"
              style={{
                padding: '10px 14px',
                borderRadius: 6,
                border: '1px solid var(--line)',
                background: 'var(--bg)',
                gap: 10,
              }}
              data-testid="exam-history-item"
            >
              <div className="stack" style={{ gap: 3, minWidth: 0 }}>
                <div className="row" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 13.5, color: 'var(--ink)' }}>{rec.title}</strong>
                  <span
                    className={
                      rec.scorePercent >= 80
                        ? 'tag tag-green mono num'
                        : rec.scorePercent >= 60
                          ? 'tag tag-brand mono num'
                          : 'tag tag-amber mono num'
                    }
                  >
                    {rec.earnedPoints}/{rec.totalPoints} 分 ({rec.scorePercent}%)
                  </span>
                  {rec.masterySynced && <span className="tag tag-brand">已同步错题本</span>}
                </div>
                <div className="muted mono num" style={{ fontSize: 12 }}>
                  {formatShortDateTime(rec.submittedAt)} · 对 {rec.correctCount} / 半对{' '}
                  {rec.partialCount} / 错 {rec.wrongCount} / 未答 {rec.unansweredCount} · 用时{' '}
                  {formatReadableElapsed(rec.elapsedSec)}
                </div>
              </div>

              {!readOnlyDemo && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                  disabled={deletingExamId === rec.id}
                  onClick={() => void handleDeleteExamRecord(rec.id)}
                  data-testid="exam-history-delete-btn"
                >
                  删除
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );

  const paperForPrint = printPaper ?? activePaper;

  return (
    <div className="page-wrap stack" style={{ maxWidth: 1080, gap: 16 }}>
      {/* ==================== DEDICATED WHITE-PAPER @MEDIA PRINT SHEET ==================== */}
      {paperForPrint && (
        <div className="print-only" data-testid="exam-print-sheet">
          {(printMode === 'blank_paper' || printMode === 'combined') && (
            <div>
              <div className="print-doc-head">
                <h1>{paperForPrint.title}</h1>
                <p>
                  总题数：{paperForPrint.questionCount} 题 · 总分：{paperForPrint.totalPoints} 分 ·
                  建议用时：{paperForPrint.durationMinutes} 分钟
                </p>
                <p style={{ marginTop: 6 }}>
                  姓名：________________ &nbsp;&nbsp; 日期：________________ &nbsp;&nbsp;
                  得分：______ / {paperForPrint.totalPoints}
                </p>
              </div>

              {paperForPrint.questions.map((q) => (
                <article key={`print-blank-${q.questionId}`} className="quiz-item stack">
                  <div className="row-between">
                    <strong>
                      第 {q.order} 题 [{TYPE_LABEL[q.type]} · {DIFF_LABEL[q.difficulty]} ·{' '}
                      {q.points} 分]
                    </strong>
                    {q.chapterTitle && <span className="muted">{q.chapterTitle}</span>}
                  </div>
                  <div style={{ fontSize: '12.5pt', lineHeight: 1.7 }}>
                    <MathText text={q.stem} />
                  </div>
                  {q.stemImageIds && q.stemImageIds.length > 0 && (
                    <div className="quiz-stem-figures">
                      {q.stemImageIds.map((imgId, idx) => (
                        <img
                          key={imgId}
                          src={`/api/courses/${encodeURIComponent(courseId)}/question-images/${encodeURIComponent(imgId)}`}
                          alt={`题图 ${idx + 1}`}
                          className="quiz-stem-figure-img"
                        />
                      ))}
                    </div>
                  )}
                  {q.type === 'choice' && q.options?.length ? (
                    <div className="stack" style={{ gap: 6, marginTop: 4 }}>
                      {q.options.map((opt, oi) => (
                        <div key={oi}>
                          <MathText text={opt} />
                        </div>
                      ))}
                      <div style={{ marginTop: 6 }}>
                        作答：（ &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; ）
                      </div>
                    </div>
                  ) : q.type === 'fill_blank' ? (
                    <div style={{ marginTop: 10 }}>
                      作答：____________________________________________
                    </div>
                  ) : (
                    <div className="exam-print-blank-space" />
                  )}
                </article>
              ))}
            </div>
          )}

          {(printMode === 'answer_key' || printMode === 'combined') && (
            <div
              style={
                printMode === 'combined'
                  ? { breakBefore: 'page', pageBreakBefore: 'always' }
                  : undefined
              }
            >
              <div className="print-doc-head">
                <h1>{paperForPrint.title} · 参考答案与解析</h1>
                <p>
                  共 {paperForPrint.questionCount} 题 · 总分 {paperForPrint.totalPoints} 分
                </p>
              </div>

              {paperForPrint.questions.map((q) => (
                <article key={`print-ans-${q.questionId}`} className="quiz-item stack">
                  <div className="row-between">
                    <strong>
                      第 {q.order} 题 {q.sourceNumber ? `（${q.sourceNumber}）` : ''} [{q.points}{' '}
                      分]
                    </strong>
                    {q.chapterTitle && <span className="muted">{q.chapterTitle}</span>}
                  </div>
                  <div>
                    <strong>参考答案：</strong>
                    {q.answer.trim() ? (
                      <MathText text={q.answer} />
                    ) : (
                      <span className="muted">（原书未附标准答案）</span>
                    )}
                  </div>
                  {q.explanation.trim() && (
                    <div>
                      <strong>解析：</strong>
                      <MathText text={q.explanation} />
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ==================== STAGE 1: MOCK EXAM CONFIGURATION ==================== */}
      {stage === 'config' && (
        <div className="stack no-print" style={{ gap: 16 }} data-testid="exam-config-view">
          {!loadingInit && questions.length > 0 && (
            <CourseWeakChaptersCard
              analytics={effectiveAnalytics}
              unitLabel={unitLabel}
              onDrillChapter={onDrillChapterInQuiz}
              onMockExamChapters={(chIds, suggestedCount) => {
                setScopeMode('selected');
                setSelectedChapterIds(chIds);
                if (suggestedCount) {
                  if (
                    suggestedCount === 5 ||
                    suggestedCount === 10 ||
                    suggestedCount === 15 ||
                    suggestedCount === 20
                  ) {
                    setCountPreset(suggestedCount);
                  } else {
                    setCountPreset('custom');
                    setCustomCount(suggestedCount);
                  }
                }
                void handleStartExam({
                  chapterIds: chIds,
                  count: suggestedCount,
                  preset: 'all',
                });
              }}
            />
          )}

          <section className="surface-sheet stack" style={{ gap: 16, padding: '20px 22px' }}>
            <div className="row-between" style={{ gap: 12 }}>
              <div>
                <h2 style={{ fontSize: 17, fontWeight: 700 }}>定时模拟组卷工作台</h2>
                <p className="muted" style={{ margin: '3px 0 0', fontSize: 13 }}>
                  从本课已生成题库按{unitLabel}
                  均衡抽样去重组卷；作答期全程屏蔽答案与讲义，支持考前白底打印空白卷与解析卷。
                </p>
              </div>
              <span className="tag tag-brand mono num">
                可用题池 {availableCandidateCount} / {questions.length} 题
              </span>
            </div>

            {loadingInit ? (
              <div className="muted">正在加载课程题库与学情统计…</div>
            ) : questions.length === 0 ? (
              <div className="notice-strip notice-amber">
                <span>当前课程尚无可用题目，请先完成章节构建后再来组卷模考。</span>
              </div>
            ) : (
              <>
                {/* 1. Scope selector */}
                <div className="field">
                  <div className="row-between">
                    <label>1. 考查范围</label>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{
                        height: 25,
                        padding: '0 8px',
                        fontSize: 12,
                        color: 'var(--brand-ink)',
                      }}
                      onClick={handlePickWeakestThree}
                      data-testid="exam-pick-weakest-3-btn"
                    >
                      一键选中「最薄弱 3 {unitLabel}」
                    </button>
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <div className="segmented" role="radiogroup" aria-label="模考范围">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={scopeMode === 'all'}
                        className={`seg-btn${scopeMode === 'all' ? ' active' : ''}`}
                        onClick={() => {
                          setScopeMode('all');
                          setConfigNotice(null);
                          setConfigError(null);
                        }}
                        data-testid="exam-scope-all"
                      >
                        <span>全课均衡抽题</span>
                        <span className="seg-count">{chapters.length}</span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={scopeMode === 'selected'}
                        className={`seg-btn${scopeMode === 'selected' ? ' active' : ''}`}
                        onClick={() => {
                          setScopeMode('selected');
                          if (selectedChapterIds.length === 0) {
                            setSelectedChapterIds(
                              chapters
                                .filter((c) => (questionCountByChapter.get(c.id) ?? 0) > 0)
                                .map((c) => c.id),
                            );
                          }
                        }}
                        data-testid="exam-scope-selected"
                      >
                        <span>多选{unitLabel}</span>
                        {scopeMode === 'selected' && (
                          <span className="seg-count">{selectedChapterIds.length}</span>
                        )}
                      </button>
                    </div>
                  </div>

                  {scopeMode === 'selected' && (
                    <div
                      className="chapter-pick-list"
                      style={{ marginTop: 6 }}
                      data-testid="exam-chapter-checklist"
                    >
                      <div className="chapter-pick-group-head">
                        <span>
                          已选 {selectedChapterIds.length} / {chapters.length} {unitLabel}
                        </span>
                        <div className="row" style={{ gap: 8 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ height: 22, padding: '0 6px', fontSize: 11.5 }}
                            onClick={() =>
                              setSelectedChapterIds(
                                chapters
                                  .filter((c) => (questionCountByChapter.get(c.id) ?? 0) > 0)
                                  .map((c) => c.id),
                              )
                            }
                          >
                            全选有题{unitLabel}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ height: 22, padding: '0 6px', fontSize: 11.5 }}
                            onClick={() => setSelectedChapterIds([])}
                          >
                            清空
                          </button>
                        </div>
                      </div>
                      {chapters.map((ch, idx) => {
                        const qCnt = questionCountByChapter.get(ch.id) ?? 0;
                        const checked = selectedChapterIds.includes(ch.id);
                        return (
                          <label key={ch.id} className="chapter-pick-row">
                            <span className="row" style={{ gap: 8, minWidth: 0 }}>
                              <input
                                type="checkbox"
                                style={{ accentColor: 'var(--brand)' }}
                                checked={checked}
                                onChange={(e) => {
                                  const nextChecked = e.target.checked;
                                  setSelectedChapterIds((prev) =>
                                    nextChecked
                                      ? [...new Set([...prev, ch.id])]
                                      : prev.filter((x) => x !== ch.id),
                                  );
                                }}
                                data-testid={`exam-chapter-check-${ch.id}`}
                              />
                              <span className="mono muted num" style={{ fontSize: 11.5 }}>
                                {String(idx + 1).padStart(2, '0')}
                              </span>
                              <span style={{ fontWeight: checked ? 600 : 400 }}>
                                {formatChapterBreadcrumb(ch)}
                              </span>
                            </span>
                            <span className="mono muted num" style={{ fontSize: 12 }}>
                              {qCnt} 题
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 2. Source / Pool selector */}
                <div className="field">
                  <label>2. 题目来源筛选</label>
                  <div className="row" style={{ gap: 6 }} role="radiogroup" aria-label="题目来源">
                    {(
                      [
                        ['all', '全部题目', presetCandidateCounts.all],
                        ['book', '仅原书习题', presetCandidateCounts.book],
                        ['needs_review', '仅错题与待复习', presetCandidateCounts.needs_review],
                        ['unmarked', '仅未做新题', presetCandidateCounts.unmarked],
                      ] as const
                    ).map(([key, label, cnt]) => (
                      <button
                        key={key}
                        type="button"
                        role="radio"
                        aria-checked={sourcePreset === key}
                        className={`filter-chip${sourcePreset === key ? ' active' : ''}`}
                        onClick={() => setSourcePreset(key)}
                        data-testid={`exam-source-${key}`}
                      >
                        <span>{label}</span>
                        <span className="mono num muted" style={{ fontSize: 11.5 }}>
                          {cnt}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* 3. Question count & 4. Countdown duration */}
                <div className="grid-2">
                  <div className="field">
                    <label>3. 抽题数量</label>
                    <div className="row" style={{ gap: 8 }}>
                      <div className="segmented" role="radiogroup" aria-label="抽题数量">
                        {([5, 10, 15, 20, 'custom'] as const).map((opt) => (
                          <button
                            key={String(opt)}
                            type="button"
                            role="radio"
                            aria-checked={countPreset === opt}
                            className={`seg-btn${countPreset === opt ? ' active' : ''}`}
                            onClick={() => setCountPreset(opt)}
                            data-testid={`exam-count-${opt}`}
                          >
                            {opt === 'custom' ? '自定义' : `${opt} 题`}
                          </button>
                        ))}
                      </div>
                      {countPreset === 'custom' && (
                        <input
                          type="number"
                          min={1}
                          max={60}
                          className="input mono num"
                          style={{ width: 78, height: 32 }}
                          aria-label="自定义题量（1-60）"
                          value={customCount}
                          onChange={(e) =>
                            setCustomCount(
                              Math.min(
                                60,
                                Math.max(1, Number.parseInt(e.target.value || '1', 10) || 1),
                              ),
                            )
                          }
                          data-testid="exam-custom-count-input"
                        />
                      )}
                    </div>
                  </div>

                  <div className="field">
                    <label>4. 考试倒计时</label>
                    <div className="segmented" role="radiogroup" aria-label="考试倒计时">
                      {(
                        [
                          [0, '不限时'],
                          [30, '30 分钟'],
                          [60, '60 分钟'],
                          [90, '90 分钟'],
                        ] as const
                      ).map(([mins, label]) => (
                        <button
                          key={mins}
                          type="button"
                          role="radio"
                          aria-checked={durationChoice === mins}
                          className={`seg-btn${durationChoice === mins ? ' active' : ''}`}
                          onClick={() => setDurationChoice(mins)}
                          data-testid={`exam-duration-${mins}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {configNotice && (
                  <div className="notice-strip notice-brand">
                    <span>{configNotice}</span>
                  </div>
                )}

                {configError && (
                  <div className="notice-strip notice-danger" data-testid="exam-config-error">
                    <span>{configError}</span>
                  </div>
                )}

                <div
                  className="row-between"
                  style={{ paddingTop: 10, borderTop: '1px solid var(--line)' }}
                >
                  <span className="muted num" style={{ fontSize: 12.5 }}>
                    {availableCandidateCount === 0
                      ? '当前条件下暂无候选题目，请调整范围或来源'
                      : `预计抽取 ${Math.min(resolvedTargetCount, availableCandidateCount)} 题 · 选择/填空自动初判，主观题交卷后对照解析自评`}
                  </span>
                  <div className="row" style={{ gap: 10 }}>
                    <button
                      type="button"
                      className="btn"
                      disabled={generating || availableCandidateCount === 0}
                      onClick={() => void handleDirectGenerateAndPrint()}
                      data-testid="exam-direct-print-btn"
                    >
                      <IconPrint />
                      <span>直接打印空白考卷 + 答案卷</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={generating || availableCandidateCount === 0}
                      onClick={() => void handleStartExam()}
                      data-testid="exam-start-btn"
                    >
                      {generating ? '正在组卷…' : '开始模考'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>

          {renderExamHistoryList()}
        </div>
      )}

      {/* ==================== STAGE 2: IMMERSIVE ANSWERING (ZERO SPOILERS) ==================== */}
      {stage === 'taking' && activePaper && (
        <div className="stack no-print" style={{ gap: 16 }} data-testid="exam-taking-view">
          <div className="exam-sticky-bar" data-testid="exam-taking-header">
            <div className="row" style={{ gap: 12 }}>
              <div
                className={`exam-timer-pill${
                  remainingSec !== null && remainingSec <= 300 ? ' is-urgent' : ''
                }`}
                data-testid="exam-timer-display"
              >
                <IconClock />
                <span>
                  {remainingSec !== null
                    ? `剩余 ${formatDurationClock(remainingSec)}`
                    : `不限时 · 已用 ${formatDurationClock(elapsedSec)}`}
                </span>
              </div>
              <strong style={{ fontSize: 14.5 }}>{activePaper.title}</strong>
            </div>

            <div className="row" style={{ gap: 12 }}>
              <span
                className="mono muted num"
                style={{ fontSize: 13 }}
                data-testid="exam-progress-text"
              >
                已答 {answeredInTakingCount} / {activePaper.questionCount} 题
                {flaggedInTakingCount > 0 ? ` · 存疑 ${flaggedInTakingCount}` : ''}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setStage('config')}
                data-testid="exam-exit-taking-btn"
              >
                退出重配
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleFinishTaking}
                data-testid="exam-submit-paper-btn"
              >
                交卷自评
              </button>
            </div>
          </div>

          <div className="exam-taking-layout">
            {/* Left: Pure Question Stems & Inputs (ZERO answers/explanations/notes!) */}
            <div className="stack" style={{ gap: 14 }} data-testid="exam-questions-column">
              {activePaper.questions.map((q) => {
                const val = userAnswers[q.questionId] ?? '';
                const isFlagged = Boolean(flaggedMap[q.questionId]);
                const isCurrent = currentOrder === q.order;
                const stemImages = q.stemImageIds ?? [];

                return (
                  <article
                    key={q.questionId}
                    id={`exam-q-${q.order}`}
                    className={`quiz-item stack${isCurrent ? ' is-highlighted' : ''}`}
                    style={{ gap: 12 }}
                    onClick={() => setCurrentOrder(q.order)}
                    data-testid="exam-taking-question-card"
                  >
                    <div className="row-between" style={{ gap: 8 }}>
                      <div className="row" style={{ gap: 7 }}>
                        <span className="mono num" style={{ fontSize: 13, fontWeight: 700 }}>
                          第 {q.order} 题
                        </span>
                        <span className="tag tag-brand">{TYPE_LABEL[q.type]}</span>
                        <span className="tag">{DIFF_LABEL[q.difficulty]}</span>
                        <span className="tag mono num">{q.points} 分</span>
                        {q.variantOfQuestionId && (
                          <span className="tag tag-brand">
                            原题变式{q.variantOfLabel ? ` · ${q.variantOfLabel}` : ''}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        aria-pressed={isFlagged}
                        className={`exam-flag-btn${isFlagged ? ' is-flagged' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleQuestionFlag(q.questionId);
                        }}
                        data-testid="exam-flag-btn"
                      >
                        <IconFlag />
                        <span>{isFlagged ? '已标旗存疑' : '标旗存疑'}</span>
                      </button>
                    </div>

                    <div style={{ fontSize: 15.5, fontWeight: 550, lineHeight: 1.72 }}>
                      <MathText text={q.stem} />
                    </div>

                    {stemImages.length > 0 && (
                      <div className="quiz-stem-figures" data-testid="exam-stem-images">
                        {stemImages.map((imgId, imgIdx) => {
                          const url = `/api/courses/${encodeURIComponent(courseId)}/question-images/${encodeURIComponent(imgId)}`;
                          return (
                            <button
                              key={imgId}
                              type="button"
                              className="quiz-stem-figure-btn"
                              title="点击放大查看题图"
                              onClick={(e) => {
                                e.stopPropagation();
                                setZoomedStemImage({
                                  url,
                                  title: `第 ${q.order} 题 · 题图 ${imgIdx + 1}`,
                                });
                              }}
                            >
                              <img
                                src={url}
                                alt={`第 ${q.order} 题题图 ${imgIdx + 1}`}
                                className="quiz-stem-figure-img"
                              />
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {q.type === 'choice' && q.options?.length ? (
                      <div className="stack" style={{ gap: 7 }}>
                        {q.options.map((opt, oi) => (
                          <button
                            key={oi}
                            type="button"
                            className={`quiz-opt${val === opt ? ' selected' : ''}`}
                            onClick={() => {
                              setCurrentOrder(q.order);
                              setUserAnswers((prev) => ({
                                ...prev,
                                [q.questionId]: prev[q.questionId] === opt ? '' : opt,
                              }));
                            }}
                            data-testid="exam-choice-option"
                          >
                            <MathText text={opt} />
                          </button>
                        ))}
                      </div>
                    ) : (
                      <textarea
                        className="textarea"
                        style={{ minHeight: q.type === 'fill_blank' ? 54 : 88 }}
                        placeholder={
                          q.type === 'fill_blank'
                            ? '填写最终答案（多个空可用分号 ； 分隔）…'
                            : '在此书写推导步骤或结论草稿，交卷后对照标准解析自评…'
                        }
                        value={val}
                        onFocus={() => setCurrentOrder(q.order)}
                        onChange={(e) =>
                          setUserAnswers((prev) => ({ ...prev, [q.questionId]: e.target.value }))
                        }
                        data-testid="exam-answer-textarea"
                      />
                    )}
                  </article>
                );
              })}
            </div>

            {/* Right: Compact Sticky Answer Sheet */}
            <aside
              className="exam-answer-card"
              aria-label="题号答题卡"
              data-testid="exam-answer-sheet"
            >
              <div className="row-between">
                <strong style={{ fontSize: 13.5 }}>答题卡</strong>
                <span className="mono muted num" style={{ fontSize: 12 }}>
                  {answeredInTakingCount}/{activePaper.questionCount}
                </span>
              </div>

              <div className="exam-nav-grid">
                {activePaper.questions.map((q) => {
                  const answered = (userAnswers[q.questionId] ?? '').trim().length > 0;
                  const flagged = Boolean(flaggedMap[q.questionId]);
                  const current = currentOrder === q.order;
                  return (
                    <button
                      key={q.questionId}
                      type="button"
                      className={[
                        'exam-nav-btn',
                        answered ? 'is-answered' : '',
                        flagged ? 'is-flagged' : '',
                        current ? 'is-current' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => jumpToExamQuestion(q.order)}
                      title={`第 ${q.order} 题${answered ? '（已作答）' : '（未答）'}${flagged ? ' · 已标旗存疑' : ''}`}
                      data-testid={`exam-nav-btn-${q.order}`}
                    >
                      {q.order}
                    </button>
                  );
                })}
              </div>

              <div className="row" style={{ gap: 10, fontSize: 11.5, color: 'var(--muted)' }}>
                <span>青底 = 已答</span>
                <span>右上琥珀点 = 存疑</span>
              </div>

              {(() => {
                const curQ = activePaper.questions.find((q) => q.order === currentOrder);
                if (!curQ) return null;
                const curFlagged = Boolean(flaggedMap[curQ.questionId]);
                return (
                  <button
                    type="button"
                    className={`btn btn-sm${curFlagged ? '' : ' btn-ghost'}`}
                    onClick={() => toggleQuestionFlag(curQ.questionId)}
                    data-testid="exam-sheet-toggle-flag-btn"
                  >
                    <IconFlag />
                    <span>
                      {curFlagged ? `取消第 ${curQ.order} 题标旗` : `标旗第 ${curQ.order} 题存疑`}
                    </span>
                  </button>
                );
              })()}

              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%' }}
                onClick={handleFinishTaking}
                data-testid="exam-sheet-submit-btn"
              >
                完成交卷（{answeredInTakingCount}/{activePaper.questionCount}）
              </button>
            </aside>
          </div>
        </div>
      )}

      {/* ==================== STAGE 3: DIAGNOSTIC REVIEW & SELF-GRADING ==================== */}
      {stage === 'review' && activePaper && liveGraded && (
        <div className="stack no-print" style={{ gap: 16 }} data-testid="exam-review-view">
          <section
            className="surface-sheet stack"
            style={{ gap: 14, padding: '18px 22px' }}
            data-testid="exam-review-summary"
          >
            <div className="row-between" style={{ gap: 12 }}>
              <div>
                <div className="row" style={{ gap: 8 }}>
                  <h2 style={{ fontSize: 17.5, fontWeight: 700 }}>
                    {activePaper.title} · 交卷诊断
                  </h2>
                  <span className="tag tag-brand">逐题核对与自评</span>
                </div>
                <p className="muted" style={{ margin: '3px 0 0', fontSize: 12.5 }}>
                  客观题已自动初判；请在下方逐题对照标准答案点击「对 / 半对 /
                  错」复核主观题后一键保存成绩。
                </p>
              </div>

              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => triggerPaperPrint(activePaper, 'blank_paper')}
                  data-testid="exam-print-blank-btn"
                >
                  <IconPrint />
                  <span>打印空白自测卷</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => triggerPaperPrint(activePaper, 'answer_key')}
                  data-testid="exam-print-answers-btn"
                >
                  <IconPrint />
                  <span>打印答案解析卷</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => handleDownloadPaperMarkdown(activePaper, 'combined')}
                  data-testid="exam-export-md-btn"
                >
                  <IconDownload />
                  <span>导出 Markdown</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setStage('config')}
                  data-testid="exam-back-to-config-btn"
                >
                  重新组卷
                </button>
              </div>
            </div>

            {/* Score Strip */}
            <div className="stat-strip">
              <div className="stat-cell">
                <div className="stat-label">本次得分</div>
                <div className="stat-value" data-testid="exam-score-display">
                  {liveGraded.earnedPoints} / {liveGraded.totalPoints} (
                  {liveGraded.record.scorePercent}
                  %)
                </div>
              </div>
              <div className="stat-cell">
                <div className="stat-label">全卷正确率</div>
                <div className="stat-value">{Math.round(liveGraded.accuracy * 100)}%</div>
              </div>
              <div className="stat-cell">
                <div className="stat-label">判分明细</div>
                <div className="stat-value" style={{ fontSize: 13.5 }}>
                  对 {liveGraded.record.correctCount} · 半对 {liveGraded.record.partialCount} · 错{' '}
                  {liveGraded.record.wrongCount}
                </div>
              </div>
              <div className="stat-cell">
                <div className="stat-label">作答用时</div>
                <div className="stat-value">{formatReadableElapsed(liveGraded.elapsedSec)}</div>
              </div>
            </div>

            {/* Weak chapter hints from this exam */}
            {liveGraded.chapterScores.some(
              (cs) => cs.wrongCount > 0 || cs.partialCount > 0 || cs.scoreRate < 0.8,
            ) && (
              <div className="notice-strip notice-amber" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div className="row" style={{ gap: 8 }}>
                  <strong>薄弱{unitLabel}提示：</strong>
                  {liveGraded.chapterScores
                    .filter((cs) => cs.wrongCount > 0 || cs.partialCount > 0 || cs.scoreRate < 0.8)
                    .map((cs) => (
                      <button
                        key={cs.chapterId}
                        type="button"
                        className="filter-chip"
                        style={{ height: 24, fontSize: 12 }}
                        onClick={() => onDrillChapterInQuiz(cs.chapterId, 'needs_review')}
                        title="保存后点击前往专刷本章错题"
                      >
                        <span>
                          {cs.chapterTitle}（得分率 {Math.round(cs.scoreRate * 100)}%）→
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            )}

            {liveGraded.pendingReviewCount > 0 && (
              <div className="notice-strip notice-amber" data-testid="exam-pending-review-notice">
                <span>
                  尚有 <strong>{liveGraded.pendingReviewCount}</strong>{' '}
                  道主观题或待复核填空尚未手动判定（未确认前暂计 0
                  分且不会同步至错题本），请在下方逐题点击「对 / 半对 / 错」后再提交保存。
                </span>
              </div>
            )}

            {submitError && (
              <div className="notice-strip notice-danger">
                <span>{submitError}</span>
              </div>
            )}

            {/* Mastery sync checkbox + One-click commit/save */}
            <div
              className="row-between"
              style={{
                paddingTop: 10,
                borderTop: '1px solid var(--line)',
                gap: 12,
              }}
            >
              <label
                className="row"
                style={{
                  gap: 8,
                  cursor: savedSessionInfo ? 'default' : 'pointer',
                  fontSize: 13.5,
                  fontWeight: 550,
                }}
              >
                <input
                  type="checkbox"
                  style={{ accentColor: 'var(--brand)' }}
                  checked={syncMastery}
                  disabled={Boolean(savedSessionInfo) || submittingRecord}
                  onChange={(e) => setSyncMastery(e.target.checked)}
                  data-testid="exam-sync-mastery-checkbox"
                />
                <span>
                  将本次结果同步到错题本与艾宾浩斯复习计划（对→已掌握，半对→再看一遍，错→错题）
                </span>
              </label>

              {savedSessionInfo ? (
                <span
                  className="tag tag-green"
                  style={{ height: 28, padding: '0 11px', fontSize: 12.5 }}
                  data-testid="exam-save-success"
                >
                  ✓ 已保存至历史模考记录
                  {savedSessionInfo.masterySynced
                    ? `（已同步 ${savedSessionInfo.syncedCount} 题）`
                    : ''}
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submittingRecord || liveGraded.pendingReviewCount > 0}
                  onClick={() => void handleSaveExamResult()}
                  data-testid="exam-save-record-btn"
                >
                  {submittingRecord
                    ? '正在保存并同步…'
                    : liveGraded.pendingReviewCount > 0
                      ? `请先完成 ${liveGraded.pendingReviewCount} 题手动判定`
                      : '提交保存本次模考结果'}
                </button>
              )}
            </div>
          </section>

          {/* Per-question reference answer comparison & self-evaluation */}
          <div className="stack" style={{ gap: 12 }}>
            {activePaper.questions.map((q, idx) => {
              const res = liveGraded.results[idx]!;
              const isFlagged = Boolean(flaggedMap[q.questionId]);

              return (
                <article
                  key={q.questionId}
                  className="quiz-item stack"
                  style={{ gap: 11 }}
                  data-testid="exam-review-question-card"
                >
                  <div className="row-between" style={{ gap: 10 }}>
                    <div className="row" style={{ gap: 7 }}>
                      <span className="mono num" style={{ fontSize: 13, fontWeight: 700 }}>
                        第 {q.order} 题
                      </span>
                      <span className="tag tag-brand">{TYPE_LABEL[q.type]}</span>
                      <span
                        className={
                          res.outcome === 'correct'
                            ? 'tag tag-green mono num'
                            : res.outcome === 'partial'
                              ? 'tag tag-amber mono num'
                              : res.outcome === 'wrong'
                                ? 'tag tag-danger mono num'
                                : res.outcome === 'pending_review'
                                  ? 'tag tag-amber'
                                  : 'tag mono num'
                        }
                      >
                        {res.outcome === 'pending_review'
                          ? `待手动判定（满分 ${q.points} 分）`
                          : `${res.earnedPoints} / ${q.points} 分`}
                      </span>
                      {isFlagged && <span className="tag tag-amber">作答时标旗存疑</span>}
                      <span className="muted" style={{ fontSize: 12 }}>
                        {res.autoReason}
                      </span>
                    </div>

                    <div className="row" style={{ gap: 8 }}>
                      <div
                        className="segmented"
                        role="radiogroup"
                        aria-label={`第 ${q.order} 题自评判分`}
                      >
                        {(
                          [
                            ['correct', '对'],
                            ['partial', '半对'],
                            ['wrong', '错'],
                          ] as const
                        ).map(([outcomeKey, label]) => {
                          const active = res.outcome === outcomeKey;
                          return (
                            <button
                              key={outcomeKey}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              disabled={Boolean(savedSessionInfo)}
                              className={`seg-btn${active ? ' active' : ''}`}
                              style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}
                              onClick={() =>
                                setManualOutcomes((prev) => ({
                                  ...prev,
                                  [q.questionId]: outcomeKey,
                                }))
                              }
                              data-testid={`exam-grade-${outcomeKey}`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                      <CitationBadgeList citations={q.citations} onJump={onJump} inline={false} />
                    </div>
                  </div>

                  <div style={{ fontSize: 15, fontWeight: 550, lineHeight: 1.7 }}>
                    <MathText text={q.stem} />
                  </div>

                  {q.type === 'choice' && q.options?.length && (
                    <div className="stack" style={{ gap: 5 }}>
                      {q.options.map((opt, oi) => (
                        <div
                          key={oi}
                          className={`quiz-opt${res.userAnswer === opt ? ' selected' : ''}`}
                          style={{ cursor: 'default', padding: '6px 11px', fontSize: 13.5 }}
                        >
                          <MathText text={opt} />
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="quiz-answer-sheet stack" style={{ gap: 6, marginTop: 2 }}>
                    <div>
                      <strong style={{ color: 'var(--ink-2)' }}>你的作答：</strong>
                      {res.userAnswer ? (
                        <MathText text={res.userAnswer} />
                      ) : (
                        <span className="muted">（未作答）</span>
                      )}
                    </div>
                    <div>
                      <strong style={{ color: 'var(--ink)' }}>标准答案：</strong>
                      {q.answer.trim() ? (
                        <MathText text={q.answer} />
                      ) : (
                        <span className="muted">（原书未附标准答案）</span>
                      )}
                    </div>
                    {q.explanation.trim() && (
                      <div style={{ color: 'var(--ink-2)' }}>
                        <strong style={{ color: 'var(--ink)' }}>详细解析：</strong>
                        <MathText text={q.explanation} />
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          {renderExamHistoryList()}
        </div>
      )}

      {zoomedStemImage && (
        <MediaLightbox title={zoomedStemImage.title} onClose={() => setZoomedStemImage(null)}>
          <img
            src={zoomedStemImage.url}
            alt={zoomedStemImage.title}
            className="lightbox-user-img"
          />
        </MediaLightbox>
      )}
    </div>
  );
}
