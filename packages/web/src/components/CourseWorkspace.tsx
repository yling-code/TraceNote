'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Capabilities, Citation, Job } from '@course-notes/core/shared';
import type { WebChapterDetail, WebCourseOverview } from '@/lib/view-types';
import { AnkiPanel } from './AnkiPanel';
import { IconSidebar, ThemeToggleButton, TraceNoteMark } from './BrandIcons';
import { EstimateCard } from './EstimateCard';
import { JobMonitor } from './JobMonitor';
import { NotesLayerView } from './NotesLayerView';
import { PdfPane } from './PdfPane';
import { QuizPanel } from './QuizPanel';
import { TranscriptPane } from './TranscriptPane';

type MainTab = 'reader' | 'quiz' | 'anki' | 'build';

export function CourseWorkspace({
  initialOverview,
  initialDetail,
  initialJobs,
  capabilities,
  initialTab,
  readOnlyDemo = false,
}: {
  initialOverview: WebCourseOverview;
  initialDetail: WebChapterDetail | null;
  initialJobs: Job[];
  capabilities: Capabilities;
  initialTab?: string;
  readOnlyDemo?: boolean;
}) {
  const [overview, setOverview] = useState(initialOverview);
  const [tab, setTab] = useState<MainTab>(
    initialTab === 'quiz' || initialTab === 'anki' || (initialTab === 'build' && !readOnlyDemo)
      ? initialTab
      : 'reader',
  );
  const [tocCollapsed, setTocCollapsed] = useState(false);

  const { course, chapters } = overview;
  const pdfSources = course.sources.filter((s) => s.kind === 'pdf');
  const textSources = course.sources.filter((s) => s.kind !== 'pdf');
  const hasBothModalities = pdfSources.length > 0 && textSources.length > 0;

  const [chapterId, setChapterId] = useState(chapters[0]?.id ?? '');
  const prevChapterRef = useRef(chapterId);
  const [detail, setDetail] = useState<WebChapterDetail | null>(initialDetail);
  const [sourceTab, setSourceTab] = useState<'pdf' | 'transcript'>(
    pdfSources.length ? 'pdf' : 'transcript',
  );
  const [pdfSourceId, setPdfSourceId] = useState(pdfSources[0]?.id ?? '');
  const [pdfPage, setPdfPage] = useState(chapters[0]?.pageStart ?? 1);
  const [trSourceId, setTrSourceId] = useState(textSources[0]?.id ?? '');
  const [hitSegId, setHitSegId] = useState<string | null>(null);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(initialJobs[0]?.id ?? null);
  const [jobRunning, setJobRunning] = useState(
    initialJobs[0]?.status === 'queued' ||
      initialJobs[0]?.status === 'running' ||
      initialOverview.course.status === 'building',
  );
  const [useMock, setUseMock] = useState(capabilities.mode === 'unconfigured');
  const [buildErr, setBuildErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    setOverview(initialOverview);
  }, [initialOverview]);

  const refresh = useCallback(async () => {
    const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`);
    if (r.ok) {
      const d = (await r.json()) as WebCourseOverview & { jobs?: Job[] };
      setOverview({
        course: d.course,
        chapters: d.chapters,
        questionCount: d.questionCount,
        ankiCardCount: d.ankiCardCount,
      });
      const latestJob = d.jobs?.[0];
      if (latestJob) {
        setActiveJobId(latestJob.id);
        setJobRunning(latestJob.status === 'queued' || latestJob.status === 'running');
      } else {
        setJobRunning(false);
      }
    }
  }, [course.id]);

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
        if (chapterChanged) {
          if (d.chapter.pdfSourceId) setPdfSourceId(d.chapter.pdfSourceId);
          if (d.chapter.pageStart) setPdfPage(d.chapter.pageStart);
          if (d.chapter.transcriptSourceId) setTrSourceId(d.chapter.transcriptSourceId);
        }
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [course.id, chapterId, overview.course.stats.completedChapterCount]);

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
    if (cite.kind === 'pdf' && cite.page) {
      setSourceTab('pdf');
      if (cite.sourceId) setPdfSourceId(cite.sourceId);
      setPdfPage(cite.page);
      setJumpNotice(`已定位至讲义第 ${cite.page} 页（${cite.label}）`);
    } else if ((cite.kind === 'transcript' || cite.kind === 'text') && cite.segmentId) {
      setSourceTab('transcript');
      if (cite.sourceId) setTrSourceId(cite.sourceId);
      setHitSegId(cite.segmentId);
      setJumpNotice(`已定位至逐字稿 ${cite.label}`);
    }
  };

  const triggerBuild = async (mode: 'trial' | 'full') => {
    setStarting(true);
    setBuildErr(null);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode, maxChapters: 1, useMock }),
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

  const statusDotCls =
    capabilities.mode === 'multimodal'
      ? 'green'
      : capabilities.mode === 'text_only'
        ? 'brand'
        : 'amber';

  const readyChapters = chapters.filter((c) => c.notesStatus === 'ready').length;

  return (
    <div>
      {/* Single 48px unified application topbar — eliminates stacked headers */}
      <header className="topbar topbar-workspace">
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
          <span className="workspace-course-title" title={course.title}>
            {course.title}
          </span>
          {course.isDemo && <span className="tag tag-brand">示例</span>}
        </div>

        <div className="topbar-center">
          <div className="segmented" role="tablist" aria-label="课程视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'reader'}
              className={`seg-btn${tab === 'reader' ? ' active' : ''}`}
              onClick={() => setTab('reader')}
            >
              精读
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'quiz'}
              className={`seg-btn${tab === 'quiz' ? ' active' : ''}`}
              onClick={() => setTab('quiz')}
            >
              <span>刷题</span>
              <span className="seg-count">{overview.questionCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'anki'}
              className={`seg-btn${tab === 'anki' ? ' active' : ''}`}
              onClick={() => setTab('anki')}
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
              >
                {jobRunning && <span className="status-dot pulse" />}
                <span>构建</span>
              </button>
            )}
          </div>
        </div>

        <div className="topbar-right">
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
              <Link href="/import" className="nav-link" style={{ fontSize: 13 }}>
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
        <div className={`reader-frame${tocCollapsed ? ' toc-collapsed' : ''}`}>
          {!tocCollapsed && (
            <aside className="toc-pane" aria-label="课程章节目录">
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

              <div className="toc-list">
                {chapters.map((ch, idx) => {
                  const active = ch.id === chapterId;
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
                        <span className="toc-item-title">{ch.title}</span>
                        <span className="toc-item-idx">{String(idx + 1).padStart(2, '0')}</span>
                      </div>
                      <div className="toc-item-meta">
                        <span>{ch.pageStart ? `p.${ch.pageStart}–${ch.pageEnd}` : '逐字稿'}</span>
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
                    </button>
                  );
                })}
              </div>

              <div className="toc-foot">
                <span>点击笔记引用直达原文</span>
                <span className="mono">{chapters.length} 章</span>
              </div>
            </aside>
          )}

          <section className="source-pane" aria-label="原文对照视图">
            {sourceTab === 'pdf' && pdfSources.length > 0 ? (
              <PdfPane
                courseId={course.id}
                pdfSources={pdfSources}
                hasTranscriptTab={hasBothModalities}
                onSwitchToTranscript={() => setSourceTab('transcript')}
                tocCollapsed={tocCollapsed}
                onToggleToc={tocCollapsed ? () => setTocCollapsed(false) : undefined}
                activeSourceId={pdfSourceId}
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
              />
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

          <section className="notes-pane" aria-label="三层精读笔记">
            {detail ? (
              <NotesLayerView
                chapter={detail.chapter}
                notes={detail.notes}
                modality={course.modality}
                onJump={jump}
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
          chapters={chapters}
          onJump={jump}
          onTotalCountChange={syncQuestionCount}
        />
      )}

      {tab === 'anki' && (
        <AnkiPanel
          courseId={course.id}
          chapters={chapters}
          onJump={jump}
          onTotalCountChange={syncAnkiCount}
        />
      )}

      {tab === 'build' && !course.isDemo && (
        <div className="page-wrap stack" style={{ maxWidth: 920 }}>
          {course.estimate && (
            <EstimateCard
              estimate={course.estimate}
              chapterCount={chapters.length}
              useMock={useMock}
              busy={starting}
              error={buildErr}
              onToggleMock={setUseMock}
              onStartBuild={triggerBuild}
            />
          )}
          {activeJobId && <JobMonitor jobId={activeJobId} onJobDone={refresh} />}
        </div>
      )}
    </div>
  );
}
