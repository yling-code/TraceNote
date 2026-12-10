'use client';

import { useEffect, useState } from 'react';
import { formatTimestamp, type Segment, type Source } from '@course-notes/core/shared';
import { IconSidebar } from './BrandIcons';

export function TranscriptPane({
  courseId,
  textSources,
  hasPdfTab,
  onSwitchToPdf,
  tocCollapsed,
  onToggleToc,
  chapterSegments,
  activeSourceId,
  highlightSegmentId,
  jumpNotice,
}: {
  courseId: string;
  textSources: Source[];
  hasPdfTab?: boolean;
  onSwitchToPdf?: () => void;
  tocCollapsed?: boolean;
  onToggleToc?: () => void;
  chapterSegments: Segment[];
  activeSourceId?: string;
  highlightSegmentId?: string | null;
  jumpNotice?: string | null;
}) {
  const [sourceId, setSourceId] = useState(activeSourceId || textSources[0]?.id || '');
  const [extra, setExtra] = useState<Segment[] | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (activeSourceId) setSourceId(activeSourceId);
  }, [activeSourceId]);

  useEffect(() => {
    if (highlightSegmentId && !chapterSegments.some((s) => s.id === highlightSegmentId)) {
      setShowAll(true);
    }
  }, [highlightSegmentId, chapterSegments]);

  useEffect(() => {
    if (!showAll || !sourceId) {
      setExtra(null);
      return;
    }
    let dead = false;
    fetch(
      `/api/courses/${encodeURIComponent(courseId)}?view=segments&sourceId=${encodeURIComponent(sourceId)}`,
    )
      .then((r) => r.json())
      .then((d: { segments?: Segment[] }) => {
        if (!dead && d.segments) setExtra(d.segments);
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [courseId, sourceId, showAll]);

  const segments =
    showAll && extra ? extra : chapterSegments.length ? chapterSegments : (extra ?? []);

  useEffect(() => {
    if (highlightSegmentId) {
      document
        .getElementById(`seg-${highlightSegmentId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightSegmentId, segments]);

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

          {hasPdfTab && onSwitchToPdf ? (
            <div className="segmented">
              <button type="button" className="seg-btn" onClick={onSwitchToPdf}>
                讲义
              </button>
              <button type="button" className="seg-btn active">
                逐字稿
              </button>
            </div>
          ) : null}

          {textSources.length > 1 ? (
            <select
              className="select mono"
              style={{ width: 'auto', height: 28, padding: '2px 8px', fontSize: 12 }}
              value={sourceId}
              onChange={(e) => {
                setSourceId(e.target.value);
                setShowAll(true);
              }}
            >
              {textSources.map((s) => (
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
                maxWidth: 160,
              }}
              title={textSources[0]?.name}
            >
              {textSources[0]?.name ?? '课堂逐字稿'}
            </span>
          )}
        </div>

        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
          <span className="muted mono num" style={{ fontSize: 12 }}>
            {segments.length} 段
          </span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setShowAll((v) => !v)}
          >
            {showAll ? '本章片段' : '全部原文'}
          </button>
        </div>
      </div>

      {jumpNotice && (
        <div
          className="pane-inline-strip"
          style={{ background: 'var(--cite-tr-bg)', color: 'var(--cite-tr-ink)' }}
          data-testid="transcript-jump-notice"
        >
          {jumpNotice}
        </div>
      )}

      <div className="transcript-viewport">
        {!segments.length ? (
          <div className="muted" style={{ padding: '24px 8px' }}>
            本章未对齐到明确的逐字稿片段，可点击右上角「全部原文」浏览完整记录。
          </div>
        ) : (
          segments.map((s) => (
            <div
              key={s.id}
              id={`seg-${s.id}`}
              className={`tr-row${highlightSegmentId === s.id ? ' hit' : ''}`}
            >
              <div className="tr-time">
                {s.startSec !== undefined
                  ? `${formatTimestamp(s.startSec)}${s.endSec !== undefined ? `–${formatTimestamp(s.endSec)}` : ''}`
                  : `§${s.paragraphIndex ?? s.index + 1}`}
              </div>
              <div className="tr-text">{s.text}</div>
            </div>
          ))
        )}
      </div>
    </>
  );
}
