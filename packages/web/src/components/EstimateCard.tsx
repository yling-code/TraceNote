'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  formatCourseUnitSummary,
  formatPageRanges,
  groupChaptersByParent,
  isCoursewareSourceKind,
  parsePageRanges,
  type Chapter,
  type CostEstimate,
  type Course,
  type ExerciseSolveMode,
  type PageRange,
  type Source,
  type SourceContentMode,
} from '@course-notes/core/shared';

export interface SourceModeDraft {
  contentMode: SourceContentMode;
  rangeText: string;
}

export type SelectableChapterItem = Chapter & { notesStatus?: 'ready' | 'pending' };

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
    if (!isCoursewareSourceKind(src.kind) || src.contentMode === 'answer_key' || !src.pages?.length)
      continue;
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

export function resolveDefaultExerciseSolveMode(sources?: Source[]): 'extract_only' | 'solve_all' {
  const hasAnswerKey = (sources ?? []).some(
    (s) => isCoursewareSourceKind(s.kind) && s.contentMode === 'answer_key',
  );
  return hasAnswerKey ? 'extract_only' : 'solve_all';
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
  onStartBackfill,
  onBuildAddedChapters,
  onReconfigureSources,
  onOpenChapterBridge,
  showOpenLink,
}: {
  estimate: CostEstimate;
  chapterCount?: number;
  courseId?: string;
  course?: Course;
  chapters?: SelectableChapterItem[];
  useMock: boolean;
  busy?: boolean;
  error?: string | null;
  addedChapterCount?: number;
  onToggleMock: (v: boolean) => void;
  onStartBuild: (
    mode: 'trial' | 'full',
    explicitChapterIds?: string[],
    exerciseSolveMode?: ExerciseSolveMode,
  ) => void;
  onStartBackfill?: () => void;
  onBuildAddedChapters?: (exerciseSolveMode?: ExerciseSolveMode) => void;
  onReconfigureSources?: (
    updates: Array<{
      sourceId: string;
      contentMode: SourceContentMode;
      exercisePageRanges: PageRange[];
    }>,
  ) => Promise<void>;
  onOpenChapterBridge?: (chapterId: string, solveMode?: ExerciseSolveMode) => void;
  showOpenLink?: boolean;
}) {
  const pdfSources = useMemo(
    () => (course?.sources ?? []).filter((s) => isCoursewareSourceKind(s.kind)),
    [course?.sources],
  );
  const answerKeySources = useMemo(
    () => pdfSources.filter((s) => s.contentMode === 'answer_key'),
    [pdfSources],
  );
  const bodyPdfSources = useMemo(
    () => pdfSources.filter((s) => s.contentMode !== 'answer_key'),
    [pdfSources],
  );

  const unitInfo = useMemo(
    () => (course ? formatCourseUnitSummary(course, chapters) : null),
    [course, chapters],
  );
  const unitLabel = unitInfo?.unitLabel ?? '节';

  const [drafts, setDrafts] = useState<Record<string, SourceModeDraft>>({});
  const [reconfiguring, setReconfiguring] = useState(false);
  const [cfgError, setCfgError] = useState<string | null>(null);

  // Exercise solve strategy: defaults to 'extract_only' when an answer_key PDF exists
  const [exerciseSolveMode, setExerciseSolveMode] = useState<'extract_only' | 'solve_all'>(() =>
    resolveDefaultExerciseSolveMode(course?.sources),
  );
  const [userTouchedSolveMode, setUserTouchedSolveMode] = useState(false);

  useEffect(() => {
    if (!userTouchedSolveMode) {
      setExerciseSolveMode(resolveDefaultExerciseSolveMode(course?.sources));
    }
  }, [course?.sources, userTouchedSolveMode]);

  // Selective chapter checklist states
  const [chapterPickerOpen, setChapterPickerOpen] = useState(false);
  const [selectedChapterIds, setSelectedChapterIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const validIds = new Set((chapters ?? []).map((c) => c.id));
    setSelectedChapterIds((prev) => {
      if (!prev.size) return prev;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [chapters]);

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
  const showSolveStrategySwitch =
    showExerciseBanner ||
    answerKeySources.length > 0 ||
    pdfSources.some((s) => (drafts[s.id]?.contentMode ?? s.contentMode) === 'exercise');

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
      if (d.contentMode !== 'lecture' && d.contentMode !== 'answer_key' && d.rangeText.trim()) {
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
            exercisePageRanges:
              d.contentMode === 'lecture' || d.contentMode === 'answer_key'
                ? []
                : (validation.parsed[s.id] ?? []),
          };
        }),
      );
    } catch (err) {
      setCfgError(err instanceof Error ? err.message : String(err));
    } finally {
      setReconfiguring(false);
    }
  };

  const chapterGroups = useMemo(
    () => groupChaptersByParent(chapters ?? [], course?.sources),
    [chapters, course?.sources],
  );
  const chapterIndexMap = useMemo(
    () => new Map((chapters ?? []).map((c, idx) => [c.id, idx + 1])),
    [chapters],
  );
  const pendingChapterIds = useMemo(
    () => (chapters ?? []).filter((c) => c.notesStatus !== 'ready').map((c) => c.id),
    [chapters],
  );
  const readyChapterCount = (chapters?.length ?? 0) - pendingChapterIds.length;

  const toggleSingleChapter = (chId: string) => {
    setSelectedChapterIds((prev) => {
      const next = new Set(prev);
      if (next.has(chId)) next.delete(chId);
      else next.add(chId);
      return next;
    });
  };

  const toggleGroupChapters = (groupIds: string[]) => {
    setSelectedChapterIds((prev) => {
      const next = new Set(prev);
      const allSelected = groupIds.every((id) => next.has(id));
      if (allSelected) {
        for (const id of groupIds) next.delete(id);
      } else {
        for (const id of groupIds) next.add(id);
      }
      return next;
    });
  };

  const orderedSelectedChapterIds = useMemo(
    () => (chapters ?? []).filter((c) => selectedChapterIds.has(c.id)).map((c) => c.id),
    [chapters, selectedChapterIds],
  );

  return (
    <div className="surface-sheet stack" style={{ gap: 14 }}>
      <div className="row-between">
        <div className="row" style={{ gap: 8 }}>
          <h3 style={{ fontSize: 16 }}>费用预估与构建</h3>
          {chapterCount !== undefined && (
            <span className="tag tag-brand num">
              {bodyPdfSources.length >= 2 ? `${bodyPdfSources.length} 份讲义 · ` : ''}
              {chapterCount} {unitLabel}
            </span>
          )}
          {exChapters > 0 && <span className="tag tag-brand num">含习题组 {exChapters}</span>}
          {answerKeySources.length > 0 && (
            <span className="tag tag-green num">答案册 {answerKeySources.length}</span>
          )}
          <span className="tag">
            {estimate.mode === 'multimodal' ? '多模态解析' : '纯文本解析'}
          </span>
          {(estimate.cachedVlmPages ?? 0) > 0 && (
            <span className="tag tag-green num" data-testid="estimate-cached-vlm-badge">
              已缓存 {estimate.cachedVlmPages} 页 · 需新扫 {estimate.vlmPagesToProcess} 页
            </span>
          )}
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

      {(estimate.cachedVlmPages ?? 0) > 0 && (
        <div className="notice-strip notice-green" data-testid="estimate-cached-vlm-notice">
          <span>
            <strong>识图缓存命中：</strong>已缓存 {estimate.cachedVlmPages} 页 · 需新扫{' '}
            {estimate.vlmPagesToProcess} 页
            {estimate.vlmPagesToProcess === 0
              ? ' — 全部识图页已命中缓存，本次零视觉费用'
              : '（已从预估费用中扣除已缓存页面）'}
          </span>
        </div>
      )}

      {(detection.hasDetectedPages || exChapters > 0) && (
        <div className="notice-strip notice-brand" data-testid="detected-exercise-notice">
          <div style={{ lineHeight: 1.55 }}>
            <strong>习题页检测：</strong>
            {detection.items.length > 0
              ? detection.items
                  .map((it) => {
                    const prefix = bodyPdfSources.length > 1 ? `${it.sourceName} ` : '';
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

      {/* Companion Answer-Key PDFs Dedicated Group & One-Click Backfill */}
      {answerKeySources.length > 0 && !course?.isDemo && (
        <div
          className="stack"
          style={{
            gap: 8,
            padding: '12px 14px',
            borderRadius: 6,
            border: '1px solid var(--brand-border)',
            background: 'var(--brand-soft)',
          }}
          data-testid="answer-key-group-panel"
        >
          <div className="row-between" style={{ gap: 10 }}>
            <div>
              <div className="row" style={{ gap: 8 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--brand-ink)' }}>
                  配套答案册（{answerKeySources.length} 份）
                </strong>
                <span className="tag tag-brand">独立答案源</span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-2)', marginTop: 3 }}>
                按题号精准匹配已拆习题并注入「答案册·pN」原页高清图引用；手改答案与已有官方答案严格保护不覆盖。
              </div>
            </div>
            {onStartBackfill && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy || reconfiguring}
                onClick={onStartBackfill}
                data-testid="run-backfill-answers-btn"
              >
                执行答案回填
              </button>
            )}
          </div>

          <div className="row" style={{ gap: 8 }}>
            {answerKeySources.map((ak) => (
              <span key={ak.id} className="tag mono num" style={{ background: 'var(--surface)' }}>
                {ak.name}
                {ak.pageCount ? ` · ${ak.pageCount} 页` : ''}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* PDF Source Parsing Mode Configuration (4 modes including answer_key) */}
      {pdfSources.length > 0 && onReconfigureSources && !course?.isDemo && (
        <div
          className="stack"
          style={{ gap: 10, paddingTop: 12, borderTop: '1px solid var(--line)' }}
          data-testid="build-exercise-mode-panel"
        >
          <div className="row-between">
            <div className="row" style={{ gap: 8 }}>
              <strong style={{ fontSize: 13.5 }}>课件解析模式配置（PDF / PPTX）</strong>
              <span className="muted" style={{ fontSize: 12 }}>
                可指定讲义、习题册区间或独立配套答案册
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
                        ['answer_key', '配套答案册'],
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

                {draft.contentMode !== 'lecture' && draft.contentMode !== 'answer_key' && (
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

      {/* Exercise Solve Strategy Switch */}
      {showSolveStrategySwitch && !course?.isDemo && (
        <div
          className="stack"
          style={{ gap: 6, paddingTop: 12, borderTop: '1px solid var(--line)' }}
          data-testid="exercise-solve-mode-panel"
        >
          <div className="row-between" style={{ gap: 10 }}>
            <strong style={{ fontSize: 13.5 }}>无答案习题策略</strong>

            <div
              className="segmented"
              role="radiogroup"
              aria-label="无答案习题策略"
              data-testid="exercise-solve-mode-switch"
            >
              <button
                type="button"
                role="radio"
                aria-checked={exerciseSolveMode === 'extract_only'}
                className={`seg-btn${exerciseSolveMode === 'extract_only' ? ' active' : ''}`}
                style={{ height: 27, fontSize: 12.5, padding: '0 10px' }}
                onClick={() => {
                  setUserTouchedSolveMode(true);
                  setExerciseSolveMode('extract_only');
                }}
                data-testid="solve-mode-extract-only"
              >
                仅拆原题（极速，按需解或等答案册回填）
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={exerciseSolveMode === 'solve_all'}
                className={`seg-btn${exerciseSolveMode === 'solve_all' ? ' active' : ''}`}
                style={{ height: 27, fontSize: 12.5, padding: '0 10px' }}
                onClick={() => {
                  setUserTouchedSolveMode(true);
                  setExerciseSolveMode('solve_all');
                }}
                data-testid="solve-mode-solve-all"
              >
                构建时自动 AI 求解
              </button>
            </div>
          </div>
          <div className="field-hint">
            {exerciseSolveMode === 'extract_only'
              ? '极速拆出原题干与选项（不盲解），后续可导入配套答案册一键回填，或在刷题页按需单题 AI 求解。'
              : '构建习题章时对原书未附答案的题目自动调用模型生成参考解答。'}
          </div>
        </div>
      )}

      {/* Expandable Selective Chapter / PDF Build Checklist */}
      {chapters && chapters.length > 0 && !course?.isDemo && (
        <div
          className="stack"
          style={{ gap: 10, paddingTop: 12, borderTop: '1px solid var(--line)' }}
          data-testid="selective-chapter-section"
        >
          <div className="row-between">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ padding: '0 6px', fontWeight: 600, color: 'var(--ink)' }}
              aria-expanded={chapterPickerOpen}
              onClick={() => setChapterPickerOpen((v) => !v)}
              data-testid="toggle-chapter-picker-btn"
            >
              <span className={`toc-chevron${chapterPickerOpen ? ' open' : ''}`}>▸</span>
              <span>选择要构建的章节</span>
              {selectedChapterIds.size > 0 && (
                <span className="tag tag-brand num">已选 {selectedChapterIds.size} 章</span>
              )}
            </button>

            <span className="muted mono num" style={{ fontSize: 12 }}>
              已完成 {readyChapterCount} · 待构建 {pendingChapterIds.length}
            </span>
          </div>

          {chapterPickerOpen && (
            <div className="stack" style={{ gap: 8 }} data-testid="chapter-picker-panel">
              <div className="row-between">
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ height: 26, fontSize: 12 }}
                    disabled={pendingChapterIds.length === 0}
                    onClick={() => setSelectedChapterIds(new Set(pendingChapterIds))}
                    data-testid="select-all-pending-chapters-btn"
                  >
                    全选待构建 ({pendingChapterIds.length})
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ height: 26, fontSize: 12 }}
                    onClick={() => setSelectedChapterIds(new Set(chapters.map((c) => c.id)))}
                  >
                    全选全部 ({chapters.length})
                  </button>
                  {selectedChapterIds.size > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ height: 26, fontSize: 12 }}
                      onClick={() => setSelectedChapterIds(new Set())}
                    >
                      清空
                    </button>
                  )}
                </div>
                <span className="muted" style={{ fontSize: 12 }}>
                  勾选目标章节后点击右下角「构建已选」精准执行
                </span>
              </div>

              <div className="chapter-pick-list">
                {chapterGroups.map((group) => {
                  const groupIds = group.chapters.map((c) => c.id);
                  const allInGroupSelected =
                    groupIds.length > 0 && groupIds.every((id) => selectedChapterIds.has(id));
                  return (
                    <div key={group.key}>
                      {group.isGroup && (
                        <div className="chapter-pick-group-head">
                          <label className="row" style={{ gap: 7, cursor: 'pointer', minWidth: 0 }}>
                            <input
                              type="checkbox"
                              checked={allInGroupSelected}
                              onChange={() => toggleGroupChapters(groupIds)}
                            />
                            <span>{group.title}</span>
                            {group.pageStart && (
                              <span className="muted mono num" style={{ fontSize: 11.5 }}>
                                p.{group.pageStart}–{group.pageEnd}
                              </span>
                            )}
                          </label>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ height: 23, padding: '0 7px', fontSize: 11.5 }}
                            onClick={() => toggleGroupChapters(groupIds)}
                            data-testid="select-group-all-btn"
                          >
                            {allInGroupSelected ? '取消本份' : '按份全选'}
                          </button>
                        </div>
                      )}

                      {group.chapters.map((ch) => {
                        const checked = selectedChapterIds.has(ch.id);
                        const idx = chapterIndexMap.get(ch.id) ?? 1;
                        const isReady = ch.notesStatus === 'ready';
                        const prefix = `${group.title} — `;
                        const cleanTitle =
                          group.isGroup && ch.title.startsWith(prefix)
                            ? ch.title.slice(prefix.length)
                            : ch.title;

                        return (
                          <label
                            key={ch.id}
                            className="chapter-pick-row"
                            data-testid="chapter-pick-row"
                          >
                            <div
                              className="row"
                              style={{ gap: 8, minWidth: 0, flexWrap: 'nowrap' }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSingleChapter(ch.id)}
                              />
                              <span
                                className="mono muted num"
                                style={{ fontSize: 11.5, flexShrink: 0 }}
                              >
                                {String(idx).padStart(2, '0')}
                              </span>
                              <span
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={ch.title}
                              >
                                {cleanTitle}
                              </span>
                              {ch.pageStart && (
                                <span
                                  className="muted mono num"
                                  style={{ fontSize: 11.5, flexShrink: 0 }}
                                >
                                  p.{ch.pageStart}–{ch.pageEnd}
                                </span>
                              )}
                            </div>

                            <div className="row" style={{ gap: 5, flexShrink: 0 }}>
                              {!isReady && onOpenChapterBridge && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  style={{ height: 22, padding: '0 7px', fontSize: 11.5 }}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    onOpenChapterBridge(ch.id, exerciseSolveMode);
                                  }}
                                  data-testid={`chapter-row-bridge-btn-${ch.id}`}
                                >
                                  手动桥接
                                </button>
                              )}
                              {ch.kind === 'exercise' ? (
                                <span className="tag tag-brand">习题</span>
                              ) : (
                                <span className="tag">讲义</span>
                              )}
                              {isReady ? (
                                <span className="tag tag-green">已完成</span>
                              ) : (
                                <span className="tag tag-amber">待构建</span>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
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

        <div className="row" style={{ gap: 8 }}>
          {orderedSelectedChapterIds.length > 0 ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || reconfiguring}
              onClick={() => onStartBuild('full', orderedSelectedChapterIds, exerciseSolveMode)}
              data-testid="build-selected-chapters-btn"
            >
              构建已选（{orderedSelectedChapterIds.length} 章）
            </button>
          ) : onBuildAddedChapters && addedChapterCount > 0 ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || reconfiguring}
              onClick={() => onBuildAddedChapters(exerciseSolveMode)}
              data-testid="build-added-chapters-btn"
            >
              仅构建新增（{addedChapterCount} 节）
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={busy || reconfiguring}
              onClick={() => onStartBuild('trial', undefined, exerciseSolveMode)}
            >
              {unitLabel === '节' ? '试跑首节' : '试跑首章'}
            </button>
          )}
          <button
            type="button"
            className={
              orderedSelectedChapterIds.length > 0 ||
              (onBuildAddedChapters && addedChapterCount > 0)
                ? 'btn'
                : 'btn btn-primary'
            }
            disabled={busy || reconfiguring}
            onClick={() => onStartBuild('full', undefined, exerciseSolveMode)}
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
