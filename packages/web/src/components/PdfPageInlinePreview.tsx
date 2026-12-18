'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  acquirePdfDocument,
  cancelAndAwaitRenderTask,
  getCachedPdfDocument,
  releaseCoursePdfDocuments,
  type CachedPdfDocProxy,
  type PdfPageProxy,
  type PdfRenderTask,
} from '@/lib/pdf-doc-cache';
import { IconCrop, IconPage, IconZoom } from './BrandIcons';

export interface NormalizedCropSelection {
  left: number;
  top: number;
  width: number;
  height: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

function clampUnit(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function computeCanvasCropSelection(
  start: { x: number; y: number },
  end: { x: number; y: number },
  canvasWidth: number,
  canvasHeight: number,
): NormalizedCropSelection {
  const x0 = clampUnit(start.x);
  const y0 = clampUnit(start.y);
  const x1 = clampUnit(end.x);
  const y1 = clampUnit(end.y);
  const left = Math.min(x0, x1);
  const top = Math.min(y0, y1);
  const width = Math.abs(x1 - x0);
  const height = Math.abs(y1 - y0);
  const safeW = Math.max(0, Math.floor(canvasWidth));
  const safeH = Math.max(0, Math.floor(canvasHeight));
  const sx = Math.min(safeW, Math.max(0, Math.round(left * safeW)));
  const sy = Math.min(safeH, Math.max(0, Math.round(top * safeH)));
  const sw = Math.min(Math.max(0, safeW - sx), Math.round(width * safeW));
  const sh = Math.min(Math.max(0, safeH - sy), Math.round(height * safeH));
  return { left, top, width, height, sx, sy, sw, sh };
}

export { acquirePdfDocument, getCachedPdfDocument, releaseCoursePdfDocuments };
export type { CachedPdfDocProxy };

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
  onCropToStemImage,
  cropDisabledReason,
  testId = 'pdf-inline-preview',
}: {
  courseId: string;
  sourceId: string;
  page: number;
  title: string;
  badgeText?: string;
  onJumpToReader?: () => void;
  onCollapse?: () => void;
  onCropToStemImage?: (blob: Blob) => Promise<void>;
  cropDisabledReason?: string;
  testId?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inlineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lightboxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inlineTaskRef = useRef<PdfRenderTask | null>(null);
  const lightboxTaskRef = useRef<PdfRenderTask | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const cropGenRef = useRef(0);
  const committedNormRectRef = useRef<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const [inView, setInView] = useState(false);
  const [numPages, setNumPages] = useState(0);
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lightboxError, setLightboxError] = useState<string | null>(null);

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxPage, setLightboxPage] = useState(page);
  const [zoom, setZoom] = useState(1);

  // Interactive crop-to-stem-image state
  const [cropMode, setCropMode] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragPoints, setDragPoints] = useState<{
    start: { x: number; y: number };
    end: { x: number; y: number };
  } | null>(null);
  const [croppedBlob, setCroppedBlob] = useState<Blob | null>(null);
  const [cropPreviewUrl, setCropPreviewUrl] = useState<string | null>(null);
  const [cropPixelSize, setCropPixelSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [savingCrop, setSavingCrop] = useState(false);
  const [cropNotice, setCropNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const clearCropPreview = useCallback(() => {
    cropGenRef.current += 1;
    committedNormRectRef.current = null;
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setCropPreviewUrl(null);
    setCroppedBlob(null);
    setCropPixelSize(null);
  }, []);

  const resetCropSelection = useCallback(() => {
    setDragging(false);
    setDragPoints(null);
    clearCropPreview();
  }, [clearCropPreview]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cropGenRef.current += 1;
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setLightboxPage(page);
    resetCropSelection();
    setCropNotice(null);
  }, [page, sourceId, courseId, resetCropSelection]);

  const activeSelection = useMemo(() => {
    if (!dragPoints) return null;
    const canvas = inlineCanvasRef.current;
    return computeCanvasCropSelection(
      dragPoints.start,
      dragPoints.end,
      canvas?.width ?? 1000,
      canvas?.height ?? 1000,
    );
  }, [dragPoints]);

  const resolveCanvasNormPoint = (clientX: number, clientY: number) => {
    const canvas = inlineCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clampUnit((clientX - rect.left) / rect.width),
      y: clampUnit((clientY - rect.top) / rect.height),
    };
  };

  const handleCropPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropMode || savingCrop || rendering || error) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const pt = resolveCanvasNormPoint(e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer event fallback */
    }
    clearCropPreview();
    setCropNotice(null);
    setDragging(true);
    setDragPoints({ start: pt, end: pt });
  };

  const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropMode || !dragging) return;
    const pt = resolveCanvasNormPoint(e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    setDragPoints((prev) => (prev ? { start: prev.start, end: pt } : null));
  };

  const finalizeCropSelection = (endPt?: { x: number; y: number } | null) => {
    if (!dragging || !dragPoints) return;
    setDragging(false);
    const finalEnd = endPt ?? dragPoints.end;
    const nextPoints = { start: dragPoints.start, end: finalEnd };
    setDragPoints(nextPoints);

    const srcCanvas = inlineCanvasRef.current;
    if (!srcCanvas || srcCanvas.width <= 0 || srcCanvas.height <= 0) return;

    const sel = computeCanvasCropSelection(
      nextPoints.start,
      nextPoints.end,
      srcCanvas.width,
      srcCanvas.height,
    );
    if (sel.sw < 16 || sel.sh < 16) {
      setDragPoints(null);
      setCropNotice({ kind: 'error', text: '选区过小，请按住鼠标拖拽框选完整的题图区域。' });
      return;
    }

    const out = document.createElement('canvas');
    out.width = sel.sw;
    out.height = sel.sh;
    const outCtx = out.getContext('2d');
    if (!outCtx) return;
    outCtx.fillStyle = '#ffffff';
    outCtx.fillRect(0, 0, sel.sw, sel.sh);
    outCtx.drawImage(srcCanvas, sel.sx, sel.sy, sel.sw, sel.sh, 0, 0, sel.sw, sel.sh);

    const gen = ++cropGenRef.current;
    const normRect = { left: sel.left, top: sel.top, width: sel.width, height: sel.height };
    out.toBlob((blob) => {
      // Guard against late async toBlob callbacks firing after unmount, page change, or re-drag
      if (!mountedRef.current || cropGenRef.current !== gen) return;
      if (!blob) {
        setCropNotice({ kind: 'error', text: '浏览器生成裁剪图片失败，请重试。' });
        return;
      }
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      const url = URL.createObjectURL(blob);
      previewUrlRef.current = url;
      committedNormRectRef.current = normRect;
      setCroppedBlob(blob);
      setCropPreviewUrl(url);
      setCropPixelSize({ width: sel.sw, height: sel.sh });
    }, 'image/png');
  };

  /**
   * Re-render the target PDF page offscreen at high resolution (~250+ DPI, scale 3.5 clamped to 4096px)
   * and crop the user's normalized rectangle so formulas and book diagrams stay razor-sharp.
   */
  const renderHighResCropBlob = async (normRect: {
    left: number;
    top: number;
    width: number;
    height: number;
  }): Promise<Blob | null> => {
    const docHandle = acquirePdfDocument(courseId, sourceId);
    let pg: PdfPageProxy | null = null;
    try {
      const doc = await docHandle.promise;
      const safePage = Math.min(Math.max(1, page), doc.numPages);
      pg = await doc.getPage(safePage);

      const baseVp = pg.getViewport({ scale: 1 });
      const maxDim = Math.max(baseVp.width, baseVp.height, 1);
      const hiResScale = Math.min(3.5, Math.max(2.0, 4096 / maxDim));
      const hiVp = pg.getViewport({ scale: hiResScale });

      const fullCanvas = document.createElement('canvas');
      fullCanvas.width = Math.max(1, Math.floor(hiVp.width));
      fullCanvas.height = Math.max(1, Math.floor(hiVp.height));
      const fullCtx = fullCanvas.getContext('2d');
      if (!fullCtx) return null;
      fullCtx.fillStyle = '#ffffff';
      fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);

      const renderTask = pg.render({ canvasContext: fullCtx, viewport: hiVp });
      await renderTask.promise;

      const hiSel = computeCanvasCropSelection(
        { x: normRect.left, y: normRect.top },
        { x: normRect.left + normRect.width, y: normRect.top + normRect.height },
        fullCanvas.width,
        fullCanvas.height,
      );
      if (hiSel.sw < 16 || hiSel.sh < 16) return null;

      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = hiSel.sw;
      cropCanvas.height = hiSel.sh;
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) return null;
      cropCtx.fillStyle = '#ffffff';
      cropCtx.fillRect(0, 0, hiSel.sw, hiSel.sh);
      cropCtx.drawImage(
        fullCanvas,
        hiSel.sx,
        hiSel.sy,
        hiSel.sw,
        hiSel.sh,
        0,
        0,
        hiSel.sw,
        hiSel.sh,
      );

      return await new Promise<Blob | null>((resolve) => {
        cropCanvas.toBlob((b) => resolve(b), 'image/png');
      });
    } catch {
      return null;
    } finally {
      try {
        pg?.cleanup?.();
      } catch {
        /* ignore page cleanup errors */
      }
      docHandle.release();
    }
  };

  const handleSaveCroppedStemImage = async () => {
    if (!onCropToStemImage || !croppedBlob || savingCrop) return;
    setSavingCrop(true);
    setCropNotice(null);
    const saveGen = cropGenRef.current;
    try {
      const normRect = committedNormRectRef.current;
      const hiResBlob = normRect ? await renderHighResCropBlob(normRect) : null;
      if (!mountedRef.current || cropGenRef.current !== saveGen) return;
      await onCropToStemImage(hiResBlob ?? croppedBlob);
      if (!mountedRef.current) return;
      resetCropSelection();
      setCropMode(false);
      setCropNotice({ kind: 'ok', text: '已高清裁剪并设为本题题图（题干下方可直接查看）。' });
    } catch (err) {
      if (!mountedRef.current) return;
      setCropNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) setSavingCrop(false);
    }
  };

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

  // Render inline preview canvas (ref-counted document + serialized canvas render task)
  useEffect(() => {
    if (!inView) return;
    let dead = false;
    const docHandle = acquirePdfDocument(courseId, sourceId);
    setRendering(true);
    setError(null);

    (async () => {
      let pg: PdfPageProxy | null = null;
      let currentTask: PdfRenderTask | null = null;
      try {
        const doc = await docHandle.promise;
        if (dead) return;
        setNumPages(doc.numPages);
        const safePage = Math.min(Math.max(1, page), doc.numPages);
        pg = await doc.getPage(safePage);
        if (dead) return;

        // P2-2: Always await prior render task cancellation before reusing the same canvas
        await cancelAndAwaitRenderTask(inlineTaskRef);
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
        currentTask = pg.render({ canvasContext: ctx, viewport: vp });
        inlineTaskRef.current = currentTask;
        await currentTask.promise;
        if (!dead) setRendering(false);
      } catch (err) {
        if ((err as { name?: string })?.name !== 'RenderingCancelledException' && !dead) {
          setError(`原页预览加载失败：${err instanceof Error ? err.message : String(err)}`);
          setRendering(false);
        }
      } finally {
        if (currentTask && inlineTaskRef.current === currentTask) {
          inlineTaskRef.current = null;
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
      inlineTaskRef.current?.cancel();
      docHandle.release();
    };
  }, [inView, courseId, sourceId, page]);

  // Render high-resolution canvas inside Lightbox when open
  useEffect(() => {
    if (!lightboxOpen) return;
    let dead = false;
    const docHandle = acquirePdfDocument(courseId, sourceId);
    setLightboxError(null);

    (async () => {
      let pg: PdfPageProxy | null = null;
      let currentTask: PdfRenderTask | null = null;
      try {
        const doc = await docHandle.promise;
        if (dead) return;
        setNumPages(doc.numPages);
        const safePage = Math.min(Math.max(1, lightboxPage), doc.numPages);
        pg = await doc.getPage(safePage);
        if (dead) return;

        // P2-2: Wait for previous lightbox render to fully settle on rapid zoom / page clicks
        await cancelAndAwaitRenderTask(lightboxTaskRef);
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
        currentTask = pg.render({ canvasContext: ctx, viewport: vp });
        lightboxTaskRef.current = currentTask;
        await currentTask.promise;
      } catch (err) {
        if ((err as { name?: string })?.name !== 'RenderingCancelledException' && !dead) {
          setLightboxError(`高清原页渲染失败：${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        if (currentTask && lightboxTaskRef.current === currentTask) {
          lightboxTaskRef.current = null;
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
      lightboxTaskRef.current?.cancel();
      docHandle.release();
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
          {onCropToStemImage && (
            <button
              type="button"
              className={`btn btn-sm ${cropMode ? 'btn-primary' : 'btn-ghost'}`}
              style={{ height: 25, padding: '0 8px', fontSize: 12 }}
              disabled={rendering || Boolean(error) || (!cropMode && Boolean(cropDisabledReason))}
              title={
                cropDisabledReason ||
                (cropMode ? '退出框选裁图模式' : '在原页上拖拽框选插图，裁剪保存为本题题图')
              }
              onClick={() => {
                resetCropSelection();
                setCropNotice(null);
                setCropMode((v) => !v);
              }}
              data-testid={`${testId}-crop-toggle-btn`}
            >
              <IconCrop />
              <span>{cropMode ? '退出框选' : '框选裁为题图'}</span>
            </button>
          )}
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

      {cropMode && (
        <div className="pdf-crop-bar" data-testid={`${testId}-crop-bar`}>
          {croppedBlob && cropPreviewUrl ? (
            <>
              <div className="row" style={{ gap: 8 }}>
                <img
                  src={cropPreviewUrl}
                  alt="裁剪选区预览"
                  className="pdf-crop-preview-thumb"
                  data-testid={`${testId}-crop-preview-img`}
                />
                <span className="mono num muted" style={{ fontSize: 12 }}>
                  已框选 {cropPixelSize?.width} × {cropPixelSize?.height} px
                </span>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                  disabled={savingCrop}
                  onClick={() => {
                    resetCropSelection();
                    setCropNotice(null);
                  }}
                >
                  重选
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                  disabled={savingCrop}
                  onClick={() => void handleSaveCroppedStemImage()}
                  data-testid={`${testId}-crop-save-btn`}
                >
                  {savingCrop ? '保存中…' : '设为本题题图'}
                </button>
              </div>
            </>
          ) : (
            <>
              <span>在下方原页上按住鼠标拖拽矩形选区，松手后可预览并设为本题题图</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ height: 25, padding: '0 8px', fontSize: 12 }}
                onClick={() => {
                  resetCropSelection();
                  setCropMode(false);
                }}
              >
                取消
              </button>
            </>
          )}
        </div>
      )}

      {cropNotice && (
        <div
          className="pdf-crop-bar"
          style={{
            color: cropNotice.kind === 'error' ? 'var(--danger)' : 'var(--green)',
            background: cropNotice.kind === 'error' ? 'var(--danger-soft)' : 'var(--green-soft)',
          }}
          data-testid={`${testId}-crop-notice`}
        >
          <span>{cropNotice.text}</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ height: 22, padding: '0 6px', fontSize: 11.5 }}
            onClick={() => setCropNotice(null)}
          >
            关闭
          </button>
        </div>
      )}

      <div
        className={`inline-pdf-body${cropMode ? ' is-cropping' : ''}`}
        role={cropMode ? undefined : 'button'}
        tabIndex={cropMode ? -1 : 0}
        aria-label={cropMode ? `框选裁剪 ${title}` : `点击放大查看 ${title}`}
        title={cropMode ? '按住鼠标拖拽框选题图区域' : '点击全屏放大查看高清原页'}
        onClick={() => {
          if (!cropMode && !error) {
            setLightboxPage(page);
            setZoom(1);
            setLightboxOpen(true);
          }
        }}
        onKeyDown={(e) => {
          if (!cropMode && (e.key === 'Enter' || e.key === ' ') && !error) {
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
            <div
              className={`inline-pdf-canvas-wrap${cropMode ? ' is-cropping' : ''}`}
              style={{ display: inView && !rendering ? 'inline-block' : 'none' }}
              onPointerDown={handleCropPointerDown}
              onPointerMove={handleCropPointerMove}
              onPointerUp={(e) => {
                if (!cropMode || !dragging) return;
                finalizeCropSelection(resolveCanvasNormPoint(e.clientX, e.clientY));
              }}
              onPointerCancel={() => {
                if (dragging) finalizeCropSelection();
              }}
              data-testid={`${testId}-canvas-stage`}
            >
              <canvas ref={inlineCanvasRef} className="inline-pdf-canvas" />
              {cropMode &&
                activeSelection &&
                activeSelection.width > 0.004 &&
                activeSelection.height > 0.004 && (
                  <div
                    className="pdf-crop-selection"
                    style={{
                      left: `${activeSelection.left * 100}%`,
                      top: `${activeSelection.top * 100}%`,
                      width: `${activeSelection.width * 100}%`,
                      height: `${activeSelection.height * 100}%`,
                    }}
                    data-testid={`${testId}-crop-selection`}
                  />
                )}
            </div>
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
          {lightboxError ? (
            <div className="muted" style={{ padding: '20px 16px', color: 'var(--danger)' }}>
              {lightboxError}
            </div>
          ) : (
            <canvas ref={lightboxCanvasRef} className="lightbox-pdf-canvas" />
          )}
        </MediaLightbox>
      )}
    </div>
  );
}
