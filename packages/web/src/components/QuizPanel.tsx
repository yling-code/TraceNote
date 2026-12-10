'use client';

import { useEffect, useState } from 'react';
import {
  gradeChoiceAnswer,
  type Chapter,
  type Citation,
  type Question,
} from '@course-notes/core/shared';
import { CitationBadgeList } from './CitationBadge';
import { MathText } from './MathText';

const TYPE_LABEL: Record<Question['type'], string> = {
  choice: '选择题',
  fill_blank: '填空题',
  short_answer: '简答题',
  calculation: '计算与证明',
};

const DIFF_LABEL: Record<Question['difficulty'], string> = {
  easy: '基础',
  medium: '进阶',
  hard: '综合',
};

export function QuizPanel({
  courseId,
  chapters,
  onJump,
  onTotalCountChange,
}: {
  courseId: string;
  chapters: Chapter[];
  onJump: (c: Citation) => void;
  onTotalCountChange?: (total: number) => void;
}) {
  const [chapterId, setChapterId] = useState('all');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [judged, setJudged] = useState<Record<string, 'right' | 'wrong'>>({});

  useEffect(() => {
    let dead = false;
    setLoading(true);
    const qs = chapterId === 'all' ? '' : `&chapterId=${encodeURIComponent(chapterId)}`;
    fetch(`/api/courses/${encodeURIComponent(courseId)}?view=questions${qs}`)
      .then((r) => r.json())
      .then((d: { questions?: Question[] }) => {
        if (!dead) {
          const list = d.questions ?? [];
          setQuestions(list);
          if (chapterId === 'all') onTotalCountChange?.(list.length);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!dead) setLoading(false);
      });
    return () => {
      dead = true;
    };
  }, [courseId, chapterId, onTotalCountChange]);

  const isRight = (q: Question, picked?: string) => gradeChoiceAnswer(q, picked);
  const answered = questions.filter((q) =>
    q.type === 'choice' ? Boolean(answers[q.id]) : Boolean(judged[q.id]),
  ).length;
  const correct = questions.filter((q) =>
    q.type === 'choice' ? isRight(q, answers[q.id]) : judged[q.id] === 'right',
  ).length;

  return (
    <div className="page-wrap stack" style={{ maxWidth: 920, gap: 16 }}>
      <div className="anki-toolbar">
        <div className="row" style={{ gap: 10 }}>
          <strong style={{ fontSize: 16 }}>章节题库</strong>
          <select
            className="select"
            style={{ width: 'auto', height: 32, padding: '4px 10px' }}
            value={chapterId}
            onChange={(e) => setChapterId(e.target.value)}
            aria-label="筛选章节"
          >
            <option value="all">全部章节（{chapters.length} 章）</option>
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <span className="tag mono num">共 {questions.length} 题</span>
          <span className="tag tag-brand mono num">已答 {answered}</span>
          <span className="tag tag-green mono num">正确 {correct}</span>
          {answered > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setAnswers({});
                setRevealed({});
                setJudged({});
              }}
            >
              重置
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="surface-sheet muted">正在加载题库…</div>
      ) : !questions.length ? (
        <div className="surface-sheet muted">当前范围暂无习题，请先完成章节构建。</div>
      ) : (
        questions.map((q, idx) => {
          const picked = answers[q.id];
          const open = Boolean(revealed[q.id]) || (q.type === 'choice' && Boolean(picked));
          const chTitle = chapters.find((c) => c.id === q.chapterId)?.title;

          return (
            <article
              key={q.id}
              className={`quiz-item stack${q.confidence === 'low' ? ' low-conf-mark' : ''}`}
              style={{ gap: 12 }}
            >
              <div className="row-between">
                <div className="row" style={{ gap: 8 }}>
                  <span className="mono muted num" style={{ fontSize: 12.5, fontWeight: 600 }}>
                    #{String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="tag tag-brand">{TYPE_LABEL[q.type]}</span>
                  <span className="tag">{DIFF_LABEL[q.difficulty]}</span>
                  {chTitle && (
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      {chTitle}
                    </span>
                  )}
                </div>
                <CitationBadgeList
                  citations={q.citations}
                  inferred={q.inferred}
                  confidence={q.confidence}
                  onJump={onJump}
                  inline={false}
                />
              </div>

              <div style={{ fontSize: 15.5, fontWeight: 550, lineHeight: 1.72 }}>
                <MathText text={q.stem} />
              </div>

              {q.type === 'choice' && q.options?.length ? (
                <div className="stack" style={{ gap: 7 }}>
                  {q.options.map((opt, oi) => {
                    const cls = [
                      'quiz-opt',
                      open && isRight(q, opt) ? 'correct' : '',
                      open && picked === opt && !isRight(q, opt) ? 'wrong' : '',
                      !open && picked === opt ? 'selected' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <button
                        key={oi}
                        type="button"
                        className={cls}
                        onClick={() => {
                          setAnswers((a) => ({ ...a, [q.id]: opt }));
                          setRevealed((r) => ({ ...r, [q.id]: true }));
                        }}
                      >
                        <MathText text={opt} />
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 68 }}
                    placeholder="在此记录推导思路，完成后核对解析…"
                    value={answers[q.id] ?? ''}
                    onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                  />
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => setRevealed((r) => ({ ...r, [q.id]: !r[q.id] }))}
                    >
                      {open ? '收起解析' : '核对答案'}
                    </button>
                    {open && (
                      <>
                        <button
                          type="button"
                          className={`btn btn-sm${judged[q.id] === 'right' ? ' btn-primary' : ''}`}
                          onClick={() => setJudged((s) => ({ ...s, [q.id]: 'right' }))}
                        >
                          已掌握
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm${judged[q.id] === 'wrong' ? ' btn-danger' : ''}`}
                          onClick={() => setJudged((s) => ({ ...s, [q.id]: 'wrong' }))}
                        >
                          需复盘
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}

              {open && (
                <div className="quiz-answer-sheet stack" style={{ gap: 6 }}>
                  <div>
                    <strong style={{ color: 'var(--ink)' }}>答案：</strong>
                    <MathText text={q.answer} />
                  </div>
                  <div style={{ color: 'var(--ink-2)' }}>
                    <strong style={{ color: 'var(--ink)' }}>解析：</strong>
                    <MathText text={q.explanation} />
                  </div>
                </div>
              )}
            </article>
          );
        })
      )}
    </div>
  );
}
