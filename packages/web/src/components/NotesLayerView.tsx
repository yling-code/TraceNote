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
  if (!notes) {
    return (
      <div className="panel stack">
        <h3>{chapter.title}</h3>
        <div className="banner banner-amber">
          本章尚未生成笔记，可在「构建与预估」启动试跑或全课构建。
        </div>
      </div>
    );
  }

  return (
    <div className="panel stack" style={{ gap: 15 }}>
      <div className="row-between">
        <div>
          <h2 style={{ fontSize: 21 }}>{notes.chapterTitle}</h2>
          <div className="muted mono" style={{ fontSize: 12, marginTop: 4 }}>
            模型：{notes.providerModel}
            {chapter.pageStart ? ` · p.${chapter.pageStart}–${chapter.pageEnd}` : ''}
            {chapter.alignment?.timeRange
              ? ` · 对齐逐字稿 ${formatTimestamp(chapter.alignment.timeRange.startSec)}–${formatTimestamp(chapter.alignment.timeRange.endSec)}`
              : ''}
          </div>
        </div>
        <div className="tabs" role="tablist" aria-label="笔记层级切换">
          <button
            type="button"
            role="tab"
            aria-selected={layer === 'summary'}
            className={`tab${layer === 'summary' ? ' active' : ''}`}
            onClick={() => setLayer('summary')}
          >
            精简提要
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layer === 'formulas'}
            className={`tab${layer === 'formulas' ? ' active' : ''}`}
            onClick={() => setLayer('formulas')}
          >
            公式速查 ({notes.formulas.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layer === 'full'}
            className={`tab${layer === 'full' ? ' active' : ''}`}
            onClick={() => setLayer('full')}
          >
            完整笔记
          </button>
        </div>
      </div>

      {notes.warnings.length > 0 && (
        <div className="banner banner-amber">
          {notes.warnings.map((w, i) => (
            <div key={i}>⚠ {w}</div>
          ))}
        </div>
      )}

      {layer === 'summary' && (
        <div className="stack" style={{ maxWidth: '74ch' }}>
          <div className="panel-alt">
            <div style={{ fontWeight: 600, marginBottom: 4 }}>章节总览</div>
            <MathText text={notes.summary.overview} />
          </div>
          <section className="stack" style={{ gap: 10 }}>
            <h3 style={{ fontSize: 16 }}>核心要点</h3>
            {notes.summary.keyTakeaways.map((pt, i) => (
              <div key={i} className={pt.confidence === 'low' ? 'low-conf-card' : ''}>
                <div>
                  <MathText text={pt.text} />
                </div>
                <CitationBadgeList
                  citations={pt.citations}
                  inferred={pt.inferred}
                  confidence={pt.confidence}
                  onJump={onJump}
                />
              </div>
            ))}
          </section>
          {notes.summary.examFocus.length > 0 && (
            <section className="stack" style={{ gap: 10 }}>
              <h3 style={{ fontSize: 16 }}>高频考点</h3>
              {notes.summary.examFocus.map((pt, i) => (
                <div key={i} className={pt.confidence === 'low' ? 'low-conf-card' : ''}>
                  <div>
                    <MathText text={pt.text} />
                  </div>
                  <CitationBadgeList
                    citations={pt.citations}
                    inferred={pt.inferred}
                    confidence={pt.confidence}
                    onJump={onJump}
                  />
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {layer === 'formulas' && (
        <div className="stack" style={{ gap: 12 }}>
          {!notes.formulas.length ? (
            <div className="muted">本章无独立公式卡片。</div>
          ) : (
            notes.formulas.map((f) => (
              <div
                key={f.id}
                className={`panel-alt${f.confidence === 'low' ? ' low-conf-card' : ''}`}
              >
                <div className="row-between">
                  <strong>{f.name}</strong>
                  <CitationBadgeList
                    citations={f.citations}
                    inferred={f.inferred}
                    confidence={f.confidence}
                    onJump={onJump}
                  />
                </div>
                <MathFormula latex={f.latex} />
                {f.variables && (
                  <div className="muted" style={{ fontSize: 13.5 }}>
                    <strong>变量：</strong>
                    <MathText text={f.variables} />
                  </div>
                )}
                {f.conditions && (
                  <div className="muted" style={{ fontSize: 13.5 }}>
                    <strong>适用条件：</strong>
                    <MathText text={f.conditions} />
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {layer === 'full' && (
        <div className="stack" style={{ gap: 16, maxWidth: '74ch' }}>
          {notes.full.concepts.length > 0 && (
            <section className="stack" style={{ gap: 10 }}>
              <h3 style={{ fontSize: 16 }}>概念详解</h3>
              {notes.full.concepts.map((c, i) => (
                <div
                  key={i}
                  className={`panel-alt${c.confidence === 'low' ? ' low-conf-card' : ''}`}
                >
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{c.title}</div>
                  <MathText text={c.explanation} />
                  <CitationBadgeList
                    citations={c.citations}
                    inferred={c.inferred}
                    confidence={c.confidence}
                    onJump={onJump}
                  />
                </div>
              ))}
            </section>
          )}
          {notes.full.derivations.length > 0 && (
            <section className="stack" style={{ gap: 10 }}>
              <h3 style={{ fontSize: 16 }}>关键推导</h3>
              {notes.full.derivations.map((d, i) => (
                <div
                  key={i}
                  className={`panel-alt${d.confidence === 'low' ? ' low-conf-card' : ''}`}
                >
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>{d.title}</div>
                  <ol style={{ margin: '0 0 6px 20px', padding: 0 }}>
                    {d.steps.map((s, si) => (
                      <li key={si} style={{ marginBottom: 4 }}>
                        <MathText text={s} />
                      </li>
                    ))}
                  </ol>
                  <CitationBadgeList
                    citations={d.citations}
                    inferred={d.inferred}
                    confidence={d.confidence}
                    onJump={onJump}
                  />
                </div>
              ))}
            </section>
          )}
          {notes.full.examples.length > 0 && (
            <section className="stack" style={{ gap: 10 }}>
              <h3 style={{ fontSize: 16 }}>典型例题</h3>
              {notes.full.examples.map((ex, i) => (
                <div
                  key={i}
                  className={`panel-alt${ex.confidence === 'low' ? ' low-conf-card' : ''}`}
                >
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{ex.title}</div>
                  <div style={{ marginBottom: 6 }}>
                    <strong>题目：</strong>
                    <MathText text={ex.problem} />
                  </div>
                  <div>
                    <strong>解析：</strong>
                    <MathText text={ex.solution} />
                  </div>
                  <CitationBadgeList
                    citations={ex.citations}
                    inferred={ex.inferred}
                    confidence={ex.confidence}
                    onJump={onJump}
                  />
                </div>
              ))}
            </section>
          )}
          {notes.full.pitfalls.length > 0 && (
            <section className="stack" style={{ gap: 8 }}>
              <h3 style={{ fontSize: 16 }}>常见易错点</h3>
              {notes.full.pitfalls.map((pt, i) => (
                <div key={i} className={pt.confidence === 'low' ? 'low-conf-card' : ''}>
                  <div>
                    • <MathText text={pt.text} />
                  </div>
                  <CitationBadgeList
                    citations={pt.citations}
                    inferred={pt.inferred}
                    confidence={pt.confidence}
                    onJump={onJump}
                  />
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {modality === 'mixed' && notes.supplements.length > 0 && (
        <section
          className="stack"
          style={{ gap: 10, borderTop: '1px solid var(--border)', paddingTop: 14 }}
        >
          <div className="row-between">
            <h3 style={{ fontSize: 16, color: 'var(--teal)' }}>老师口头补充（讲义未展开）</h3>
            <span className="pill pill-teal">已通过逐字稿对齐与新颖度核验</span>
          </div>
          {notes.supplements.map((sup, i) => (
            <div key={i} className="panel-alt" style={{ borderLeft: '3px solid var(--teal)' }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{sup.title}</div>
              <MathText text={sup.content} />
              <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
                对齐依据：{sup.evidence.matchedKeywords.join('、') || '课堂原声'}
              </div>
              <CitationBadgeList
                citations={sup.citations}
                confidence={sup.confidence}
                onJump={onJump}
              />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
