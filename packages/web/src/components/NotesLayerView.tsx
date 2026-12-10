'use client';

import { useState } from 'react';
import {
  formatTimestamp,
  type Chapter,
  type ChapterNotesJSON,
  type Citation,
  type CourseModality,
} from '@course-notes/core/shared';
import { CitationBadgeList } from './CitationBadge';
import { MathFormula, MathText } from './MathText';

export function NotesLayerView({
  chapter,
  notes,
  modality,
  onJump,
}: {
  chapter: Chapter;
  notes: ChapterNotesJSON | null;
  modality: CourseModality;
  onJump: (c: Citation) => void;
}) {
  const [layer, setLayer] = useState<'summary' | 'formulas' | 'full'>('summary');

  const rangeParts: string[] = [];
  if (chapter.pageStart) rangeParts.push(`p.${chapter.pageStart}–${chapter.pageEnd}`);
  if (chapter.alignment?.timeRange) {
    rangeParts.push(
      `${formatTimestamp(chapter.alignment.timeRange.startSec)}–${formatTimestamp(chapter.alignment.timeRange.endSec)}`,
    );
  }

  if (!notes) {
    return (
      <>
        <div className="pane-toolbar">
          <strong style={{ fontSize: 13 }}>精读笔记</strong>
          <span className="muted mono num" style={{ fontSize: 12 }}>
            {rangeParts.join(' · ')}
          </span>
        </div>
        <div className="notes-scroll">
          <div className="notes-sheet stack">
            <h2 className="notes-chap-title">{chapter.title}</h2>
            <div className="notice-strip notice-amber">
              <span>本章尚未生成笔记，请前往顶部「构建」标签页启动试跑或全课构建。</span>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="pane-toolbar">
        <div className="segmented" role="tablist" aria-label="笔记层级切换">
          <button
            type="button"
            role="tab"
            aria-selected={layer === 'summary'}
            className={`seg-btn${layer === 'summary' ? ' active' : ''}`}
            onClick={() => setLayer('summary')}
          >
            精简提要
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
            完整笔记
          </button>
        </div>

        <span className="muted mono num hide-xs" style={{ fontSize: 12 }}>
          {rangeParts.join(' · ')}
        </span>
      </div>

      <div className="notes-scroll">
        <div className="notes-sheet">
          <header className="notes-chap-head">
            <h2 className="notes-chap-title">{notes.chapterTitle}</h2>
            {rangeParts.length > 0 && (
              <div className="notes-chap-meta">原文覆盖：{rangeParts.join(' · ')}</div>
            )}
          </header>

          {notes.warnings.length > 0 && (
            <div className="stack" style={{ gap: 6, marginBottom: 18 }}>
              {notes.warnings.map((w, i) => (
                <div key={i} className="notice-strip notice-amber">
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {layer === 'summary' && (
            <div>
              <div className="notes-lead">
                <MathText text={notes.summary.overview} />
              </div>

              <section className="notes-sec">
                <h3 className="notes-sec-title">
                  <span>核心要点</span>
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

          {layer === 'formulas' && (
            <div className="notes-sec">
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

          {layer === 'full' && (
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
