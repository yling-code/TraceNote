'use client';

import { useEffect, useRef, useState } from 'react';
import { resolvePdfPageWarning, type Source } from '@course-notes/core/shared';
import {
  cancelAndAwaitRenderTask,
  type PdfPageProxy,
  type PdfRenderTask,
} from '@/lib/pdf-doc-cache';
import { IconSidebar } from './BrandIcons';
import {
  EdgePageTurnButtons,
  PageJumpIndicator,
  useReaderViewportNavigation,
} from './ReaderNavControls';

type PdfDocProxy = {
  numPages: number;
  getPage: (n: number) => Promise<PdfPageProxy>;
  destroy: () => Promise<void>;
};

export function PdfPane({
  courseId,
  pdfSources,
  hasTranscriptTab,
  onSwitchToTranscript,
  tocCollapsed,
  onToggleToc,
  activeSourceId,
  page,
  jumpNotice,
  hasVlm,
  onChangeSource,
  onChangePage,
  onRequestManualOverride,
}: {
  courseId: string;
  pdfSources: Source[];
  hasTranscriptTab?: boolean;
  onSwitchToTranscript?: () => void;
  tocCollapsed?: boolean;
  onToggleToc?: () => void;
  activeSourceId: string;
  page: number;
  jumpNotice?: string | null;
  hasVlm: boolean;
  onChangeSource: (id: string) => void;
  onChangePage: (p: number) => void;
  onRequestManualOverride?: (sourceId: string, page: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const docRef = useRef<PdfDocProxy | null>(null);
  const taskRef = useRef<PdfRenderTask | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const source =
    pdfSources.find((s) => s.id === activeSourceId && s.kind === 'pdf') ??
    pdfSources.find((s) => s.kind === 'pdf') ??
    pdfSources[0];
  const effectiveNumPages = numPages || source?.pageCount || 0;
  const safePage =
    effectiveNumPages > 0 ? Math.min(Math.max(1, page), effectiveNumPages) : Math.max(1, page);
  const pageMeta = source?.pages?.find((p) => p.page === safePage);

  const { viewportRef, handleViewportWheel, handleViewportKeyDown } = useReaderViewportNavigation({
    page: safePage,
    numPages: effectiveNumPages,
    sourceId: source?.id,
    onChangePage,
  });

  useEffect(() => {
    if (!source) return;
    let dead = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
        const doc = (await pdfjs.getDocument({
          url: `/api/courses/${encodeURIComponent(courseId)}/files/${encodeURIComponent(source.id)}`,
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
          disableAutoFetch: true,
          disableStream: false,
          rangeChunkSize: 262144,
        }).promise) as unknown as PdfDocProxy;
        if (dead) {
          await doc.destroy();
          return;
        }
        if (docRef.current) await docRef.current.destroy().catch(() => undefined);
        docRef.current = doc;
        setNumPages(doc.numPages);
        setLoading(false);
      } catch (e) {
        if (!dead) {
          setError(`PDF 加载失败：${String(e)}`);
          setLoading(false);
        }
      }
    })();
    return () => {
      dead = true;
      taskRef.current?.cancel();
      docRef.current?.destroy().catch(() => undefined);
      docRef.current = null;
    };
  }, [courseId, source?.id]);

  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || loading || !numPages) return;
    const p = Math.min(Math.max(1, page), numPages);
    let dead = false;
    (async () => {
      let pg: PdfPageProxy | null = null;
      let task: PdfRenderTask | null = null;
      try {
        await cancelAndAwaitRenderTask(taskRef);
        if (dead) return;
        pg = await doc.getPage(p);
        if (dead) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = pg.getViewport({ scale: scale * 1.4 });
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = `${Math.round(scale * 100)}%`;
        canvas.style.maxWidth = scale <= 1 ? '100%' : 'none';
        canvas.style.height = 'auto';
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        task = pg.render({ canvasContext: ctx, viewport: vp });
        taskRef.current = task;
        await task.promise;
      } catch (e) {
        if ((e as { name?: string })?.name !== 'RenderingCancelledException' && !dead) {
          setError(`第 ${p} 页渲染失败：${String(e)}`);
        }
      } finally {
        if (task && taskRef.current === task) {
          taskRef.current = null;
        }
        try {
          pg?.cleanup?.();
        } catch {
          /* ignore page cleanup errors */
        }
      }
    })();
    return () => {
      dead = true;
      taskRef.current?.cancel();
    };
  }, [page, scale, numPages, loading]);

  if (!source) {
    return (
      <div className="pdf-viewport muted" style={{ display: 'grid', placeItems: 'center' }}>
        当前课程无 PDF 讲义
      </div>
    );
  }

  const warn = resolvePdfPageWarning(pageMeta, hasVlm);
  const totalPages = numPages || source.pageCount || '?';

  return (
    <>
      <div className="pane-toolbar">
        <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'nowrap' }}>
          {onToggleToc && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ padding: '0 6px' }}
              onClick={onToggleToc}
              title={tocCollapsed ? '展开章节目录' : '收起章节目录'}
              aria-label={tocCollapsed ? '展开章节目录' : '收起章节目录'}
            >
              <IconSidebar />
            </button>
          )}

          {hasTranscriptTab && onSwitchToTranscript ? (
            <div className="segmented">
              <button type="button" className="seg-btn active">
                讲义
              </button>
              <button type="button" className="seg-btn" onClick={onSwitchToTranscript}>
                逐字稿
              </button>
            </div>
          ) : null}

          {pdfSources.length > 1 ? (
            <select
              className="select mono"
              style={{ width: 'auto', maxWidth: 190, height: 28, padding: '2px 8px', fontSize: 12 }}
              value={source.id}
              aria-label="切换课件或讲义文件"
              onChange={(e) => onChangeSource(e.target.value)}
              data-testid="courseware-source-select"
            >
              {pdfSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : (
            <span
              className="muted mono hide-xs"
              style={{
                fontSize: 12,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                maxWidth: hasTranscriptTab ? 130 : 210,
              }}
              title={source.name}
            >
              {source.name}
            </span>
          )}
        </div>

        <div className="row" style={{ gap: 4, flexWrap: 'nowrap', flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ padding: '0 7px' }}
            disabled={safePage <= 1}
            onClick={() => onChangePage(safePage - 1)}
            aria-label="上一页"
            title="上一页"
          >
            ‹
          </button>
          <PageJumpIndicator
            page={safePage}
            numPages={effectiveNumPages}
            totalDisplay={totalPages}
            onChangePage={onChangePage}
          />
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ padding: '0 7px' }}
            disabled={effectiveNumPages > 0 && safePage >= effectiveNumPages}
            onClick={() => onChangePage(safePage + 1)}
            aria-label="下一页"
            title="下一页"
          >
            ›
          </button>

          <span className="topbar-divider" style={{ margin: '0 2px' }} />

          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ padding: '0 6px' }}
            onClick={() => setScale((s) => Math.max(0.75, +(s - 0.15).toFixed(2)))}
            aria-label="缩小"
          >
            −
          </button>
          <span
            className="mono muted num"
            style={{ fontSize: 11.5, minWidth: 38, textAlign: 'center' }}
          >
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ padding: '0 6px' }}
            onClick={() => setScale((s) => Math.min(2, +(s + 0.15).toFixed(2)))}
            aria-label="放大"
          >
            +
          </button>
        </div>
      </div>

      {jumpNotice && (
        <div
          className="pane-inline-strip"
          style={{ background: 'var(--brand-soft)', color: 'var(--brand-ink)' }}
          data-testid="pdf-jump-notice"
        >
          {jumpNotice}
        </div>
      )}

      {warn && (
        <div
          className="pane-inline-strip row-between"
          style={{ background: 'var(--amber-soft)', color: 'var(--amber)' }}
          data-testid="pdf-page-warning"
        >
          <span>
            第 {page} 页：{warn}
          </span>
          {onRequestManualOverride && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ height: 24, padding: '0 8px', fontSize: 12 }}
              onClick={() => onRequestManualOverride(source.id, page)}
            >
              手动补录本页
            </button>
          )}
        </div>
      )}

      {error && (
        <div
          className="pane-inline-strip"
          style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
        >
          {error}
        </div>
      )}

      <div className="reader-stage-shell">
        <EdgePageTurnButtons
          page={safePage}
          numPages={effectiveNumPages}
          onChangePage={onChangePage}
        />
        <div
          ref={viewportRef}
          className="pdf-viewport"
          tabIndex={0}
          aria-label={`PDF 讲义阅读区，当前第 ${safePage} 页`}
          onWheel={handleViewportWheel}
          onKeyDown={handleViewportKeyDown}
          data-testid="pdf-reader-viewport"
        >
          {loading ? (
            <div className="muted" style={{ textAlign: 'center', paddingTop: 48 }}>
              正在离线渲染讲义…
            </div>
          ) : (
            <canvas ref={canvasRef} className="pdf-canvas" />
          )}
        </div>
      </div>
    </>
  );
}
