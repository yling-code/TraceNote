'use client';

import Link from 'next/link';
import type { CostEstimate } from '@course-notes/core/shared';

export function EstimateCard({
  estimate,
  chapterCount,
  courseId,
  useMock,
  busy,
  error,
  onToggleMock,
  onStartBuild,
  showOpenLink,
}: {
  estimate: CostEstimate;
  chapterCount?: number;
  courseId?: string;
  useMock: boolean;
  busy?: boolean;
  error?: string | null;
  onToggleMock: (v: boolean) => void;
  onStartBuild: (mode: 'trial' | 'full') => void;
  showOpenLink?: boolean;
}) {
  return (
    <div className="surface-sheet stack" style={{ gap: 14 }}>
      <div className="row-between">
        <div className="row" style={{ gap: 10 }}>
          <h3 style={{ fontSize: 16 }}>费用预估与构建</h3>
          {chapterCount !== undefined && (
            <span className="tag tag-brand num">{chapterCount} 章</span>
          )}
          <span className="tag">
            {estimate.mode === 'multimodal' ? '多模态解析' : '纯文本解析'}
          </span>
        </div>
        <span className="muted num" style={{ fontSize: 12 }}>
          已完成章节自动跳过，零重复计费
        </span>
      </div>

      <div className="stat-strip">
        <div className="stat-cell">
          <div className="stat-label">页数 (总/扫/公)</div>
          <div className="stat-value">
            {estimate.totalPdfPages} / {estimate.detectedScanPages} /{' '}
            {estimate.detectedFormulaPages}
          </div>
        </div>
        <div className="stat-cell">
          <div className="stat-label">预估输入 Token</div>
          <div className="stat-value">~{estimate.estimatedInputTokens.toLocaleString('en-US')}</div>
        </div>
        <div className="stat-cell">
          <div className="stat-label">首章试跑</div>
          <div className="stat-value" style={{ color: 'var(--brand)' }}>
            {estimate.currency} {estimate.trialScope.estimatedCost.toFixed(4)}
          </div>
        </div>
        <div className="stat-cell">
          <div className="stat-label">全课预估</div>
          <div className="stat-value">
            {estimate.currency} {estimate.estimatedCost.toFixed(4)}
          </div>
        </div>
      </div>

      <div className="muted" style={{ fontSize: 12 }}>
        计价基准：{estimate.pricingAssumption}
      </div>

      {estimate.warnings.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          {estimate.warnings.map((w, i) => (
            <div key={i} className="notice-strip notice-amber">
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="notice-strip notice-danger">
          <span>{error}</span>
        </div>
      )}

      <div className="row-between" style={{ paddingTop: 10, borderTop: '1px solid var(--line)' }}>
        <label className="row" style={{ fontSize: 13, color: 'var(--ink-2)', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={useMock}
            onChange={(e) => onToggleMock(e.target.checked)}
          />
          <span>离线演练（不消耗 Token）</span>
        </label>

        <div className="row">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => onStartBuild('trial')}
          >
            试跑首章
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => onStartBuild('full')}
          >
            全课构建
          </button>
          {showOpenLink && courseId && (
            <Link href={`/courses/${courseId}`} className="btn btn-ghost">
              查看课程
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
