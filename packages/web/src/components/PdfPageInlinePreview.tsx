'use client';

import { useEffect, useRef, useState } from 'react';
import { IconPage, IconZoom } from './BrandIcons';

type PdfViewport = { width: number; height: number };
type PdfPageProxy = {
  getViewport: (p: { scale: number }) => PdfViewport;
  render: (p: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => {
    cancel: () => void;
    promise: Promise<void>;
  };
};
export type CachedPdfDocProxy = {
  numPages: number;
  getPage: (n: number) => Promise<PdfPageProxy>;
  destroy: () => Promise<void>;
};

const MAX_CACHED_PDF_DOCS = 8;

/**
 * Module-level cache of PDFDocumentProxy promises keyed by `${courseId}:${sourceId}`
 * (with HTTP 206 byte-range chunking enabled so 200 MB+ textbooks render single pages on demand).
 */
const pdfDocumentCache = new Map<string, Promise<CachedPdfDocProxy>>();

export function getCachedPdfDocument(
  courseId: string,
  sourceId: string,
): Promise<CachedPdfDocProxy> {
  const key = `${courseId}:${sourceId}`;
  const hit = pdfDocumentCache.get(key);
  if (hit) {
    // Refresh insertion order for simple LRU eviction
    pdfDocumentCache.delete(key);
    pdfDocumentCache.set(key, hit);
    return hit;
  }

  const loadingPromise = (async () => {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
    const doc = (await pdfjs.getDocument({
      url: `/api/courses/${encodeURIComponent(courseId)}/files/${encodeURIComponent(sourceId)}`,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      disableAutoFetch: true,
      disableStream: false,
      rangeChunkSize: 262144,
    }).promise) as unknown as CachedPdfDocProxy;
    return doc;
  })();

  loadingPromise.catch(() => {
    if (pdfDocumentCache.get(key) === loadingPromise) {
      pdfDocumentCache.delete(key);
    }
  });

  if (pdfDocumentCache.size >= MAX_CACHED_PDF_DOCS) {
    const oldestKey = pdfDocumentCache.keys().next().value;
    if (oldestKey) {
      const evicted = pdfDocumentCache.get(oldestKey);
      pdfDocumentCache.delete(oldestKey);
      void evicted?.then((d) => d.destroy()).catch(() => undefined);
    }
  }

  pdfDocumentCache.set(key, loadingPromise);
  return loadingPromise;
}

export function MediaLightbox({
  title,
  onClose,
  headerActions,
  children,
}: {
  title: string;
  onClose: () => void;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="lightbox-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="media-lightbox"
    >
      <div className="lightbox-shell" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-toolbar">
          <strong className="lightbox-title">{title}</strong>
          <div className="row" style={{ gap: 6 }}>
            {headerActions}
            <button
              type="button"
              className="btn btn-sm"
              onClick={onClose}
              data-testid="lightbox-close-btn"
            >
              关闭 (Esc)
            </button>
          </div>
        </div>
        <div
          className="lightbox-stage"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function PdfPageInlinePreview({
  courseId,
  sourceId,
  page,
  title,
  badgeText,
  onJumpToReader,
  onCollapse,
  testId = 'pdf-inline-preview',
}: {
  courseId: string;
  sourceId: string;
  page: number;
  title: string;
  badgeText?: string;
  onJumpToReader?: () => void;
  onCollapse?: () => void;
  testId?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inlineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lightboxCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [inView, setInView] = useState(false);
  const [numPages, setNumPages] = useState(0);
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxPage, setLightboxPage] = useState(page);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    setLightboxPage(page);
  }, [page]);

  // Lazy-trigger PDF rendering only when scrolled near viewport
  useEffect(() => {
    if (inView) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          obs.disconnect();
        }
      },
      { rootMargin: '260px 0px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [inView]);

  // Render inline preview canvas
  useEffect(() => {
    if (!inView) return;
    let dead = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    setRendering(true);
    setError(null);

    (async () => {
      try {
        const doc = await getCachedPdfDocument(courseId, sourceId);
        if (dead) return;
        setNumPages(doc.numPages);
        const safePage = Math.min(Math.max(1, page), doc.numPages);
        const pg = await doc.getPage(safePage);
        if (dead) return;
        const canvas = inlineCanvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = pg.getViewport({ scale: 1.45 });
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = pg.render({ canvasContext: ctx, viewport: vp });
        await renderTask.promise;
        if (!dead) setRendering(false);
      } catch (err) {
        if ((err as { name?: string })?.name !== 'RenderingCancelledException' && !dead) {
          setError(`原页预览加载失败：${err instanceof Error ? err.message : String(err)}`);
          setRendering(false);
        }
      }
    })();

    return () => {
      dead = true;
      renderTask?.cancel();
    };
  }, [inView, courseId, sourceId, page]);

  // Render high-resolution canvas inside Lightbox when open
  useEffect(() => {
    if (!lightboxOpen) return;
    let dead = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    (async () => {
      try {
        const doc = await getCachedPdfDocument(courseId, sourceId);
        if (dead) return;
        setNumPages(doc.numPages);
        const safePage = Math.min(Math.max(1, lightboxPage), doc.numPages);
        const pg = await doc.getPage(safePage);
        if (dead) return;
        const canvas = lightboxCanvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = pg.getViewport({ scale: 1.85 * zoom });
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = `${Math.round(vp.width)}px`;
        canvas.style.height = `${Math.round(vp.height)}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = pg.render({ canvasContext: ctx, viewport: vp });
        await renderTask.promise;
      } catch {
        /* ignore cancellation */
      }
    })();

    return () => {
      dead = true;
      renderTask?.cancel();
    };
  }, [lightboxOpen, courseId, sourceId, lightboxPage, zoom]);

  return (
    <div ref={containerRef} className="inline-pdf-card no-print" data-testid={testId}>
      <div className="inline-pdf-head">
        <div className="row" style={{ gap: 6, minWidth: 0 }}>
          <span className="cite-chip cite-pdf">
            <IconPage />
            <span>p.{page}</span>
          </span>
          <span className="inline-pdf-title">{title}</span>
          {badgeText && <span className="tag">{badgeText}</span>}
        </div>

        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ height: 25, padding: '0 8px', fontSize: 12 }}
            onClick={() => {
              setLightboxPage(page);
              setZoom(1);
              setLightboxOpen(true);
            }}
            data-testid={`${testId}-zoom-btn`}
          >
            <IconZoom />
            <span>放大</span>
          </button>
          {onJumpToReader && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ height: 25, padding: '0 8px', fontSize: 12 }}
              onClick={onJumpToReader}
              data-testid={`${testId}-jump-btn`}
            >
              跳至阅读器
            </button>
          )}
          {onCollapse && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ height: 25, padding: '0 8px', fontSize: 12 }}
              onClick={onCollapse}
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div
        className="inline-pdf-body"
        role="button"
        tabIndex={0}
        aria-label={`点击放大查看 ${title}`}
        title="点击全屏放大查看高清原页"
        onClick={() => {
          if (!error) {
            setLightboxPage(page);
            setZoom(1);
            setLightboxOpen(true);
          }
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !error) {
            e.preventDefault();
            setLightboxPage(page);
            setZoom(1);
            setLightboxOpen(true);
          }
        }}
      >
        {error ? (
          <div className="muted" style={{ padding: '14px 12px', color: 'var(--danger)' }}>
            {error}
          </div>
        ) : (
          <>
            {(!inView || rendering) && (
              <div className="muted" style={{ padding: '20px 12px', fontSize: 12.5 }}>
                正在按需分片加载第 {page} 页原图…
              </div>
            )}
            <canvas
              ref={inlineCanvasRef}
              className="inline-pdf-canvas"
              style={{ display: inView && !rendering ? 'block' : 'none' }}
            />
          </>
        )}
      </div>

      {lightboxOpen && (
        <MediaLightbox
          title={`${title}${numPages ? `（p.${lightboxPage} / ${numPages}）` : `（p.${lightboxPage}）`}`}
          onClose={() => setLightboxOpen(false)}
          headerActions={
            <>
              {numPages > 1 && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={lightboxPage <= 1}
                    onClick={() => setLightboxPage((p) => Math.max(1, p - 1))}
                  >
                    ‹ 上一页
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={lightboxPage >= numPages}
                    onClick={() => setLightboxPage((p) => Math.min(numPages, p + 1))}
                  >
                    下一页 ›
                  </button>
                  <span className="topbar-divider" />
                </>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.2).toFixed(2)))}
                aria-label="缩小"
              >
                −
              </button>
              <span
                className="mono num muted"
                style={{ fontSize: 12, minWidth: 44, textAlign: 'center' }}
              >
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(2)))}
                aria-label="放大"
              >
                +
              </button>
              {zoom !== 1 && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setZoom(1)}>
                  100%
                </button>
              )}
              {onJumpToReader && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setLightboxOpen(false);
                    onJumpToReader();
                  }}
                >
                  跳至阅读器
                </button>
              )}
            </>
          }
        >
          <canvas ref={lightboxCanvasRef} className="lightbox-pdf-canvas" />
        </MediaLightbox>
      )}
    </div>
  );
}
