'use client';

import type { Citation, ConfidenceLevel } from '@course-notes/core/shared';
import { IconClock, IconPage } from './BrandIcons';

export function CitationBadgeList({
  citations,
  inferred,
  confidence,
  onJump,
  inline = true,
}: {
  citations: Citation[];
  inferred?: boolean;
  confidence?: ConfidenceLevel;
  onJump?: (c: Citation) => void;
  inline?: boolean;
}) {
  const list = citations.length
    ? citations
    : inferred
      ? [{ kind: 'inferred' as const, label: '推断', confidence: confidence ?? ('low' as const) }]
      : [];

  if (!list.length && confidence !== 'low') return null;

  return (
    <span className={inline ? 'cite-inline' : 'cite-block'}>
      {list.map((c, i) => {
        const isPageCite = c.kind === 'pdf' || c.kind === 'pptx';
        const cls = [
          'cite-chip',
          isPageCite ? 'cite-pdf' : c.kind === 'inferred' ? 'cite-inferred' : 'cite-tr',
          c.confidence === 'low' ? 'cite-low' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const tip = c.quote ? `${c.label}：${c.quote}` : c.label;

        if (c.kind === 'inferred' || !onJump) {
          return (
            <span key={i} className={cls} title={tip}>
              {c.label}
            </span>
          );
        }

        return (
          <button
            key={i}
            type="button"
            className={cls}
            title={`跳转至原文 · ${tip}`}
            onClick={(e) => {
              e.stopPropagation();
              onJump(c);
            }}
          >
            {isPageCite ? <IconPage /> : <IconClock />}
            <span>{c.label}</span>
          </button>
        );
      })}
      {inferred && !list.some((c) => c.kind === 'inferred') && (
        <span className="cite-chip cite-inferred">推断</span>
      )}
      {confidence === 'low' && (
        <span
          className="tag tag-amber"
          title="纯文本模式下公式密集页/扫描页或缺乏直接出处，建议核对原文"
        >
          待核对
        </span>
      )}
    </span>
  );
}
