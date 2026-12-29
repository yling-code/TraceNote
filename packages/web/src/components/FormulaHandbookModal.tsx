'use client';

import { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  exportFormulaHandbookMarkdown,
  getFormulaCitationKey,
  type Citation,
  type CourseFormulaHandbook,
} from '@course-notes/core/shared';
import { IconDownload, IconFormula, IconPage, IconPrint, IconSearch } from './BrandIcons';
import { CitationBadgeList } from './CitationBadge';
import { MathFormula, MathText } from './MathText';

interface FormulaHandbookApiResult {
  courseId: string;
  courseTitle: string;
  handbook: CourseFormulaHandbook;
}

export function FormulaHandbookModal({
  courseId,
  courseTitle,
  open,
  onClose,
  onJumpToChapterAndCitation,
  onPrintingChange,
}: {
  courseId: string;
  courseTitle: string;
  open: boolean;
  onClose: () => void;
  onJumpToChapterAndCitation: (chapterId: string, cite?: Citation) => void;
  onPrintingChange?: (printing: boolean) => void;
}) {
  const [data, setData] = useState<FormulaHandbookApiResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [selectedChapterId, setSelectedChapterId] = useState<string>('all');

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`/api/courses/${encodeURIComponent(courseId)}/formulas`, {
      signal: ctrl.signal,
    })
      .then(async (r) => {
        const body = (await r.json().catch(() => ({}))) as FormulaHandbookApiResult & {
          error?: string;
        };
        if (!r.ok || !body.handbook) {
          throw new Error(body.error || '加载全书公式总表失败');
        }
        return body;
      })
      .then((res) => {
        if (!ctrl.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => ctrl.abort();
  }, [courseId, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const onAfterPrint = () => {
      onPrintingChange?.(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('afterprint', onAfterPrint);
      onPrintingChange?.(false);
    };
  }, [open, onClose, onPrintingChange]);

  const handbook = data?.handbook;

  const filteredChapters = useMemo(() => {
    if (!handbook) return [];
    const q = filterQuery.trim().toLowerCase();
    return handbook.chapters
      .filter((ch) => selectedChapterId === 'all' || ch.chapterId === selectedChapterId)
      .map((ch) => {
        if (!q) return ch;
        const matched = ch.formulas.filter((f) => {
          const hay = [f.name, f.latex, f.variables, f.conditions ?? '', ch.chapterTitle]
            .join('\n')
            .toLowerCase();
          return hay.includes(q);
        });
        return { ...ch, formulas: matched };
      })
      .filter((ch) => ch.formulas.length > 0);
  }, [handbook, filterQuery, selectedChapterId]);

  const visibleFormulaCount = useMemo(() => {
    if (selectedChapterId !== 'all') {
      return filteredChapters.reduce((sum, ch) => sum + ch.formulas.length, 0);
    }
    const uniqueIds = new Set<string>();
    for (const ch of filteredChapters) {
      for (const f of ch.formulas) uniqueIds.add(`${f.chapterId}:${f.id}`);
    }
    return uniqueIds.size;
  }, [filteredChapters, selectedChapterId]);

  if (!open) return null;

  const mdDownloadHref = `/api/courses/${encodeURIComponent(courseId)}/formulas?format=md`;

  const handleDownloadMarkdownFallback = (e: React.MouseEvent) => {
    if (!handbook || (selectedChapterId === 'all' && !filterQuery.trim())) {
      // Let native attachment endpoint download the full handbook
      return;
    }
    e.preventDefault();
    const subsetHandbook: CourseFormulaHandbook = {
      ...handbook,
      totalUniqueFormulas: visibleFormulaCount,
      chapterCount: filteredChapters.length,
      chapters: filteredChapters,
      formulas: filteredChapters.flatMap((c) => c.formulas),
    };
    const md = exportFormulaHandbookMarkdown({
      courseTitle: data?.courseTitle || courseTitle,
      handbook: subsetHandbook,
    });
    const safeName =
      (courseTitle || courseId).replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40) || courseId;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}_公式速查手账.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrintA4 = () => {
    flushSync(() => {
      onPrintingChange?.(true);
    });
    window.print();
  };

  return (
    <div
      className="lightbox-backdrop handbook-print-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全书公式速查手账"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="formula-handbook-modal"
    >
      <div className="handbook-shell" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head no-print">
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 8 }}>
              <IconFormula />
              <strong style={{ fontSize: 15.5 }}>全书公式速查手账</strong>
              {handbook && (
                <span className="tag tag-brand mono num">
                  {handbook.totalUniqueFormulas} 条去重公式
                </span>
              )}
              {handbook && handbook.dedupedCount > 0 && (
                <span className="tag num">已合并重复 {handbook.dedupedCount} 条</span>
              )}
            </div>
            <div className="muted num" style={{ fontSize: 12, marginTop: 2 }}>
              {courseTitle}
              {handbook ? ` · 覆盖 ${handbook.chapterCount} 个章节 · 支持一键跳回原书页码` : ''}
            </div>
          </div>

          <div className="row" style={{ gap: 6, flexShrink: 0 }}>
            <a
              href={mdDownloadHref}
              onClick={handleDownloadMarkdownFallback}
              className="btn btn-sm"
              title="导出全书去重公式速查手账 Markdown"
              data-testid="formula-handbook-export-md-btn"
            >
              <IconDownload />
              <span>导出 Markdown</span>
            </a>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!handbook || handbook.totalUniqueFormulas === 0}
              onClick={handlePrintA4}
              title="白底打印 A4 考前公式速查页"
              data-testid="formula-handbook-print-btn"
            >
              <IconPrint />
              <span>打印 A4 速查页</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={onClose}
              aria-label="关闭公式手账弹窗"
              data-testid="formula-handbook-close-btn"
            >
              关闭
            </button>
          </div>
        </div>

        {/* Filter Toolbar (hidden when printing) */}
        {handbook && handbook.totalUniqueFormulas > 0 && (
          <div
            className="row-between no-print"
            style={{
              padding: '8px 20px',
              borderBottom: '1px solid var(--line)',
              background: 'var(--surface-subtle)',
              gap: 10,
            }}
          >
            <div className="search-box" style={{ flex: '1 1 220px', maxWidth: 320, height: 29 }}>
              <IconSearch />
              <input
                type="search"
                className="search-box-input"
                placeholder="筛选公式名称、符号说明或适用条件…"
                aria-label="筛选全书公式"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                data-testid="formula-handbook-filter-input"
              />
              {filterQuery && (
                <button
                  type="button"
                  className="search-box-clear"
                  onClick={() => setFilterQuery('')}
                  aria-label="清空公式筛选"
                >
                  ×
                </button>
              )}
            </div>

            <div className="row" style={{ gap: 8 }}>
              <select
                className="select"
                style={{
                  width: 'auto',
                  maxWidth: 240,
                  height: 29,
                  padding: '2px 8px',
                  fontSize: 12.5,
                }}
                value={selectedChapterId}
                onChange={(e) => setSelectedChapterId(e.target.value)}
                aria-label="按章节筛选公式"
                data-testid="formula-handbook-chapter-select"
              >
                <option value="all">全部章节（{handbook.totalUniqueFormulas} 条）</option>
                {handbook.chapters.map((ch) => (
                  <option key={ch.chapterId} value={ch.chapterId}>
                    {ch.chapterTitle}（{ch.formulas.length}）
                  </option>
                ))}
              </select>
              <span className="muted mono num" style={{ fontSize: 12 }}>
                显示 {visibleFormulaCount} / {handbook.totalUniqueFormulas}
              </span>
            </div>
          </div>
        )}

        <div className="handbook-body">
          <div className="print-only print-doc-head">
            <h1>{courseTitle} · 全书公式速查手账</h1>
            <p>
              共收录 {visibleFormulaCount} 条核心公式（覆盖 {filteredChapters.length} 个章节）
            </p>
          </div>

          {loading ? (
            <div className="muted" style={{ padding: '28px 0', textAlign: 'center' }}>
              正在汇总全书公式…
            </div>
          ) : error ? (
            <div className="notice-strip notice-danger">
              <span>{error}</span>
            </div>
          ) : !handbook || handbook.totalUniqueFormulas === 0 ? (
            <div className="muted" style={{ padding: '28px 0', textAlign: 'center' }}>
              当前课程尚未提炼出独立公式条目，请先完成章节构建。
            </div>
          ) : filteredChapters.length === 0 ? (
            <div className="muted" style={{ padding: '28px 0', textAlign: 'center' }}>
              未找到匹配筛选条件的公式条目。
            </div>
          ) : (
            filteredChapters.map((ch) => (
              <section
                key={ch.chapterId}
                className="handbook-chap-block"
                data-testid="formula-handbook-chapter-group"
              >
                <div
                  className="notes-sec-title"
                  style={{ marginBottom: 10, color: 'var(--ink)', fontSize: 14 }}
                >
                  <div className="row" style={{ gap: 8 }}>
                    <strong>{ch.chapterTitle}</strong>
                    {ch.pageStart && (
                      <span className="muted mono num" style={{ fontSize: 12, fontWeight: 400 }}>
                        p.{ch.pageStart}
                        {ch.pageEnd && ch.pageEnd !== ch.pageStart ? `–${ch.pageEnd}` : ''}
                      </span>
                    )}
                  </div>
                  <span className="mono muted num" style={{ fontSize: 12 }}>
                    {ch.formulas.length} 条
                  </span>
                </div>

                {ch.formulas.map((f) => {
                  const resolveCiteChapterId = (cite?: Citation): string => {
                    if (!cite) return ch.chapterId;
                    const key = getFormulaCitationKey(cite);
                    return f.citationChapters?.[key] ?? ch.chapterId;
                  };
                  const firstPdfCite =
                    f.citations.find(
                      (c) =>
                        (c.kind === 'pdf' || c.kind === 'pptx') &&
                        typeof c.page === 'number' &&
                        resolveCiteChapterId(c) === ch.chapterId,
                    ) ??
                    f.citations.find(
                      (c) => (c.kind === 'pdf' || c.kind === 'pptx') && typeof c.page === 'number',
                    );
                  return (
                    <article
                      key={`${ch.chapterId}:${f.id}`}
                      className="handbook-formula-card"
                      data-testid="formula-handbook-item"
                    >
                      <div className="row-between" style={{ gap: 8, marginBottom: 4 }}>
                        <strong style={{ fontSize: 14.5, color: 'var(--ink)' }}>{f.name}</strong>
                        <div className="row" style={{ gap: 6 }}>
                          <CitationBadgeList
                            citations={f.citations}
                            inferred={f.inferred}
                            confidence={f.confidence}
                            onJump={(cite) =>
                              onJumpToChapterAndCitation(resolveCiteChapterId(cite), cite)
                            }
                            inline={false}
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost no-print"
                            style={{ height: 22, padding: '0 7px', fontSize: 11.5 }}
                            onClick={() =>
                              onJumpToChapterAndCitation(
                                resolveCiteChapterId(firstPdfCite),
                                firstPdfCite,
                              )
                            }
                            data-testid="formula-handbook-jump-btn"
                          >
                            <IconPage />
                            <span>{firstPdfCite ? `跳至 p.${firstPdfCite.page}` : '跳至本章'}</span>
                          </button>
                        </div>
                      </div>

                      <MathFormula latex={f.latex} />

                      {(f.variables || f.conditions || f.alsoInChapters?.length) && (
                        <div className="formula-meta-grid">
                          {f.variables && (
                            <>
                              <span className="formula-meta-key">符号</span>
                              <span className="formula-meta-val">
                                <MathText text={f.variables} />
                              </span>
                            </>
                          )}
                          {f.conditions && (
                            <>
                              <span className="formula-meta-key">条件</span>
                              <span className="formula-meta-val">
                                <MathText text={f.conditions} />
                              </span>
                            </>
                          )}
                          {f.alsoInChapters && f.alsoInChapters.length > 0 && (
                            <>
                              <span className="formula-meta-key">关联</span>
                              <span className="formula-meta-val muted" style={{ fontSize: 12.5 }}>
                                亦见于：{f.alsoInChapters.map((r) => r.chapterTitle).join('、')}
                              </span>
                            </>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
