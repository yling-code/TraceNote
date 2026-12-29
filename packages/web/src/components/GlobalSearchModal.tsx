'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  stripMathDelimiters,
  type Citation,
  type CourseSearchCounts,
  type CourseSearchEntityKind,
  type CourseSearchHit,
  type CourseSearchResult,
} from '@course-notes/core/shared';
import { IconPage, IconSearch } from './BrandIcons';
import { MathText } from './MathText';

const GROUP_META: ReadonlyArray<{
  kind: CourseSearchEntityKind;
  label: string;
  badgeCls: string;
}> = [
  { kind: 'formula', label: '公式', badgeCls: 'tag tag-brand' },
  { kind: 'concept', label: '概念推导', badgeCls: 'tag' },
  { kind: 'pitfall', label: '易错点', badgeCls: 'tag tag-amber' },
  { kind: 'question', label: '题目', badgeCls: 'tag tag-green' },
];

/**
 * Prevent 150-char centered search snippets from passing an unclosed `$...` or `$$...`
 * delimiter into KaTeX (`throwOnError: false` would emit `.katex-error`).
 */
export function sanitizeTruncatedMathSnippet(snippet: string): string {
  if (!snippet || !snippet.includes('$')) return snippet;
  const cleanedDouble = snippet.replace(/\$\$(?![\s\S]*\$\$)/g, '');
  let dollarCount = 0;
  let lastDollarIdx = -1;
  let firstDollarIdx = -1;
  for (let i = 0; i < cleanedDouble.length; i++) {
    if (cleanedDouble[i] === '$' && cleanedDouble[i - 1] !== '\\') {
      dollarCount++;
      if (firstDollarIdx < 0) firstDollarIdx = i;
      lastDollarIdx = i;
    }
  }
  if (dollarCount % 2 === 0) return cleanedDouble;
  if (cleanedDouble.startsWith('…') && firstDollarIdx >= 0 && dollarCount === 1) {
    return cleanedDouble.slice(firstDollarIdx + 1);
  }
  if (lastDollarIdx >= 0) {
    return cleanedDouble.slice(0, lastDollarIdx);
  }
  return cleanedDouble;
}

export type GlobalSearchJumpMode = 'default' | 'pdf';

export function GlobalSearchModal({
  courseId,
  courseTitle,
  open,
  onClose,
  onSelectHit,
}: {
  courseId: string;
  courseTitle: string;
  open: boolean;
  onClose: () => void;
  onSelectHit: (hit: CourseSearchHit, mode: GlobalSearchJumpMode, explicitCite?: Citation) => void;
}) {
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | CourseSearchEntityKind>('all');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<CourseSearchResult | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const trimmed = query.trim();
    const delay = trimmed.length === 0 ? 0 : 120;

    const timer = window.setTimeout(() => {
      setLoading(true);
      const sp = new URLSearchParams({
        q: trimmed,
        limit: '40',
      });
      if (kindFilter !== 'all') {
        sp.set('kind', kindFilter);
      }
      fetch(`/api/courses/${encodeURIComponent(courseId)}/search?${sp.toString()}`, {
        signal: ctrl.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: CourseSearchResult | null) => {
          if (ctrl.signal.aborted || !data) return;
          setResult(data);
          setActiveIndex(0);
        })
        .catch(() => {
          /* ignore aborted */
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [courseId, open, query, kindFilter]);

  const rawItems = useMemo(() => {
    if (!result) return [];
    return query.trim() ? result.hits : (result.preview ?? []);
  }, [result, query]);

  const grouped = useMemo(() => {
    const groups: Array<{
      kind: CourseSearchEntityKind;
      label: string;
      badgeCls: string;
      items: CourseSearchHit[];
    }> = [];
    for (const meta of GROUP_META) {
      if (kindFilter !== 'all' && kindFilter !== meta.kind) continue;
      const items = rawItems.filter((h) => h.kind === meta.kind);
      if (items.length > 0) {
        groups.push({ ...meta, items });
      }
    }
    return groups;
  }, [rawItems, kindFilter]);

  const flatHits = useMemo(() => grouped.flatMap((g) => g.items), [grouped]);

  useEffect(() => {
    if (activeIndex >= flatHits.length && flatHits.length > 0) {
      setActiveIndex(0);
    }
  }, [activeIndex, flatHits.length]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-cmdk-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open) return null;

  const counts: CourseSearchCounts = result?.counts ?? {
    total: 0,
    formula: 0,
    concept: 0,
    pitfall: 0,
    question: 0,
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatHits.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatHits.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatHits.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatHits.length) % flatHits.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      const activeHit = flatHits[activeIndex];
      if (activeHit) {
        e.preventDefault();
        onSelectHit(activeHit, e.altKey ? 'pdf' : 'default');
      }
    }
  };

  let runningIndex = -1;

  return (
    <div
      className="cmdk-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label="全课全局秒搜"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
      data-testid="global-search-modal"
    >
      <div className="cmdk-shell" onClick={(e) => e.stopPropagation()}>
        <div className="cmdk-input-bar">
          <IconSearch />
          <input
            ref={inputRef}
            type="search"
            className="cmdk-input"
            placeholder={`在「${courseTitle}」搜公式、定理推导、易错点、题号或关键词…`}
            aria-label="全课全局搜索输入框"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="global-search-input"
          />
          {query && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ height: 24, padding: '0 6px', fontSize: 12 }}
              onClick={() => setQuery('')}
            >
              清空
            </button>
          )}
          <span className="kbd-chip">ESC</span>
        </div>

        {/* Category Filter Strip */}
        <div
          className="row-between"
          style={{
            padding: '7px 14px',
            borderBottom: '1px solid var(--line)',
            background: 'var(--surface-subtle)',
          }}
        >
          <div className="row" style={{ gap: 5 }} role="tablist" aria-label="搜索结果分类筛选">
            {(
              [
                ['all', '全部', counts.total],
                ['formula', '公式', counts.formula],
                ['concept', '概念推导', counts.concept],
                ['pitfall', '易错点', counts.pitfall],
                ['question', '题目', counts.question],
              ] as const
            ).map(([k, label, cnt]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={kindFilter === k}
                className={`filter-chip${kindFilter === k ? ' active' : ''}`}
                style={{ height: 25, padding: '0 9px', fontSize: 12 }}
                onClick={() => setKindFilter(k)}
                data-testid={`global-search-kind-${k}`}
              >
                <span>{label}</span>
                <span className="mono num muted" style={{ fontSize: 11 }}>
                  {cnt}
                </span>
              </button>
            ))}
          </div>
          <span className="muted" style={{ fontSize: 11.5 }}>
            {loading
              ? '检索中…'
              : query.trim()
                ? `共 ${result?.totalHits ?? 0} 条命中`
                : '快捷概览'}
          </span>
        </div>

        {/* Grouped Results */}
        <div className="cmdk-results" ref={listRef} role="listbox" aria-label="全课检索结果">
          {flatHits.length === 0 ? (
            <div className="muted" style={{ padding: '26px 14px', textAlign: 'center' }}>
              {loading
                ? '正在检索全课内容…'
                : query.trim()
                  ? `未找到与「${query.trim()}」匹配的公式、笔记或习题`
                  : '当前课程暂无已生成的可检索条目'}
            </div>
          ) : (
            grouped.map((group) => (
              <div
                key={group.kind}
                style={{ marginBottom: 8 }}
                data-testid={`global-search-group-${group.kind}`}
              >
                <div className="cmdk-group-title">
                  <span>{group.label}</span>
                  <span className="mono num">{group.items.length}</span>
                </div>
                <div className="stack" style={{ gap: 2 }}>
                  {group.items.map((hit) => {
                    runningIndex++;
                    const itemIdx = runningIndex;
                    const isActive = itemIdx === activeIndex;
                    const pdfCite = hit.citations.find(
                      (c) => (c.kind === 'pdf' || c.kind === 'pptx') && typeof c.page === 'number',
                    );
                    const safeSnippet = sanitizeTruncatedMathSnippet(hit.snippet);
                    const cleanTex = hit.latex ? stripMathDelimiters(hit.latex) : '';

                    return (
                      <div
                        key={hit.id}
                        role="option"
                        aria-selected={isActive}
                        data-cmdk-index={itemIdx}
                        data-testid="global-search-hit"
                        data-hit-kind={hit.kind}
                        className={`cmdk-hit${isActive ? ' is-active' : ''}`}
                        onMouseEnter={() => setActiveIndex(itemIdx)}
                        onClick={() => onSelectHit(hit, 'default')}
                      >
                        <div className="row-between" style={{ gap: 8, flexWrap: 'nowrap' }}>
                          <div
                            className="row"
                            style={{ gap: 6, minWidth: 0, flexWrap: 'nowrap', flex: 1 }}
                          >
                            <span className={group.badgeCls} style={{ flexShrink: 0 }}>
                              {hit.kind === 'concept' && hit.subKind === 'derivation'
                                ? '关键推导'
                                : group.label}
                            </span>
                            <strong
                              style={{
                                fontSize: 13.5,
                                color: 'var(--ink)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {hit.title}
                            </strong>
                          </div>

                          <div className="row" style={{ gap: 5, flexShrink: 0 }}>
                            <span
                              className="muted"
                              style={{
                                fontSize: 11.5,
                                maxWidth: 165,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={hit.chapterTitle}
                            >
                              {hit.chapterTitle}
                            </span>
                            {pdfCite && (
                              <button
                                type="button"
                                className="cite-chip cite-pdf"
                                title={`直达左侧原文第 ${pdfCite.page} 页`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectHit(hit, 'pdf', pdfCite);
                                }}
                                data-testid="global-search-pdf-jump-btn"
                              >
                                <IconPage />
                                <span>p.{pdfCite.page}</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {cleanTex ? (
                          <div
                            style={{
                              fontSize: 13,
                              color: 'var(--ink)',
                              overflowX: 'auto',
                              paddingTop: 1,
                            }}
                          >
                            <MathText text={`$${cleanTex}$`} />
                          </div>
                        ) : (
                          safeSnippet && (
                            <div className="cmdk-hit-snippet">
                              <MathText text={safeSnippet} />
                            </div>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div
          className="modal-foot"
          style={{ padding: '8px 16px', fontSize: 11.5, color: 'var(--muted)' }}
        >
          <div className="row" style={{ gap: 10 }}>
            <span>
              <span className="kbd-chip">↑</span> <span className="kbd-chip">↓</span> 选择
            </span>
            <span>
              <span className="kbd-chip">Enter</span> 直达阅读器 / 题目卡片
            </span>
            <span>点击页码标签直达左侧 PDF 原页</span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ height: 24, padding: '0 8px', fontSize: 12 }}
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
