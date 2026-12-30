'use client';

import { useEffect, useMemo, useState } from 'react';
import { resolvePdfPageWarning, type Segment, type Source } from '@course-notes/core/shared';
import { IconPage, IconSidebar, IconZoom } from './BrandIcons';
import { MathText } from './MathText';
import { MediaLightbox } from './PdfPageInlinePreview';
import {
  EdgePageTurnButtons,
  PageJumpIndicator,
  useReaderViewportNavigation,
} from './ReaderNavControls';

export type SlideBodyBlock =
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: Array<{ level: number; text: string }> }
  | { kind: 'table'; headers: string[]; rows: string[][] };

export interface ParsedSlideView {
  slideNumber: number;
  title: string;
  blocks: SlideBodyBlock[];
  speakerNotes: string;
  vlmOcrText: string;
  imageIds: string[];
  isManualOverride: boolean;
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return false;
  const cells = splitMarkdownTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function parseSlideSegmentForView(
  segment: Segment | undefined,
  slideNumber: number,
): ParsedSlideView {
  if (!segment) {
    return {
      slideNumber,
      title: '',
      blocks: [],
      speakerNotes: '',
      vlmOcrText: '',
      imageIds: [],
      isManualOverride: false,
    };
  }

  let speakerNotes = (segment.speakerNotes ?? '').replace(/\r\n?/g, '\n').trim();
  let vlmOcrText = (segment.vlmOcrText ?? '').replace(/\r\n?/g, '\n').trim();
  let rawBody: string;

  if (segment.isManualOverride) {
    rawBody = (segment.text ?? '').replace(/\r\n?/g, '\n').trim();
  } else if (typeof segment.slideBodyText === 'string') {
    // Preferred structured field: zero risk of truncating literal `[演讲者备注]` inside slide body or losing `[VLM 识图]`!
    rawBody = segment.slideBodyText.replace(/\r\n?/g, '\n').trim();
    if (!vlmOcrText && segment.text) {
      const vlmTag = '\n\n[VLM 识图]\n';
      const vlmIdx = segment.text.lastIndexOf(vlmTag);
      if (vlmIdx >= 0) {
        vlmOcrText = segment.text.slice(vlmIdx + vlmTag.length).trim();
      }
    }
  } else {
    // Backward-compatible fallback for legacy segments persisted before `slideBodyText` existed
    rawBody = (segment.originalText ?? segment.text ?? '').replace(/\r\n?/g, '\n').trim();
    const vlmTag = '\n\n[VLM 识图]\n';
    const fullTextNorm = (segment.text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!vlmOcrText) {
      const vlmIdx = fullTextNorm.lastIndexOf(vlmTag);
      if (vlmIdx >= 0) {
        vlmOcrText = fullTextNorm.slice(vlmIdx + vlmTag.length).trim();
      }
    }
    const bodyVlmIdx = rawBody.lastIndexOf(vlmTag);
    if (bodyVlmIdx >= 0) {
      rawBody = rawBody.slice(0, bodyVlmIdx).trim();
    }
    if (speakerNotes) {
      const exactSuffix = `\n\n[演讲者备注]\n${speakerNotes}`;
      if (rawBody.endsWith(exactSuffix)) {
        rawBody = rawBody.slice(0, -exactSuffix.length).trim();
      } else if (rawBody === `[演讲者备注]\n${speakerNotes}`) {
        rawBody = '';
      }
    } else {
      const notesTag = '\n\n[演讲者备注]\n';
      const lastNotesIdx = rawBody.lastIndexOf(notesTag);
      if (lastNotesIdx >= 0) {
        speakerNotes = rawBody.slice(lastNotesIdx + notesTag.length).trim();
        rawBody = rawBody.slice(0, lastNotesIdx).trim();
      } else if (rawBody.startsWith('[演讲者备注]\n')) {
        speakerNotes = rawBody.slice('[演讲者备注]\n'.length).trim();
        rawBody = '';
      }
    }
  }

  const title = (segment.slideTitle ?? segment.headingCandidates?.[0] ?? '').trim();

  // Remove duplicate leading title block from body text when pptx-parser emitted title in both fields
  const rawChunks = rawBody
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (title && rawChunks.length > 0) {
    const first = rawChunks[0]!;
    if (first === title || first.replace(/\s+/g, ' ') === title.replace(/\s+/g, ' ')) {
      rawChunks.shift();
    }
  }

  const blocks: SlideBodyBlock[] = [];
  for (const chunk of rawChunks) {
    const lines = chunk.split('\n');

    // 1. Markdown table detection (`| col1 | col2 |\n| --- | --- |...`)
    if (
      lines.length >= 2 &&
      lines[0]!.trim().startsWith('|') &&
      isMarkdownTableSeparator(lines[1]!)
    ) {
      const headers = splitMarkdownTableRow(lines[0]!);
      const rows = lines
        .slice(2)
        .filter((l) => l.trim().startsWith('|'))
        .map((l) => splitMarkdownTableRow(l));
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // 2. Mixed bullet lists and paragraphs within a shape block
    let pendingList: Array<{ level: number; text: string }> = [];
    let pendingPara: string[] = [];

    const flushList = () => {
      if (pendingList.length > 0) {
        blocks.push({ kind: 'list', items: pendingList });
        pendingList = [];
      }
    };
    const flushPara = () => {
      if (pendingPara.length > 0) {
        blocks.push({ kind: 'paragraph', text: pendingPara.join('\n').trim() });
        pendingPara = [];
      }
    };

    for (const line of lines) {
      const bulletMatch = /^(\s*)-\s+(.+)$/.exec(line);
      if (bulletMatch) {
        flushPara();
        const indentSpaces = bulletMatch[1]?.length ?? 0;
        const level = Math.min(4, Math.floor(indentSpaces / 2));
        pendingList.push({ level, text: bulletMatch[2]!.trim() });
      } else if (line.trim()) {
        flushList();
        pendingPara.push(line.trim());
      }
    }
    flushList();
    flushPara();
  }

  return {
    slideNumber,
    title,
    blocks,
    speakerNotes,
    vlmOcrText,
    imageIds: segment.slideImageIds ?? [],
    isManualOverride: Boolean(segment.isManualOverride),
  };
}

export function SlidePane({
  courseId,
  coursewareSources,
  hasTranscriptTab,
  onSwitchToTranscript,
  tocCollapsed,
  onToggleToc,
  activeSourceId,
  page,
  jumpNotice,
  highlightNonce,
  refreshVersion = 0,
  hasVlm,
  onChangeSource,
  onChangePage,
  onRequestManualOverride,
}: {
  courseId: string;
  coursewareSources: Source[];
  hasTranscriptTab?: boolean;
  onSwitchToTranscript?: () => void;
  tocCollapsed?: boolean;
  onToggleToc?: () => void;
  activeSourceId: string;
  page: number;
  jumpNotice?: string | null;
  highlightNonce?: number;
  refreshVersion?: number;
  hasVlm: boolean;
  onChangeSource: (id: string) => void;
  onChangePage: (p: number) => void;
  onRequestManualOverride?: (sourceId: string, page: number) => void;
}) {
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [isJumpHighlighted, setIsJumpHighlighted] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{
    url: string;
    title: string;
  } | null>(null);

  const source =
    coursewareSources.find((s) => s.id === activeSourceId) ??
    coursewareSources.find((s) => s.kind === 'pptx') ??
    coursewareSources[0];

  useEffect(() => {
    if (!source || source.kind !== 'pptx') return;
    let dead = false;
    setLoading(true);
    setError(null);
    fetch(
      `/api/courses/${encodeURIComponent(courseId)}?view=segments&sourceId=${encodeURIComponent(source.id)}`,
    )
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as { segments?: Segment[]; error?: string };
        if (!r.ok) throw new Error(d.error || `加载课件失败（HTTP ${r.status}）`);
        return d.segments ?? [];
      })
      .then((segs) => {
        if (dead) return;
        setSegments(segs);
        setLoading(false);
      })
      .catch((err) => {
        if (!dead) {
          setError(`PPTX 课件加载失败：${err instanceof Error ? err.message : String(err)}`);
          setLoading(false);
        }
      });
    return () => {
      dead = true;
    };
  }, [courseId, source?.id, source?.kind, refreshVersion]);

  // Brief highlight pulse when jumped from a `ppt:pN` citation badge
  useEffect(() => {
    if (!highlightNonce) return;
    setIsJumpHighlighted(true);
    const timer = window.setTimeout(() => setIsJumpHighlighted(false), 1800);
    return () => window.clearTimeout(timer);
  }, [highlightNonce]);

  const numPages = segments.length || source?.pageCount || 0;
  const safePage = numPages > 0 ? Math.min(Math.max(1, page), numPages) : Math.max(1, page);

  const { viewportRef, handleViewportWheel, handleViewportKeyDown } = useReaderViewportNavigation({
    page: safePage,
    numPages,
    sourceId: source?.id,
    onChangePage,
  });

  // Strictly match by `s.page === safePage` — NEVER fall back to array index so page labels can never mismatch!
  const activeSegment = useMemo(
    () => segments.find((s) => s.page === safePage),
    [segments, safePage],
  );
  const parsedSlide = useMemo(
    () => parseSlideSegmentForView(activeSegment, safePage),
    [activeSegment, safePage],
  );

  if (!source) {
    return (
      <div className="pdf-viewport muted" style={{ display: 'grid', placeItems: 'center' }}>
        当前课程无 PPTX 课件
      </div>
    );
  }

  const pageMeta = source.pages?.find((p) => p.page === safePage);
  const warn =
    parsedSlide.isManualOverride ||
    pageMeta?.ocrStatus === 'vlm_done' ||
    pageMeta?.ocrStatus === 'manual_override'
      ? undefined
      : (pageMeta?.warning ??
        (pageMeta?.ocrStatus === 'not_needed'
          ? undefined
          : resolvePdfPageWarning(pageMeta, hasVlm)));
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

          {coursewareSources.length > 1 ? (
            <select
              className="select mono"
              style={{ width: 'auto', maxWidth: 190, height: 28, padding: '2px 8px', fontSize: 12 }}
              value={source.id}
              aria-label="切换课件或讲义文件"
              onChange={(e) => onChangeSource(e.target.value)}
              data-testid="courseware-source-select"
            >
              {coursewareSources.map((s) => (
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
            numPages={numPages}
            totalDisplay={totalPages}
            onChangePage={onChangePage}
          />
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ padding: '0 7px' }}
            disabled={numPages > 0 && safePage >= numPages}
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
            onClick={() => setScale((s) => Math.max(0.85, +(s - 0.1).toFixed(2)))}
            aria-label="缩小字号"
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
            onClick={() => setScale((s) => Math.min(1.45, +(s + 0.1).toFixed(2)))}
            aria-label="放大字号"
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
            第 {safePage} 页：{warn}
          </span>
          {onRequestManualOverride && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ height: 24, padding: '0 8px', fontSize: 12 }}
              onClick={() => onRequestManualOverride(source.id, safePage)}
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
        <EdgePageTurnButtons page={safePage} numPages={numPages} onChangePage={onChangePage} />

        <div
          ref={viewportRef}
          className="pdf-viewport slide-viewport"
          tabIndex={0}
          aria-label={`PPTX 幻灯片阅读区，当前第 ${safePage} 页`}
          onWheel={handleViewportWheel}
          onKeyDown={handleViewportKeyDown}
          data-testid="slide-reader-viewport"
        >
          {loading ? (
            <div className="muted" style={{ textAlign: 'center', paddingTop: 48 }}>
              正在解析幻灯片结构…
            </div>
          ) : (
            <div className="slide-stage-inner" style={{ fontSize: `${Math.round(scale * 100)}%` }}>
              <article
                id={`slide-page-${safePage}`}
                className={`slide-card${isJumpHighlighted ? ' is-jump-highlighted' : ''}`}
                data-slide-page={safePage}
                data-highlighted={isJumpHighlighted ? 'true' : undefined}
                data-testid="slide-card"
              >
                <header className="slide-card-head">
                  <div className="row-between" style={{ gap: 8 }}>
                    <div className="row" style={{ gap: 6 }}>
                      <span className="cite-chip cite-pdf">
                        Slide {String(safePage).padStart(2, '0')}
                      </span>
                      {pageMeta?.kind === 'scanned' &&
                        !parsedSlide.isManualOverride &&
                        !parsedSlide.vlmOcrText && (
                          <span className="tag tag-amber">纯图幻灯片</span>
                        )}
                      {parsedSlide.vlmOcrText && !parsedSlide.isManualOverride && (
                        <span className="tag tag-green" data-testid="slide-vlm-done-badge">
                          VLM 已识图
                        </span>
                      )}
                      {parsedSlide.isManualOverride && (
                        <span className="tag tag-green">已手动补录</span>
                      )}
                    </div>
                    <span className="muted mono num" style={{ fontSize: 11.5 }}>
                      p.{safePage} / {totalPages}
                    </span>
                  </div>

                  {parsedSlide.title && (
                    <h3 className="slide-card-title" data-testid="slide-card-title">
                      <MathText text={parsedSlide.title} />
                    </h3>
                  )}
                </header>

                <div className="slide-card-body">
                  {parsedSlide.blocks.map((block, bIdx) => {
                    if (block.kind === 'table') {
                      return (
                        <div key={bIdx} className="slide-table-wrap">
                          <table className="slide-table" data-testid="slide-table">
                            <thead>
                              <tr>
                                {block.headers.map((h, hi) => (
                                  <th key={hi}>
                                    <MathText text={h} />
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {block.rows.map((row, ri) => (
                                <tr key={ri}>
                                  {block.headers.map((_, ci) => (
                                    <td key={ci}>
                                      <MathText text={row[ci] ?? ''} />
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    }

                    if (block.kind === 'list') {
                      return (
                        <ul key={bIdx} className="slide-bullet-list">
                          {block.items.map((item, li) => (
                            <li
                              key={li}
                              className="slide-bullet-item"
                              style={{ paddingLeft: `${item.level * 18}px` }}
                            >
                              <span className="slide-bullet-dot" aria-hidden="true">
                                {item.level === 0 ? '•' : '◦'}
                              </span>
                              <div className="slide-bullet-content">
                                <MathText text={item.text} />
                              </div>
                            </li>
                          ))}
                        </ul>
                      );
                    }

                    return (
                      <p key={bIdx} className="slide-paragraph">
                        <MathText text={block.text} />
                      </p>
                    );
                  })}

                  {parsedSlide.imageIds.length > 0 && (
                    <div
                      className={`slide-media-grid${parsedSlide.imageIds.length === 1 ? ' is-single' : ''}`}
                      data-testid="slide-media-grid"
                    >
                      {parsedSlide.imageIds.map((imgId, imgIdx) => {
                        const url = `/api/courses/${encodeURIComponent(courseId)}/slide-media/${encodeURIComponent(source.id)}/${encodeURIComponent(imgId)}`;
                        const imgTitle = `${source.name} · 第 ${safePage} 页插图 ${imgIdx + 1}`;
                        return (
                          <button
                            key={imgId}
                            type="button"
                            className="slide-media-btn"
                            title="点击放大查看高清插图"
                            onClick={() => setLightboxImage({ url, title: imgTitle })}
                            data-testid="slide-image-zoom-btn"
                          >
                            <img
                              src={url}
                              alt={imgTitle}
                              className="slide-media-img"
                              loading="lazy"
                            />
                            <span className="slide-media-zoom-pill">
                              <IconZoom />
                              <span>放大查看</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {parsedSlide.vlmOcrText && !parsedSlide.isManualOverride && (
                    <section className="slide-vlm-ocr-box" data-testid="slide-vlm-ocr-text">
                      <div className="slide-speaker-notes-label">VLM 视觉识图转录</div>
                      <div className="slide-speaker-notes-body">
                        {parsedSlide.vlmOcrText
                          .split(/\n+/)
                          .map((line) => line.trim())
                          .filter(Boolean)
                          .map((line, vi) => (
                            <p key={vi} style={{ margin: vi === 0 ? 0 : '6px 0 0' }}>
                              <MathText text={line} />
                            </p>
                          ))}
                      </div>
                    </section>
                  )}

                  {!parsedSlide.title &&
                    parsedSlide.blocks.length === 0 &&
                    parsedSlide.imageIds.length === 0 &&
                    !parsedSlide.vlmOcrText && (
                      <div className="muted" style={{ padding: '18px 0', fontSize: 13 }}>
                        本页幻灯片未包含可提取的正文或插图。
                      </div>
                    )}
                </div>

                {parsedSlide.speakerNotes && (
                  <aside className="slide-speaker-notes" data-testid="slide-speaker-notes">
                    <div className="slide-speaker-notes-label">演讲者备注</div>
                    <div className="slide-speaker-notes-body">
                      {parsedSlide.speakerNotes
                        .split(/\n+/)
                        .map((line) => line.trim())
                        .filter(Boolean)
                        .map((line, ni) => (
                          <p key={ni} style={{ margin: ni === 0 ? 0 : '6px 0 0' }}>
                            <MathText text={line} />
                          </p>
                        ))}
                    </div>
                  </aside>
                )}
              </article>
            </div>
          )}
        </div>
      </div>

      {lightboxImage && (
        <MediaLightbox title={lightboxImage.title} onClose={() => setLightboxImage(null)}>
          <img src={lightboxImage.url} alt={lightboxImage.title} className="lightbox-user-img" />
        </MediaLightbox>
      )}
    </>
  );
}

/**
 * Lightweight inline PPTX slide preview used inside QuizPanel (stem / answer-key citations)
 * so `.pptx` sources NEVER invoke `pdf.js` (`PdfPageInlinePreview`).
 */
export function SlidePageInlinePreview({
  courseId,
  sourceId,
  page,
  title,
  badgeText,
  onJumpToReader,
  onCollapse,
  testId = 'slide-inline-preview',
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
  const [segment, setSegment] = useState<Segment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setError(null);
    fetch(
      `/api/courses/${encodeURIComponent(courseId)}?view=segments&sourceId=${encodeURIComponent(sourceId)}`,
    )
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as { segments?: Segment[]; error?: string };
        if (!r.ok) throw new Error(d.error || `加载幻灯片失败（HTTP ${r.status}）`);
        return d.segments ?? [];
      })
      .then((segs) => {
        if (dead) return;
        setSegment(segs.find((s) => s.page === page) ?? null);
        setLoading(false);
      })
      .catch((err) => {
        if (!dead) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });
    return () => {
      dead = true;
    };
  }, [courseId, sourceId, page]);

  const parsed = useMemo(
    () => parseSlideSegmentForView(segment ?? undefined, page),
    [segment, page],
  );

  return (
    <div className="inline-pdf-card no-print" data-testid={testId}>
      <div className="inline-pdf-head">
        <div className="row" style={{ gap: 6, minWidth: 0 }}>
          <IconPage />
          <strong style={{ fontSize: 12.5 }}>{title}</strong>
          {badgeText && (
            <span className="muted mono" style={{ fontSize: 11.5 }}>
              {badgeText}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 6 }}>
          {onJumpToReader && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ height: 24, padding: '0 8px', fontSize: 12 }}
              onClick={onJumpToReader}
            >
              跳至阅读器
            </button>
          )}
          {onCollapse && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ height: 24, padding: '0 8px', fontSize: 12 }}
              onClick={onCollapse}
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div className="stack" style={{ padding: '12px 14px', gap: 10 }}>
        {loading ? (
          <div className="muted" style={{ fontSize: 12.5 }}>
            正在加载幻灯片第 {page} 页…
          </div>
        ) : error ? (
          <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>
        ) : !segment ? (
          <div className="muted" style={{ fontSize: 12.5 }}>
            未找到第 {page} 页幻灯片数据。
          </div>
        ) : (
          <>
            {parsed.title && (
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                <MathText text={parsed.title} />
              </div>
            )}
            {parsed.imageIds.length > 0 && (
              <div
                className={`slide-media-grid${parsed.imageIds.length === 1 ? ' is-single' : ''}`}
              >
                {parsed.imageIds.map((imgId, imgIdx) => {
                  const url = `/api/courses/${encodeURIComponent(courseId)}/slide-media/${encodeURIComponent(sourceId)}/${encodeURIComponent(imgId)}`;
                  const imgTitle = `${badgeText ?? 'PPTX'} · 第 ${page} 页插图 ${imgIdx + 1}`;
                  return (
                    <button
                      key={imgId}
                      type="button"
                      className="slide-media-btn"
                      onClick={() => setLightboxImage({ url, title: imgTitle })}
                    >
                      <img src={url} alt={imgTitle} className="slide-media-img" loading="lazy" />
                      <span className="slide-media-zoom-pill">
                        <IconZoom />
                        <span>放大查看</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {parsed.blocks.map((block, bIdx) =>
              block.kind === 'paragraph' ? (
                <p key={bIdx} className="slide-paragraph" style={{ margin: 0, fontSize: 13 }}>
                  <MathText text={block.text} />
                </p>
              ) : block.kind === 'list' ? (
                <ul key={bIdx} className="slide-bullet-list" style={{ margin: 0, fontSize: 13 }}>
                  {block.items.map((item, li) => (
                    <li
                      key={li}
                      className="slide-bullet-item"
                      style={{ paddingLeft: `${item.level * 14}px` }}
                    >
                      <span className="slide-bullet-dot" aria-hidden="true">
                        •
                      </span>
                      <div className="slide-bullet-content">
                        <MathText text={item.text} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div key={bIdx} className="slide-table-wrap">
                  <table className="slide-table">
                    <thead>
                      <tr>
                        {block.headers.map((h, hi) => (
                          <th key={hi}>
                            <MathText text={h} />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.rows.map((row, ri) => (
                        <tr key={ri}>
                          {block.headers.map((_, ci) => (
                            <td key={ci}>
                              <MathText text={row[ci] ?? ''} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ),
            )}
            {parsed.vlmOcrText && (
              <div className="muted" style={{ fontSize: 12.5, whiteSpace: 'pre-wrap' }}>
                <MathText text={parsed.vlmOcrText} />
              </div>
            )}
          </>
        )}
      </div>

      {lightboxImage && (
        <MediaLightbox title={lightboxImage.title} onClose={() => setLightboxImage(null)}>
          <img src={lightboxImage.url} alt={lightboxImage.title} className="lightbox-user-img" />
        </MediaLightbox>
      )}
    </div>
  );
}
