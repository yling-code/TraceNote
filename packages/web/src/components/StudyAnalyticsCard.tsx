'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import type {
  CourseStudyAnalytics,
  GlobalStudyAnalytics,
  StudyHeatmapDay,
} from '@course-notes/core/shared';

function mondayIndexOfDateKey(dateKey: string): number {
  const parts = dateKey.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] || 2026, (parts[1] || 1) - 1, parts[2] || 1));
  const utcDay = dt.getUTCDay(); // 0 = Sun .. 6 = Sat
  return utcDay === 0 ? 6 : utcDay - 1; // 0 = Mon .. 6 = Sun
}

interface HeatmapGridModel {
  slots: Array<StudyHeatmapDay | null>;
  monthLabelsByCol: Map<number, string>;
  colCount: number;
}

function buildAlignedHeatmapGrid(days: StudyHeatmapDay[]): HeatmapGridModel {
  if (!days.length) {
    return { slots: [], monthLabelsByCol: new Map(), colCount: 0 };
  }
  const firstPad = mondayIndexOfDateKey(days[0]!.date);
  const slots: Array<StudyHeatmapDay | null> = [];
  for (let i = 0; i < firstPad; i++) slots.push(null);
  for (const d of days) slots.push(d);
  while (slots.length % 7 !== 0) slots.push(null);

  const colCount = Math.ceil(slots.length / 7);
  const monthLabelsByCol = new Map<number, string>();
  let lastMonth = '';
  let lastLabelCol = -3;

  for (let col = 0; col < colCount; col++) {
    let firstRealInCol: StudyHeatmapDay | null = null;
    for (let row = 0; row < 7; row++) {
      const cell = slots[col * 7 + row];
      if (cell) {
        firstRealInCol = cell;
        break;
      }
    }
    if (!firstRealInCol) continue;
    const monthPart = firstRealInCol.date.slice(5, 7);
    if (monthPart !== lastMonth) {
      lastMonth = monthPart;
      if (col - lastLabelCol >= 2) {
        monthLabelsByCol.set(col, `${Number.parseInt(monthPart, 10)}月`);
        lastLabelCol = col;
      }
    }
  }

  return { slots, monthLabelsByCol, colCount };
}

export function HomeStudyHeatmapCard({
  analytics,
  totalDueCount,
  topDueCourseId,
}: {
  analytics: GlobalStudyAnalytics;
  totalDueCount: number;
  topDueCourseId?: string | null;
}) {
  const grid = useMemo(() => buildAlignedHeatmapGrid(analytics.heatmap), [analytics.heatmap]);
  const { streak, todayDate } = analytics;

  return (
    <section
      className="analytics-home-card no-print"
      aria-label="近 12 周刷题打卡热力图与学习总览"
      data-testid="home-study-heatmap-card"
    >
      <div className="heatmap-wrap">
        <div className="row-between" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <strong style={{ fontSize: 14, color: 'var(--ink)' }}>近 12 周学习打卡</strong>
            {streak.studiedToday ? (
              <span className="tag tag-brand">今日已打卡</span>
            ) : (
              <span className="tag">今日待开练</span>
            )}
          </div>
          <div className="heatmap-legend" aria-hidden="true">
            <span>少</span>
            {([0, 1, 2, 3, 4] as const).map((lvl) => (
              <span key={lvl} className="heatmap-cell" data-level={lvl} />
            ))}
            <span>多</span>
          </div>
        </div>

        <div className="heatmap-scroll">
          <div className="heatmap-board">
            <div className="heatmap-weekdays" aria-hidden="true">
              <span>一</span>
              <span />
              <span>三</span>
              <span />
              <span>五</span>
              <span />
              <span>日</span>
            </div>

            <div>
              <div className="heatmap-months-row" aria-hidden="true">
                {Array.from({ length: grid.colCount }, (_, col) => (
                  <span key={col} className="heatmap-month-label">
                    {grid.monthLabelsByCol.get(col) ?? ''}
                  </span>
                ))}
              </div>
              <div className="heatmap-grid" role="grid" aria-label="12周每日练习热力图">
                {grid.slots.map((cell, idx) =>
                  cell ? (
                    <span
                      key={cell.date}
                      role="gridcell"
                      className={`heatmap-cell${cell.date === todayDate ? ' is-today' : ''}`}
                      data-level={cell.level}
                      data-date={cell.date}
                      data-count={cell.count}
                      data-testid="heatmap-day-cell"
                      title={`${cell.date}：有效练习 ${cell.count} 题${
                        cell.examCount > 0 ? `（含模考 ${cell.examCount} 场）` : ''
                      }`}
                    />
                  ) : (
                    <span key={`pad-${idx}`} className="heatmap-cell is-pad" aria-hidden="true" />
                  ),
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="analytics-kpis">
        <div className="analytics-kpi-box" data-testid="home-kpi-streak">
          <span className="analytics-kpi-label">连续打卡</span>
          <span className="analytics-kpi-val num">{streak.currentStreak} 天</span>
          <span className="analytics-kpi-sub num">
            最长 {streak.longestStreak} 天 · 活跃 {streak.activeDays} 天
          </span>
        </div>

        <div className="analytics-kpi-box" data-testid="home-kpi-attempts">
          <span className="analytics-kpi-label">累计练习</span>
          <span className="analytics-kpi-val num">{streak.totalAttempts} 题</span>
          <span className="analytics-kpi-sub num">
            近12周 {streak.windowAttempts} 次
            {streak.totalExamSessions > 0 ? ` · 模考 ${streak.totalExamSessions} 场` : ''}
          </span>
        </div>

        <div className="analytics-kpi-box" data-testid="home-kpi-due">
          <span className="analytics-kpi-label">今日待复习</span>
          <span
            className="analytics-kpi-val num"
            style={totalDueCount > 0 ? { color: 'var(--amber)' } : undefined}
          >
            {totalDueCount} 题
          </span>
          <span className="analytics-kpi-sub">
            {totalDueCount > 0 && topDueCourseId ? (
              <Link
                href={`/courses/${encodeURIComponent(topDueCourseId)}?tab=quiz&filter=due_today`}
                style={{ color: 'var(--brand-ink)', fontWeight: 600 }}
                data-testid="home-kpi-due-jump"
              >
                立即复习 →
              </Link>
            ) : (
              '当前无到期旧题'
            )}
          </span>
        </div>
      </div>
    </section>
  );
}

export function CourseWeakChaptersCard({
  analytics,
  unitLabel = '章',
  onDrillChapter,
  onMockExamChapters,
}: {
  analytics: CourseStudyAnalytics;
  unitLabel?: string;
  onDrillChapter: (chapterId: string, filter: 'needs_review' | 'all') => void;
  onMockExamChapters: (chapterIds: string[], suggestedCount?: number) => void;
}) {
  const chaptersWithQuestions = useMemo(
    () =>
      [...analytics.chapters]
        .filter((c) => c.totalQuestions > 0)
        .sort((a, b) => a.masteryRate - b.masteryRate || a.chapterIndex - b.chapterIndex),
    [analytics.chapters],
  );
  const topWeak = useMemo(() => analytics.weakChapters.slice(0, 3), [analytics.weakChapters]);
  const { overall, streak } = analytics;
  const overallPct = Math.round(overall.masteryRate * 100);

  if (overall.totalQuestions === 0) {
    return null;
  }

  return (
    <section
      className="surface-sheet stack no-print"
      style={{ gap: 14, padding: '16px 20px' }}
      aria-label="本课章节掌握率与薄弱章诊断"
      data-testid="course-weak-chapters-card"
    >
      <div className="row-between" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 8 }}>
          <strong style={{ fontSize: 14.5 }}>学情与薄弱{unitLabel}诊断</strong>
          <span className="tag tag-brand num">总掌握率 {overallPct}%</span>
          {overall.wrongCount > 0 && (
            <span className="tag tag-danger num">错题 {overall.wrongCount}</span>
          )}
          {overall.dueCount > 0 && (
            <span className="tag tag-amber num">待复习 {overall.dueCount}</span>
          )}
        </div>
        <span className="muted mono num" style={{ fontSize: 12 }}>
          已掌握 {overall.masteredCount}/{overall.totalQuestions} · 累计练习 {streak.totalAttempts}{' '}
          次
          {streak.totalExamSessions > 0
            ? ` · 历史模考 ${streak.totalExamSessions} 场${
                streak.averageExamScorePercent !== null
                  ? `（均分 ${streak.averageExamScorePercent}%）`
                  : ''
              }`
            : ''}
        </span>
      </div>

      <div className="diag-grid">
        {/* Left: Per-chapter mastery rate bar ranking */}
        <div className="stack" style={{ gap: 8 }}>
          <div className="row-between">
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2)' }}>
              各{unitLabel}掌握率排行（由低到高）
            </span>
            <span className="muted" style={{ fontSize: 11.5 }}>
              松烟青=已掌握 · 琥珀=待复习 · 朱砂=错题
            </span>
          </div>
          <div className="mastery-rank-list" data-testid="chapter-mastery-ranking">
            {chaptersWithQuestions.map((ch) => {
              const total = Math.max(1, ch.totalQuestions);
              const masteredPct = Math.round((ch.masteredCount / total) * 100);
              const reviewPct = Math.round((ch.reviewCount / total) * 100);
              const wrongPct = Math.round((ch.wrongCount / total) * 100);
              return (
                <div
                  key={ch.chapterId}
                  className="mastery-rank-row"
                  data-testid="chapter-mastery-row"
                >
                  <div className="row-between" style={{ gap: 8, fontSize: 12.5 }}>
                    <span
                      style={{
                        color: 'var(--ink)',
                        fontWeight: 500,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                        flex: 1,
                      }}
                      title={ch.chapterTitle}
                    >
                      {ch.chapterTitle}
                    </span>
                    <span className="mono muted num" style={{ fontSize: 11.5, flexShrink: 0 }}>
                      {masteredPct}% ({ch.masteredCount}/{ch.totalQuestions})
                    </span>
                  </div>
                  <div className="mastery-rank-track" aria-hidden="true">
                    {masteredPct > 0 && (
                      <span className="mastery-seg-mastered" style={{ width: `${masteredPct}%` }} />
                    )}
                    {reviewPct > 0 && (
                      <span className="mastery-seg-review" style={{ width: `${reviewPct}%` }} />
                    )}
                    {wrongPct > 0 && (
                      <span className="mastery-seg-wrong" style={{ width: `${wrongPct}%` }} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Weakest chapters actionable cards */}
        <div className="stack" style={{ gap: 8 }} data-testid="weak-chapters-list">
          <div className="row-between">
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2)' }}>
              最薄弱{unitLabel}直达
            </span>
            {topWeak.length > 1 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
                onClick={() =>
                  onMockExamChapters(
                    topWeak.map((c) => c.chapterId),
                    Math.min(
                      20,
                      Math.max(
                        5,
                        topWeak.reduce((s, c) => s + c.suggestedExamCount, 0),
                      ),
                    ),
                  )
                }
                data-testid="weak-chapters-bundle-exam-btn"
              >
                薄弱 {topWeak.length} {unitLabel}联合组卷
              </button>
            )}
          </div>

          {topWeak.length === 0 ? (
            (analytics.unpracticedChapters?.length ?? 0) > 0 ? (
              <div className="weak-chap-card">
                <strong style={{ fontSize: 13, color: 'var(--ink)' }}>
                  暂无错题或待复习积压（尚有 {analytics.unpracticedChapters.length} 个{unitLabel}
                  未练完）
                </strong>
                <span className="muted" style={{ fontSize: 12 }}>
                  可先发起全课摸底模拟卷，系统将自动识别真实薄弱{unitLabel}。
                </span>
              </div>
            ) : (
              <div className="weak-chap-card">
                <strong style={{ fontSize: 13, color: 'var(--green)' }}>
                  各{unitLabel}掌握均衡（零错题积压）
                </strong>
                <span className="muted" style={{ fontSize: 12 }}>
                  可直接发起全课限时综合模考，检验考前熟练度。
                </span>
              </div>
            )
          ) : (
            topWeak.map((ch, idx) => (
              <div key={ch.chapterId} className="weak-chap-card" data-testid="weak-chapter-card">
                <div className="row-between" style={{ gap: 6 }}>
                  <div className="row" style={{ gap: 6, minWidth: 0, flexWrap: 'nowrap' }}>
                    <span className="tag tag-amber mono num">TOP {idx + 1}</span>
                    <strong
                      style={{
                        fontSize: 13,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={ch.chapterTitle}
                    >
                      {ch.rawTitle || ch.chapterTitle}
                    </strong>
                  </div>
                  <div className="row" style={{ gap: 4, flexShrink: 0 }}>
                    {ch.wrongCount > 0 && (
                      <span className="tag tag-danger num">错 {ch.wrongCount}</span>
                    )}
                    {ch.reviewCount > 0 && (
                      <span className="tag tag-amber num">待看 {ch.reviewCount}</span>
                    )}
                    <span className="tag mono num">{Math.round(ch.masteryRate * 100)}%</span>
                  </div>
                </div>

                <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                  {ch.recommendationText}
                </div>

                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                    onClick={() =>
                      onDrillChapter(ch.chapterId, ch.needsReviewCount > 0 ? 'needs_review' : 'all')
                    }
                    data-testid="weak-chapter-drill-btn"
                  >
                    {ch.needsReviewCount > 0 ? `专刷本${unitLabel}错题` : `练习本${unitLabel}习题`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                    onClick={() => onMockExamChapters([ch.chapterId], ch.suggestedExamCount)}
                    data-testid="weak-chapter-exam-btn"
                  >
                    以薄弱{unitLabel}一键组卷
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
