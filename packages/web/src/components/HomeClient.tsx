'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_HEATMAP_DAYS,
  aggregateGlobalStudyAnalytics,
  computeDueReviewSummary,
  extractCourseActivityEvents,
  formatCourseUnitSummary,
  type Capabilities,
  type Course,
  type CourseActivitySummaryInput,
  type GlobalStudyAnalytics,
  type Question,
} from '@course-notes/core/shared';
import { getLocalExamsStorageKey, loadLocalExamRecords } from '@/lib/local-exams';
import {
  getLocalActivityStorageKey,
  getLocalMasteryStorageKey,
  loadLocalMasteryMap,
  loadLocalStudyActivity,
} from '@/lib/local-mastery';
import { IconArchive, IconClock } from './BrandIcons';
import { BundleImportModal } from './BundleImportForm';
import { HomeStudyHeatmapCard } from './StudyAnalyticsCard';

const STATUS_TAG: Record<Course['status'], { label: string; cls: string } | null> = {
  draft: { label: '草稿', cls: 'tag' },
  ingesting: { label: '解析中', cls: 'tag tag-brand' },
  estimated: { label: '待构建', cls: 'tag tag-amber' },
  building: { label: '构建中', cls: 'tag tag-brand' },
  partial: { label: '部分完成', cls: 'tag tag-amber' },
  ready: null,
  failed: { label: '需重试', cls: 'tag tag-danger' },
};

function sortNonDemoCourses(list: Course[]): Course[] {
  return [...list].sort((a, b) => {
    const archDiff = (a.archived ? 1 : 0) - (b.archived ? 1 : 0);
    if (archDiff !== 0) return archDiff;
    const pinDiff = (a.pinned ? 0 : 1) - (b.pinned ? 0 : 1);
    if (pinDiff !== 0) return pinDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function HomeClient({
  initialCourses,
  initialDueCounts = {},
  initialAnalytics,
  capabilities,
  readOnlyDemo = false,
}: {
  initialCourses: Course[];
  initialDueCounts?: Record<string, number>;
  initialAnalytics?: GlobalStudyAnalytics;
  capabilities: Capabilities;
  readOnlyDemo?: boolean;
}) {
  const [courses, setCourses] = useState(initialCourses);
  const [dueCounts, setDueCounts] = useState<Record<string, number>>(initialDueCounts);
  const [analytics, setAnalytics] = useState<GlobalStudyAnalytics>(
    () =>
      initialAnalytics ??
      aggregateGlobalStudyAnalytics({
        courses: [],
        days: DEFAULT_HEATMAP_DAYS,
      }),
  );
  const [bundleModalOpen, setBundleModalOpen] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [metaBusyId, setMetaBusyId] = useState<string | null>(null);
  const [categoryEditingId, setCategoryEditingId] = useState<string | null>(null);
  const [categoryDraft, setCategoryDraft] = useState('');
  const [confirmDismissDemo, setConfirmDismissDemo] = useState(false);
  const [dismissingDemo, setDismissingDemo] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const browserTimeZone =
      typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || '' : '';
    const buildAnalyticsUrl = () => {
      const tz = -new Date().getTimezoneOffset();
      const sp = new URLSearchParams({
        days: String(DEFAULT_HEATMAP_DAYS),
        tzOffsetMinutes: String(tz),
      });
      if (browserTimeZone) sp.set('timeZone', browserTimeZone);
      return `/api/analytics?${sp.toString()}`;
    };

    const syncReadOnlyState = async () => {
      const nextDue: Record<string, number> = {};
      const activityInputs: CourseActivitySummaryInput[] = [];
      await Promise.all(
        initialCourses.map(async (c) => {
          const localMap = loadLocalMasteryMap(c.id);
          const localExams = loadLocalExamRecords(c.id);
          const localActivity = loadLocalStudyActivity(c.id);
          let due = 0;
          if (Object.keys(localMap).length > 0) {
            try {
              const res = await fetch(`/api/courses/${encodeURIComponent(c.id)}?view=questions`);
              if (res.ok) {
                const d = (await res.json()) as { questions?: Question[] };
                due = computeDueReviewSummary(d.questions ?? [], localMap).totalDue;
              }
            } catch {
              /* ignore */
            }
          }
          nextDue[c.id] = due;
          activityInputs.push({
            courseId: c.id,
            courseTitle: c.title,
            events: extractCourseActivityEvents(
              localMap,
              localExams,
              localActivity.length > 0 ? localActivity : undefined,
            ),
            examScores: localExams
              .filter((e) => e.totalQuestions > 0 && e.answeredCount > 0)
              .map((e) => e.scorePercent),
            dueReviewCount: due,
          });
        }),
      );
      if (!active) return;
      setDueCounts(nextDue);
      setAnalytics(
        aggregateGlobalStudyAnalytics({
          courses: activityInputs,
          days: DEFAULT_HEATMAP_DAYS,
          ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
        }),
      );
    };

    const refreshAnalyticsOnly = async () => {
      try {
        const res = await fetch(buildAnalyticsUrl(), { cache: 'no-store' });
        if (!res.ok) return;
        const d = (await res.json()) as GlobalStudyAnalytics;
        if (active && d?.heatmap) setAnalytics(d);
      } catch {
        /* ignore */
      }
    };

    const refreshFromServer = async () => {
      try {
        const [coursesRes, anRes] = await Promise.all([
          fetch('/api/courses', { cache: 'no-store' }),
          fetch(buildAnalyticsUrl(), { cache: 'no-store' }),
        ]);
        if (!active) return;
        if (coursesRes.ok) {
          const d = (await coursesRes.json()) as {
            courses?: Course[];
            dueCounts?: Record<string, number>;
          };
          if (d.courses) setCourses(d.courses);
          if (d.dueCounts) setDueCounts(d.dueCounts);
        }
        if (anRes.ok) {
          const an = (await anRes.json()) as GlobalStudyAnalytics;
          if (an?.heatmap) setAnalytics(an);
        }
      } catch {
        /* ignore */
      }
    };

    if (readOnlyDemo) {
      void syncReadOnlyState();
    } else if (
      !initialAnalytics ||
      (browserTimeZone && initialAnalytics.timeZone !== browserTimeZone) ||
      initialAnalytics.tzOffsetMinutes !== -new Date().getTimezoneOffset()
    ) {
      void refreshAnalyticsOnly();
    }

    const onVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (readOnlyDemo) {
        void syncReadOnlyState();
      } else {
        void refreshFromServer();
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (!readOnlyDemo) return;
      const watchedKeys = new Set([
        ...initialCourses.map((c) => getLocalMasteryStorageKey(c.id)),
        ...initialCourses.map((c) => getLocalExamsStorageKey(c.id)),
        ...initialCourses.map((c) => getLocalActivityStorageKey(c.id)),
      ]);
      if (!e.key || watchedKeys.has(e.key)) {
        void syncReadOnlyState();
      }
    };

    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('storage', onStorage);
    return () => {
      active = false;
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('storage', onStorage);
    };
  }, [readOnlyDemo, initialCourses, initialAnalytics]);

  const demo = courses.find((c) => c.isDemo);
  const mine = useMemo(() => sortNonDemoCourses(courses.filter((c) => !c.isDemo)), [courses]);
  const activeMine = useMemo(() => mine.filter((c) => !c.archived), [mine]);
  const archivedMine = useMemo(() => mine.filter((c) => Boolean(c.archived)), [mine]);
  const allOrdered = useMemo(() => [...mine, ...(demo ? [demo] : [])], [mine, demo]);
  const visibleOrdered = useMemo(
    () => [...activeMine, ...(showArchived ? archivedMine : []), ...(demo ? [demo] : [])],
    [activeMine, archivedMine, showArchived, demo],
  );

  const { totalDueCount, topDueCourseId } = useMemo(() => {
    let sum = 0;
    let bestId: string | null = null;
    let bestVal = 0;
    for (const c of allOrdered) {
      if (c.archived) continue;
      const n = dueCounts[c.id] ?? 0;
      sum += n;
      if (n > bestVal) {
        bestVal = n;
        bestId = c.id;
      }
    }
    return { totalDueCount: sum, topDueCourseId: bestId };
  }, [allOrdered, dueCounts]);

  const remove = async (id: string, title: string) => {
    if (!confirm(`确定删除课程「${title}」及其本地产物吗？`)) return;
    setDeleting(id);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) setCourses((list) => list.filter((c) => c.id !== id));
    } finally {
      setDeleting(null);
    }
  };

  const patchCourseMeta = async (
    courseId: string,
    patch: {
      title?: string;
      description?: string | null;
      pinned?: boolean;
      archived?: boolean;
      category?: string | null;
    },
  ): Promise<Course | null> => {
    setActionError(null);
    setMetaBusyId(courseId);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => ({}))) as { course?: Course; error?: string };
      if (!res.ok || !data.course) {
        setActionError(data.error || '更新课程属性失败');
        return null;
      }
      setCourses((list) => list.map((item) => (item.id === courseId ? data.course! : item)));
      return data.course;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setMetaBusyId(null);
    }
  };

  const submitRename = async (course: Course) => {
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === course.title) {
      setRenamingId(null);
      return;
    }
    setRenamingBusy(true);
    try {
      const updated = await patchCourseMeta(course.id, {
        title: trimmed,
        description: course.description,
      });
      if (updated) {
        setRenamingId(null);
      }
    } finally {
      setRenamingBusy(false);
    }
  };

  const submitCategory = async (course: Course) => {
    const trimmed = categoryDraft.trim();
    if (trimmed === (course.category ?? '')) {
      setCategoryEditingId(null);
      return;
    }
    const updated = await patchCourseMeta(course.id, {
      category: trimmed.length > 0 ? trimmed : null,
    });
    if (updated) {
      setCategoryEditingId(null);
    }
  };

  const handleDismissDemoCourse = async () => {
    if (readOnlyDemo || dismissingDemo) return;
    setActionError(null);
    setDismissingDemo(true);
    try {
      const res = await fetch('/api/courses/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dismiss' }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        dismissed?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error || '移除示例课失败');
        return;
      }
      setCourses((list) => list.filter((item) => !item.isDemo));
      setConfirmDismissDemo(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setDismissingDemo(false);
    }
  };

  return (
    <div className="page-wrap stack" style={{ gap: 20 }}>
      <div className="page-head" style={{ marginBottom: 4 }}>
        <div>
          <h1 className="page-title">课程工作台</h1>
          <p className="page-sub">
            <span className="num">
              共 {activeMine.length + (demo ? 1 : 0)} 门在读课程
              {archivedMine.length > 0 ? `（另含 ${archivedMine.length} 门已归档）` : ''}
            </span>
            {' · '}本地 PDF / PPTX 课件与课堂逐字稿精读溯源
          </p>
        </div>
        <div className="row">
          {readOnlyDemo ? (
            <a
              href="https://github.com/yling-code/TraceNote"
              target="_blank"
              rel="noreferrer"
              className="btn btn-primary"
            >
              本地部署完整版
            </a>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setBundleModalOpen(true)}
                data-testid="home-import-bundle-btn"
              >
                <IconArchive />
                <span>导入课程包 (.zip)</span>
              </button>
              <Link href="/import" className="btn btn-primary">
                导入课程
              </Link>
            </>
          )}
        </div>
      </div>

      {readOnlyDemo ? (
        <div className="notice-strip">
          <span>
            当前为在线只读演示版，可直接体验 PDF 跳页、KaTeX 三层笔记、按章刷题与 3D
            闪卡；导入自己的讲义请下载本地运行。
          </span>
          {demo && (
            <Link href={`/courses/${demo.id}`} className="btn btn-sm">
              立即试玩
            </Link>
          )}
        </div>
      ) : (
        capabilities.mode === 'unconfigured' && (
          <div className="notice-strip">
            <span>当前为免 Key 体验模式，可直接阅读示例课，或导入资料进行免费切章与离线演练。</span>
            <Link href="/settings" className="btn btn-sm">
              配置模型
            </Link>
          </div>
        )
      )}

      <HomeStudyHeatmapCard
        analytics={analytics}
        totalDueCount={totalDueCount}
        topDueCourseId={topDueCourseId}
      />

      {actionError && (
        <div className="notice-strip notice-danger" role="alert">
          <span>{actionError}</span>
        </div>
      )}

      {!readOnlyDemo && archivedMine.length > 0 && (
        <div className="row-between" style={{ marginTop: -6, marginBottom: -4 }}>
          <span className="muted" style={{ fontSize: 12.5 }}>
            {showArchived
              ? `当前展示全部课程（含 ${archivedMine.length} 门已归档课程）`
              : `已默认折叠 ${archivedMine.length} 门归档课程`}
          </span>
          <button
            type="button"
            className={`filter-chip${showArchived ? ' active' : ''}`}
            style={{ height: 27, padding: '0 11px', fontSize: 12.5 }}
            aria-pressed={showArchived}
            onClick={() => setShowArchived((v) => !v)}
            data-testid="toggle-archived-courses-btn"
          >
            <span>显示已归档 ({archivedMine.length})</span>
          </button>
        </div>
      )}

      <section className="course-grid" aria-label="课程列表">
        {visibleOrdered.map((c) => {
          const unit = formatCourseUnitSummary(c);
          const totalCh = unit.totalCount;
          const doneCh = unit.completedCount;
          const pct = totalCh > 0 ? Math.round((doneCh / totalCh) * 100) : 0;
          const st = STATUS_TAG[c.status];
          const needsBuild =
            !c.isDemo &&
            (c.status === 'estimated' ||
              c.status === 'draft' ||
              c.status === 'failed' ||
              c.status === 'building');
          const isRenaming = renamingId === c.id;
          const isEditingCategory = categoryEditingId === c.id;
          const isMetaBusy = metaBusyId === c.id;

          return (
            <article
              key={c.id}
              className={`course-card${c.pinned ? ' is-pinned' : ''}${c.archived ? ' is-archived' : ''}`}
              data-testid="course-card"
              data-course-id={c.id}
            >
              <div>
                <div className="course-card-head">
                  {isRenaming ? (
                    <div className="row" style={{ gap: 6, flex: 1, flexWrap: 'nowrap' }}>
                      <input
                        className="input"
                        style={{ height: 31, fontSize: 14, flex: 1 }}
                        value={renameDraft}
                        autoFocus
                        aria-label="修改课程名称"
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void submitRename(c);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setRenamingId(null);
                          }
                        }}
                        data-testid="home-rename-input"
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={renamingBusy || !renameDraft.trim()}
                        onClick={() => void submitRename(c)}
                        data-testid="home-rename-save-btn"
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setRenamingId(null)}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <Link href={`/courses/${c.id}`} className="course-card-title">
                      {c.title}
                    </Link>
                  )}

                  <div className="row" style={{ gap: 5, flexShrink: 0 }}>
                    {!c.isDemo && c.pinned && (
                      <span className="tag tag-brand" data-testid="course-pinned-badge">
                        置顶
                      </span>
                    )}
                    {!c.isDemo && c.archived && (
                      <span className="tag" data-testid="course-archived-badge">
                        已归档
                      </span>
                    )}
                    {!c.isDemo &&
                      c.category &&
                      (!readOnlyDemo ? (
                        <button
                          type="button"
                          className="tag home-category-pill"
                          title="点击修改分类标签"
                          onClick={() => {
                            setCategoryDraft(c.category ?? '');
                            setCategoryEditingId(c.id);
                          }}
                          data-testid="course-category-badge"
                        >
                          {c.category}
                        </button>
                      ) : (
                        <span className="tag" data-testid="course-category-badge">
                          {c.category}
                        </span>
                      ))}
                    {c.isDemo ? (
                      <span className="tag tag-brand">示例</span>
                    ) : st ? (
                      <span className={st.cls}>{st.label}</span>
                    ) : null}
                  </div>
                </div>

                {!c.isDemo && !readOnlyDemo && isEditingCategory && (
                  <div
                    className="row"
                    style={{ gap: 6, marginTop: 8, flexWrap: 'nowrap' }}
                    data-testid="home-category-editor"
                  >
                    <input
                      className="input"
                      style={{ height: 28, fontSize: 12.5, flex: 1, maxWidth: 220 }}
                      maxLength={24}
                      value={categoryDraft}
                      autoFocus
                      placeholder="分类标签（最多 24 字，留空清除）"
                      aria-label="编辑课程分类标签"
                      onChange={(e) => setCategoryDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void submitCategory(c);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setCategoryEditingId(null);
                        }
                      }}
                      data-testid="home-category-input"
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ height: 27, padding: '0 9px', fontSize: 12 }}
                      disabled={isMetaBusy}
                      onClick={() => void submitCategory(c)}
                      data-testid="home-category-save-btn"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ height: 27, padding: '0 7px', fontSize: 12 }}
                      onClick={() => setCategoryEditingId(null)}
                    >
                      取消
                    </button>
                  </div>
                )}

                <div className="course-metrics" data-testid="course-card-metrics">
                  {unit.pdfCount >= 2 && (
                    <>
                      <span className="course-metric-item num">
                        <strong>{unit.pdfCount}</strong> 份课件
                      </span>
                      <span aria-hidden="true">·</span>
                    </>
                  )}
                  <span className="course-metric-item num">
                    <strong>
                      {doneCh}/{totalCh}
                    </strong>{' '}
                    {unit.unitLabel}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="course-metric-item num">
                    <strong>{c.stats.questionCount}</strong> 题
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="course-metric-item num">
                    <strong>{c.stats.ankiCardCount}</strong> 卡
                  </span>
                  {!c.isDemo && !readOnlyDemo && !c.category && !isEditingCategory && (
                    <>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        className="home-add-category-link"
                        onClick={() => {
                          setCategoryDraft('');
                          setCategoryEditingId(c.id);
                        }}
                        data-testid="home-category-course-btn"
                      >
                        + 标签
                      </button>
                    </>
                  )}
                </div>

                {!c.isDemo && totalCh > 0 && doneCh < totalCh && (
                  <div className="course-progress-bar" aria-hidden="true">
                    <div className="course-progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                )}

                {(dueCounts[c.id] ?? 0) > 0 && (
                  <div>
                    <Link
                      href={`/courses/${encodeURIComponent(c.id)}?tab=quiz&filter=due_today`}
                      className="course-due-link"
                      data-testid="home-due-review-link"
                    >
                      <span className="row" style={{ gap: 6 }}>
                        <IconClock />
                        <span className="num">当前待复习 {dueCounts[c.id]} 题</span>
                      </span>
                      <span style={{ fontSize: 12 }}>一键直达 →</span>
                    </Link>
                  </div>
                )}
              </div>

              <div className="course-card-foot">
                <div className="row" style={{ gap: 5 }}>
                  <Link
                    href={
                      needsBuild && doneCh === 0 ? `/courses/${c.id}?tab=build` : `/courses/${c.id}`
                    }
                    className="btn btn-sm btn-primary"
                    data-testid={c.isDemo ? 'open-demo-reader' : undefined}
                  >
                    {needsBuild && doneCh === 0 ? '去构建' : '阅读'}
                  </Link>
                  <Link
                    href={`/courses/${c.id}?tab=quiz`}
                    className="btn btn-sm btn-ghost"
                    data-testid={c.isDemo ? 'open-demo-quiz' : undefined}
                  >
                    刷题
                  </Link>
                  <Link
                    href={`/courses/${c.id}?tab=exam`}
                    className="btn btn-sm btn-ghost"
                    data-testid={c.isDemo ? 'open-demo-exam' : undefined}
                  >
                    模考
                  </Link>
                  <Link
                    href={`/courses/${c.id}?tab=anki`}
                    className="btn btn-sm btn-ghost"
                    data-testid={c.isDemo ? 'open-demo-anki' : undefined}
                  >
                    闪卡
                  </Link>
                </div>

                {c.isDemo && !readOnlyDemo && (
                  <div className="row" style={{ gap: 4 }}>
                    {confirmDismissDemo ? (
                      <>
                        <span className="muted" style={{ fontSize: 12 }}>
                          设置页可恢复
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                          disabled={dismissingDemo}
                          onClick={() => void handleDismissDemoCourse()}
                          data-testid="confirm-dismiss-demo-course-btn"
                        >
                          {dismissingDemo ? '移除中…' : '确认移除'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ height: 26, padding: '0 7px', fontSize: 12 }}
                          disabled={dismissingDemo}
                          onClick={() => setConfirmDismissDemo(false)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ fontSize: 12, color: 'var(--muted)' }}
                        onClick={() => setConfirmDismissDemo(true)}
                        title="从首页移除内置示例课（随时可在设置页恢复）"
                        data-testid="dismiss-demo-course-btn"
                      >
                        移除示例课
                      </button>
                    )}
                  </div>
                )}

                {!c.isDemo && !readOnlyDemo && (
                  <div className="row course-card-actions" style={{ gap: 3 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={isMetaBusy}
                      onClick={() => void patchCourseMeta(c.id, { pinned: !c.pinned })}
                      data-testid="home-pin-course-btn"
                    >
                      {c.pinned ? '取消置顶' : '置顶'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={isMetaBusy}
                      onClick={() => void patchCourseMeta(c.id, { archived: !c.archived })}
                      data-testid="home-archive-course-btn"
                    >
                      {c.archived ? '取消归档' : '归档'}
                    </button>
                    <Link href={`/courses/${c.id}?tab=build`} className="btn btn-sm btn-ghost">
                      构建
                    </Link>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => {
                        setRenameDraft(c.title);
                        setRenamingId(c.id);
                      }}
                      data-testid="home-rename-course-btn"
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      disabled={deleting === c.id}
                      onClick={() => remove(c.id, c.title)}
                    >
                      删除
                    </button>
                  </div>
                )}
              </div>
            </article>
          );
        })}

        {visibleOrdered.length === 0 && !readOnlyDemo && archivedMine.length > 0 && (
          <div className="course-invite-card">
            <div>
              <h2 className="course-card-title">在读列表已清空</h2>
              <p className="muted" style={{ margin: '8px 0 0', lineHeight: 1.65 }}>
                当前有 {archivedMine.length}{' '}
                门课程处于归档折叠状态，可点击「显示已归档」查看，或直接导入新课程。
              </p>
            </div>
            <div className="row" style={{ paddingTop: 12 }}>
              <button type="button" className="btn btn-sm" onClick={() => setShowArchived(true)}>
                展开已归档 ({archivedMine.length})
              </button>
              <Link href="/import" className="btn btn-sm btn-primary">
                导入新课程
              </Link>
            </div>
          </div>
        )}

        {mine.length === 0 &&
          (readOnlyDemo ? (
            <div className="course-invite-card">
              <div>
                <h2 className="course-card-title">用你自己的 PDF 讲义跑起来</h2>
                <p className="muted" style={{ margin: '8px 0 0', lineHeight: 1.65 }}>
                  本地纯文件系统存储，数据不出本机。只需 1 个 DeepSeek 文本 Key 即可开始，Windows
                  支持双击一键启动，亦支持 Docker Compose。
                </p>
              </div>
              <div className="row" style={{ paddingTop: 12 }}>
                <a
                  href="https://github.com/yling-code/TraceNote"
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-sm"
                >
                  前往 GitHub 获取本地版
                </a>
              </div>
            </div>
          ) : (
            <div className="course-invite-card">
              <div>
                <h2 className="course-card-title">导入你的第一门课程</h2>
                <p className="muted" style={{ margin: '8px 0 0', lineHeight: 1.65 }}>
                  上传 PDF / PPTX 课件、SRT/VTT
                  字幕或粘贴课堂逐字稿。本地免费完成切章与费用预估，满意后再生成笔记。
                </p>
              </div>
              <div className="row" style={{ paddingTop: 12 }}>
                <Link href="/import" className="btn btn-sm">
                  上传讲义或逐字稿
                </Link>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setBundleModalOpen(true)}
                >
                  导入 .tracenote.zip 课程包
                </button>
              </div>
            </div>
          ))}
      </section>

      {!readOnlyDemo && bundleModalOpen && (
        <BundleImportModal onClose={() => setBundleModalOpen(false)} />
      )}
    </div>
  );
}
