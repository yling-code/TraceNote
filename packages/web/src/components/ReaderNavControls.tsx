'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

function isDomElementVisible(el: Element): boolean {
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.hidden === 'boolean' && htmlEl.hidden) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  if (typeof htmlEl.getClientRects === 'function') {
    return htmlEl.getClientRects().length > 0;
  }
  return htmlEl.offsetParent !== null;
}

/**
 * Shared guard preventing keyboard shortcuts from hijacking inputs, selects, textareas,
 * contentEditable nodes, tutor/shortcut-blocked drawers, IME composition, key repeats,
 * interactive controls (Space on buttons/links/summaries), or any visible modal/dialog/Lightbox/Ctrl+K.
 */
export function isKeyboardShortcutBlocked(
  target: EventTarget | null,
  options?: {
    hasLocalModalOpen?: boolean;
    isComposing?: boolean;
    repeat?: boolean;
    isSpaceKey?: boolean;
    blockInteractiveControls?: boolean;
  },
): boolean {
  if (options?.hasLocalModalOpen) return true;
  if (options?.isComposing || options?.repeat) return true;

  const blockInteractive = Boolean(options?.isSpaceKey || options?.blockInteractiveControls);

  const checkElement = (node: EventTarget | null): boolean => {
    if (!node || typeof node !== 'object') return false;
    const el = node as HTMLElement;
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    if (blockInteractive && (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY')) return true;
    if (typeof el.closest === 'function') {
      if (
        el.closest(
          '[contenteditable="true"], [role="textbox"], [data-shortcut-block], .quiz-tutor-drawer',
        )
      ) {
        return true;
      }
      if (blockInteractive && el.closest('button, a, summary, [role="button"]')) {
        return true;
      }
    }
    return false;
  };

  if (checkElement(target)) return true;
  if (typeof document !== 'undefined') {
    if (checkElement(document.activeElement)) return true;
    const modals = document.querySelectorAll(
      '[role="dialog"], [aria-modal="true"], .lightbox-backdrop, .cmdk-backdrop',
    );
    for (const modal of Array.from(modals)) {
      if (isDomElementVisible(modal)) return true;
    }
  }
  return false;
}

export function clampPageNumber(rawPage: number, maxPages: number): number {
  if (maxPages <= 0) return Math.max(1, Math.floor(rawPage) || 1);
  return Math.min(maxPages, Math.max(1, Math.floor(rawPage) || 1));
}

export function PageJumpIndicator({
  page,
  numPages,
  totalDisplay,
  onChangePage,
}: {
  page: number;
  numPages: number;
  totalDisplay: number | string;
  onChangePage: (nextPage: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const cancellingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editing) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editing]);

  const commitJump = () => {
    setEditing(false);
    if (numPages <= 0) return;
    const cleaned = draft.trim().replace(/^p\.?\s*/i, '');
    if (!cleaned || !/^-?\d+$/.test(cleaned)) return;
    const parsed = Number.parseInt(cleaned, 10);
    if (!Number.isFinite(parsed)) return;
    const target = clampPageNumber(parsed, numPages);
    if (target !== page) {
      onChangePage(target);
    }
  };

  if (editing) {
    return (
      <span className="page-jump-editor mono num" data-testid="pdf-page-indicator">
        <span className="muted">p.</span>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          className="page-jump-input mono num"
          aria-label="输入目标页码跳转"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              commitJump();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancellingRef.current = true;
              setEditing(false);
            }
          }}
          onBlur={() => {
            if (cancellingRef.current) {
              cancellingRef.current = false;
              return;
            }
            commitJump();
          }}
          data-testid="pdf-page-jump-input"
        />
        <span className="muted">/ {totalDisplay}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      className="page-jump-trigger mono num"
      onClick={() => {
        if (numPages <= 0) return;
        cancellingRef.current = false;
        setDraft(String(page));
        setEditing(true);
      }}
      title={numPages > 0 ? `点击输入页码直达（1–${numPages}）` : undefined}
      aria-label={`当前第 ${page} 页，共 ${totalDisplay} 页，点击输入页码跳转`}
      data-testid="pdf-page-indicator"
    >
      p.{page} / {totalDisplay}
    </button>
  );
}

export function EdgePageTurnButtons({
  page,
  numPages,
  onChangePage,
}: {
  page: number;
  numPages: number;
  onChangePage: (nextPage: number) => void;
}) {
  const canPrev = page > 1;
  const canNext = numPages > 0 && page < numPages;

  return (
    <>
      <button
        type="button"
        className="reader-edge-btn reader-edge-prev no-print"
        disabled={!canPrev}
        onClick={() => {
          if (canPrev) onChangePage(page - 1);
        }}
        aria-label="上一页"
        title={canPrev ? `上一页 (p.${page - 1})` : '已是第一页'}
        data-testid="pdf-edge-prev-btn"
      >
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path
            d="M11.25 4.25 6.5 9l4.75 4.75"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <button
        type="button"
        className="reader-edge-btn reader-edge-next no-print"
        disabled={!canNext}
        onClick={() => {
          if (canNext) onChangePage(page + 1);
        }}
        aria-label="下一页"
        title={canNext ? `下一页 (p.${page + 1})` : '已是最后一页'}
        data-testid="pdf-edge-next-btn"
      >
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path
            d="M6.75 4.25 11.5 9l-4.75 4.75"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </>
  );
}

const WHEEL_MIN_DELTA = 10;
const WHEEL_ACCUM_THRESHOLD = 90;
const WHEEL_GESTURE_RESET_MS = 220;
const WHEEL_SILENCE_UNLOCK_MS = 180;

export function useReaderViewportNavigation({
  page,
  numPages,
  sourceId,
  onChangePage,
}: {
  page: number;
  numPages: number;
  sourceId?: string;
  onChangePage: (nextPage: number) => void;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  // Trackpad inertia wheel lock: stays locked after a page turn until >=180ms of wheel silence OR direction reversal
  const wheelLockRef = useRef<{ locked: boolean; lastEventAt: number; dir: number }>({
    locked: false,
    lastEventAt: 0,
    dir: 0,
  });
  const wheelAccumRef = useRef<{ dir: number; delta: number; lastAt: number }>({
    dir: 0,
    delta: 0,
    lastAt: 0,
  });

  // Reset scroll position & accumulated wheel gesture whenever page or source switches
  useEffect(() => {
    wheelAccumRef.current = { dir: 0, delta: 0, lastAt: 0 };
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
    }
  }, [page, sourceId]);

  const handleViewportWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey || e.altKey || numPages <= 1) return;
      if (Math.abs(e.deltaY) < WHEEL_MIN_DELTA || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (isKeyboardShortcutBlocked(null)) return;

      const el = viewportRef.current;
      if (!el) return;

      const now = Date.now();
      const dir = e.deltaY > 0 ? 1 : -1;

      // Absorb post-turn trackpad inertia on short pages until a clean >=180ms silence gap or direction reversal
      const lock = wheelLockRef.current;
      if (lock.locked) {
        if (now - lock.lastEventAt >= WHEEL_SILENCE_UNLOCK_MS || dir !== lock.dir) {
          lock.locked = false;
        } else {
          lock.lastEventAt = now;
          return;
        }
      }

      const atTop = el.scrollTop <= 1;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      const wantNext = dir > 0 && atBottom && page < numPages;
      const wantPrev = dir < 0 && atTop && page > 1;

      if (!wantNext && !wantPrev) {
        wheelAccumRef.current = { dir: 0, delta: 0, lastAt: 0 };
        return;
      }

      const acc = wheelAccumRef.current;
      if (acc.dir !== dir || now - acc.lastAt > WHEEL_GESTURE_RESET_MS) {
        acc.dir = dir;
        acc.delta = 0;
      }
      acc.delta += Math.abs(e.deltaY);
      acc.lastAt = now;

      if (acc.delta >= WHEEL_ACCUM_THRESHOLD) {
        wheelLockRef.current = { locked: true, lastEventAt: now, dir };
        wheelAccumRef.current = { dir: 0, delta: 0, lastAt: 0 };
        el.scrollTop = 0;
        onChangePage(wantNext ? page + 1 : page - 1);
      }
    },
    [numPages, onChangePage, page],
  );

  const handleViewportKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        e.nativeEvent?.isComposing ||
        e.repeat
      ) {
        return;
      }
      if (
        isKeyboardShortcutBlocked(e.target, {
          isComposing: e.nativeEvent?.isComposing,
          repeat: e.repeat,
        })
      ) {
        return;
      }

      const el = viewportRef.current;
      const canScrollHorizontally = Boolean(el && el.scrollWidth > el.clientWidth + 2);

      if (e.key === 'ArrowLeft') {
        if (canScrollHorizontally && el && el.scrollLeft > 1) return;
        if (page > 1) {
          e.preventDefault();
          onChangePage(page - 1);
        }
      } else if (e.key === 'ArrowRight') {
        if (canScrollHorizontally && el && el.scrollLeft + el.clientWidth < el.scrollWidth - 2) {
          return;
        }
        if (numPages > 0 && page < numPages) {
          e.preventDefault();
          onChangePage(page + 1);
        }
      } else if (e.key === 'PageUp') {
        if (page > 1) {
          e.preventDefault();
          onChangePage(page - 1);
        }
      } else if (e.key === 'PageDown') {
        if (numPages > 0 && page < numPages) {
          e.preventDefault();
          onChangePage(page + 1);
        }
      }
    },
    [numPages, onChangePage, page],
  );

  return {
    viewportRef,
    handleViewportWheel,
    handleViewportKeyDown,
  };
}
