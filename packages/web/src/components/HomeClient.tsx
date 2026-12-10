'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { Capabilities, Course } from '@course-notes/core/shared';

const MOD: Record<Course['modality'], string> = {
  mixed: 'PDF + 逐字稿',
  pdf_only: '仅 PDF',
  transcript_only: '仅逐字稿',
};
const ST: Record<Course['status'], { label: string; cls: string }> = {
  draft: { label: '草稿', cls: 'pill' },
  ingesting: { label: '预分析中', cls: 'pill pill-blue' },
  estimated: { label: '已预估待构建', cls: 'pill pill-amber' },
  building: { label: '构建中', cls: 'pill pill-blue' },
  partial: { label: '试跑部分完成', cls: 'pill pill-amber' },
  ready: { label: '可阅读', cls: 'pill pill-green' },
  failed: { label: '构建失败', cls: 'pill pill-danger' },
};

export function HomeClient({
  initialCourses,
  capabilities,
}: {
  initialCourses: Course[];
  capabilities: Capabilities;
}) {
  const [courses, setCourses] = useState(initialCourses);
  const [deleting, setDeleting] = useState<string | null>(null);
  const demo = courses.find((c) => c.isDemo),
    mine = courses.filter((c) => !c.isDemo);

  const remove = async (id: string, title: string) => {
    if (!confirm(`确定删除课程「${title}」及其全部本地产物吗？`)) return;
    setDeleting(id);
    try {
      if ((await fetch(`/api/courses/${encodeURIComponent(id)}`, { method: 'DELETE' })).ok)
        setCourses((l) => l.filter((c) => c.id !== id));
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="shell-narrow stack" style={{ gap: 22 }}>
      <section className="hero-band">
        <div style={{ maxWidth: 660 }}>
          <h1 className="hero-title">把讲义 PDF 与网课逐字稿，炼成可溯源的三层笔记与 Anki 题库</h1>
          <p className="muted" style={{ margin: 0 }}>
            纯本地文件系统存储、零音视频依赖。每条公式与要点附原文引用徽章，点击直达 PDF
            物理页或逐字稿时间戳。
          </p>
        </div>
        <div className="row">
          <Link href="/import" className="btn btn-primary">
            + 导入新课程
          </Link>
          <Link href="/settings" className="btn">
            配置模型 Key
          </Link>
        </div>
      </section>

      {capabilities.mode === 'unconfigured' && (
        <div className="banner banner-blue row-between">
          <span>
            当前未配置 API Key，已自动载入下方「免 Key
            内置示例课」供完整体验；导入新课也可先免费预估或使用离线 Mock 演示构建。
          </span>
          <Link href="/settings" className="btn btn-sm">
            去配置 DeepSeek / 多模态
          </Link>
        </div>
      )}

      {demo && (
        <section
          className="panel stack"
          style={{ gap: 14, borderColor: 'color-mix(in srgb, var(--accent) 40%, var(--border))' }}
        >
          <div className="row-between">
            <div className="row">
              <span className="pill pill-blue">内置免 Key 示例课 · 只读体验</span>
              <span className="pill pill-teal">{MOD[demo.modality]}</span>
              {demo.scanWarnings.length > 0 && (
                <span className="pill pill-amber">
                  含 {demo.scanWarnings.length} 条扫描/公式页提示
                </span>
              )}
            </div>
            <span className="mono muted" style={{ fontSize: 12 }}>
              {demo.id}
            </span>
          </div>
          <div>
            <h2 style={{ fontSize: 22, marginBottom: 6 }}>{demo.title}</h2>
            <p className="muted" style={{ margin: 0 }}>
              {demo.description}
            </p>
          </div>
          <div className="grid-4">
            <div className="panel-alt">
              <div className="muted" style={{ fontSize: 12 }}>
                章节数
              </div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>
                {demo.stats.completedChapterCount} / {demo.stats.chapterCount}
              </div>
            </div>
            <div className="panel-alt">
              <div className="muted" style={{ fontSize: 12 }}>
                配套习题
              </div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>
                {demo.stats.questionCount}
              </div>
            </div>
            <div className="panel-alt">
              <div className="muted" style={{ fontSize: 12 }}>
                Anki 卡片
              </div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>
                {demo.stats.ankiCardCount}
              </div>
            </div>
            <div className="panel-alt">
              <div className="muted" style={{ fontSize: 12 }}>
                原文资料
              </div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>
                {demo.sources.length} 份
              </div>
            </div>
          </div>
          <div className="row">
            <Link
              href={`/courses/${demo.id}`}
              className="btn btn-primary"
              data-testid="open-demo-reader"
            >
              打开三层笔记与 PDF 跳转
            </Link>
            <Link
              href={`/courses/${demo.id}?tab=quiz`}
              className="btn"
              data-testid="open-demo-quiz"
            >
              按章刷题 ({demo.stats.questionCount} 题)
            </Link>
            <Link
              href={`/courses/${demo.id}?tab=anki`}
              className="btn"
              data-testid="open-demo-anki"
            >
              Anki CSV 预览与导出 ({demo.stats.ankiCardCount} 卡)
            </Link>
          </div>
        </section>
      )}

      <section className="stack" style={{ gap: 12 }}>
        <div className="row-between">
          <h2 style={{ fontSize: 19 }}>我的课程 ({mine.length})</h2>
          <Link href="/import" className="btn btn-sm">
            上传 PDF / 粘贴逐字稿
          </Link>
        </div>
        {!mine.length ? (
          <div className="panel row-between">
            <div className="muted">
              还没有导入自己的课程。上传 PDF 讲义或粘贴飞书妙记 /
              通义听悟逐字稿，即可先免费切章并预估费用。
            </div>
            <Link href="/import" className="btn btn-sm btn-primary">
              立即导入
            </Link>
          </div>
        ) : (
          <div className="grid-2">
            {mine.map((c) => (
              <article key={c.id} className="panel stack" style={{ gap: 9 }}>
                <div className="row-between">
                  <div className="row">
                    <span className={ST[c.status].cls}>{ST[c.status].label}</span>
                    <span className="pill">{MOD[c.modality]}</span>
                  </div>
                  <span className="mono muted" style={{ fontSize: 11.5 }}>
                    {c.updatedAt.slice(0, 10)}
                  </span>
                </div>
                <h3 style={{ fontSize: 18 }}>{c.title}</h3>
                <div className="muted mono" style={{ fontSize: 12.5 }}>
                  {c.stats.completedChapterCount}/{c.stats.chapterCount} 章 ·{' '}
                  {c.stats.questionCount} 题 · {c.stats.ankiCardCount} 卡
                  {c.estimate
                    ? ` · 预估 ${c.estimate.currency} ${c.estimate.estimatedCost.toFixed(4)}`
                    : ''}
                </div>
                {c.scanWarnings.length > 0 && (
                  <div className="muted" style={{ fontSize: 12.5, color: 'var(--amber)' }}>
                    ⚠ 含 {c.scanWarnings.length} 条扫描页/公式密集页提示
                  </div>
                )}
                <div className="row">
                  <Link href={`/courses/${c.id}`} className="btn btn-sm btn-primary">
                    进入课程
                  </Link>
                  <Link href={`/courses/${c.id}?tab=build`} className="btn btn-sm">
                    预估 / 构建
                  </Link>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={deleting === c.id}
                    onClick={() => remove(c.id, c.title)}
                  >
                    删除
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
