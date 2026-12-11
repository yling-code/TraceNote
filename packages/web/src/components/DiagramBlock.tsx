'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { sanitizeDiagramSvg, type Diagram } from '@course-notes/core/shared';
import { IconZoom } from './BrandIcons';
import { MediaLightbox } from './PdfPageInlinePreview';

/** Strip accidental ```mermaid ... ``` markdown fences around Mermaid source. */
export function normalizeMermaidCode(raw: string): string {
  let src = raw.trim();
  if (/^```(?:mermaid)?\s*\r?\n/i.test(src) && /\r?\n```\s*$/.test(src)) {
    src = src
      .replace(/^```(?:mermaid)?\s*\r?\n/i, '')
      .replace(/\r?\n```\s*$/, '')
      .trim();
  }
  return src;
}

const DARK_INK_TOKEN_RE =
  /^(?:#000|#000000|black|#111|#111111|#141920|#1e293b|#1f2937|#222|#222222|#333|#333333|#334155|#44505e)$/i;
const LIGHT_PAPER_TOKEN_RE = /^(?:#fff|#ffffff|white|#f8fafc|#f4f6f7|#edf0f3|#f9fafb)$/i;
const PINE_BRAND_TOKEN_RE = /^(?:#155e5f|#104d4e|#104a4b)$/i;
const PINE_SOFT_TOKEN_RE = /^(?:#e7f2f2|#ecf2f9)$/i;

function remapColorTokenForDark(token: string): string {
  const t = token.trim();
  if (DARK_INK_TOKEN_RE.test(t)) return '#e8edf3';
  if (LIGHT_PAPER_TOKEN_RE.test(t)) return '#1f252d';
  if (PINE_BRAND_TOKEN_RE.test(t)) return '#46b5b3';
  if (PINE_SOFT_TOKEN_RE.test(t)) return '#1d2f32';
  return token;
}

/**
 * Sanitize geometric SVG via shared `@course-notes/core/shared` whitelist and adapt
 * hardcoded dark-ink / light-fill tokens when rendered on Graphite dark theme.
 * Runs `sanitizeDiagramSvg` both before and after color adaptation to guarantee XSS invariance.
 */
export function adaptSanitizedSvgForTheme(rawSvg: string, theme: 'light' | 'dark'): string | null {
  const clean = sanitizeDiagramSvg(rawSvg);
  if (!clean) return null;
  if (theme !== 'dark') return clean;

  const adapted = clean
    .replace(/\b(stroke|fill)="([^"]+)"/gi, (_m, attr: string, val: string) => {
      return `${attr}="${remapColorTokenForDark(val)}"`;
    })
    .replace(/\b(stroke|fill|color)\s*:\s*([^;"]+)/gi, (_m, prop: string, val: string) => {
      return `${prop}:${remapColorTokenForDark(val)}`;
    });

  return sanitizeDiagramSvg(adapted) ?? clean;
}

// Serialize Mermaid initialize + render calls so concurrent diagrams never race global config
let mermaidQueue: Promise<void> = Promise.resolve();
let mermaidCounter = 0;

function enqueueMermaidTask<T>(fn: () => Promise<T>): Promise<T> {
  const next = mermaidQueue.then(fn, fn);
  mermaidQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function getCurrentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function DiagramBlock({
  diagram,
  className = '',
}: {
  diagram?: Diagram | null;
  className?: string;
}) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [printing, setPrinting] = useState(false);
  const [mermaidSvg, setMermaidSvg] = useState<string | null>(null);
  const [mermaidFailed, setMermaidFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const sync = () => setTheme(getCurrentTheme());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const onBeforePrint = () => setPrinting(true);
    const onAfterPrint = () => setPrinting(false);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      obs.disconnect();
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, []);

  const effectiveTheme: 'light' | 'dark' = printing ? 'light' : theme;

  const cleanSvgMarkup = useMemo(() => {
    if (!diagram || diagram.kind !== 'svg') return null;
    return adaptSanitizedSvgForTheme(diagram.code, effectiveTheme);
  }, [diagram, effectiveTheme]);

  useEffect(() => {
    if (!diagram || diagram.kind !== 'mermaid') {
      setMermaidSvg(null);
      setMermaidFailed(false);
      return;
    }
    const code = normalizeMermaidCode(diagram.code);
    if (!code) {
      setMermaidSvg(null);
      setMermaidFailed(true);
      return;
    }

    let dead = false;
    setMermaidFailed(false);

    void enqueueMermaidTask(async () => {
      if (dead) return;
      const renderId = `tn_mmd_${reactId}_${++mermaidCounter}`;
      try {
        const mod = await import('mermaid');
        const mermaid = mod.default;
        const isDark = effectiveTheme === 'dark';

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          theme: 'base',
          fontFamily:
            'Inter, HarmonyOS Sans SC, MiSans, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif',
          themeVariables: isDark
            ? {
                darkMode: true,
                background: 'transparent',
                primaryColor: '#1b2e31',
                primaryTextColor: '#e8edf3',
                primaryBorderColor: '#46b5b3',
                lineColor: '#9fb0c3',
                secondaryColor: '#1f252d',
                secondaryTextColor: '#e8edf3',
                secondaryBorderColor: '#374250',
                tertiaryColor: '#171b21',
                tertiaryTextColor: '#aeb8c6',
                tertiaryBorderColor: '#262e38',
                mainBkg: '#1b2e31',
                nodeBorder: '#46b5b3',
                clusterBkg: '#1f252d',
                clusterBorder: '#374250',
                titleColor: '#e8edf3',
                edgeLabelBackground: '#171b21',
                textColor: '#e8edf3',
              }
            : {
                darkMode: false,
                background: 'transparent',
                primaryColor: '#e7f2f2',
                primaryTextColor: '#141920',
                primaryBorderColor: '#155e5f',
                lineColor: '#44505e',
                secondaryColor: '#edf0f3',
                secondaryTextColor: '#141920',
                secondaryBorderColor: '#c7d0dc',
                tertiaryColor: '#ffffff',
                tertiaryTextColor: '#44505e',
                tertiaryBorderColor: '#dfe4ea',
                mainBkg: '#e7f2f2',
                nodeBorder: '#155e5f',
                clusterBkg: '#f4f6f7',
                clusterBorder: '#c7d0dc',
                titleColor: '#141920',
                edgeLabelBackground: '#ffffff',
                textColor: '#141920',
              },
        });

        const valid = await mermaid.parse(code, { suppressErrors: true });
        if (!valid) {
          if (!dead) {
            setMermaidSvg(null);
            setMermaidFailed(true);
          }
          return;
        }

        const { svg } = await mermaid.render(renderId, code);
        if (!dead) {
          if (svg && svg.includes('<svg')) {
            setMermaidSvg(svg);
            setMermaidFailed(false);
          } else {
            setMermaidSvg(null);
            setMermaidFailed(true);
          }
        }
      } catch {
        // Silently hide on any parse/render error and purge stray temp DOM element if created
        if (typeof document !== 'undefined') {
          document.getElementById(renderId)?.remove();
          document.getElementById(`d${renderId}`)?.remove();
        }
        if (!dead) {
          setMermaidSvg(null);
          setMermaidFailed(true);
        }
      }
    });

    return () => {
      dead = true;
    };
  }, [diagram, effectiveTheme, reactId]);

  if (!diagram || !diagram.code?.trim()) return null;

  const activeSvg = diagram.kind === 'svg' ? cleanSvgMarkup : mermaidSvg;
  if (diagram.kind === 'svg' && !activeSvg) return null;
  if (diagram.kind === 'mermaid' && (mermaidFailed || !activeSvg)) return null;
  if (!activeSvg) return null;

  const captionLabel = diagram.caption?.trim()
    ? `辅助理解示意图 · ${diagram.caption.trim()}`
    : '辅助理解示意图';

  return (
    <figure
      className={`diagram-block${className ? ` ${className}` : ''}`}
      data-testid={`diagram-block-${diagram.kind}`}
    >
      <div
        className="diagram-stage"
        role="button"
        tabIndex={0}
        aria-label={`点击放大查看 ${captionLabel}`}
        title="点击放大示意图"
        onClick={() => {
          setZoom(1);
          setLightboxOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setZoom(1);
            setLightboxOpen(true);
          }
        }}
        dangerouslySetInnerHTML={{ __html: activeSvg }}
      />
      <figcaption className="diagram-caption">
        <span>{captionLabel}</span>
        <button
          type="button"
          className="diagram-zoom-link no-print"
          onClick={() => {
            setZoom(1);
            setLightboxOpen(true);
          }}
        >
          <IconZoom />
          <span>放大</span>
        </button>
      </figcaption>

      {lightboxOpen && (
        <MediaLightbox
          title={captionLabel}
          onClose={() => setLightboxOpen(false)}
          headerActions={
            <>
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
            </>
          }
        >
          <div
            className="lightbox-diagram-canvas"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
            dangerouslySetInnerHTML={{ __html: activeSvg }}
          />
        </MediaLightbox>
      )}
    </figure>
  );
}
