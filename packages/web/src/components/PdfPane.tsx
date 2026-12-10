'use client';

import { useEffect, useRef, useState } from 'react';
import { resolvePdfPageWarning, type Source } from '@course-notes/core/shared';

type PdfViewport = { width: number; height: number };
type PdfPageProxy = {
  getViewport: (p: { scale: number }) => PdfViewport;
  render: (p: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => {
    cancel: () => void;
    promise: Promise<void>;
  };
};
type PdfDocProxy = {
  numPages: number;
  getPage: (n: number) => Promise<PdfPageProxy>;
  destroy: () => Promise<void>;
};

export function PdfPane({
  courseId,
  pdfSources,
  activeSourceId,
  page,
  jumpNotice,
  hasVlm,
  onChangeSource,
  onChangePage,
}: {
  courseId: string;
  pdfSources: Source[];
  activeSourceId: string;
  page: number;
  jumpNotice?: string | null;
  hasVlm: boolean;
  onChangeSource: (id: string) => void;
  onChangePage: (p: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const docRef = useRef<PdfDocProxy | null>(null);
  const taskRef = useRef<{ cancel: () => void; promise: Promise<void> } | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const source = pdfSources.find((s) => s.id === activeSourceId) ?? pdfSources[0];
  const pageMeta = source?.pages?.find((p) => p.page === page);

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
    const doc = docRef.current,
      canvas = canvasRef.current;
    if (!doc || !canvas || loading || !numPages) return;
    const p = Math.min(Math.max(1, page), numPages);
    let dead = false;
    (async () => {
      try {
        taskRef.current?.cancel();
        const pg = await doc.getPage(p);
        if (dead) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2),
          vp = pg.getViewport({ scale: scale * 1.4 });
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = `${Math.round(scale * 100)}%`;
        canvas.style.height = 'auto';
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const task = pg.render({ canvasContext: ctx, viewport: vp });
        taskRef.current = task;
        await task.promise;
      } catch (e) {
        if ((e as { name?: string })?.name !== 'RenderingCancelledException' && !dead)
          setError(`第 ${p} 页渲染失败：${String(e)}`);
      }
    })();
    return () => {
      dead = true;
      taskRef.current?.cancel();
    };
  }, [page, scale, numPages, loading]);

  if (!source) return <div className="muted">当前课程无 PDF 原文。</div>;
  const warn = resolvePdfPageWarning(pageMeta, hasVlm);

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row-between">
        {pdfSources.length > 1 ? (
          <select
            className="select"
            style={{ width: 'auto', padding: '4px 8px' }}
            value={source.id}
            onChange={(e) => onChangeSource(e.target.value)}
          >
            {pdfSources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="muted mono" style={{ fontSize: 12.5 }}>
            {source.name}
          </span>
        )}
        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={page <= 1}
            onClick={() => onChangePage(page - 1)}
          >
            上一页
          </button>
          <span className="mono" style={{ fontSize: 13 }} data-testid="pdf-page-indicator">
            p.{page} / {numPages || source.pageCount || '?'}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={numPages > 0 && page >= numPages}
            onClick={() => onChangePage(page + 1)}
          >
            下一页
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setScale((s) => Math.max(0.75, +(s - 0.15).toFixed(2)))}
          >
            -
          </button>
          <span className="mono muted" style={{ fontSize: 12 }}>
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setScale((s) => Math.min(2, +(s + 0.15).toFixed(2)))}
          >
            +
          </button>
        </div>
      </div>
      {jumpNotice && (
        <div className="banner banner-blue" data-testid="pdf-jump-notice">
          {jumpNotice}
        </div>
      )}
      {warn && (
        <div className="banner banner-amber" data-testid="pdf-page-warning">
          ⚠ 第 {page} 页：{warn}
        </div>
      )}
      {error && <div className="banner banner-danger">{error}</div>}
      <div className="pdf-stage">
        {loading ? (
          <div className="muted" style={{ alignSelf: 'center' }}>
            正在离线渲染 PDF 讲义…
          </div>
        ) : (
          <canvas ref={canvasRef} className="pdf-canvas" />
        )}
      </div>
    </div>
  );
}
