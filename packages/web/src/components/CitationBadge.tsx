'use client';

import type { Citation, ConfidenceLevel } from '@course-notes/core/shared';

export function CitationBadgeList({
  citations,
  inferred,
  confidence,
  onJump,
}: {
  citations: Citation[];
  inferred?: boolean;
  confidence?: ConfidenceLevel;
  onJump?: (c: Citation) => void;
}) {
  const list = citations.length
    ? citations
    : inferred
      ? [{ kind: 'inferred' as const, label: '推断', confidence: confidence ?? ('low' as const) }]
      : [];
  if (!list.length && confidence !== 'low') return null;
  return (
    <div className="cite-list">
      {list.map((c, i) => {
        const cls = [
          'cite-badge',
          c.kind === 'pdf' ? 'cite-pdf' : c.kind === 'inferred' ? 'cite-inferred' : 'cite-tr',
          c.confidence === 'low' ? 'cite-low' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const tip = c.quote ? `${c.label}：${c.quote}` : c.label;
        return c.kind === 'inferred' || !onJump ? (
          <span key={i} className={cls} title={tip}>
            {c.label}
          </span>
        ) : (
          <button
            key={i}
            type="button"
            className={cls}
            title={`点击跳转原文 · ${tip}`}
            onClick={() => onJump(c)}
          >
            {c.kind === 'pdf' ? '📄' : '⏱'} {c.label}
          </button>
        );
      })}
      {inferred && !list.some((c) => c.kind === 'inferred') && (
        <span className="cite-badge cite-inferred">推断</span>
      )}
      {confidence === 'low' && (
        <span
          className="pill pill-amber"
          title="纯文本模式下公式密集页/扫描页或缺乏直接出处，建议核对原文"
        >
          ⚠ 低置信
        </span>
      )}
    </div>
  );
}
