'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  formatCourseUnitSummary,
  groupChaptersByParent,
  isCoursewareSourceKind,
  type AnkiCard,
  type Capabilities,
  type Citation,
  type Course,
  type CourseSearchHit,
  type ExerciseSolveMode,
  type Job,
  type PageRange,
  type SourceContentMode,
} from '@course-notes/core/shared';
import { releaseCoursePdfDocuments } from '@/lib/pdf-doc-cache';
import { extractFormulaIndexFromAnkiCards, filterTocGroups } from '@/lib/toc-search';
import type {
  WebChapterDetail,
  WebCourseOverview,
  WebIngestResponse,
  WebRechapterizeResponse,
} from '@/lib/view-types';
import { AnkiPanel } from './AnkiPanel';
import {
  IconArchive,
  IconDownload,
  IconEdit,
  IconFormula,
  IconSearch,
  IconSidebar,
  ThemeToggleButton,
  TraceNoteMark,
} from './BrandIcons';
import { ChapterBridgeModal, ZeroApiSubscriptionPanel } from './BridgeModals';
import { EstimateCard, resolveDefaultExerciseSolveMode } from './EstimateCard';
import { ExamPanel } from './ExamPanel';
import { FormulaHandbookModal } from './FormulaHandbookModal';
import { GlobalSearchModal, type GlobalSearchJumpMode } from './GlobalSearchModal';
import { JobMonitor } from './JobMonitor';
import { NotesLayerView } from './NotesLayerView';
import { PdfPane } from './PdfPane';
import { QuizPanel, type QuizExternalFocusRequest } from './QuizPanel';
import { SlidePane } from './SlidePane';
import { TranscriptPane } from './TranscriptPane';

type MainTab = 'reader' | 'quiz' | 'exam' | 'anki' | 'build';

const READER_SPLIT_STORAGE_KEY = 'tracenote:reader-split:v1';
const DEFAULT_READER_SOURCE_PCT = 42.5;
const MIN_READER_SOURCE_PCT = 28;
const MAX_READER_SOURCE_PCT = 65;

function clampReaderSplitPct(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_READER_SOURCE_PCT;
  return (
    Math.round(Math.min(MAX_READER_SOURCE_PCT, Math.max(MIN_READER_SOURCE_PCT, value)) * 10) / 10
  );
}

export function CourseWorkspace({
  initialOverview,
  initialDetail,
  initialJobs,
  capabilities,
  initialTab,
  initialQuizFilter,
  readOnlyDemo = false,
  initialFormulaIndex = {},
}: {
  initialOverview: WebCourseOverview;
  initialDetail: WebChapterDetail | null;
  initialJobs: Job[];
  capabilities: Capabilities;
  initialTab?: string;
  initialQuizFilter?: string;
  readOnlyDemo?: boolean;
  initialFormulaIndex?: Record<string, string[]>;
}) {
  const [overview, setOverview] = useState(initialOverview);
  const [tab, setTab] = useState<MainTab>(
    initialTab === 'quiz' ||
      initialTab === 'exam' ||
      initialTab === 'anki' ||
      (initialTab === 'build' && !readOnlyDemo)
      ? initialTab
      : !initialTab && initialQuizFilter === 'due_today'
        ? 'quiz'
        : 'reader',
  );
  const [tocCollapsed, setTocCollapsed] = useState(false);
  const [tocQuery, setTocQuery] = useState('');
  const [formulaIndex, setFormulaIndex] = useState<Record<string, string[]>>(initialFormulaIndex);

  // Global search (Ctrl+K) & Formula handbook modals
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [formulaModalOpen, setFormulaModalOpen] = useState(false);
  const [printingHandbook, setPrintingHandbook] = useState(false);

  // Course inline rename state
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(initialOverview.course.title);
  const [renameSaving, setRenameSaving] = useState(false);

  // Course shareable bundle (.tracenote.zip) export dialog state
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [bundleIncludeRawFiles, setBundleIncludeRawFiles] = useState(true);
  const [bundleIncludeUserOverrides, setBundleIncludeUserOverrides] = useState(false);
  const [bundleIncludeMastery, setBundleIncludeMastery] = useState(false);

  // Single-chapter manual zero-API bridge modal state
  const [bridgeTarget, setBridgeTarget] = useState<{
    chapterId: string;
    solveMode?: ExerciseSolveMode;
  } | null>(null);

  const { course, chapters } = overview;
  const coursewareSources = course.sources.filter((s) => isCoursewareSourceKind(s.kind));
  const textSources = course.sources.filter((s) => !isCoursewareSourceKind(s.kind));
  const hasBothModalities = coursewareSources.length > 0 && textSources.length > 0;

  const [chapterId, setChapterId] = useState(chapters[0]?.id ?? '');
  const activeChapterIdRef = useRef(chapterId);
  activeChapterIdRef.current = chapterId;
  const [quizFocusChapterId, setQuizFocusChapterId] = useState<string | null>(null);
  const [quizFocusRequest, setQuizFocusRequest] = useState<QuizExternalFocusRequest | null>(null);
  const [readerLayerRequest, setReaderLayerRequest] = useState<{
    layer: 'summary' | 'formulas' | 'full';
    nonce: number;
  } | null>(null);
  const pendingSearchJumpCiteRef = useRef<Citation | null>(null);
  const [detailVersion, setDetailVersion] = useState(0);
  const prevChapterRef = useRef(chapterId);
  const [detail, setDetail] = useState<WebChapterDetail | null>(initialDetail);
  const [sourceTab, setSourceTab] = useState<'pdf' | 'transcript'>(
    coursewareSources.length ? 'pdf' : 'transcript',
  );
  const [pdfSourceId, setPdfSourceId] = useState(
    chapters[0]?.pdfSourceId ?? coursewareSources[0]?.id ?? '',
  );
  const [pdfPage, setPdfPage] = useState(chapters[0]?.pageStart ?? 1);
  const [slideHighlightNonce, setSlideHighlightNonce] = useState(0);
  const [trSourceId, setTrSourceId] = useState(textSources[0]?.id ?? '');
  const [hitSegId, setHitSegId] = useState<string | null>(null);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const [externalEditTarget, setExternalEditTarget] = useState<{
    sourceId: string;
    page: number;
    nonce: number;
  } | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(initialJobs[0]?.id ?? null);
  const [jobRunning, setJobRunning] = useState(
    initialJobs[0]?.status === 'queued' ||
      initialJobs[0]?.status === 'running' ||
      initialOverview.course.status === 'building',
  );
  const [useMock, setUseMock] = useState(capabilities.mode === 'unconfigured');
  const [buildErr, setBuildErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [rechapterizing, setRechapterizing] = useState(false);
  const [rechapterizeNotice, setRechapterizeNotice] = useState<string | null>(null);

  // Draggable split resizer between source-pane and notes-pane
  const [readerSourcePct, setReaderSourcePct] = useState<number>(DEFAULT_READER_SOURCE_PCT);
  const [resizingPanes, setResizingPanes] = useState(false);
  const readerFrameRef = useRef<HTMLDivElement | null>(null);
  const sourcePaneRef = useRef<HTMLElement | null>(null);
  const latestReaderPctRef = useRef<number>(DEFAULT_READER_SOURCE_PCT);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(READER_SPLIT_STORAGE_KEY);
      if (raw !== null) {
        const parsed = Number.parseFloat(raw);
        if (Number.isFinite(parsed)) {
          const clamped = clampReaderSplitPct(parsed);
          setReaderSourcePct(clamped);
          latestReaderPctRef.current = clamped;
        }
      }
    } catch {
      // Ignore storage access errors in restricted browsers
    }
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const persistReaderSplitPct = useCallback((pct: number) => {
    const clamped = clampReaderSplitPct(pct);
    setReaderSourcePct(clamped);
    latestReaderPctRef.current = clamped;
    try {
      window.localStorage.setItem(READER_SPLIT_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const resetReaderSplit = useCallback(() => {
    persistReaderSplitPct(DEFAULT_READER_SOURCE_PCT);
  }, [persistReaderSplitPct]);

  const handleReaderResizeStart = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const frame = readerFrameRef.current;
    const sourcePane = sourcePaneRef.current;
    if (!frame || !sourcePane) return;
    e.preventDefault();
    resizeCleanupRef.current?.();

    const frameRect = frame.getBoundingClientRect();
    const sourceLeft = sourcePane.getBoundingClientRect().left;
    if (frameRect.width <= 0) return;

    setResizingPanes(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      const nextPct = clampReaderSplitPct(((ev.clientX - sourceLeft) / frameRect.width) * 100);
      latestReaderPctRef.current = nextPct;
      setReaderSourcePct(nextPct);
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      resizeCleanupRef.current = null;
      setResizingPanes(false);
      try {
        window.localStorage.setItem(READER_SPLIT_STORAGE_KEY, String(latestReaderPctRef.current));
      } catch {
        // Ignore storage errors
      }
    };

    resizeCleanupRef.current = finish;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }, []);

  const handleReaderResizeKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        persistReaderSplitPct(latestReaderPctRef.current - 2);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        persistReaderSplitPct(latestReaderPctRef.current + 2);
      } else if (e.key === 'Home' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        resetReaderSplit();
      }
    },
    [persistReaderSplitPct, resetReaderSplit],
  );

  const rawTocGroups = useMemo(
    () => groupChaptersByParent(chapters, course.sources),
    [chapters, course.sources],
  );
  const { groups: visibleTocGroups, matchedFormulaByChapter } = useMemo(
    () => filterTocGroups(rawTocGroups, tocQuery, formulaIndex),
    [rawTocGroups, tocQuery, formulaIndex],
  );
  const unitSummary = useMemo(() => formatCourseUnitSummary(course, chapters), [course, chapters]);
  const chapterIndexMap = useMemo(
    () => new Map(chapters.map((c, idx) => [c.id, idx + 1])),
    [chapters],
  );
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  // Auto-expand the parent group containing the active chapter
  useEffect(() => {
    const activeGroup = rawTocGroups.find((g) => g.isGroup && g.chapterIds.includes(chapterId));
    if (activeGroup) {
      setExpandedGroups((prev) =>
        prev[activeGroup.key] ? prev : { ...prev, [activeGroup.key]: true },
      );
    }
  }, [rawTocGroups, chapterId]);

  useEffect(() => {
    setOverview(initialOverview);
  }, [initialOverview]);

  // P2-3: Release cached PDF documents when switching courses or leaving the workspace
  useEffect(() => {
    const activeCourseId = course.id;
    return () => {
      releaseCoursePdfDocuments(activeCourseId);
    };
  }, [course.id]);

  // Keep formula search index updated as chapter details load
  useEffect(() => {
    const formulas = detail?.notes?.formulas;
    if (!formulas?.length || !detail?.chapter.id) return;
    const chId = detail.chapter.id;
    const names = formulas.map((f) => f.name.trim()).filter(Boolean);
    setFormulaIndex((prev) => ({ ...prev, [chId]: names }));
  }, [detail?.chapter.id, detail?.notes?.formulas]);

  // Keep selected chapter valid if chapters are re-chunked via configure_sources
  useEffect(() => {
    if (chapters.length > 0 && !chapters.some((c) => c.id === chapterId)) {
      setChapterId(chapters[0]!.id);
    }
  }, [chapters, chapterId]);

  const refresh = useCallback(
    async (focusChapterId?: string) => {
      const targetChId = focusChapterId || activeChapterIdRef.current;
      const [r, exportRes, chRes] = await Promise.all([
        fetch(`/api/courses/${encodeURIComponent(course.id)}`),
        fetch(
          `/api/courses/${encodeURIComponent(course.id)}/export?preview=1&format=anki-csv`,
        ).catch(() => null),
        targetChId
          ? fetch(
              `/api/courses/${encodeURIComponent(course.id)}?view=chapter&chapterId=${encodeURIComponent(targetChId)}`,
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (r.ok) {
        const d = (await r.json()) as WebCourseOverview & { jobs?: Job[] };
        setOverview({
          course: d.course,
          chapters: d.chapters,
          questionCount: d.questionCount,
          ankiCardCount: d.ankiCardCount,
          dueReviewCount: d.dueReviewCount,
        });
        const latestJob = d.jobs?.[0];
        if (latestJob) {
          setActiveJobId(latestJob.id);
          setJobRunning(latestJob.status === 'queued' || latestJob.status === 'running');
        } else {
          setJobRunning(false);
        }
        setDetailVersion((v) => v + 1);
      }
      if (chRes?.ok) {
        const cd = (await chRes.json().catch(() => null)) as WebChapterDetail | null;
        if (cd && cd.chapter.id === activeChapterIdRef.current) {
          setDetail(cd);
        }
      }
      if (exportRes?.ok) {
        const ed = (await exportRes.json().catch(() => null)) as { cards?: AnkiCard[] } | null;
        if (ed?.cards) {
          setFormulaIndex(extractFormulaIndexFromAnkiCards(ed.cards));
        }
      }
    },
    [course.id],
  );

  // Keep overview counts & chapter statuses synced even when a job runs while on reader/quiz/anki tabs
  useEffect(() => {
    if (!jobRunning || !activeJobId || tab === 'build') return;
    let active = true;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(activeJobId)}`);
        const d = (await res.json()) as { job?: Job };
        if (!active || !d.job) return;
        await refresh();
        if (d.job.status !== 'queued' && d.job.status !== 'running') {
          setJobRunning(false);
        }
      } catch {
        /* ignore */
      }
    }, 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [jobRunning, activeJobId, tab, refresh]);

  useEffect(() => {
    if (!chapterId) return;
    const chapterChanged = prevChapterRef.current !== chapterId;
    prevChapterRef.current = chapterId;
    let dead = false;
    fetch(
      `/api/courses/${encodeURIComponent(course.id)}?view=chapter&chapterId=${encodeURIComponent(chapterId)}`,
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d: WebChapterDetail | null) => {
        if (dead || !d) return;
        setDetail(d);
        const pendingCite = pendingSearchJumpCiteRef.current;
        if (pendingCite) {
          pendingSearchJumpCiteRef.current = null;
          if ((pendingCite.kind === 'pdf' || pendingCite.kind === 'pptx') && pendingCite.page) {
            const targetSid = resolveTargetCoursewareSourceId(pendingCite, d.chapter.pdfSourceId);
            const targetSrc = coursewareSources.find((s) => s.id === targetSid);
            setSourceTab('pdf');
            setPdfSourceId(targetSid);
            setPdfPage(pendingCite.page);
            setSlideHighlightNonce((n) => n + 1);
            setJumpNotice(
              targetSrc?.kind === 'pptx' || pendingCite.kind === 'pptx'
                ? `已定位至幻灯片第 ${pendingCite.page} 页（${pendingCite.label}）`
                : `已定位至讲义第 ${pendingCite.page} 页（${pendingCite.label}）`,
            );
          } else if (
            (pendingCite.kind === 'transcript' || pendingCite.kind === 'text') &&
            pendingCite.segmentId
          ) {
            setSourceTab('transcript');
            if (pendingCite.sourceId) setTrSourceId(pendingCite.sourceId);
            setHitSegId(pendingCite.segmentId);
            setJumpNotice(`已定位至逐字稿 ${pendingCite.label}`);
          }
        } else if (chapterChanged) {
          if (d.chapter.pdfSourceId) setPdfSourceId(d.chapter.pdfSourceId);
          if (d.chapter.pageStart) setPdfPage(d.chapter.pageStart);
          if (d.chapter.transcriptSourceId) setTrSourceId(d.chapter.transcriptSourceId);
        }
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [course.id, chapterId, overview.course.stats.completedChapterCount, detailVersion]);

  const resolveTargetCoursewareSourceId = useCallback(
    (cite: Pick<Citation, 'kind' | 'sourceId'>, chapterSourceId?: string): string => {
      if (cite.sourceId && coursewareSources.some((s) => s.id === cite.sourceId)) {
        return cite.sourceId;
      }
      if (
        chapterSourceId &&
        coursewareSources.some(
          (s) =>
            s.id === chapterSourceId &&
            (cite.kind !== 'pdf' && cite.kind !== 'pptx' ? true : s.kind === cite.kind),
        )
      ) {
        return chapterSourceId;
      }
      if (
        pdfSourceId &&
        coursewareSources.some(
          (s) =>
            s.id === pdfSourceId &&
            (cite.kind !== 'pdf' && cite.kind !== 'pptx' ? true : s.kind === cite.kind),
        )
      ) {
        return pdfSourceId;
      }
      if (cite.kind === 'pptx' || cite.kind === 'pdf') {
        const byKind = coursewareSources.find((s) => s.kind === cite.kind);
        if (byKind) return byKind.id;
      }
      return chapterSourceId ?? pdfSourceId ?? coursewareSources[0]?.id ?? '';
    },
    [coursewareSources, pdfSourceId],
  );
  const syncQuestionCount = useCallback((total: number) => {
    setOverview((prev) =>
      prev.questionCount === total ? prev : { ...prev, questionCount: total },
    );
  }, []);

  const syncAnkiCount = useCallback((total: number) => {
    setOverview((prev) =>
      prev.ankiCardCount === total ? prev : { ...prev, ankiCardCount: total },
    );
  }, []);

  const jump = (cite: Citation) => {
    if (cite.kind === 'inferred') return;
    setTab('reader');
    if ((cite.kind === 'pdf' || cite.kind === 'pptx') && cite.page) {
      const targetSid = resolveTargetCoursewareSourceId(cite, detail?.chapter.pdfSourceId);
      const targetSrc = coursewareSources.find((s) => s.id === targetSid);
      setSourceTab('pdf');
      if (targetSid) setPdfSourceId(targetSid);
      setPdfPage(cite.page);
      setSlideHighlightNonce((n) => n + 1);
      setJumpNotice(
        targetSrc?.kind === 'pptx' || cite.kind === 'pptx'
          ? `已定位至幻灯片第 ${cite.page} 页（${cite.label}）`
          : `已定位至讲义第 ${cite.page} 页（${cite.label}）`,
      );
    } else if ((cite.kind === 'transcript' || cite.kind === 'text') && cite.segmentId) {
      setSourceTab('transcript');
      if (cite.sourceId) setTrSourceId(cite.sourceId);
      setHitSegId(cite.segmentId);
      setJumpNotice(`已定位至逐字稿 ${cite.label}`);
    }
  };

  const handleSaveCourseRename = async () => {
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === course.title) {
      setRenaming(false);
      setRenameDraft(course.title);
      return;
    }
    setRenameSaving(true);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: trimmed, description: course.description }),
      });
      const d = (await r.json()) as { course?: Course; error?: string };
      if (!r.ok || !d.course) throw new Error(d.error || '重命名失败');
      setOverview((prev) => ({ ...prev, course: d.course! }));
      setRenaming(false);
    } catch {
      /* keep editing */
    } finally {
      setRenameSaving(false);
    }
  };

  const triggerBuild = async (
    mode: 'trial' | 'full',
    explicitChapterIds?: string[],
    exerciseSolveMode?: ExerciseSolveMode,
  ) => {
    setStarting(true);
    setBuildErr(null);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'build',
          mode,
          maxChapters: 1,
          chapterIds: explicitChapterIds?.length ? explicitChapterIds : undefined,
          exerciseSolveMode,
          useMock,
        }),
      });
      const d = (await r.json()) as { job?: Job; error?: string };
      if (!r.ok || !d.job) throw new Error(d.error || '启动构建失败');
      setActiveJobId(d.job.id);
      setJobRunning(true);
    } catch (e) {
      setBuildErr(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const triggerBackfillAnswers = async () => {
    setStarting(true);
    setBuildErr(null);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'backfill_answers',
          useMock,
        }),
      });
      const d = (await r.json()) as { job?: Job; error?: string };
      if (!r.ok || !d.job) throw new Error(d.error || '启动答案回填任务失败');
      setActiveJobId(d.job.id);
      setJobRunning(true);
    } catch (e) {
      setBuildErr(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const triggerRegenerateChapter = async (targetChapterId: string) => {
    setBuildErr(null);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'regenerate_chapter',
          chapterId: targetChapterId,
          useMock,
        }),
      });
      const d = (await r.json()) as { job?: Job; error?: string };
      if (!r.ok || !d.job) throw new Error(d.error || '启动单章重建失败');
      setActiveJobId(d.job.id);
      setJobRunning(true);
    } catch (e) {
      setBuildErr(e instanceof Error ? e.message : String(e));
    }
  };

  const reconfigureCourseSources = async (
    updates: Array<{
      sourceId: string;
      contentMode: SourceContentMode;
      exercisePageRanges: PageRange[];
    }>,
  ) => {
    const send = async (resetDerivedArtifacts: boolean) => {
      const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'configure_sources',
          updates,
          allowRechapterize: true,
          resetDerivedArtifacts,
        }),
      });
      return { ok: r.ok, data: (await r.json()) as WebIngestResponse & { error?: string } };
    };

    let res = await send(false);
    if (!res.ok && res.data.error?.includes('resetDerivedArtifacts')) {
      const confirmed = window.confirm(
        '修改习题模式将改变章节划分，需清理已生成的旧章节笔记（您的刷题掌握与错题记录仍会按题目内容自动保留）。是否确认重新切章？',
      );
      if (!confirmed) return;
      res = await send(true);
    }
    if (!res.ok) throw new Error(res.data.error || '更新来源解析模式失败');
    await refresh();
  };

  const handleRechapterizeKeepVlm = async () => {
    const confirmed = window.confirm(
      '将按最新切章规则（自动跳过封面/目录/参考文献）重新划分章节并清空旧笔记与题库，100% 保留全部已扫描 VLM 识图缓存、错题本与个人笔记，确认继续？',
    );
    if (!confirmed) return;
    setBuildErr(null);
    setRechapterizeNotice(null);
    setRechapterizing(true);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rechapterize_keep_vlm' }),
      });
      const d = (await r.json()) as Partial<WebRechapterizeResponse> & { error?: string };
      if (!r.ok) throw new Error(d.error || '重切章失败');
      await refresh();
      const chCount = d.chapters?.length ?? 0;
      const preserved = d.preservedVlmPages ?? 0;
      setRechapterizeNotice(
        `已完成重切章（共 ${chCount} ${unitSummary.unitLabel}${preserved > 0 ? `，已保留 ${preserved} 页 VLM 识图缓存` : ''}），旧笔记与题库已清空，可直接点击下方「全课构建」重新生成。`,
      );
    } catch (e) {
      setBuildErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRechapterizing(false);
    }
  };

  const statusDotCls =
    capabilities.mode === 'multimodal'
      ? 'green'
      : capabilities.mode === 'text_only'
        ? 'brand'
        : 'amber';

  const readyChapters = chapters.filter((c) => c.notesStatus === 'ready').length;
  const activeChapterSummary = chapters.find((c) => c.id === chapterId);
  const canRename = !readOnlyDemo && !course.isDemo;
  const canExportBundle = !readOnlyDemo || course.isDemo;

  const rawFilesTotalBytes = useMemo(
    () => course.sources.reduce((sum, s) => sum + (s.byteSize || 0), 0),
    [course.sources],
  );

  const rawFilesSizeLabel = useMemo(() => {
    if (rawFilesTotalBytes <= 0) return '无原文文件';
    if (rawFilesTotalBytes >= 1024 * 1024) {
      return `${(rawFilesTotalBytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${Math.max(1, Math.round(rawFilesTotalBytes / 1024))} KB`;
  }, [rawFilesTotalBytes]);

  const estimatedBundleSizeLabel = useMemo(() => {
    const baseArtifactEstimate = Math.max(64 * 1024, chapters.length * 48 * 1024);
    const total = baseArtifactEstimate + (bundleIncludeRawFiles ? rawFilesTotalBytes : 0);
    if (total >= 1024 * 1024 * 1024) {
      return `约 ${(total / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }
    if (total >= 1024 * 1024) {
      return `约 ${(total / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `约 ${Math.max(1, Math.round(total / 1024))} KB`;
  }, [chapters.length, bundleIncludeRawFiles, rawFilesTotalBytes]);

  const bundleExceedsDefaultLimit =
    bundleIncludeRawFiles && rawFilesTotalBytes > 1950 * 1024 * 1024;

  const bundleDownloadHref = useMemo(() => {
    const sp = new URLSearchParams({
      includeRawFiles: bundleIncludeRawFiles ? '1' : '0',
      includeUserOverrides: bundleIncludeUserOverrides ? '1' : '0',
      includeMastery: !readOnlyDemo && bundleIncludeMastery ? '1' : '0',
    });
    return `/api/courses/${encodeURIComponent(course.id)}/bundle?${sp.toString()}`;
  }, [
    course.id,
    bundleIncludeRawFiles,
    bundleIncludeUserOverrides,
    bundleIncludeMastery,
    readOnlyDemo,
  ]);

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFormulaModalOpen(false);
        setSearchModalOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  const handleGlobalSearchHitSelect = (
    hit: CourseSearchHit,
    mode: GlobalSearchJumpMode,
    explicitCite?: Citation,
  ) => {
    setSearchModalOpen(false);
    const primaryCite =
      explicitCite ??
      hit.citations.find(
        (c) => (c.kind === 'pdf' || c.kind === 'pptx') && typeof c.page === 'number',
      ) ??
      hit.citations.find((c) => c.kind !== 'inferred');

    if (
      mode === 'pdf' &&
      primaryCite &&
      (primaryCite.kind === 'pdf' || primaryCite.kind === 'pptx') &&
      primaryCite.page
    ) {
      if (hit.chapterId && hit.chapterId !== chapterId) {
        pendingSearchJumpCiteRef.current = primaryCite;
        setChapterId(hit.chapterId);
      }
      jump(primaryCite);
      return;
    }

    if (hit.tab === 'quiz') {
      setQuizFocusChapterId(hit.chapterId);
      setQuizFocusRequest({
        chapterId: hit.chapterId,
        questionId: hit.targetId,
        nonce: Date.now(),
      });
      setTab('quiz');
      return;
    }

    // Reader jump (formula / concept / derivation / pitfall)
    const targetLayer = hit.kind === 'formula' ? 'formulas' : 'full';
    setReaderLayerRequest({ layer: targetLayer, nonce: Date.now() });
    setTab('reader');
    if (hit.chapterId && hit.chapterId !== chapterId) {
      if (primaryCite) {
        pendingSearchJumpCiteRef.current = primaryCite;
      }
      setChapterId(hit.chapterId);
      if (primaryCite) {
        jump(primaryCite);
      } else {
        setJumpNotice(null);
        setHitSegId(null);
      }
    } else if (primaryCite) {
      jump(primaryCite);
    }
  };

  const handleHandbookFormulaJump = (targetChId: string, cite?: Citation) => {
    setFormulaModalOpen(false);
    setReaderLayerRequest({ layer: 'formulas', nonce: Date.now() });
    setTab('reader');
    if (targetChId && targetChId !== chapterId) {
      if (cite) {
        pendingSearchJumpCiteRef.current = cite;
      }
      setChapterId(targetChId);
    }
    if (cite && cite.kind !== 'inferred') {
      jump(cite);
    }
  };

  useEffect(() => {
    if (!exportModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setExportModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exportModalOpen]);

  const renderTocChapterButton = (ch: (typeof chapters)[number], displayTitle?: string) => {
    const active = ch.id === chapterId;
    const idx = chapterIndexMap.get(ch.id) ?? 1;
    const matchedFormula = matchedFormulaByChapter[ch.id];
    return (
      <button
        key={ch.id}
        type="button"
        className={`toc-item${active ? ' active' : ''}`}
        onClick={() => {
          setChapterId(ch.id);
          setJumpNotice(null);
          setHitSegId(null);
        }}
      >
        <div className="toc-item-top">
          <span className="toc-item-title">{displayTitle ?? ch.title}</span>
          <span className="toc-item-idx">{String(idx).padStart(2, '0')}</span>
        </div>
        <div className="toc-item-meta">
          <span>
            {ch.pageStart ? `p.${ch.pageStart}–${ch.pageEnd}` : '逐字稿'}
            {ch.kind === 'exercise' ? ' · 习题' : ''}
          </span>
          <span>
            {ch.warnings.length > 0 ? (
              <span style={{ color: 'var(--amber)' }}>含提示</span>
            ) : ch.notesStatus === 'ready' ? (
              '就绪'
            ) : (
              '待生成'
            )}
          </span>
        </div>
        {matchedFormula && <div className="toc-formula-hit">公式：{matchedFormula}</div>}
      </button>
    );
  };

  return (
    <div className={`workspace-root${printingHandbook ? ' is-printing-handbook' : ''}`}>
      {/* Single 48px unified application topbar — eliminates stacked headers */}
      <header className="topbar topbar-workspace no-print" data-testid="workspace-topbar">
        <div className="topbar-left">
          <Link href="/" className="brand" title="返回溯记工作台">
            <TraceNoteMark size={20} />
            <span className="brand-cn" style={{ fontSize: 15 }}>
              溯记
            </span>
          </Link>
          <span className="topbar-divider" aria-hidden="true" />
          <Link href="/" className="crumb-back">
            ← 工作台
          </Link>

          {renaming ? (
            <div className="row" style={{ gap: 5, flexWrap: 'nowrap', minWidth: 0 }}>
              <input
                className="input"
                style={{ height: 28, width: 190, padding: '2px 8px', fontSize: 13 }}
                value={renameDraft}
                autoFocus
                aria-label="修改课程名称"
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSaveCourseRename();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setRenaming(false);
                    setRenameDraft(course.title);
                  }
                }}
                data-testid="workspace-rename-input"
              />
              <button
                type="button"
                className="btn btn-sm btn-primary"
                style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                disabled={renameSaving || !renameDraft.trim()}
                onClick={() => void handleSaveCourseRename()}
                data-testid="workspace-rename-save-btn"
              >
                保存
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ height: 26, padding: '0 6px', fontSize: 12 }}
                onClick={() => {
                  setRenaming(false);
                  setRenameDraft(course.title);
                }}
              >
                取消
              </button>
            </div>
          ) : (
            <div className="row" style={{ gap: 4, flexWrap: 'nowrap', minWidth: 0 }}>
              <span className="workspace-course-title" title={course.title}>
                {course.title}
              </span>
              {canRename && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ height: 24, padding: '0 5px', flexShrink: 0 }}
                  title="重命名课程"
                  aria-label="重命名课程"
                  onClick={() => {
                    setRenameDraft(course.title);
                    setRenaming(true);
                  }}
                  data-testid="workspace-rename-btn"
                >
                  <IconEdit />
                </button>
              )}
              {course.isDemo && <span className="tag tag-brand">示例</span>}
            </div>
          )}
        </div>

        <div className="topbar-center">
          <div className="segmented" role="tablist" aria-label="课程视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'reader'}
              className={`seg-btn${tab === 'reader' ? ' active' : ''}`}
              onClick={() => setTab('reader')}
              data-testid="workspace-tab-reader"
            >
              阅读
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'quiz'}
              className={`seg-btn${tab === 'quiz' ? ' active' : ''}`}
              onClick={() => {
                setQuizFocusChapterId(null);
                setQuizFocusRequest(null);
                setTab('quiz');
              }}
              data-testid="workspace-tab-quiz"
            >
              <span>刷题</span>
              <span className="seg-count">{overview.questionCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'exam'}
              className={`seg-btn${tab === 'exam' ? ' active' : ''}`}
              onClick={() => setTab('exam')}
              data-testid="workspace-tab-exam"
            >
              <span>模考</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'anki'}
              className={`seg-btn${tab === 'anki' ? ' active' : ''}`}
              onClick={() => setTab('anki')}
              data-testid="workspace-tab-anki"
            >
              <span>闪卡</span>
              <span className="seg-count">{overview.ankiCardCount}</span>
            </button>
            {!course.isDemo && !readOnlyDemo && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'build'}
                className={`seg-btn${tab === 'build' ? ' active' : ''}`}
                onClick={() => setTab('build')}
                data-testid="workspace-tab-build"
              >
                {jobRunning && <span className="status-dot pulse" />}
                <span>构建</span>
              </button>
            )}
          </div>
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className="btn-icon-text"
            title="全课全局秒搜 (Ctrl+K)"
            aria-label="全课全局秒搜"
            onClick={() => {
              setFormulaModalOpen(false);
              setSearchModalOpen(true);
            }}
            data-testid="workspace-global-search-btn"
          >
            <IconSearch />
            <span>搜索</span>
            <span className="kbd-chip hide-xs">Ctrl+K</span>
          </button>
          <button
            type="button"
            className="btn-icon-text"
            title="打开全书公式速查总表"
            aria-label="全书公式速查总表"
            onClick={() => {
              setSearchModalOpen(false);
              setFormulaModalOpen(true);
            }}
            data-testid="workspace-formula-handbook-btn"
          >
            <IconFormula />
            <span>公式总表</span>
          </button>
          {canExportBundle && (
            <button
              type="button"
              className="btn-icon-text"
              title="导出整课分享包 (.tracenote.zip)"
              aria-label="导出分享包"
              onClick={() => setExportModalOpen(true)}
              data-testid="workspace-export-bundle-btn"
            >
              <IconArchive />
              <span>分享包</span>
            </button>
          )}
          {readOnlyDemo ? (
            <a
              href="https://github.com/yling-code/TraceNote"
              target="_blank"
              rel="noreferrer"
              className="status-dot-link"
              title="前往 GitHub 本地部署完整版"
            >
              <span className="status-dot brand" />
              <span>GitHub</span>
            </a>
          ) : (
            <>
              <Link href="/import" className="nav-link">
                导入
              </Link>
              <Link href="/settings" className="status-dot-link" title="模型与环境设置">
                <span className={`status-dot ${statusDotCls}`} />
                <span>设置</span>
              </Link>
            </>
          )}
          <ThemeToggleButton />
        </div>
      </header>

      {tab === 'reader' && (
        <div
          ref={readerFrameRef}
          className={`reader-frame${tocCollapsed ? ' toc-collapsed' : ''}${resizingPanes ? ' is-resizing' : ''}`}
          style={{ '--reader-source-pct': `${readerSourcePct}%` } as CSSProperties}
        >
          {!tocCollapsed && (
            <aside className="toc-pane no-print" aria-label="课程章节目录">
              <div className="pane-toolbar">
                <strong style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>章节目录</strong>
                <div className="row" style={{ gap: 6 }}>
                  <span className="mono muted num" style={{ fontSize: 11.5 }}>
                    {readyChapters}/{chapters.length}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '0 5px', height: 24 }}
                    onClick={() => setTocCollapsed(true)}
                    title="收起目录"
                    aria-label="收起目录"
                  >
                    <IconSidebar />
                  </button>
                </div>
              </div>

              <div className="toc-search-wrap">
                <div className="search-box search-box-compact">
                  <IconSearch />
                  <input
                    type="search"
                    className="search-box-input"
                    placeholder="搜章节、分组或公式…"
                    aria-label="按章节标题、分组名、公式名即时筛选目录"
                    value={tocQuery}
                    onChange={(e) => setTocQuery(e.target.value)}
                    data-testid="toc-search-input"
                  />
                  {tocQuery && (
                    <button
                      type="button"
                      className="search-box-clear"
                      onClick={() => setTocQuery('')}
                      aria-label="清空目录筛选"
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>

              <div className="toc-list">
                {visibleTocGroups.length === 0 ? (
                  <div className="muted" style={{ padding: '12px 8px', fontSize: 12.5 }}>
                    无匹配章节或公式
                  </div>
                ) : (
                  visibleTocGroups.map((group) => {
                    if (!group.isGroup) {
                      return renderTocChapterButton(group.chapters[0]!);
                    }
                    const isOpen = tocQuery.trim().length > 0 || Boolean(expandedGroups[group.key]);
                    const hasActive = group.chapterIds.includes(chapterId);
                    return (
                      <div key={group.key} className="toc-group" data-testid="toc-parent-group">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          className={`toc-group-head${hasActive ? ' has-active' : ''}`}
                          onClick={() =>
                            setExpandedGroups((prev) => ({
                              ...prev,
                              [group.key]: !prev[group.key],
                            }))
                          }
                        >
                          <div className="toc-item-top">
                            <span
                              className="row"
                              style={{ gap: 4, flexWrap: 'nowrap', minWidth: 0 }}
                            >
                              <span className={`toc-chevron${isOpen ? ' open' : ''}`}>▸</span>
                              <span className="toc-item-title">{group.title}</span>
                            </span>
                            <span className="toc-item-idx">
                              {group.readyCount}/{group.chapters.length}
                            </span>
                          </div>
                          <div className="toc-item-meta" style={{ paddingLeft: 16 }}>
                            <span>
                              {group.pageStart ? `p.${group.pageStart}–${group.pageEnd}` : '逐字稿'}
                              {group.hasExercise ? ' · 含习题' : ''}
                            </span>
                            <span>
                              {group.hasWarnings ? (
                                <span style={{ color: 'var(--amber)' }}>含提示</span>
                              ) : (
                                `${group.chapters.length} 节`
                              )}
                            </span>
                          </div>
                        </button>

                        {isOpen && (
                          <div className="toc-group-children">
                            {group.chapters.map((ch) => {
                              const prefix = `${group.title} — `;
                              const baseTitle = ch.title.startsWith(prefix)
                                ? ch.title.slice(prefix.length)
                                : ch.title;
                              const subTitle =
                                ch.parentTitle &&
                                ch.parentTitle !== group.title &&
                                !baseTitle.includes(ch.parentTitle)
                                  ? `${ch.parentTitle} · ${baseTitle}`
                                  : baseTitle;
                              return renderTocChapterButton(ch, subTitle);
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="toc-foot">
                <span>点击笔记引用直达原文</span>
                <span className="mono num">
                  {unitSummary.pdfCount >= 2 ? `${unitSummary.pdfCount} 份讲义 · ` : ''}
                  {chapters.length} {unitSummary.unitLabel}
                </span>
              </div>
            </aside>
          )}

          <section ref={sourcePaneRef} className="source-pane no-print" aria-label="原文对照视图">
            {sourceTab === 'pdf' && coursewareSources.length > 0 ? (
              (() => {
                const activeCourseware =
                  coursewareSources.find((s) => s.id === pdfSourceId) ?? coursewareSources[0]!;
                const manualOverrideHandler =
                  !readOnlyDemo && !course.isDemo
                    ? (sid: string, p: number) => {
                        const owner = chapters.find(
                          (c) =>
                            c.pdfSourceId === sid &&
                            c.pageStart !== undefined &&
                            c.pageEnd !== undefined &&
                            p >= c.pageStart &&
                            p <= c.pageEnd,
                        );
                        if (owner && owner.id !== chapterId) {
                          setChapterId(owner.id);
                        }
                        setExternalEditTarget({ sourceId: sid, page: p, nonce: Date.now() });
                      }
                    : undefined;

                if (activeCourseware.kind === 'pptx') {
                  return (
                    <SlidePane
                      courseId={course.id}
                      coursewareSources={coursewareSources}
                      hasTranscriptTab={hasBothModalities}
                      onSwitchToTranscript={() => setSourceTab('transcript')}
                      tocCollapsed={tocCollapsed}
                      onToggleToc={tocCollapsed ? () => setTocCollapsed(false) : undefined}
                      activeSourceId={activeCourseware.id}
                      page={pdfPage}
                      jumpNotice={jumpNotice}
                      highlightNonce={slideHighlightNonce}
                      refreshVersion={detailVersion}
                      hasVlm={capabilities.hasVLM}
                      onChangeSource={(sid) => {
                        setPdfSourceId(sid);
                        setPdfPage(1);
                      }}
                      onChangePage={(p) => {
                        setPdfPage(p);
                        setJumpNotice(null);
                      }}
                      onRequestManualOverride={manualOverrideHandler}
                    />
                  );
                }

                return (
                  <PdfPane
                    courseId={course.id}
                    pdfSources={coursewareSources}
                    hasTranscriptTab={hasBothModalities}
                    onSwitchToTranscript={() => setSourceTab('transcript')}
                    tocCollapsed={tocCollapsed}
                    onToggleToc={tocCollapsed ? () => setTocCollapsed(false) : undefined}
                    activeSourceId={activeCourseware.id}
                    page={pdfPage}
                    jumpNotice={jumpNotice}
                    hasVlm={capabilities.hasVLM}
                    onChangeSource={(sid) => {
                      setPdfSourceId(sid);
                      setPdfPage(1);
                    }}
                    onChangePage={(p) => {
                      setPdfPage(p);
                      setJumpNotice(null);
                    }}
                    onRequestManualOverride={manualOverrideHandler}
                  />
                );
              })()
            ) : (
              <TranscriptPane
                courseId={course.id}
                textSources={textSources}
                hasPdfTab={hasBothModalities}
                onSwitchToPdf={() => setSourceTab('pdf')}
                tocCollapsed={tocCollapsed}
                onToggleToc={tocCollapsed ? () => setTocCollapsed(false) : undefined}
                chapterSegments={detail?.transcriptSegments ?? []}
                activeSourceId={trSourceId}
                highlightSegmentId={hitSegId}
                jumpNotice={jumpNotice}
              />
            )}
          </section>

          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖拽调整原文与笔记栏宽，双击恢复默认"
            aria-valuemin={MIN_READER_SOURCE_PCT}
            aria-valuemax={MAX_READER_SOURCE_PCT}
            aria-valuenow={readerSourcePct}
            tabIndex={0}
            title="拖拽调整栏宽，双击恢复默认"
            className={`reader-resizer no-print${resizingPanes ? ' is-dragging' : ''}`}
            data-testid="reader-pane-resizer"
            onPointerDown={handleReaderResizeStart}
            onDoubleClick={resetReaderSplit}
            onKeyDown={handleReaderResizeKeyDown}
          />

          <section className="notes-pane" aria-label="三层精读笔记">
            {detail ? (
              <NotesLayerView
                courseId={course.id}
                chapter={detail.chapter}
                notes={detail.notes}
                notesStatus={activeChapterSummary?.notesStatus}
                questionCount={detail.questions.length}
                missingScanPages={detail.missingScanPages}
                manualOverrides={detail.manualOverrides}
                modality={course.modality}
                readOnlyDemo={readOnlyDemo}
                isDemo={course.isDemo}
                useMock={useMock}
                regenerating={jobRunning}
                externalEditTarget={externalEditTarget}
                externalLayerRequest={readerLayerRequest}
                onJump={jump}
                onOpenQuizForChapter={(chId) => {
                  setQuizFocusChapterId(chId);
                  setTab('quiz');
                }}
                onSelectPdfPage={(sid, p) => {
                  const targetSrc = coursewareSources.find((s) => s.id === sid);
                  setSourceTab('pdf');
                  setPdfSourceId(sid);
                  setPdfPage(p);
                  setSlideHighlightNonce((n) => n + 1);
                  setJumpNotice(
                    targetSrc?.kind === 'pptx' ? `已定位至幻灯片第 ${p} 页` : `已定位至第 ${p} 页`,
                  );
                }}
                onManualOverrideSaved={({ job }) => {
                  if (job) {
                    setActiveJobId(job.id);
                    setJobRunning(true);
                  }
                  void refresh();
                }}
                onRegenerateChapter={triggerRegenerateChapter}
              />
            ) : (
              <div className="notes-scroll">
                <div className="notes-sheet muted">正在载入章节笔记…</div>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'quiz' && (
        <QuizPanel
          courseId={course.id}
          courseTitle={course.title}
          chapters={chapters}
          sources={course.sources}
          isDemo={course.isDemo}
          readOnlyDemo={readOnlyDemo}
          useMock={useMock}
          hasVlm={capabilities.hasVLM}
          capabilitiesMode={capabilities.mode}
          initialChapterId={quizFocusChapterId}
          initialMasteryFilter={initialQuizFilter}
          externalFocusRequest={quizFocusRequest}
          onJump={jump}
          onTotalCountChange={syncQuestionCount}
          onCourseStatsUpdated={() => refresh()}
        />
      )}

      {tab === 'exam' && (
        <ExamPanel
          courseId={course.id}
          courseTitle={course.title}
          chapters={chapters}
          sources={course.sources}
          readOnlyDemo={readOnlyDemo}
          onJump={jump}
          onDrillChapterInQuiz={(targetChId, filter) => {
            setQuizFocusChapterId(targetChId);
            setQuizFocusRequest({
              chapterId: targetChId,
              masteryFilter: filter,
              nonce: Date.now(),
            });
            setTab('quiz');
          }}
          onExamOrMasteryChanged={() => refresh()}
        />
      )}

      {tab === 'anki' && (
        <AnkiPanel
          courseId={course.id}
          courseTitle={course.title}
          chapters={chapters}
          sources={course.sources}
          readOnlyDemo={readOnlyDemo}
          onJump={jump}
          onTotalCountChange={syncAnkiCount}
        />
      )}

      {tab === 'build' && !course.isDemo && !readOnlyDemo && (
        <div className="page-wrap stack" style={{ maxWidth: 940, gap: 16 }}>
          <div className="surface-sheet row-between" style={{ padding: '14px 18px', gap: 12 }}>
            <div>
              <strong style={{ fontSize: 14.5 }}>课程讲义与资料管理</strong>
              <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                当前已导入 {course.sources.length} 份资料（{unitSummary.cardSummary}
                ）；支持追加讲义、习题册或配套答案册，已完成旧章节严格跳过、零重复计费。
              </div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {!jobRunning && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={rechapterizing || starting}
                  onClick={handleRechapterizeKeepVlm}
                  data-testid="build-rechapterize-btn"
                >
                  {rechapterizing ? '重切章中…' : '重切章并重建（保留识图）'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setExportModalOpen(true)}
                data-testid="build-export-bundle-btn"
              >
                <IconArchive />
                <span>导出分享包 (.zip)</span>
              </button>
              <Link
                href={`/import?mode=append&courseId=${encodeURIComponent(course.id)}`}
                className="btn btn-primary btn-sm"
                data-testid="build-append-sources-btn"
              >
                + 追加讲义 / 习题 / 答案册
              </Link>
            </div>
          </div>
          {rechapterizeNotice && (
            <div className="notice-strip notice-green" data-testid="rechapterize-result-notice">
              <span>{rechapterizeNotice}</span>
            </div>
          )}
          <ZeroApiSubscriptionPanel
            courseId={course.id}
            chapters={chapters}
            capabilitiesMode={capabilities.mode}
            unitLabel={unitSummary.unitLabel}
            readOnlyDemo={readOnlyDemo}
            isDemo={course.isDemo}
            onOpenChapterBridge={(chId) =>
              setBridgeTarget({
                chapterId: chId,
                solveMode: resolveDefaultExerciseSolveMode(course.sources),
              })
            }
          />
          {course.estimate && (
            <EstimateCard
              estimate={course.estimate}
              chapterCount={chapters.length}
              course={course}
              chapters={chapters}
              useMock={useMock}
              busy={starting}
              error={buildErr}
              onToggleMock={setUseMock}
              onStartBuild={triggerBuild}
              onStartBackfill={triggerBackfillAnswers}
              onReconfigureSources={reconfigureCourseSources}
              onOpenChapterBridge={(chId, solveMode) =>
                setBridgeTarget({ chapterId: chId, solveMode })
              }
            />
          )}
          {activeJobId && <JobMonitor jobId={activeJobId} onJobDone={() => refresh()} />}
        </div>
      )}

      {bridgeTarget &&
        !readOnlyDemo &&
        !course.isDemo &&
        (() => {
          const targetCh = chapters.find((c) => c.id === bridgeTarget.chapterId);
          if (!targetCh) return null;
          return (
            <ChapterBridgeModal
              courseId={course.id}
              chapter={targetCh}
              solveMode={bridgeTarget.solveMode}
              exerciseBatchSize={course.exerciseBatchSize}
              onClose={() => setBridgeTarget(null)}
              onImported={async (chId) => {
                await refresh(chId);
              }}
              onOpenReader={(chId) => {
                setBridgeTarget(null);
                setChapterId(chId);
                setTab('reader');
              }}
            />
          );
        })()}

      {exportModalOpen && (
        <div
          className="lightbox-backdrop no-print"
          role="dialog"
          aria-modal="true"
          aria-label="导出分享包 (.zip)"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExportModalOpen(false);
          }}
          data-testid="export-bundle-modal"
        >
          <div className="modal-shell" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <strong style={{ fontSize: 15 }}>导出分享包 (.tracenote.zip)</strong>
                <div className="muted num" style={{ fontSize: 12, marginTop: 2 }}>
                  {course.title} · {chapters.length} {unitSummary.unitLabel} ·{' '}
                  {overview.questionCount} 题 · {overview.ankiCardCount} 卡
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setExportModalOpen(false)}
                aria-label="关闭导出弹窗"
              >
                关闭
              </button>
            </div>

            <div className="modal-body stack" style={{ gap: 10 }}>
              <label className="bundle-check-item">
                <input
                  type="checkbox"
                  checked={bundleIncludeRawFiles}
                  onChange={(e) => setBundleIncludeRawFiles(e.target.checked)}
                  data-testid="bundle-check-raw-files"
                />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 550, color: 'var(--ink)' }}>
                    包含原书 PDF 与逐字稿
                  </div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2, lineHeight: 1.55 }}>
                    当前原文共 <span className="mono num">{rawFilesSizeLabel}</span>
                    ；勾选后包体较大，不勾则仅含笔记、题库与答案，几 MB 秒传。
                  </div>
                </div>
              </label>

              <label className="bundle-check-item">
                <input
                  type="checkbox"
                  checked={bundleIncludeUserOverrides}
                  onChange={(e) => setBundleIncludeUserOverrides(e.target.checked)}
                  data-testid="bundle-check-user-overrides"
                />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 550, color: 'var(--ink)' }}>
                    包含个人笔记与手改/裁剪题图（question-overrides）
                  </div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2, lineHeight: 1.55 }}>
                    默认不勾选，避免分享时泄露个人手写笔记、订正答案或自传截图；个人备份或需分享裁剪题图时可勾选。
                  </div>
                </div>
              </label>

              <label className={`bundle-check-item${readOnlyDemo ? ' is-disabled' : ''}`}>
                <input
                  type="checkbox"
                  checked={!readOnlyDemo && bundleIncludeMastery}
                  disabled={readOnlyDemo}
                  onChange={(e) => setBundleIncludeMastery(e.target.checked)}
                  data-testid="bundle-check-mastery"
                />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 550, color: 'var(--ink)' }}>
                    包含个人刷题与错题记录
                  </div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2, lineHeight: 1.55 }}>
                    默认不勾选，方便将干净题库分享给同学；自己跨机备份迁移时建议勾选。
                  </div>
                </div>
              </label>
              {bundleExceedsDefaultLimit && (
                <div className="notice-strip notice-amber" style={{ fontSize: 12 }}>
                  <span>
                    当前原文体积接近或超过默认 2 GB 课程包上限，建议取消勾选“包含原书
                    PDF”以导出轻量包。
                  </span>
                </div>
              )}
            </div>

            <div className="modal-foot">
              <span className="muted num" style={{ fontSize: 12 }}>
                预计大小 {estimatedBundleSizeLabel} · 自动剥离 API Key 与本机配置
              </span>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setExportModalOpen(false)}
                >
                  取消
                </button>
                <a
                  href={bundleDownloadHref}
                  className="btn btn-sm btn-primary"
                  onClick={() => setExportModalOpen(false)}
                  data-testid="confirm-export-bundle-btn"
                >
                  <IconDownload />
                  <span>下载分享包 (.zip)</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      <GlobalSearchModal
        courseId={course.id}
        courseTitle={course.title}
        open={searchModalOpen}
        onClose={() => setSearchModalOpen(false)}
        onSelectHit={handleGlobalSearchHitSelect}
      />

      <FormulaHandbookModal
        courseId={course.id}
        courseTitle={course.title}
        open={formulaModalOpen}
        onClose={() => setFormulaModalOpen(false)}
        onJumpToChapterAndCitation={handleHandbookFormulaJump}
        onPrintingChange={setPrintingHandbook}
      />
    </div>
  );
}
