'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Capabilities, Citation, Job } from '@course-notes/core/shared';
import type { WebChapterDetail, WebCourseOverview } from '@/lib/view-types';
import { AnkiPanel } from './AnkiPanel';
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
}: {
  initialOverview: WebCourseOverview;
  initialDetail: WebChapterDetail | null;
  initialJobs: Job[];
  capabilities: Capabilities;
  initialTab?: string;
}) {
  const [overview, setOverview] = useState(initialOverview);
  const [tab, setTab] = useState<MainTab>(
    initialTab === 'quiz' || initialTab === 'anki' || initialTab === 'build'
      ? initialTab
      : 'reader',
  );
  const { course, chapters } = overview;
  const pdfSources = course.sources.filter((s) => s.kind === 'pdf');
  const textSources = course.sources.filter((s) => s.kind !== 'pdf');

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
  const [useMock, setUseMock] = useState(capabilities.mode === 'unconfigured');
  const [buildErr, setBuildErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const refresh = useCallback(async () => {
    const r = await fetch(`/api/courses/${encodeURIComponent(course.id)}`);
    if (r.ok) {
      const d = (await r.json()) as WebCourseOverview;
      setOverview({
        course: d.course,
        chapters: d.chapters,
        questionCount: d.questionCount,
        ankiCardCount: d.ankiCardCount,
      });
    }
  }, [course.id]);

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

  const jump = (cite: Citation) => {
    if (cite.kind === 'inferred') return;
    setTab('reader');
    if (cite.kind === 'pdf' && cite.page) {
      setSourceTab('pdf');
      if (cite.sourceId) setPdfSourceId(cite.sourceId);
      setPdfPage(cite.page);
      setJumpNotice(`已精准定位至原文第 ${cite.page} 页（引用 ${cite.label}）`);
    } else if ((cite.kind === 'transcript' || cite.kind === 'text') && cite.segmentId) {
      setSourceTab('transcript');
      if (cite.sourceId) setTrSourceId(cite.sourceId);
      setHitSegId(cite.segmentId);
      setJumpNotice(`已定位至原文片段 ${cite.label}`);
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
    } catch (e) {
      setBuildErr(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="shell stack" style={{ gap: 15 }}>
      <header className="panel row-between">
        <div className="stack" style={{ gap: 4 }}>
          <div className="row">
            <Link href="/" className="muted" style={{ fontSize: 13 }}>
              ← 课程库
            </Link>
            {course.isDemo && <span className="pill pill-blue">只读示例课</span>}
            <span className="pill">
              {course.modality === 'mixed'
                ? 'PDF + 逐字稿'
                : course.modality === 'pdf_only'
                  ? '仅 PDF'
                  : '仅逐字稿'}
            </span>
            {course.scanWarnings.length > 0 && (
              <span className="pill pill-amber">
                ⚠ {course.scanWarnings.length} 条扫描/公式页提示
              </span>
            )}
          </div>
          <h1 style={{ fontSize: 22 }}>{course.title}</h1>
        </div>
        <div className="tabs" role="tablist">
          <button
            type="button"
            className={`tab${tab === 'reader' ? ' active' : ''}`}
            onClick={() => setTab('reader')}
          >
            三层阅读器
          </button>
          <button
            type="button"
            className={`tab${tab === 'quiz' ? ' active' : ''}`}
            onClick={() => setTab('quiz')}
          >
            按章刷题 ({overview.questionCount})
          </button>
          <button
            type="button"
            className={`tab${tab === 'anki' ? ' active' : ''}`}
            onClick={() => setTab('anki')}
          >
            Anki 导出 ({overview.ankiCardCount})
          </button>
          {!course.isDemo && (
            <button
              type="button"
              className={`tab${tab === 'build' ? ' active' : ''}`}
              onClick={() => setTab('build')}
            >
              构建与预估
            </button>
          )}
        </div>
      </header>

      {tab === 'reader' && (
        <div className="reader-grid">
          <aside className="panel reader-sticky chapter-rail stack" style={{ gap: 8, padding: 12 }}>
            <div className="row-between" style={{ padding: '0 4px' }}>
              <strong style={{ fontSize: 13.5 }}>课程目录</strong>
              <span className="mono muted" style={{ fontSize: 12 }}>
                {chapters.length} 章
              </span>
            </div>
            <div className="chapter-list stack" style={{ gap: 4 }}>
              {chapters.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className={`chapter-btn${ch.id === chapterId ? ' active' : ''}`}
                  onClick={() => {
                    setChapterId(ch.id);
                    setJumpNotice(null);
                    setHitSegId(null);
                  }}
                >
                  <span style={{ fontSize: 13.5, fontWeight: ch.id === chapterId ? 600 : 500 }}>
                    {ch.title}
                  </span>
                  <span className="mono muted" style={{ fontSize: 11.5 }}>
                    {ch.pageStart ? `p.${ch.pageStart}–${ch.pageEnd}` : '逐字稿'} ·{' '}
                    {ch.notesStatus === 'ready' ? '已就绪' : '待生成'}
                    {ch.warnings.length ? ' · ⚠' : ''}
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <section className="panel reader-sticky stack" style={{ gap: 11 }}>
            <div className="row-between">
              <div className="tabs">
                {pdfSources.length > 0 && (
                  <button
                    type="button"
                    className={`tab${sourceTab === 'pdf' ? ' active' : ''}`}
                    onClick={() => setSourceTab('pdf')}
                  >
                    PDF 讲义
                  </button>
                )}
                {textSources.length > 0 && (
                  <button
                    type="button"
                    className={`tab${sourceTab === 'transcript' ? ' active' : ''}`}
                    onClick={() => setSourceTab('transcript')}
                  >
                    逐字稿 / 原文
                  </button>
                )}
              </div>
              <span className="muted" style={{ fontSize: 12 }}>
                点击右侧引用徽章直达原文
              </span>
            </div>
            {sourceTab === 'pdf' && pdfSources.length > 0 ? (
              <PdfPane
                courseId={course.id}
                pdfSources={pdfSources}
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
                chapterSegments={detail?.transcriptSegments ?? []}
                activeSourceId={trSourceId}
                highlightSegmentId={hitSegId}
                jumpNotice={jumpNotice}
              />
            )}
          </section>

          <section>
            {detail ? (
              <NotesLayerView
                chapter={detail.chapter}
                notes={detail.notes}
                modality={course.modality}
                onJump={jump}
              />
            ) : (
              <div className="panel muted">正在加载章节笔记…</div>
            )}
          </section>
        </div>
      )}

      {tab === 'quiz' && <QuizPanel courseId={course.id} chapters={chapters} onJump={jump} />}
      {tab === 'anki' && <AnkiPanel courseId={course.id} chapters={chapters} onJump={jump} />}

      {tab === 'build' && !course.isDemo && (
        <div className="stack">
          {course.estimate && (
            <EstimateCard
              estimate={course.estimate}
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
