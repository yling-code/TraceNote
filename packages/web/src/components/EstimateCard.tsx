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
    <div className="panel stack" style={{ gap: 11 }}>
      <div className="row-between">
        <h3 style={{ fontSize: 18 }}>费用预估与构建控制</h3>
        <div className="row">
          {chapterCount !== undefined && (
            <span className="pill pill-green">{chapterCount} 个稳定章节</span>
          )}
          <span className="pill">
            {estimate.mode === 'multimodal' ? '多模态模式' : '纯文本模式'}
          </span>
        </div>
      </div>
      <div className="grid-4">
        <div className="panel-alt">
          <div className="muted" style={{ fontSize: 12 }}>
            PDF 总页 / 扫描 / 公式
          </div>
          <div className="mono" style={{ fontSize: 17, fontWeight: 700 }}>
            {estimate.totalPdfPages} / {estimate.detectedScanPages} /{' '}
            {estimate.detectedFormulaPages}
          </div>
        </div>
        <div className="panel-alt">
          <div className="muted" style={{ fontSize: 12 }}>
            总字符 / 预估输入 Token
          </div>
          <div className="mono" style={{ fontSize: 17, fontWeight: 700 }}>
            {estimate.totalChars} · ~{estimate.estimatedInputTokens}
          </div>
        </div>
        <div className="panel-alt">
          <div className="muted" style={{ fontSize: 12 }}>
            试跑费用（前 {estimate.trialScope.chapters} 章）
          </div>
          <div className="mono" style={{ fontSize: 17, fontWeight: 700, color: 'var(--teal)' }}>
            {estimate.currency} {estimate.trialScope.estimatedCost.toFixed(4)}
          </div>
        </div>
        <div className="panel-alt">
          <div className="muted" style={{ fontSize: 12 }}>
            全课预估费用
          </div>
          <div
            className="mono"
            style={{ fontSize: 17, fontWeight: 700, color: 'var(--accent-ink)' }}
          >
            {estimate.currency} {estimate.estimatedCost.toFixed(4)}
          </div>
        </div>
      </div>
      <div className="muted" style={{ fontSize: 12.5 }}>
        定价假设：{estimate.pricingAssumption}
      </div>
      {estimate.warnings.map((w, i) => (
        <div key={i} className="banner banner-amber">
          ⚠ {w}
        </div>
      ))}
      {error && <div className="banner banner-danger">{error}</div>}
      <div className="row-between">
        <label className="row" style={{ fontSize: 13.5 }}>
          <input
            type="checkbox"
            checked={useMock}
            onChange={(e) => onToggleMock(e.target.checked)}
          />
          使用离线 Mock 演练构建（不消耗 API 费用）
        </label>
        <div className="row">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => onStartBuild('trial')}
          >
            试跑第 1 章
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => onStartBuild('full')}
          >
            全课构建（自动复用已完成章）
          </button>
          {showOpenLink && courseId && (
            <Link href={`/courses/${courseId}`} className="btn">
              打开课程页 →
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
