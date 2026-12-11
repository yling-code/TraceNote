'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildMasteryHashIndex,
  filterQuestionsByMastery,
  getChapterGroupTitle,
  getChapterParentLabels,
  gradeChoiceAnswer,
  groupChaptersByParent,
  resolveChapterIdsForScope,
  resolveQuestionMastery,
  summarizeMastery,
  type Chapter,
  type Citation,
  type MasteryStatus,
  type Question,
  type QuestionMasteryEntry,
  type Source,
} from '@course-notes/core/shared';
import {
  clearLocalMasteryScopeWithStatus,
  loadLocalMasteryMap,
  updateLocalQuestionMasteryWithStatus,
} from '@/lib/local-mastery';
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

const MASTERY_BADGE: Record<MasteryStatus, { label: string; cls: string }> = {
  mastered: { label: '已掌握', cls: 'tag tag-green' },
  review: { label: '再看一遍', cls: 'tag tag-amber' },
  wrong: { label: '错题', cls: 'tag tag-danger' },
};

const FIGURE_STEM_RE =
  /(?:如图|下图|上图|图中|图示|所示|见图|附图|信号流图|方框图|结构图|电路图|根轨迹|伯德图|奈奎斯特图|对数频率特性|波形图|曲线图|示意图|坐标图|相平面|\[插图|Figure\s*\d|Fig\.\s*\d)/i;

export function detectFigureQuestion(q: Pick<Question, 'stem' | 'citations'>): {
  hasFigure: boolean;
  pdfCitation: Citation | null;
} {
  const hasFigure = FIGURE_STEM_RE.test(q.stem);
  const pdfCitation =
    q.citations.find((c) => c.kind === 'pdf' && typeof c.page === 'number') ?? null;
  return { hasFigure, pdfCitation };
}

function parseScopeValue(scope: string): { chapterId?: string; parentTitle?: string } {
  if (scope.startsWith('ch:')) return { chapterId: scope.slice(3) };
  if (scope.startsWith('parent:')) return { parentTitle: scope.slice(7) };
  return {};
}

export function QuizPanel({
  courseId,
  chapters,
  sources,
  isDemo = false,
  readOnlyDemo = false,
  useMock = false,
  initialChapterId = null,
  onJump,
  onTotalCountChange,
  onCourseStatsUpdated,
}: {
  courseId: string;
  chapters: Chapter[];
  sources?: Source[];
  isDemo?: boolean;
  readOnlyDemo?: boolean;
  useMock?: boolean;
  initialChapterId?: string | null;
  onJump: (c: Citation) => void;
  onTotalCountChange?: (total: number) => void;
  onCourseStatsUpdated?: () => Promise<void> | void;
}) {
  const [scope, setScope] = useState<string>(() =>
    initialChapterId ? `ch:${initialChapterId}` : 'all',
  );
  const [masteryFilter, setMasteryFilter] = useState<
    'all' | 'needs_review' | 'unmarked' | 'mastered'
  >('all');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [masteryMap, setMasteryMap] = useState<Record<string, QuestionMasteryEntry>>({});
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [localFallbackActive, setLocalFallbackActive] = useState(readOnlyDemo);
  const [masteryNotice, setMasteryNotice] = useState<string | null>(null);

  const [showMorePicker, setShowMorePicker] = useState(false);
  const [moreTargetChapterId, setMoreTargetChapterId] = useState(chapters[0]?.id ?? '');
  const [generatingMore, setGeneratingMore] = useState(false);
  const [moreNotice, setMoreNotice] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);

  useEffect(() => {
    if (initialChapterId) {
      setScope(`ch:${initialChapterId}`);
    }
  }, [initialChapterId]);

  const chapterGroups = useMemo(
    () => groupChaptersByParent(chapters, sources),
    [chapters, sources],
  );
  const parsedScope = useMemo(() => parseScopeValue(scope), [scope]);
  const unitLabel = useMemo(() => {
    const pdfCount = (sources ?? []).filter((s) => s.kind === 'pdf').length;
    if (
      pdfCount >= 2 ||
      chapters.some((c) => c.origin === 'semantic_chunk' || Boolean(getChapterGroupTitle(c)))
    ) {
      return '节';
    }
    return '章';
  }, [sources, chapters]);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ view: 'questions' });
    if (parsedScope.chapterId) params.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) params.set('parentTitle', parsedScope.parentTitle);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(courseId)}?${params.toString()}`);
      const d = (await r.json()) as {
        questions?: Question[];
        mastery?: Record<string, QuestionMasteryEntry>;
      };
      const list = d.questions ?? [];
      setQuestions(list);
      if (readOnlyDemo || localFallbackActive) {
        setMasteryMap(loadLocalMasteryMap(courseId));
      } else {
        setMasteryMap(d.mastery ?? {});
      }
      if (scope === 'all') onTotalCountChange?.(list.length);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [
    courseId,
    parsedScope.chapterId,
    parsedScope.parentTitle,
    readOnlyDemo,
    localFallbackActive,
    scope,
    onTotalCountChange,
  ]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  // Keep default target chapter for "再来一组" aligned with current scope
  useEffect(() => {
    if (parsedScope.chapterId) {
      setMoreTargetChapterId(parsedScope.chapterId);
      setShowMorePicker(false);
    } else if (parsedScope.parentTitle) {
      const firstInParent = chapters.find((c) =>
        getChapterParentLabels(c).has(parsedScope.parentTitle!),
      );
      if (firstInParent) setMoreTargetChapterId(firstInParent.id);
    } else if (chapters[0] && !chapters.some((c) => c.id === moreTargetChapterId)) {
      setMoreTargetChapterId(chapters[0].id);
    }
  }, [parsedScope.chapterId, parsedScope.parentTitle, chapters, moreTargetChapterId]);

  const hashIndex = useMemo(() => buildMasteryHashIndex(masteryMap), [masteryMap]);
  const summary = useMemo(() => summarizeMastery(questions, masteryMap), [questions, masteryMap]);
  const visibleQuestions = useMemo(
    () => filterQuestionsByMastery(questions, masteryMap, masteryFilter),
    [questions, masteryMap, masteryFilter],
  );

  const isRight = (q: Question, picked?: string) => gradeChoiceAnswer(q, picked);

  const applyLocalMasteryUpdate = (
    q: Question,
    nextStatus: MasteryStatus | null,
    lastAnswer?: string,
    reasonNotice?: string,
  ) => {
    const { items, persisted } = updateLocalQuestionMasteryWithStatus(
      courseId,
      q,
      nextStatus,
      lastAnswer,
      masteryMap,
    );
    setMasteryMap(items);
    if (!persisted) {
      setMasteryNotice(
        '当前浏览器限制本地存储（如无痕模式），刷题标记仅在本次页面有效，刷新后将丢失。',
      );
    } else if (reasonNotice) {
      setMasteryNotice(reasonNotice);
    }
  };

  const handleSetMastery = async (q: Question, targetStatus: MasteryStatus) => {
    const current = resolveQuestionMastery(q, masteryMap, hashIndex)?.status;
    const nextStatus: MasteryStatus | null = current === targetStatus ? null : targetStatus;
    const lastAnswer = answers[q.id];

    if (readOnlyDemo || localFallbackActive) {
      applyLocalMasteryUpdate(q, nextStatus, lastAnswer);
      return;
    }

    // Optimistic UI update
    const prevSnapshot = masteryMap;
    setMasteryMap((prev) => {
      const copy = { ...prev };
      if (nextStatus === null) {
        delete copy[q.id];
      } else {
        copy[q.id] = {
          questionId: q.id,
          chapterId: q.chapterId,
          dedupeHash: q.dedupeHash,
          status: nextStatus,
          attempts: (prev[q.id]?.attempts ?? 0) + 1,
          lastAnswer,
          updatedAt: new Date().toISOString(),
        };
      }
      return copy;
    });

    setSavingId(q.id);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: q.id,
          status: nextStatus,
          lastAnswer,
        }),
      });
      if (res.status === 403) {
        const errBody = (await res.json().catch(() => ({}))) as { code?: string };
        if (errBody.code === 'READONLY_DEMO') {
          setLocalFallbackActive(true);
          const { items, persisted } = updateLocalQuestionMasteryWithStatus(
            courseId,
            q,
            nextStatus,
            lastAnswer,
            prevSnapshot,
          );
          setMasteryMap(items);
          setMasteryNotice(
            persisted
              ? '当前为只读演示环境，刷题标记已自动降级保存至本机浏览器。'
              : '当前为只读演示环境且浏览器禁用本地存储，标记仅在本次页面有效。',
          );
          return;
        }
      }
      if (!res.ok) {
        await loadQuestions();
      }
    } catch {
      await loadQuestions();
    } finally {
      setSavingId(null);
    }
  };

  const handleResetSessionAndMastery = async () => {
    setAnswers({});
    setRevealed({});
    const hasMarks = summary.mastered > 0 || summary.review > 0 || summary.wrong > 0;
    if (!hasMarks) return;

    if (readOnlyDemo || localFallbackActive) {
      const allowed = resolveChapterIdsForScope(chapters, parsedScope, sources);
      const { items, persisted } = clearLocalMasteryScopeWithStatus(courseId, allowed);
      setMasteryMap(items);
      if (!persisted) {
        setMasteryNotice('当前浏览器限制本地存储，已重置当前页面状态。');
      }
      return;
    }

    const params = new URLSearchParams();
    if (parsedScope.chapterId) params.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) params.set('parentTitle', parsedScope.parentTitle);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/mastery${qs}`, {
      method: 'DELETE',
    });
    if (res.status === 403) {
      const errBody = (await res.json().catch(() => ({}))) as { code?: string };
      if (errBody.code === 'READONLY_DEMO') {
        setLocalFallbackActive(true);
        const allowed = resolveChapterIdsForScope(chapters, parsedScope, sources);
        const { items, persisted } = clearLocalMasteryScopeWithStatus(courseId, allowed);
        setMasteryMap(items);
        setMasteryNotice(
          persisted
            ? '当前为只读演示环境，已清空本机浏览器中当前范围的标记。'
            : '当前为只读演示环境且浏览器禁用本地存储，已清空本次页面状态。',
        );
        return;
      }
    }
    if (res.ok) {
      const d = (await res.json()) as { items?: Record<string, QuestionMasteryEntry> };
      setMasteryMap(d.items ?? {});
    }
  };

  const runGenerateMore = async (targetChId: string) => {
    if (!targetChId || readOnlyDemo || isDemo) return;
    setGeneratingMore(true);
    setMoreError(null);
    setMoreNotice(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate_more_questions',
          chapterId: targetChId,
          count: 5,
          useMock,
        }),
      });
      const data = (await res.json()) as {
        added?: Question[];
        totalInChapter?: number;
        droppedDuplicates?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '补充生成新题失败');
      const chTitle = chapters.find((c) => c.id === targetChId)?.title ?? targetChId;
      const addedCount = data.added?.length ?? 0;
      setMoreNotice(
        addedCount > 0
          ? `已为「${chTitle}」补充 ${addedCount} 道不重复新题（本章共 ${data.totalInChapter ?? 0} 题）。`
          : `本次生成题目与「${chTitle}」已有题库重复，已自动过滤。`,
      );
      setShowMorePicker(false);
      await loadQuestions();
      await onCourseStatsUpdated?.();
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingMore(false);
    }
  };

  const handleClickMoreButton = () => {
    if (parsedScope.chapterId) {
      void runGenerateMore(parsedScope.chapterId);
    } else if (chapters.length === 1 && chapters[0]) {
      void runGenerateMore(chapters[0].id);
    } else {
      setShowMorePicker((v) => !v);
    }
  };

  const canGenerateMore = !readOnlyDemo && !isDemo && chapters.length > 0;
  const hasSessionOrMarks =
    Object.keys(answers).length > 0 ||
    summary.mastered > 0 ||
    summary.review > 0 ||
    summary.wrong > 0;

  return (
    <div className="page-wrap stack" style={{ maxWidth: 940, gap: 16 }}>
      <div className="anki-toolbar">
        <div className="row" style={{ gap: 10 }}>
          <strong style={{ fontSize: 16 }}>章节题库</strong>
          <select
            className="select"
            style={{ width: 'auto', maxWidth: 270, height: 32, padding: '4px 10px' }}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            aria-label="筛选章节或父章"
            data-testid="quiz-scope-select"
          >
            <option value="all">
              全部范围（共 {chapters.length} {unitLabel}）
            </option>
            {chapterGroups.map((node) =>
              node.isGroup ? (
                <optgroup key={node.key} label={node.title}>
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

          <div
            className="segmented"
            role="tablist"
            aria-label="掌握状态筛选"
            data-testid="quiz-mastery-filter"
          >
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'all'}
              className={`seg-btn${masteryFilter === 'all' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('all')}
              data-testid="quiz-filter-all"
            >
              <span>全部</span>
              <span className="seg-count">{summary.total}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'needs_review'}
              className={`seg-btn${masteryFilter === 'needs_review' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('needs_review')}
              title="严格仅含标记为「不会（错题）」与「再看一遍」的题目，绝不混入未做新题"
              data-testid="quiz-filter-needs-review"
            >
              <span>错题与待复习</span>
              <span className="seg-count">{summary.needsReview}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'unmarked'}
              className={`seg-btn${masteryFilter === 'unmarked' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('unmarked')}
              title="仅显示尚未标记状态的未做新题"
              data-testid="quiz-filter-unmarked"
            >
              <span>未做</span>
              <span className="seg-count">{summary.unmarked}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'mastered'}
              className={`seg-btn${masteryFilter === 'mastered' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('mastered')}
              data-testid="quiz-filter-mastered"
            >
              <span>已掌握</span>
              <span className="seg-count">{summary.mastered}</span>
            </button>
          </div>
        </div>

        <div className="row" style={{ gap: 8 }}>
          {summary.wrong > 0 && (
            <span className="tag tag-danger mono num">错题 {summary.wrong}</span>
          )}
          {summary.review > 0 && (
            <span className="tag tag-amber mono num">待看 {summary.review}</span>
          )}
          {canGenerateMore && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ height: 30 }}
              disabled={generatingMore}
              onClick={handleClickMoreButton}
              data-testid="generate-more-questions-btn"
            >
              {generatingMore ? '出题中…' : '再来一组'}
            </button>
          )}
          {hasSessionOrMarks && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={handleResetSessionAndMastery}
              title={
                readOnlyDemo
                  ? '清空当前浏览器本地记录的作答与掌握标记'
                  : '重置当前范围作答与掌握记录'
              }
            >
              重置
            </button>
          )}
        </div>
      </div>

      {masteryNotice && (
        <div className="notice-strip notice-amber" data-testid="mastery-storage-notice">
          <span>{masteryNotice}</span>
        </div>
      )}

      {canGenerateMore && showMorePicker && !parsedScope.chapterId && (
        <div className="notice-strip" data-testid="more-questions-chapter-picker">
          <div className="row" style={{ gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 550, color: 'var(--ink)' }}>
              按章补充新题：
            </span>
            <select
              className="select"
              style={{
                width: 'auto',
                maxWidth: 320,
                height: 29,
                padding: '2px 8px',
                fontSize: 12.5,
              }}
              value={moreTargetChapterId}
              onChange={(e) => setMoreTargetChapterId(e.target.value)}
              aria-label="选择补充新题的章节"
            >
              {chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <span className="muted" style={{ fontSize: 12 }}>
              自动去重并独立保存，重建章节不丢失
            </span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={generatingMore}
              onClick={() => setShowMorePicker(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={generatingMore || !moreTargetChapterId}
              onClick={() => runGenerateMore(moreTargetChapterId)}
            >
              {generatingMore ? '生成中…' : '生成一组'}
            </button>
          </div>
        </div>
      )}

      {moreNotice && <div className="notice-strip notice-brand">{moreNotice}</div>}
      {moreError && <div className="notice-strip notice-danger">{moreError}</div>}

      {loading ? (
        <div className="surface-sheet muted">正在加载题库…</div>
      ) : !questions.length ? (
        <div className="surface-sheet muted">当前范围暂无习题，请先完成章节构建。</div>
      ) : !visibleQuestions.length ? (
        <div className="surface-sheet row-between">
          <span className="muted">
            {masteryFilter === 'needs_review'
              ? '当前范围内暂无标记为「不会（错题）」或「再看一遍」的题目。'
              : masteryFilter === 'unmarked'
                ? '当前范围内全部题目均已标记状态，没有剩余未做新题。'
                : '当前范围内暂无标记为「已掌握」的题目。'}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setMasteryFilter('all')}>
            查看全部题目
          </button>
        </div>
      ) : (
        visibleQuestions.map((q, idx) => {
          const picked = answers[q.id];
          const open = Boolean(revealed[q.id]) || (q.type === 'choice' && Boolean(picked));
          const chTitle = chapters.find((c) => c.id === q.chapterId)?.title;
          const masteryEntry = resolveQuestionMastery(q, masteryMap, hashIndex);
          const currentStatus = masteryEntry?.status;
          const choiceAnsweredWrong = q.type === 'choice' && Boolean(picked) && !isRight(q, picked);
          const figInfo = detectFigureQuestion(q);

          return (
            <article
              key={q.id}
              className={`quiz-item stack${q.confidence === 'low' ? ' low-conf-mark' : ''}`}
              style={{ gap: 12 }}
              data-testid="quiz-question-card"
            >
              <div className="row-between">
                <div className="row" style={{ gap: 8 }}>
                  <span className="mono muted num" style={{ fontSize: 12.5, fontWeight: 600 }}>
                    #{String(idx + 1).padStart(2, '0')}
                  </span>
                  {q.sourceNumber && <span className="tag mono">{q.sourceNumber}</span>}
                  <span className="tag tag-brand">{TYPE_LABEL[q.type]}</span>
                  <span className="tag">{DIFF_LABEL[q.difficulty]}</span>
                  {figInfo.hasFigure && (
                    <span
                      className="tag tag-amber"
                      title="本题涉及图示，可点击下方「查看原题图」跳转至原书页面"
                    >
                      带图题
                      {figInfo.pdfCitation?.page ? ` · 原书 p.${figInfo.pdfCitation.page}` : ''}
                    </span>
                  )}
                  {currentStatus && (
                    <span className={MASTERY_BADGE[currentStatus].cls}>
                      {MASTERY_BADGE[currentStatus].label}
                    </span>
                  )}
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

              {figInfo.hasFigure && figInfo.pdfCitation && (
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onJump(figInfo.pdfCitation!)}
                    data-testid="quiz-view-figure-btn"
                  >
                    查看原题图（原书 p.{figInfo.pdfCitation.page}）
                  </button>
                  <span className="muted" style={{ fontSize: 12 }}>
                    点击跳至阅读器查看原书插图后作答
                  </span>
                </div>
              )}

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
                  </div>
                </div>
              )}

              {open && (
                <div className="quiz-answer-sheet stack" style={{ gap: 6 }}>
                  {q.answerInferred && (
                    <div
                      className="notice-strip notice-amber"
                      style={{ padding: '6px 10px', fontSize: 12.5 }}
                      data-testid="quiz-inferred-answer-warning"
                    >
                      <span>
                        原书未附标准答案，以下为模型推导解答，仅供参考，请结合原书与课堂笔记核对。
                      </span>
                    </div>
                  )}
                  <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                    <div>
                      <strong style={{ color: 'var(--ink)' }}>答案：</strong>
                      <MathText text={q.answer} />
                    </div>
                    {q.answerInferred && (
                      <span className="tag tag-amber" title="原书未附答案，由模型推导求解">
                        模型解答 · 仅供参考
                      </span>
                    )}
                  </div>
                  <div style={{ color: 'var(--ink-2)' }}>
                    <strong style={{ color: 'var(--ink)' }}>解析：</strong>
                    <MathText text={q.explanation} />
                  </div>

                  <div className="mastery-bar" data-testid="quiz-mastery-actions">
                    <div className="row" style={{ gap: 7 }}>
                      <button
                        type="button"
                        className={`mastery-btn${currentStatus === 'mastered' ? ' is-mastered' : ''}`}
                        disabled={savingId === q.id}
                        onClick={() => handleSetMastery(q, 'mastered')}
                      >
                        已掌握
                      </button>
                      <button
                        type="button"
                        className={`mastery-btn${currentStatus === 'review' ? ' is-review' : ''}`}
                        disabled={savingId === q.id}
                        onClick={() => handleSetMastery(q, 'review')}
                      >
                        再看一遍
                      </button>
                      <button
                        type="button"
                        className={`mastery-btn${
                          currentStatus === 'wrong'
                            ? ' is-wrong'
                            : choiceAnsweredWrong && !currentStatus
                              ? ' is-recommended'
                              : ''
                        }`}
                        disabled={savingId === q.id}
                        onClick={() => handleSetMastery(q, 'wrong')}
                      >
                        不会（入错题）
                      </button>
                    </div>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {choiceAnsweredWrong && !currentStatus
                        ? '答错建议标记「不会（入错题）」'
                        : readOnlyDemo
                          ? '进度暂存于当前浏览器'
                          : currentStatus
                            ? '再次点击可取消标记'
                            : '标记后自动同步至错题筛选与闪卡'}
                    </span>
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
