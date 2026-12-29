'use client';

import { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  MANUAL_OVERRIDE_MAX_CHARS,
  formatTimestamp,
  type Chapter,
  type ChapterNotesJSON,
  type Citation,
  type CourseModality,
  type Job,
  type ManualPageOverride,
} from '@course-notes/core/shared';
import type { WebMissingScanPageInfo } from '@/lib/view-types';
import { IconDownload, IconPage, IconPrint } from './BrandIcons';
import { CitationBadgeList } from './CitationBadge';
import { DiagramBlock } from './DiagramBlock';
import { MathFormula, MathText } from './MathText';

interface ScanCandidatePage {
  sourceId: string;
  page: number;
  isMissing: boolean;
  savedText: string;
}

export function NotesLayerView({
  courseId,
  chapter,
  notes,
  notesStatus,
  questionCount = 0,
  missingScanPages = [],
  manualOverrides = [],
  modality,
  readOnlyDemo = false,
  isDemo = false,
  useMock = false,
  regenerating = false,
  externalEditTarget = null,
  externalLayerRequest = null,
  onJump,
  onOpenQuizForChapter,
  onSelectPdfPage,
  onManualOverrideSaved,
  onRegenerateChapter,
}: {
  courseId: string;
  chapter: Chapter;
  notes: ChapterNotesJSON | null;
  notesStatus?: 'ready' | 'pending';
  questionCount?: number;
  missingScanPages?: WebMissingScanPageInfo[];
  manualOverrides?: ManualPageOverride[];
  modality: CourseModality;
  readOnlyDemo?: boolean;
  isDemo?: boolean;
  useMock?: boolean;
  regenerating?: boolean;
  externalEditTarget?: { sourceId: string; page: number; nonce: number } | null;
  externalLayerRequest?: { layer: 'summary' | 'formulas' | 'full'; nonce: number } | null;
  onJump: (c: Citation) => void;
  onOpenQuizForChapter?: (chapterId: string) => void;
  onSelectPdfPage?: (sourceId: string, page: number) => void;
  onManualOverrideSaved?: (res: { job?: Job | null }) => void;
  onRegenerateChapter?: (chapterId: string) => void;
}) {
  const [layer, setLayer] = useState<'summary' | 'formulas' | 'full'>('summary');
  const [isPrinting, setIsPrinting] = useState(false);

  useEffect(() => {
    if (externalLayerRequest) {
      setLayer(externalLayerRequest.layer);
    }
  }, [externalLayerRequest]);
  const canEdit = !readOnlyDemo && !isDemo;
  const isExerciseChapter = chapter.kind === 'exercise' || notes?.chapterKind === 'exercise';

  useEffect(() => {
    const onBefore = () => setIsPrinting(true);
    const onAfter = () => setIsPrinting(false);
    window.addEventListener('beforeprint', onBefore);
    window.addEventListener('afterprint', onAfter);
    return () => {
      window.removeEventListener('beforeprint', onBefore);
      window.removeEventListener('afterprint', onAfter);
    };
  }, []);

  const handlePrint = () => {
    flushSync(() => setIsPrinting(true));
    window.print();
  };

  const notesMdHref = `/api/courses/${encodeURIComponent(courseId)}/export?format=notes_md`;

  const candidatePages = useMemo<ScanCandidatePage[]>(() => {
    const byKey = new Map<string, ScanCandidatePage>();
    for (const m of missingScanPages) {
      byKey.set(`${m.sourceId}:${m.page}`, {
        sourceId: m.sourceId,
        page: m.page,
        isMissing: !m.hasManualOverride,
        savedText: m.manualText ?? '',
      });
    }
    for (const ov of manualOverrides) {
      const key = `${ov.sourceId}:${ov.page}`;
      const prev = byKey.get(key);
      byKey.set(key, {
        sourceId: ov.sourceId,
        page: ov.page,
        isMissing: false,
        savedText: ov.text || prev?.savedText || '',
      });
    }
    if (
      externalEditTarget &&
      (!chapter.pdfSourceId || externalEditTarget.sourceId === chapter.pdfSourceId)
    ) {
      const key = `${externalEditTarget.sourceId}:${externalEditTarget.page}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          sourceId: externalEditTarget.sourceId,
          page: externalEditTarget.page,
          isMissing: false,
          savedText: '',
        });
      }
    }
    return [...byKey.values()].sort((a, b) => a.page - b.page);
  }, [missingScanPages, manualOverrides, externalEditTarget, chapter.pdfSourceId]);

  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedPageKey, setSelectedPageKey] = useState('');
  const [draftText, setDraftText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // Reset editor state when switching chapters
  useEffect(() => {
    setEditorOpen(false);
    setSaveMsg(null);
    setSaveErr(null);
    const first = candidatePages[0];
    setSelectedPageKey(first ? `${first.sourceId}:${first.page}` : '');
    setDraftText(first?.savedText ?? '');
  }, [chapter.id]);

  // Keep selected page synced if candidates arrive or external edit button in PdfPane is clicked
  useEffect(() => {
    if (!externalEditTarget || !canEdit) return;
    if (chapter.pdfSourceId && externalEditTarget.sourceId !== chapter.pdfSourceId) return;
    const key = `${externalEditTarget.sourceId}:${externalEditTarget.page}`;
    const found = candidatePages.find((c) => `${c.sourceId}:${c.page}` === key);
    setSelectedPageKey(key);
    setDraftText(found?.savedText ?? '');
    setEditorOpen(true);
    setSaveMsg(null);
    setSaveErr(null);
  }, [externalEditTarget, canEdit, chapter.pdfSourceId, candidatePages]);

  useEffect(() => {
    if (!candidatePages.length) return;
    const exists = candidatePages.some((c) => `${c.sourceId}:${c.page}` === selectedPageKey);
    if (!exists) {
      const first = candidatePages[0]!;
      setSelectedPageKey(`${first.sourceId}:${first.page}`);
      setDraftText(first.savedText);
    }
  }, [candidatePages, selectedPageKey]);

  const activeCandidate =
    candidatePages.find((c) => `${c.sourceId}:${c.page}` === selectedPageKey) ?? candidatePages[0];

  const selectCandidate = (cand: ScanCandidatePage, openEditor = false) => {
    setSelectedPageKey(`${cand.sourceId}:${cand.page}`);
    setDraftText(cand.savedText);
    setSaveMsg(null);
    setSaveErr(null);
    onSelectPdfPage?.(cand.sourceId, cand.page);
    if (openEditor && canEdit) setEditorOpen(true);
  };

  const submitManualText = async (textToSave: string, regenerate: boolean) => {
    if (!activeCandidate || !canEdit) return;
    setSaving(true);
    setSaveErr(null);
    setSaveMsg(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/pages`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceId: activeCandidate.sourceId,
          page: activeCandidate.page,
          text: textToSave,
          regenerate,
          chapterId: chapter.id,
          useMock,
        }),
      });
      const data = (await res.json()) as { job?: Job | null; error?: string };
      if (!res.ok) throw new Error(data.error || '保存补录文本失败');
      setDraftText(textToSave.trim());
      setSaveMsg(
        regenerate
          ? `已保存第 ${activeCandidate.page} 页文本并启动本章重建任务…`
          : textToSave.trim()
            ? `已保存第 ${activeCandidate.page} 页补录文本，可继续补录其他页或点击「重建本章」。`
            : `已清空第 ${activeCandidate.page} 页补录并恢复原始状态。`,
      );
      onManualOverrideSaved?.({ job: data.job ?? null });
      if (regenerate) setEditorOpen(false);
    } catch (err) {
      setSaveErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const rangeParts: string[] = [];
  if (chapter.pageStart) rangeParts.push(`p.${chapter.pageStart}–${chapter.pageEnd}`);
  if (chapter.alignment?.timeRange) {
    rangeParts.push(
      `${formatTimestamp(chapter.alignment.timeRange.startSec)}–${formatTimestamp(chapter.alignment.timeRange.endSec)}`,
    );
  }

  const showScanSection =
    missingScanPages.length > 0 || manualOverrides.length > 0 || (canEdit && editorOpen);

  const renderScanSection = () => {
    if (!showScanSection) return null;
    return (
      <div className="scan-override-block no-print" data-testid="scan-missing-pages-block">
        <div className="row-between" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 6 }}>
            {missingScanPages.length > 0 ? (
              <>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--amber)' }}>
                  扫描缺失页清单（{missingScanPages.length} 页）：
                </span>
                {missingScanPages.map((mp) => (
                  <button
                    key={`${mp.sourceId}:${mp.page}`}
                    type="button"
                    className="cite-chip cite-pdf cite-low"
                    title="点击定位至左侧 PDF 该扫描页"
                    onClick={() =>
                      selectCandidate(
                        {
                          sourceId: mp.sourceId,
                          page: mp.page,
                          isMissing: true,
                          savedText: mp.manualText ?? '',
                        },
                        false,
                      )
                    }
                  >
                    <IconPage />
                    <span>p.{mp.page}</span>
                  </button>
                ))}
              </>
            ) : (
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--green)' }}>
                本章扫描页已手动补录完成
              </span>
            )}

            {manualOverrides.length > 0 && (
              <span className="muted mono num" style={{ fontSize: 12 }}>
                已补录：{manualOverrides.map((o) => `p.${o.page}`).join(', ')}
              </span>
            )}
          </div>

          {canEdit ? (
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className={`btn btn-sm${!editorOpen && missingScanPages.length > 0 ? ' btn-primary' : ''}`}
                data-testid="toggle-manual-override-btn"
                onClick={() => {
                  if (!editorOpen && activeCandidate) {
                    onSelectPdfPage?.(activeCandidate.sourceId, activeCandidate.page);
                  }
                  setEditorOpen((v) => !v);
                }}
              >
                {editorOpen
                  ? '收起补录'
                  : missingScanPages.length > 0
                    ? '手动补录文本并重建本章'
                    : '编辑补录文本'}
              </button>
              {!editorOpen &&
                (notesStatus === 'pending' || manualOverrides.length > 0) &&
                onRegenerateChapter && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={regenerating}
                    onClick={() => onRegenerateChapter(chapter.id)}
                  >
                    {regenerating ? '重建中…' : '重建本章'}
                  </button>
                )}
            </div>
          ) : (
            <span className="muted" style={{ fontSize: 12 }}>
              {readOnlyDemo ? '本地版支持手动补录文本或配置 VLM 识图' : '示例课仅演示缺失页定位'}
            </span>
          )}
        </div>

        {saveMsg && !editorOpen && (
          <div className="muted" style={{ fontSize: 12.5, color: 'var(--brand-ink)' }}>
            {saveMsg}
          </div>
        )}

        {canEdit && editorOpen && activeCandidate && (
          <div className="stack" style={{ gap: 8, paddingTop: 4 }}>
            <div className="row-between">
              <div className="row" style={{ gap: 6 }}>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  选择补录页码：
                </span>
                {candidatePages.map((cand) => {
                  const active =
                    cand.sourceId === activeCandidate.sourceId &&
                    cand.page === activeCandidate.page;
                  return (
                    <button
                      key={`${cand.sourceId}:${cand.page}`}
                      type="button"
                      className={`filter-chip mono num${active ? ' active' : ''}`}
                      style={{ height: 25, padding: '0 9px', fontSize: 12 }}
                      onClick={() => selectCandidate(cand, true)}
                    >
                      <span>第 {cand.page} 页</span>
                      {!cand.isMissing && cand.savedText.trim() ? <span>✓</span> : null}
                    </button>
                  );
                })}
              </div>
              <span className="muted mono num" style={{ fontSize: 11.5 }}>
                {draftText.length} / {MANUAL_OVERRIDE_MAX_CHARS}
              </span>
            </div>

            <textarea
              className="textarea"
              style={{ minHeight: 104, fontSize: 13.5 }}
              aria-label={`补录第 ${activeCandidate.page} 页文本`}
              data-testid="manual-override-textarea"
              placeholder={`在此粘贴或输入第 ${activeCandidate.page} 页的原文内容（支持 $...$ 与 $$...$$ 公式）；保存后不改变章节划分…`}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
            />

            {saveErr && (
              <div className="field-hint" style={{ color: 'var(--danger)' }}>
                {saveErr}
              </div>
            )}
            {saveMsg && (
              <div className="field-hint" style={{ color: 'var(--brand-ink)' }}>
                {saveMsg}
              </div>
            )}

            <div className="row-between">
              <span className="muted" style={{ fontSize: 12 }}>
                补录文本优先级高于 PDF 文本层与旧 VLM 缓存
              </span>
              <div className="row" style={{ gap: 6 }}>
                {activeCandidate.savedText.trim().length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={saving || regenerating}
                    onClick={() => submitManualText('', false)}
                  >
                    清空还原
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={saving || regenerating || !draftText.trim()}
                  onClick={() => submitManualText(draftText, false)}
                >
                  {saving ? '保存中…' : '仅保存文本'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-testid="save-and-rebuild-chapter-btn"
                  disabled={saving || regenerating || !draftText.trim()}
                  onClick={() => submitManualText(draftText, true)}
                >
                  {saving || regenerating ? '处理中…' : '保存并重建本章'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  if (!notes) {
    return (
      <>
        <div className="pane-toolbar">
          <strong style={{ fontSize: 13 }}>{isExerciseChapter ? '习题专章' : '精读笔记'}</strong>
          <span className="muted mono num" style={{ fontSize: 12 }}>
            {rangeParts.join(' · ')}
          </span>
        </div>
        <div className="notes-scroll">
          <div className="notes-sheet stack">
            <header className="notes-chap-head" style={{ marginBottom: 4 }}>
              <div className="row" style={{ gap: 8 }}>
                <h2 className="notes-chap-title">{chapter.title}</h2>
                {isExerciseChapter && <span className="tag tag-brand">习题专章</span>}
              </div>
              {rangeParts.length > 0 && (
                <div className="notes-chap-meta">原文覆盖：{rangeParts.join(' · ')}</div>
              )}
            </header>

            {renderScanSection()}

            <div className="notice-strip notice-amber">
              <span>
                {regenerating
                  ? '正在生成本章笔记与题库，请稍候…'
                  : '本章尚未生成笔记，请前往顶部「构建」启动构建，或补录扫描页后直接重建本章。'}
              </span>
              {canEdit && onRegenerateChapter && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={regenerating}
                  onClick={() => onRegenerateChapter(chapter.id)}
                >
                  {regenerating ? '生成中…' : '生成本章'}
                </button>
              )}
            </div>
          </div>
        </div>
      </>
    );
  }

  const extractedCount = notes.exerciseMeta?.extractedCount ?? questionCount;

  return (
    <>
      <div className="pane-toolbar no-print">
        <div className="segmented" role="tablist" aria-label="笔记层级切换">
          <button
            type="button"
            role="tab"
            aria-selected={layer === 'summary'}
            className={`seg-btn${layer === 'summary' ? ' active' : ''}`}
            onClick={() => setLayer('summary')}
          >
            {isExerciseChapter ? '拆题概览' : '精简提要'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layer === 'formulas'}
            className={`seg-btn${layer === 'formulas' ? ' active' : ''}`}
            onClick={() => setLayer('formulas')}
          >
            <span>公式速查</span>
            <span className="seg-count">{notes.formulas.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layer === 'full'}
            className={`seg-btn${layer === 'full' ? ' active' : ''}`}
            onClick={() => setLayer('full')}
          >
            {isExerciseChapter ? '易错归纳' : '完整笔记'}
          </button>
        </div>

        <div className="row" style={{ gap: 4, flexWrap: 'nowrap', flexShrink: 0 }}>
          <a
            href={notesMdHref}
            className="btn btn-sm btn-ghost"
            style={{ height: 27, padding: '0 8px', fontSize: 12 }}
            title="导出全课三层精读笔记 Markdown（含公式、引用与示意图）"
            data-testid="reader-export-markdown-btn"
          >
            <IconDownload />
            <span>导出 Markdown</span>
          </a>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ height: 27, padding: '0 8px', fontSize: 12 }}
            onClick={handlePrint}
            title="打印或另存本章完整笔记为白底 PDF（含提要、公式与完整笔记）"
            data-testid="reader-print-btn"
          >
            <IconPrint />
            <span>打印 / PDF</span>
          </button>
        </div>
      </div>

      <div className="notes-scroll">
        <div className="notes-sheet">
          <header className="notes-chap-head">
            <div className="row-between" style={{ gap: 10 }}>
              <div className="row" style={{ gap: 8 }}>
                <h2 className="notes-chap-title">{notes.chapterTitle}</h2>
                {isExerciseChapter && <span className="tag tag-brand">习题专章</span>}
              </div>
              {isExerciseChapter && onOpenQuizForChapter && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary no-print"
                  onClick={() => onOpenQuizForChapter(chapter.id)}
                >
                  前往刷本章（{extractedCount} 题）
                </button>
              )}
            </div>
            {rangeParts.length > 0 && (
              <div className="notes-chap-meta">
                原文覆盖：{rangeParts.join(' · ')}
                {notes.exerciseMeta
                  ? ` · 分 ${notes.exerciseMeta.completedBatches}/${notes.exerciseMeta.totalBatches} 批无损拆题`
                  : ''}
              </div>
            )}
          </header>

          {renderScanSection()}

          {(() => {
            const missingPageNums = new Set(missingScanPages.map((m) => m.page));
            const filteredWarnings = notes.warnings.filter((w) => {
              if (!missingPageNums.size) return true;
              const m = /^第\s*(\d+)\s*页：/.exec(w.trim());
              return !(m && missingPageNums.has(Number(m[1])));
            });
            return filteredWarnings.length > 0 ? (
              <div className="stack" style={{ gap: 6, marginBottom: 18 }}>
                {filteredWarnings.map((w, i) => (
                  <div key={i} className="notice-strip notice-amber">
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            ) : null;
          })()}

          {(layer === 'summary' || isPrinting) && (
            <div>
              <div className="notes-lead">
                <MathText text={notes.summary.overview} />
              </div>

              {notes.summary.keyTakeaways.length > 0 && (
                <section className="notes-sec">
                  <h3 className="notes-sec-title">
                    <span>{isExerciseChapter ? '题型与拆题要点' : '核心要点'}</span>
                    <span className="mono num">{notes.summary.keyTakeaways.length}</span>
                  </h3>
                  <div className="notes-point-list">
                    {notes.summary.keyTakeaways.map((pt, i) => (
                      <div
                        key={i}
                        className={`notes-point${pt.confidence === 'low' ? ' low-conf-mark' : ''}`}
                      >
                        <span className="notes-point-num">{String(i + 1).padStart(2, '0')}</span>
                        <div>
                          <MathText text={pt.text} />
                          <CitationBadgeList
                            citations={pt.citations}
                            inferred={pt.inferred}
                            confidence={pt.confidence}
                            onJump={onJump}
                            inline
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {notes.summary.examFocus.length > 0 && (
                <section className="notes-sec">
                  <h3 className="notes-sec-title">
                    <span>高频考点</span>
                    <span className="mono num">{notes.summary.examFocus.length}</span>
                  </h3>
                  <div className="notes-point-list">
                    {notes.summary.examFocus.map((pt, i) => (
                      <div
                        key={i}
                        className={`notes-point${pt.confidence === 'low' ? ' low-conf-mark' : ''}`}
                      >
                        <span className="notes-point-num" style={{ color: 'var(--brand)' }}>
                          ◆
                        </span>
                        <div>
                          <MathText text={pt.text} />
                          <CitationBadgeList
                            citations={pt.citations}
                            inferred={pt.inferred}
                            confidence={pt.confidence}
                            onJump={onJump}
                            inline
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {(layer === 'formulas' || (isPrinting && notes.formulas.length > 0)) && (
            <div className="notes-sec">
              {isPrinting && (
                <h3 className="notes-sec-title">
                  <span>公式速查</span>
                  <span className="mono num">{notes.formulas.length}</span>
                </h3>
              )}
              {!notes.formulas.length ? (
                <div className="muted">本章暂无独立提炼的公式条目。</div>
              ) : (
                notes.formulas.map((f) => (
                  <div
                    key={f.id}
                    className={`notes-entry${f.confidence === 'low' ? ' low-conf-mark' : ''}`}
                  >
                    <div className="row-between" style={{ marginBottom: 4 }}>
                      <strong style={{ fontSize: 15 }}>{f.name}</strong>
                      <CitationBadgeList
                        citations={f.citations}
                        inferred={f.inferred}
                        confidence={f.confidence}
                        onJump={onJump}
                        inline={false}
                      />
                    </div>
                    <MathFormula latex={f.latex} />
                    {(f.variables || f.conditions) && (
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
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {(layer === 'full' || isPrinting) && (
            <div>
              {notes.full.concepts.length > 0 && (
                <section className="notes-sec">
                  <h3 className="notes-sec-title">
                    <span>概念详解</span>
                    <span className="mono num">{notes.full.concepts.length}</span>
                  </h3>
                  {notes.full.concepts.map((c, i) => (
                    <div
                      key={i}
                      className={`notes-entry${c.confidence === 'low' ? ' low-conf-mark' : ''}`}
                    >
                      <div className="notes-entry-title">{c.title}</div>
                      <div className="notes-prose">
                        <MathText text={c.explanation} />
                        <CitationBadgeList
                          citations={c.citations}
                          inferred={c.inferred}
                          confidence={c.confidence}
                          onJump={onJump}
                          inline
                        />
                      </div>
                      {c.diagram && <DiagramBlock diagram={c.diagram} />}
                    </div>
                  ))}
                </section>
              )}

              {notes.full.derivations.length > 0 && (
                <section className="notes-sec">
                  <h3 className="notes-sec-title">
                    <span>关键推导</span>
                    <span className="mono num">{notes.full.derivations.length}</span>
                  </h3>
                  {notes.full.derivations.map((d, i) => (
                    <div
                      key={i}
                      className={`notes-entry${d.confidence === 'low' ? ' low-conf-mark' : ''}`}
                    >
                      <div className="row-between" style={{ marginBottom: 6 }}>
                        <span className="notes-entry-title" style={{ marginBottom: 0 }}>
                          {d.title}
                        </span>
                        <CitationBadgeList
                          citations={d.citations}
                          inferred={d.inferred}
                          confidence={d.confidence}
                          onJump={onJump}
                          inline={false}
                        />
                      </div>
                      <ol className="deriv-steps">
                        {d.steps.map((s, si) => (
                          <li key={si}>
                            <MathText text={s} />
                          </li>
                        ))}
                      </ol>
                      {d.diagram && <DiagramBlock diagram={d.diagram} />}
                    </div>
                  ))}
                </section>
              )}

              {notes.full.examples.length > 0 && (
                <section className="notes-sec">
                  <h3 className="notes-sec-title">
                    <span>典型例题</span>
                    <span className="mono num">{notes.full.examples.length}</span>
                  </h3>
                  {notes.full.examples.map((ex, i) => (
                    <div
                      key={i}
                      className={`example-block${ex.confidence === 'low' ? ' low-conf-mark' : ''}`}
                    >
                      <div className="row-between" style={{ marginBottom: 8 }}>
                        <strong style={{ fontSize: 14.5 }}>{ex.title}</strong>
                        <CitationBadgeList
                          citations={ex.citations}
                          inferred={ex.inferred}
                          confidence={ex.confidence}
                          onJump={onJump}
                          inline={false}
                        />
                      </div>
                      <div className="notes-prose" style={{ marginBottom: 6 }}>
                        <strong style={{ color: 'var(--ink)' }}>题：</strong>
                        <MathText text={ex.problem} />
                      </div>
                      <div className="notes-prose">
                        <strong style={{ color: 'var(--brand)' }}>解：</strong>
                        <MathText text={ex.solution} />
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {notes.full.pitfalls.length > 0 && (
                <section className="notes-sec">
                  <h3 className="notes-sec-title">
                    <span>常见易错点</span>
                    <span className="mono num">{notes.full.pitfalls.length}</span>
                  </h3>
                  <div className="notes-point-list">
                    {notes.full.pitfalls.map((pt, i) => (
                      <div
                        key={i}
                        className={`notes-point${pt.confidence === 'low' ? ' low-conf-mark' : ''}`}
                      >
                        <span className="notes-point-num" style={{ color: 'var(--amber)' }}>
                          !
                        </span>
                        <div className="notes-prose">
                          <MathText text={pt.text} />
                          <CitationBadgeList
                            citations={pt.citations}
                            inferred={pt.inferred}
                            confidence={pt.confidence}
                            onJump={onJump}
                            inline
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {notes.full.concepts.length === 0 &&
                notes.full.derivations.length === 0 &&
                notes.full.examples.length === 0 &&
                notes.full.pitfalls.length === 0 && (
                  <div className="muted">
                    {isExerciseChapter
                      ? '本章为纯习题章节（不编造讲义概念推导），全部原题已提取至「刷题」与「闪卡」。'
                      : '本章暂无展开条目。'}
                  </div>
                )}
            </div>
          )}

          {modality === 'mixed' && notes.supplements.length > 0 && (
            <section className="notes-sec" style={{ marginTop: 28 }}>
              <h3 className="notes-sec-title">
                <span style={{ color: 'var(--brand)' }}>课堂口头补充（讲义未展开）</span>
                <span className="tag tag-brand">经逐字稿核验</span>
              </h3>
              {notes.supplements.map((sup, i) => (
                <div key={i} className="supplement-entry">
                  <div className="notes-entry-title">{sup.title}</div>
                  <div className="notes-prose">
                    <MathText text={sup.content} />
                    <CitationBadgeList
                      citations={sup.citations}
                      confidence={sup.confidence}
                      onJump={onJump}
                      inline
                    />
                  </div>
                  {sup.evidence.matchedKeywords.length > 0 && (
                    <div className="muted" style={{ fontSize: 12, marginTop: 5 }}>
                      对齐词：{sup.evidence.matchedKeywords.slice(0, 6).join(' · ')}
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
    </>
  );
}
