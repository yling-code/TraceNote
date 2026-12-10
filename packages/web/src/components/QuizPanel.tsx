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
  calculation: '计算/证明题',
};
const DIFF_LABEL: Record<Question['difficulty'], string> = {
  easy: '基础',
  medium: '进阶',
  hard: '拔高',
};

export function QuizPanel({
  courseId,
  chapters,
  onJump,
}: {
  courseId: string;
  chapters: Chapter[];
  onJump: (c: Citation) => void;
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
          setQuestions(d.questions ?? []);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!dead) setLoading(false);
      });
    return () => {
      dead = true;
    };
  }, [courseId, chapterId]);

  const isRight = (q: Question, picked?: string) => gradeChoiceAnswer(q, picked);
  const answered = questions.filter((q) =>
    q.type === 'choice' ? Boolean(answers[q.id]) : Boolean(judged[q.id]),
  ).length;
  const correct = questions.filter((q) =>
    q.type === 'choice' ? isRight(q, answers[q.id]) : judged[q.id] === 'right',
  ).length;

  return (
    <div className="stack">
      <div className="panel row-between">
        <div className="row">
          <strong>按章刷题</strong>
          <select
            className="select"
            style={{ width: 'auto' }}
            value={chapterId}
            onChange={(e) => setChapterId(e.target.value)}
          >
            <option value="all">全部章节 ({chapters.length} 章)</option>
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <span className="pill">共 {questions.length} 题</span>
          <span className="pill pill-blue">已作答 {answered}</span>
          <span className="pill pill-green">答对 {correct}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setAnswers({});
              setRevealed({});
              setJudged({});
            }}
          >
            重置作答
          </button>
        </div>
      </div>

      {loading ? (
        <div className="panel muted">正在加载题库…</div>
      ) : !questions.length ? (
        <div className="panel muted">当前筛选范围暂无题目，请先完成章节构建。</div>
      ) : (
        questions.map((q, idx) => {
          const picked = answers[q.id];
          const open = Boolean(revealed[q.id]) || (q.type === 'choice' && Boolean(picked));
          return (
            <article
              key={q.id}
              className={`panel stack${q.confidence === 'low' ? ' low-conf-card' : ''}`}
              style={{ gap: 11 }}
            >
              <div className="row-between">
                <div className="row">
                  <span className="mono pill">#{idx + 1}</span>
                  <span className="pill pill-blue">{TYPE_LABEL[q.type]}</span>
                  <span className="pill">{DIFF_LABEL[q.difficulty]}</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {chapters.find((c) => c.id === q.chapterId)?.title}
                  </span>
                </div>
                <CitationBadgeList
                  citations={q.citations}
                  inferred={q.inferred}
                  confidence={q.confidence}
                  onJump={onJump}
                />
              </div>
              <div style={{ fontSize: 15.5, fontWeight: 500 }}>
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
                    style={{ minHeight: 64 }}
                    placeholder="先写下解题思路，再点击「核对答案」…"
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
                          ✓ 已掌握
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setJudged((s) => ({ ...s, [q.id]: 'wrong' }))}
                        >
                          ✕ 需复盘
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
              {open && (
                <div className="panel-alt stack" style={{ gap: 6 }}>
                  <div>
                    <strong>参考答案：</strong>
                    <MathText text={q.answer} />
                  </div>
                  <div>
                    <strong>解析：</strong>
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
