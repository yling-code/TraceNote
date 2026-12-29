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
  const mine = courses.filter((c) => !c.isDemo);
  const ordered = useMemo(() => [...mine, ...(demo ? [demo] : [])], [mine, demo]);

  const { totalDueCount, topDueCourseId } = useMemo(() => {
    let sum = 0;
    let bestId: string | null = null;
    let bestVal = 0;
    for (const c of ordered) {
      const n = dueCounts[c.id] ?? 0;
      sum += n;
      if (n > bestVal) {
        bestVal = n;
        bestId = c.id;
      }
    }
    return { totalDueCount: sum, topDueCourseId: bestId };
  }, [ordered, dueCounts]);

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

  const submitRename = async (course: Course) => {
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === course.title) {
      setRenamingId(null);
      return;
    }
    setRenamingBusy(true);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(course.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: trimmed, description: course.description }),
      });
      const data = (await res.json()) as { course?: Course };
      if (res.ok && data.course) {
        setCourses((list) => list.map((item) => (item.id === course.id ? data.course! : item)));
        setRenamingId(null);
      }
    } finally {
      setRenamingBusy(false);
    }
  };

  return (
    <div className="page-wrap stack" style={{ gap: 20 }}>
      <div className="page-head" style={{ marginBottom: 4 }}>
        <div>
          <h1 className="page-title">课程工作台</h1>
          <p className="page-sub">
            <span className="num">共 {ordered.length} 门课程</span>
            {' · '}本地讲义与课堂逐字稿精读溯源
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

      <section className="course-grid" aria-label="课程列表">
        {ordered.map((c) => {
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

          return (
            <article key={c.id} className="course-card">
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

                  {c.isDemo ? (
                    <span className="tag tag-brand">示例</span>
                  ) : st ? (
                    <span className={st.cls}>{st.label}</span>
                  ) : null}
                </div>

                <div className="course-metrics" data-testid="course-card-metrics">
                  {unit.pdfCount >= 2 && (
                    <>
                      <span className="course-metric-item num">
                        <strong>{unit.pdfCount}</strong> 份讲义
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
                <div className="row" style={{ gap: 6 }}>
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

                {!c.isDemo && !readOnlyDemo && (
                  <div className="row" style={{ gap: 4 }}>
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
                  上传 PDF 讲义、SRT/VTT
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
