'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  formatCourseUnitSummary,
  formatPageRanges,
  parsePageRanges,
  type Chapter,
  type CostEstimate,
  type Course,
  type PageRange,
  type Source,
  type SourceContentMode,
} from '@course-notes/core/shared';

export interface SourceModeDraft {
  contentMode: SourceContentMode;
  rangeText: string;
}

function compressPagesToRanges(pages: number[]): PageRange[] {
  if (!pages.length) return [];
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const ranges: PageRange[] = [];
  for (const p of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && p <= last.end + 1) {
      last.end = Math.max(last.end, p);
    } else {
      ranges.push({ start: p, end: p });
    }
  }
  return ranges;
}

export function summarizeExerciseDetection(
  sources: Source[],
  chapters?: Chapter[],
): {
  hasDetectedPages: boolean;
  items: Array<{
    sourceId: string;
    sourceName: string;
    exerciseRangeText: string;
    answerRangeText: string;
    exercisePageCount: number;
  }>;
  exerciseChapterCount: number;
} {
  const items: Array<{
    sourceId: string;
    sourceName: string;
    exerciseRangeText: string;
    answerRangeText: string;
    exercisePageCount: number;
  }> = [];

  for (const src of sources) {
    if (src.kind !== 'pdf' || !src.pages?.length) continue;
    const exPages = src.pages.filter((p) => p.isExercisePage).map((p) => p.page);
    const ansPages = src.pages.filter((p) => p.isAnswerPage).map((p) => p.page);
    if (exPages.length > 0 || ansPages.length > 0) {
      items.push({
        sourceId: src.id,
        sourceName: src.name,
        exerciseRangeText: formatPageRanges(compressPagesToRanges(exPages)),
        answerRangeText: formatPageRanges(compressPagesToRanges(ansPages)),
        exercisePageCount: exPages.length,
      });
    }
  }

  const exerciseChapterCount = chapters ? chapters.filter((c) => c.kind === 'exercise').length : 0;

  return {
    hasDetectedPages: items.length > 0 || exerciseChapterCount > 0,
    items,
    exerciseChapterCount,
  };
}

export function EstimateCard({
  estimate,
  chapterCount,
  courseId,
  course,
  chapters,
  useMock,
  busy,
  error,
  addedChapterCount = 0,
  onToggleMock,
  onStartBuild,
  onBuildAddedChapters,
  onReconfigureSources,
  showOpenLink,
}: {
  estimate: CostEstimate;
  chapterCount?: number;
  courseId?: string;
  course?: Course;
  chapters?: Chapter[];
  useMock: boolean;
  busy?: boolean;
  error?: string | null;
  addedChapterCount?: number;
  onToggleMock: (v: boolean) => void;
  onStartBuild: (mode: 'trial' | 'full') => void;
  onBuildAddedChapters?: () => void;
  onReconfigureSources?: (
    updates: Array<{
      sourceId: string;
      contentMode: SourceContentMode;
      exercisePageRanges: PageRange[];
    }>,
  ) => Promise<void>;
  showOpenLink?: boolean;
}) {
  const pdfSources = useMemo(
    () => (course?.sources ?? []).filter((s) => s.kind === 'pdf'),
    [course?.sources],
  );
  const unitInfo = useMemo(
    () => (course ? formatCourseUnitSummary(course, chapters) : null),
    [course, chapters],
  );
  const unitLabel = unitInfo?.unitLabel ?? '节';

  const [drafts, setDrafts] = useState<Record<string, SourceModeDraft>>({});
  const [reconfiguring, setReconfiguring] = useState(false);
  const [cfgError, setCfgError] = useState<string | null>(null);

  useEffect(() => {
    const next: Record<string, SourceModeDraft> = {};
    for (const s of pdfSources) {
      next[s.id] = {
        contentMode: s.contentMode ?? 'auto',
        rangeText: formatPageRanges(s.exercisePageRanges),
      };
    }
    setDrafts(next);
    setCfgError(null);
  }, [pdfSources]);

  const detection = useMemo(
    () => summarizeExerciseDetection(pdfSources, chapters),
    [pdfSources, chapters],
  );

  const exChapters = estimate.exerciseChapters ?? detection.exerciseChapterCount;
  const exBatches = estimate.estimatedExerciseBatches ?? 0;
  const showExerciseBanner = detection.hasDetectedPages || exChapters > 0;
  const visibleWarnings = useMemo(
    () =>
      showExerciseBanner
        ? estimate.warnings.filter((w) => !w.includes('习题拆解章'))
        : estimate.warnings,
    [estimate.warnings, showExerciseBanner],
  );

  const validation = useMemo(() => {
    const errors: Record<string, string> = {};
    const parsed: Record<string, PageRange[]> = {};
    let dirty = false;

    for (const s of pdfSources) {
      const d = drafts[s.id] ?? {
        contentMode: s.contentMode ?? 'auto',
        rangeText: formatPageRanges(s.exercisePageRanges),
      };
      const origMode = s.contentMode ?? 'auto';
      const origRange = formatPageRanges(s.exercisePageRanges);
      if (d.contentMode !== origMode || d.rangeText.trim() !== origRange.trim()) {
        dirty = true;
      }
      if (d.contentMode !== 'lecture' && d.rangeText.trim()) {
        try {
          parsed[s.id] = parsePageRanges(d.rangeText, s.pageCount);
        } catch (err) {
          errors[s.id] = err instanceof Error ? err.message : String(err);
        }
      } else {
        parsed[s.id] = [];
      }
    }
    return { errors, parsed, dirty, hasError: Object.keys(errors).length > 0 };
  }, [pdfSources, drafts]);

  const applySourceModes = async () => {
    if (!onReconfigureSources || validation.hasError) return;
    setCfgError(null);
    setReconfiguring(true);
    try {
      await onReconfigureSources(
        pdfSources.map((s) => {
          const d = drafts[s.id] ?? { contentMode: 'auto' as const, rangeText: '' };
          return {
            sourceId: s.id,
            contentMode: d.contentMode,
            exercisePageRanges: d.contentMode === 'lecture' ? [] : (validation.parsed[s.id] ?? []),
          };
        }),
      );
    } catch (err) {
      setCfgError(err instanceof Error ? err.message : String(err));
    } finally {
      setReconfiguring(false);
    }
  };

  return (
    <div className="surface-sheet stack" style={{ gap: 14 }}>
      <div className="row-between">
        <div className="row" style={{ gap: 8 }}>
          <h3 style={{ fontSize: 16 }}>费用预估与构建</h3>
          {chapterCount !== undefined && (
            <span className="tag tag-brand num">
              {pdfSources.length >= 2 ? `${pdfSources.length} 份讲义 · ` : ''}
              {chapterCount} {unitLabel}
            </span>
          )}
          {exChapters > 0 && <span className="tag tag-brand num">含习题组 {exChapters}</span>}
          <span className="tag">
            {estimate.mode === 'multimodal' ? '多模态解析' : '纯文本解析'}
          </span>
        </div>
        <span className="muted num" style={{ fontSize: 12 }}>
          已完成单元自动跳过，零重复计费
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
          <div className="stat-label">{unitLabel === '节' ? '首节试跑' : '首章试跑'}</div>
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

      {(detection.hasDetectedPages || exChapters > 0) && (
        <div className="notice-strip notice-brand" data-testid="detected-exercise-notice">
          <div style={{ lineHeight: 1.55 }}>
            <strong>习题页检测：</strong>
            {detection.items.length > 0
              ? detection.items
                  .map((it) => {
                    const prefix = pdfSources.length > 1 ? `${it.sourceName} ` : '';
                    const exPart = it.exerciseRangeText
                      ? `习题页 p.${it.exerciseRangeText}（共 ${it.exercisePageCount} 页）`
                      : '';
                    const ansPart = it.answerRangeText ? `参考答案页 p.${it.answerRangeText}` : '';
                    return `${prefix}${[exPart, ansPart].filter(Boolean).join(' · ')}`;
                  })
                  .join('；')
              : '已启用习题模式'}
            {exChapters > 0 &&
              ` — 已划分为 ${exChapters} 个习题专章${exBatches > 0 ? `（共 ${exBatches} 批，按每 2 页无损全量拆题）` : ''}`}
          </div>
        </div>
      )}

      {pdfSources.length > 0 && onReconfigureSources && !course?.isDemo && (
        <div
          className="stack"
          style={{ gap: 10, paddingTop: 12, borderTop: '1px solid var(--line)' }}
          data-testid="build-exercise-mode-panel"
        >
          <div className="row-between">
            <div className="row" style={{ gap: 8 }}>
              <strong style={{ fontSize: 13.5 }}>PDF 习题模式配置</strong>
              <span className="muted" style={{ fontSize: 12 }}>
                可标注整份 PDF 或指定页码区间按题号全量拆题
              </span>
            </div>
            {validation.dirty && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={reconfiguring || busy || validation.hasError}
                onClick={applySourceModes}
              >
                {reconfiguring ? '更新中…' : '更新切章与预估'}
              </button>
            )}
          </div>

          {pdfSources.map((src) => {
            const draft = drafts[src.id] ?? { contentMode: 'auto' as const, rangeText: '' };
            const fieldErr = validation.errors[src.id];
            return (
              <div key={src.id} className="stack" style={{ gap: 6 }}>
                <div className="row-between" style={{ gap: 10 }}>
                  <div className="row" style={{ gap: 8, minWidth: 0 }}>
                    <span className="mono" style={{ fontSize: 12.5, fontWeight: 550 }}>
                      {src.name}
                    </span>
                    {src.pageCount ? (
                      <span className="muted mono num" style={{ fontSize: 12 }}>
                        共 {src.pageCount} 页
                      </span>
                    ) : null}
                  </div>

                  <div className="segmented" role="group" aria-label={`${src.name} 解析模式`}>
                    {(
                      [
                        ['auto', '自动识别'],
                        ['exercise', '习题模式'],
                        ['lecture', '纯讲义'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={`seg-btn${draft.contentMode === mode ? ' active' : ''}`}
                        style={{ height: 26, fontSize: 12.5, padding: '0 9px' }}
                        onClick={() =>
                          setDrafts((prev) => ({
                            ...prev,
                            [src.id]: { ...draft, contentMode: mode },
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {draft.contentMode !== 'lecture' && (
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      type="text"
                      className="input mono"
                      style={{ height: 30, fontSize: 12.5, flex: 1 }}
                      aria-label={`${src.name} 习题页码区间`}
                      placeholder={
                        draft.contentMode === 'exercise'
                          ? '页码区间：留空表示整份 PDF 均为习题；或填如 12-24, 35-42'
                          : '补充指定习题页区间（可选，如 12-24, 35-42）'
                      }
                      value={draft.rangeText}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [src.id]: { ...draft, rangeText: e.target.value },
                        }))
                      }
                    />
                  </div>
                )}

                {fieldErr && (
                  <div className="field-hint" style={{ color: 'var(--danger)' }}>
                    {fieldErr}
                  </div>
                )}
              </div>
            );
          })}

          {cfgError && <div className="notice-strip notice-danger">{cfgError}</div>}
        </div>
      )}

      {visibleWarnings.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          {visibleWarnings.map((w, i) => (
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

      <div className="field-hint" style={{ marginTop: 2 }}>
        缓存说明：相同模型下重跑会自动复用已完成章节与习题批次；若切换新模型，对应章节缓存将失效并重新生成。
      </div>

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
          {onBuildAddedChapters && addedChapterCount > 0 ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || reconfiguring}
              onClick={onBuildAddedChapters}
              data-testid="build-added-chapters-btn"
            >
              仅构建新增（{addedChapterCount} 节）
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={busy || reconfiguring}
              onClick={() => onStartBuild('trial')}
            >
              {unitLabel === '节' ? '试跑首节' : '试跑首章'}
            </button>
          )}
          <button
            type="button"
            className={onBuildAddedChapters && addedChapterCount > 0 ? 'btn' : 'btn btn-primary'}
            disabled={busy || reconfiguring}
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
