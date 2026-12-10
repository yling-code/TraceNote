'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  filterAndSortFlashcardsForReview,
  formatAnkiCsv,
  formatAnkiDeckName,
  formatExcelCsv,
  groupChaptersByParent,
  type AnkiCard,
  type Chapter,
  type Citation,
  type ExportFormat,
} from '@course-notes/core/shared';
import { loadLocalMasteryMap } from '@/lib/local-mastery';
import { IconDownload, IconFlip } from './BrandIcons';
import { CitationBadgeList } from './CitationBadge';
import { MathFormula, MathText } from './MathText';

const KIND_LABEL: Record<AnkiCard['kind'], string> = {
  formula: '公式',
  concept: '概念',
  pitfall: '易错',
  question: '习题',
  supplement: '补充',
};

interface ParsedDisplayCard {
  badge: string;
  chapterLabel: string;
  prompt: string;
  options: string[];
  formulaLatex?: string;
  formulaVars?: string;
  formulaConds?: string;
  answerLine?: string;
  explanationLine?: string;
  plainBack: string;
}

function cleanChapterLabel(raw: string): string {
  return raw.replace(/[（(]\s*p\.?\s*\d+\s*[-–~]\s*p?\.?\s*\d+\s*[）)]/gi, '').trim();
}

function deriveSubtypeBadge(card: AnkiCard, bracketHeader: string): string {
  if (card.tags.includes('exam-focus') || bracketHeader.includes('高频考点')) return '高频考点';
  if (card.tags.includes('summary') || bracketHeader.includes('速览要点')) return '核心要点';
  if (card.kind === 'formula') return '公式';
  if (card.kind === 'pitfall') return '易错警示';
  if (card.kind === 'supplement') return '课堂补充';
  if (card.kind === 'question') {
    const parts = bracketHeader
      .split('·')
      .map((s) => s.trim())
      .filter(Boolean);
    const qType = parts.find((p) => /题$/.test(p));
    if (
      parts.length >= 2 &&
      parts[0] &&
      parts[0] !== qType &&
      !/^(easy|medium|hard)$/i.test(parts[0])
    ) {
      return qType ? `${parts[0]} · ${qType}` : parts[0];
    }
    if (qType) return qType;
    return '习题';
  }
  return '核心概念';
}

export function parseCardForDisplay(
  card: AnkiCard,
  chapterMap: Map<string, string>,
): ParsedDisplayCard {
  let body = card.front.trim();
  let bracketHeader = '';
  const bracketMatch = /^\[([^\]]+)\]\s*\n?/.exec(body);
  if (bracketMatch) {
    bracketHeader = bracketMatch[1] ?? '';
    body = body.slice(bracketMatch[0].length).trim();
  }

  const rawChap = chapterMap.get(card.chapterId) ?? '';
  const chapterLabel = cleanChapterLabel(rawChap);
  const badge = deriveSubtypeBadge(card, bracketHeader);

  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let prompt = body;
  let options: string[] = [];

  if (card.kind === 'question' && lines.length >= 3) {
    const firstOptIdx = lines.findIndex((l) => /^[A-Ha-h]\s*[.、)）:：]/.test(l));
    if (firstOptIdx > 0) {
      prompt = lines.slice(0, firstOptIdx).join('\n');
      options = lines.slice(firstOptIdx);
    }
  }

  const backRaw = card.back.trim();

  if (card.kind === 'formula') {
    const eqMatch = /^\$\$([\s\S]+?)\$\$\s*(?:\n([\s\S]*))?$/.exec(backRaw);
    if (eqMatch) {
      const latex = (eqMatch[1] ?? '').trim();
      const rest = (eqMatch[2] ?? '').split('\n').map((l) => l.trim());
      let formulaVars: string | undefined;
      let formulaConds: string | undefined;
      for (const line of rest) {
        if (line.startsWith('符号说明：')) formulaVars = line.slice(5).trim();
        else if (line.startsWith('适用条件：')) formulaConds = line.slice(5).trim();
      }
      return {
        badge,
        chapterLabel,
        prompt,
        options,
        formulaLatex: latex,
        formulaVars,
        formulaConds,
        plainBack: backRaw,
      };
    }
  }

  if (card.kind === 'question' && backRaw.startsWith('答案：')) {
    const ansMatch = /^答案：([^\n]+)(?:\n解析：([\s\S]+))?$/.exec(backRaw);
    if (ansMatch) {
      return {
        badge,
        chapterLabel,
        prompt,
        options,
        answerLine: ansMatch[1]?.trim(),
        explanationLine: ansMatch[2]?.trim(),
        plainBack: backRaw,
      };
    }
  }

  return {
    badge,
    chapterLabel,
    prompt,
    options,
    plainBack: backRaw,
  };
}

function CardBackContent({ parsed }: { parsed: ParsedDisplayCard }) {
  if (parsed.formulaLatex) {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <MathFormula latex={parsed.formulaLatex} />
        {(parsed.formulaVars || parsed.formulaConds) && (
          <div className="formula-meta-grid">
            {parsed.formulaVars && (
              <>
                <span className="formula-meta-key">符号</span>
                <span className="formula-meta-val">
                  <MathText text={parsed.formulaVars} />
                </span>
              </>
            )}
            {parsed.formulaConds && (
              <>
                <span className="formula-meta-key">条件</span>
                <span className="formula-meta-val">
                  <MathText text={parsed.formulaConds} />
                </span>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  if (parsed.answerLine) {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <div style={{ fontSize: 15.5, fontWeight: 650, color: 'var(--brand-ink)' }}>
          答案：
          <MathText text={parsed.answerLine} />
        </div>
        {parsed.explanationLine && (
          <div style={{ fontSize: 14.5, lineHeight: 1.75, color: 'var(--ink-2)' }}>
            <MathText text={parsed.explanationLine} />
          </div>
        )}
      </div>
    );
  }

  return <MathText text={parsed.plainBack} />;
}

function parseScopeValue(scope: string): { chapterId?: string; parentTitle?: string } {
  if (scope.startsWith('ch:')) return { chapterId: scope.slice(3) };
  if (scope.startsWith('parent:')) return { parentTitle: scope.slice(7) };
  return {};
}

export function AnkiPanel({
  courseId,
  courseTitle,
  chapters,
  readOnlyDemo = false,
  onJump,
  onTotalCountChange,
}: {
  courseId: string;
  courseTitle?: string;
  chapters: Chapter[];
  readOnlyDemo?: boolean;
  onJump: (c: Citation) => void;
  onTotalCountChange?: (total: number) => void;
}) {
  const [scope, setScope] = useState('all');
  const [includeConcepts, setIncludeConcepts] = useState(false);
  const [onlyUnmastered, setOnlyUnmastered] = useState(false);
  const [previewFormat, setPreviewFormat] = useState<ExportFormat>('anki-csv');
  const [kindFilter, setKindFilter] = useState<'all' | AnkiCard['kind']>('all');
  const [viewMode, setViewMode] = useState<'focus' | 'grid'>('focus');
  const [showCsv, setShowCsv] = useState(false);
  const [copied, setCopied] = useState(false);

  const [rawServerData, setRawServerData] = useState<{
    filename: string;
    cardCount: number;
    csv: string;
    cards: AnkiCard[];
  } | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);
  const [focusFlipped, setFocusFlipped] = useState(false);
  const [gridFlipped, setGridFlipped] = useState<Record<string, boolean>>({});
  const [gridLimit, setGridLimit] = useState(24);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const chapterGroups = useMemo(() => groupChaptersByParent(chapters), [chapters]);
  const chapterMap = useMemo(() => new Map(chapters.map((c) => [c.id, c.title])), [chapters]);
  const parsedScope = useMemo(() => parseScopeValue(scope), [scope]);

  const buildQueryParams = (format: ExportFormat, isPreview: boolean): string => {
    const sp = new URLSearchParams();
    if (isPreview) sp.set('preview', '1');
    sp.set('format', format);
    if (parsedScope.chapterId) sp.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) sp.set('parentTitle', parsedScope.parentTitle);
    if (includeConcepts) sp.set('includeConcepts', '1');
    if (onlyUnmastered) sp.set('onlyUnmastered', '1');
    return `?${sp.toString()}`;
  };

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setError(null);
    const qs = buildQueryParams(previewFormat, true);
    fetch(`/api/courses/${encodeURIComponent(courseId)}/export${qs}`)
      .then(async (r) => {
        const j = (await r.json()) as {
          filename?: string;
          cardCount?: number;
          csv?: string;
          cards?: AnkiCard[];
          error?: string;
        };
        if (!r.ok) throw new Error(j.error || '无法加载闪卡数据');
        if (!dead) {
          const cards = j.cards ?? [];
          const count = j.cardCount ?? cards.length;
          setRawServerData({
            filename: j.filename!,
            cardCount: count,
            csv: j.csv!,
            cards,
          });
          if (scope === 'all' && !includeConcepts && !onlyUnmastered) {
            onTotalCountChange?.(count);
          }
          setFocusIdx(0);
          setFocusFlipped(false);
          setGridLimit(24);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!dead) {
          setError(e instanceof Error ? e.message : String(e));
          setLoading(false);
        }
      });
    return () => {
      dead = true;
    };
  }, [courseId, scope, includeConcepts, onlyUnmastered, previewFormat, onTotalCountChange]);

  const deckName = useMemo(() => {
    const chapterTitle = parsedScope.chapterId ? chapterMap.get(parsedScope.chapterId) : undefined;
    return formatAnkiDeckName(courseTitle || 'course-notes', {
      chapterId: parsedScope.chapterId,
      chapterTitle,
      parentTitle: parsedScope.parentTitle,
    });
  }, [courseTitle, parsedScope.chapterId, parsedScope.parentTitle, chapterMap]);

  // Apply browser-side localStorage mastery filtering via shared core helper when readOnlyDemo && onlyUnmastered
  const data = useMemo(() => {
    if (!rawServerData) return null;
    if (!readOnlyDemo || !onlyUnmastered) return rawServerData;

    const localMap = loadLocalMasteryMap(courseId);
    const cards = filterAndSortFlashcardsForReview(rawServerData.cards, localMap);
    const csv =
      previewFormat === 'excel-csv' ? formatExcelCsv(cards) : formatAnkiCsv(cards, deckName);
    return {
      filename: rawServerData.filename,
      cardCount: cards.length,
      csv,
      cards,
    };
  }, [rawServerData, readOnlyDemo, onlyUnmastered, courseId, previewFormat, deckName]);

  const kindCounts = useMemo(() => {
    const acc: Record<string, number> = {};
    for (const c of data?.cards ?? []) {
      acc[c.kind] = (acc[c.kind] ?? 0) + 1;
    }
    return acc;
  }, [data?.cards]);

  useEffect(() => {
    if (kindFilter !== 'all' && data && !kindCounts[kindFilter]) {
      setKindFilter('all');
    }
  }, [kindFilter, kindCounts, data]);

  const filteredCards = useMemo(() => {
    const all = data?.cards ?? [];
    if (kindFilter === 'all') return all;
    return all.filter((c) => c.kind === kindFilter);
  }, [data?.cards, kindFilter]);

  useEffect(() => {
    setFocusIdx(0);
    setFocusFlipped(false);
    setGridLimit(24);
  }, [kindFilter]);

  useEffect(() => {
    if (viewMode !== 'focus' || !filteredCards.length) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        setFocusFlipped((v) => !v);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setFocusFlipped(false);
        setFocusIdx((i) => (i + 1) % filteredCards.length);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setFocusFlipped(false);
        setFocusIdx((i) => (i - 1 + filteredCards.length) % filteredCards.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewMode, filteredCards.length]);

  const buildDownloadFilename = (targetFormat: ExportFormat): string => {
    const base = data?.filename
      ? data.filename.replace(/_(anki|excel)\.csv$/i, '')
      : (courseTitle || courseId).replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40);
    return `${base}_${targetFormat === 'excel-csv' ? 'excel' : 'anki'}.csv`;
  };

  const handleClientBlobExport = (targetFormat: ExportFormat) => {
    if (!data) return;
    const csvText =
      targetFormat === 'excel-csv'
        ? formatExcelCsv(data.cards)
        : formatAnkiCsv(data.cards, deckName);
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = buildDownloadFilename(targetFormat);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const ankiDownloadHref = `/api/courses/${encodeURIComponent(courseId)}/export${buildQueryParams('anki-csv', false)}`;
  const excelDownloadHref = `/api/courses/${encodeURIComponent(courseId)}/export${buildQueryParams('excel-csv', false)}`;
  const useBlobExport = readOnlyDemo && onlyUnmastered;

  const copyCsv = async () => {
    if (!data?.csv) return;
    try {
      await navigator.clipboard.writeText(data.csv);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  };

  const activeCard = filteredCards[Math.min(focusIdx, Math.max(0, filteredCards.length - 1))];
  const activeParsed = activeCard ? parseCardForDisplay(activeCard, chapterMap) : null;

  return (
    <div className="page-wrap-wide stack" style={{ gap: 14 }}>
      <div className="anki-toolbar" style={{ paddingBottom: 12 }}>
        <div className="row" style={{ gap: 10 }}>
          <strong style={{ fontSize: 16 }}>记忆闪卡与导出</strong>
          <select
            className="select"
            style={{ width: 'auto', maxWidth: 260, height: 32, padding: '4px 10px' }}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            aria-label="选择导出章节范围"
            data-testid="anki-scope-select"
          >
            <option value="all">全部章节（{chapters.length} 章）</option>
            {chapterGroups.map((node) =>
              node.isGroup ? (
                <optgroup key={node.key} label={`父章：${node.title}`}>
                  <option value={`parent:${node.title}`}>
                    {node.title}（全部 {node.chapters.length} 节）
                  </option>
                  {node.chapters.map((c) => (
                    <option key={c.id} value={`ch:${c.id}`}>
                      {c.title}
                    </option>
                  ))}
                </optgroup>
              ) : (
                <option key={node.chapters[0]!.id} value={`ch:${node.chapters[0]!.id}`}>
                  {node.chapters[0]!.title}
                </option>
              ),
            )}
          </select>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <div className="segmented" role="group" aria-label="闪卡浏览视图">
            <button
              type="button"
              className={`seg-btn${viewMode === 'focus' ? ' active' : ''}`}
              onClick={() => setViewMode('focus')}
            >
              专注翻卡
            </button>
            <button
              type="button"
              className={`seg-btn${viewMode === 'grid' ? ' active' : ''}`}
              onClick={() => setViewMode('grid')}
            >
              网格总览
            </button>
          </div>

          <button
            type="button"
            className="btn btn-sm"
            style={{ height: 32 }}
            onClick={() => setShowCsv((v) => !v)}
          >
            {showCsv ? '收起原始 CSV' : '查看原始 CSV'}
          </button>

          <a
            href={useBlobExport ? '#export-anki' : ankiDownloadHref}
            download={useBlobExport ? undefined : buildDownloadFilename('anki-csv')}
            className="btn btn-primary"
            style={{ height: 32 }}
            aria-disabled={useBlobExport && !data ? true : undefined}
            onClick={
              useBlobExport
                ? (e) => {
                    e.preventDefault();
                    if (data) handleClientBlobExport('anki-csv');
                  }
                : undefined
            }
            data-testid="anki-download-btn"
          >
            <IconDownload />
            <span>导出 Anki 专用 CSV</span>
          </a>
          <a
            href={useBlobExport ? '#export-excel' : excelDownloadHref}
            download={useBlobExport ? undefined : buildDownloadFilename('excel-csv')}
            className="btn"
            style={{ height: 32 }}
            aria-disabled={useBlobExport && !data ? true : undefined}
            onClick={
              useBlobExport
                ? (e) => {
                    e.preventDefault();
                    if (data) handleClientBlobExport('excel-csv');
                  }
                : undefined
            }
            data-testid="excel-download-btn"
          >
            <IconDownload />
            <span>导出 Excel 可读 CSV（带 BOM）</span>
          </a>
        </div>
      </div>

      <div className="row-between" style={{ gap: 12 }}>
        <div className="anki-filter-bar" role="group" aria-label="闪卡范围与题型筛选">
          <button
            type="button"
            aria-pressed={includeConcepts}
            className={`filter-chip${includeConcepts ? ' active' : ''}`}
            disabled={onlyUnmastered}
            title={
              onlyUnmastered
                ? '「仅错题/未掌握」模式下仅导出习题卡'
                : '默认仅导出高信号公式、易错点、习题与口头补充；开启后纳入核心概念卡'
            }
            onClick={() => setIncludeConcepts((v) => !v)}
            data-testid="anki-toggle-concepts"
          >
            <span>{includeConcepts ? '✓ 含核心概念' : '含核心概念'}</span>
          </button>

          <button
            type="button"
            aria-pressed={onlyUnmastered}
            className={`filter-chip${onlyUnmastered ? ' active' : ''}`}
            title="仅筛选未标记为「已掌握」的习题闪卡，并按错题优先排序"
            onClick={() => setOnlyUnmastered((v) => !v)}
            data-testid="anki-toggle-unmastered"
          >
            <span>{onlyUnmastered ? '✓ 仅错题/未掌握' : '仅错题/未掌握'}</span>
          </button>

          {data && data.cardCount > 0 && (
            <>
              <span className="topbar-divider" style={{ margin: '0 3px' }} aria-hidden="true" />
              <button
                type="button"
                className={`filter-chip${kindFilter === 'all' ? ' active' : ''}`}
                onClick={() => setKindFilter('all')}
              >
                <span>全部</span>
                <span className="mono num">{data.cardCount}</span>
              </button>
              {(['formula', 'concept', 'pitfall', 'question', 'supplement'] as const).map((k) =>
                kindCounts[k] ? (
                  <button
                    key={k}
                    type="button"
                    className={`filter-chip${kindFilter === k ? ' active' : ''}`}
                    onClick={() => setKindFilter(k)}
                  >
                    <span>{KIND_LABEL[k]}</span>
                    <span className="mono num">{kindCounts[k]}</span>
                  </button>
                ) : null,
              )}
            </>
          )}
        </div>

        <span className="muted" style={{ fontSize: 12.5 }} data-testid="anki-export-hint">
          Anki 专用版无 BOM（含牌组指令与 MathJax，直导 Anki 2.1.55+） · Excel 版带 UTF-8
          BOM（Windows 双击零乱码）
        </span>
      </div>

      {showCsv && data && (
        <div className="csv-drawer">
          <div className="row-between">
            <div className="row" style={{ gap: 8 }}>
              <strong style={{ fontSize: 13.5 }} className="mono">
                {buildDownloadFilename(previewFormat)}
              </strong>
              <span className="tag mono">
                {previewFormat === 'excel-csv'
                  ? 'UTF-8 BOM · 中文三列表头 · 纯文本防注入'
                  : 'Anki 2.1.55+ · 无 BOM UTF-8 · MathJax'}
              </span>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <div className="segmented" role="group" aria-label="CSV 预览格式切换">
                <button
                  type="button"
                  className={`seg-btn${previewFormat === 'anki-csv' ? ' active' : ''}`}
                  style={{ height: 25, fontSize: 12, padding: '0 9px' }}
                  onClick={() => setPreviewFormat('anki-csv')}
                >
                  Anki 格式
                </button>
                <button
                  type="button"
                  className={`seg-btn${previewFormat === 'excel-csv' ? ' active' : ''}`}
                  style={{ height: 25, fontSize: 12, padding: '0 9px' }}
                  onClick={() => setPreviewFormat('excel-csv')}
                >
                  Excel 格式
                </button>
              </div>
              <button type="button" className="btn btn-sm" onClick={copyCsv}>
                {copied ? '已复制' : '复制全文'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setShowCsv(false)}
              >
                关闭
              </button>
            </div>
          </div>
          <pre className="csv-preview mono" data-testid="anki-csv-preview">
            {data.csv
              .replace(/^\uFEFF/, '')
              .split(/\r?\n/)
              .slice(0, 24)
              .join('\n')}
            {data.csv.split(/\r?\n/).length > 24
              ? `\n…（共 ${data.cardCount} 张卡片，点击上方导出按钮下载完整文件）`
              : ''}
          </pre>
        </div>
      )}

      {loading && <div className="surface-sheet muted">正在整理闪卡牌组…</div>}
      {error && <div className="notice-strip notice-amber">{error}</div>}

      {!loading && data && filteredCards.length === 0 && (
        <div className="surface-sheet row-between">
          <span className="muted">
            {onlyUnmastered
              ? '当前范围内全部习题均已标记为「已掌握」（0 张待复习卡）。'
              : '当前筛选条件下暂无闪卡。'}
          </span>
          {onlyUnmastered && (
            <button type="button" className="btn btn-sm" onClick={() => setOnlyUnmastered(false)}>
              显示全部高信号闪卡
            </button>
          )}
        </div>
      )}

      {!loading && data && viewMode === 'focus' && activeCard && activeParsed && (
        <div className="flashcard-stage-wrap">
          <div className="flashcard-scene">
            <div
              role="button"
              tabIndex={0}
              aria-label="点击翻转闪卡"
              className={`flashcard-3d flashcard-3d-grid${focusFlipped ? ' is-flipped' : ''}`}
              onClick={() => setFocusFlipped((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  setFocusFlipped((v) => !v);
                }
              }}
            >
              {/* Front Face */}
              <div className="flashcard-face flashcard-face-front">
                <div className="flashcard-top">
                  <div className="row" style={{ gap: 8 }}>
                    <span className="tag tag-brand">{activeParsed.badge}</span>
                    {activeParsed.chapterLabel && <span>{activeParsed.chapterLabel}</span>}
                  </div>
                  <span className="mono num">
                    {String(focusIdx + 1).padStart(2, '0')} /{' '}
                    {String(filteredCards.length).padStart(2, '0')}
                  </span>
                </div>

                <div className="flashcard-body">
                  <MathText text={activeParsed.prompt} />
                  {activeParsed.options.length > 0 && (
                    <div className="flashcard-options">
                      {activeParsed.options.map((opt, oi) => (
                        <div key={oi}>
                          <MathText text={opt} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flashcard-foot">
                  <CitationBadgeList
                    citations={activeCard.citations}
                    onJump={onJump}
                    inline={false}
                  />
                  <span className="row" style={{ gap: 4 }}>
                    <IconFlip />
                    <span>点击翻面</span>
                  </span>
                </div>
              </div>

              {/* Back Face */}
              <div className="flashcard-face flashcard-face-back">
                <div className="flashcard-top">
                  <div className="row" style={{ gap: 8 }}>
                    <span className="tag tag-green">解析与释义</span>
                    {activeParsed.chapterLabel && <span>{activeParsed.chapterLabel}</span>}
                  </div>
                  <span className="mono num">
                    {String(focusIdx + 1).padStart(2, '0')} /{' '}
                    {String(filteredCards.length).padStart(2, '0')}
                  </span>
                </div>

                <div className="flashcard-body">
                  <CardBackContent parsed={activeParsed} />
                </div>

                <div className="flashcard-foot">
                  <CitationBadgeList
                    citations={activeCard.citations}
                    onJump={onJump}
                    inline={false}
                  />
                  <span className="row" style={{ gap: 4 }}>
                    <IconFlip />
                    <span>返回问题</span>
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${((focusIdx + 1) / filteredCards.length) * 100}%` }}
            />
          </div>

          <div className="flashcard-nav">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setFocusFlipped(false);
                setFocusIdx((i) => (i - 1 + filteredCards.length) % filteredCards.length);
              }}
            >
              上一张
            </button>

            <div className="row" style={{ gap: 10 }}>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setFocusFlipped((v) => !v)}
              >
                {focusFlipped ? '看问题' : '看解答'}
              </button>
              {filteredCards.length > 1 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    setFocusFlipped(false);
                    setFocusIdx((prev) => {
                      let next = Math.floor(Math.random() * filteredCards.length);
                      if (next === prev) next = (prev + 1) % filteredCards.length;
                      return next;
                    });
                  }}
                >
                  随机抽卡
                </button>
              )}
              <span className="muted" style={{ fontSize: 12 }}>
                空格翻面 · ←/→ 切卡
              </span>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setFocusFlipped(false);
                setFocusIdx((i) => (i + 1) % filteredCards.length);
              }}
            >
              下一张
            </button>
          </div>
        </div>
      )}

      {!loading && data && viewMode === 'grid' && filteredCards.length > 0 && (
        <div className="stack" style={{ gap: 16 }}>
          <div className="anki-card-grid">
            {filteredCards.slice(0, gridLimit).map((card, idx) => {
              const isBack = Boolean(gridFlipped[card.id]);
              const parsed = parseCardForDisplay(card, chapterMap);
              return (
                <article
                  key={card.id}
                  role="button"
                  tabIndex={0}
                  aria-label="点击翻转卡片"
                  className={`mini-flashcard${isBack ? ' is-back' : ''}`}
                  onClick={() => setGridFlipped((f) => ({ ...f, [card.id]: !f[card.id] }))}
                  onKeyDown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      setGridFlipped((f) => ({ ...f, [card.id]: !f[card.id] }));
                    }
                  }}
                >
                  <div className="row-between">
                    <div className="row" style={{ gap: 6 }}>
                      <span className={isBack ? 'tag tag-green' : 'tag tag-brand'}>
                        {isBack ? '释义' : parsed.badge}
                      </span>
                      {parsed.chapterLabel && (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {parsed.chapterLabel}
                        </span>
                      )}
                    </div>
                    <span className="row muted mono num" style={{ gap: 5, fontSize: 11.5 }}>
                      <span>#{String(idx + 1).padStart(2, '0')}</span>
                      <IconFlip />
                    </span>
                  </div>

                  <div
                    className="mini-flashcard-body"
                    style={{ fontSize: 14.5, lineHeight: 1.72, fontWeight: isBack ? 400 : 550 }}
                  >
                    {isBack ? (
                      <CardBackContent parsed={parsed} />
                    ) : (
                      <>
                        <MathText text={parsed.prompt} />
                        {parsed.options.length > 0 && (
                          <div className="flashcard-options" style={{ fontSize: 13 }}>
                            {parsed.options.map((opt, oi) => (
                              <div key={oi}>
                                <MathText text={opt} />
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <div
                    className="row-between"
                    style={{ paddingTop: 8, borderTop: '1px solid var(--line)' }}
                  >
                    <CitationBadgeList citations={card.citations} onJump={onJump} inline={false} />
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      {isBack ? '点击返回' : '点击翻面'}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>

          {gridLimit < filteredCards.length && (
            <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
              <button type="button" className="btn" onClick={() => setGridLimit((n) => n + 24)}>
                加载更多（已展示 {gridLimit} / {filteredCards.length}）
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setGridLimit(filteredCards.length)}
              >
                显示全部
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
