'use client';

import { useEffect, useState } from 'react';
import { formatTimestamp, type Segment, type Source } from '@course-notes/core/shared';

export function TranscriptPane({
  courseId,
  textSources,
  chapterSegments,
  activeSourceId,
  highlightSegmentId,
  jumpNotice,
}: {
  courseId: string;
  textSources: Source[];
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
    if (highlightSegmentId && !chapterSegments.some((s) => s.id === highlightSegmentId))
      setShowAll(true);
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
    if (highlightSegmentId)
      document
        .getElementById(`seg-${highlightSegmentId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightSegmentId, segments]);

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row-between">
        <div className="row" style={{ gap: 8 }}>
          {textSources.length > 1 ? (
            <select
              className="select"
              style={{ width: 'auto', padding: '4px 8px' }}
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
            <span className="muted mono" style={{ fontSize: 12.5 }}>
              {textSources[0]?.name ?? '逐字稿原文'}
            </span>
          )}
          <span className="pill">{segments.length} 条片段</span>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => setShowAll((v) => !v)}>
          {showAll ? '仅看本章对齐段' : '展开全部逐字稿'}
        </button>
      </div>
      {jumpNotice && (
        <div className="banner banner-blue" data-testid="transcript-jump-notice">
          {jumpNotice}
        </div>
      )}
      <div
        className="stack"
        style={{ gap: 8, maxHeight: 'calc(100vh - 245px)', overflowY: 'auto', paddingRight: 4 }}
      >
        {!segments.length ? (
          <div className="panel-alt muted">
            本章未对齐到逐字稿片段（仅保留有明确关键词/标题依据的对齐）。可点击上方「展开全部逐字稿」。
          </div>
        ) : (
          segments.map((s) => (
            <div
              key={s.id}
              id={`seg-${s.id}`}
              className={`seg-item${highlightSegmentId === s.id ? ' hit' : ''}`}
            >
              <div className="row-between" style={{ marginBottom: 4 }}>
                <span
                  className="mono"
                  style={{ fontSize: 12, color: 'var(--teal)', fontWeight: 600 }}
                >
                  {s.startSec !== undefined
                    ? `${formatTimestamp(s.startSec)}${s.endSec !== undefined ? ` – ${formatTimestamp(s.endSec)}` : ''}`
                    : `§${s.paragraphIndex ?? s.index + 1}`}
                </span>
                <span className="mono muted" style={{ fontSize: 11.5 }}>
                  {s.id}
                </span>
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.6 }}>{s.text}</div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
