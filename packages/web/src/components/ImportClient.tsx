'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  parsePageRanges,
  type Capabilities,
  type Job,
  type PageRange,
  type SourceContentMode,
} from '@course-notes/core/shared';
import type { WebIngestResponse } from '@/lib/view-types';
import { EstimateCard } from '@/components/EstimateCard';
import { JobMonitor } from '@/components/JobMonitor';

export function ImportClient({ initialCapabilities }: { initialCapabilities: Capabilities }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [contentMode, setContentMode] = useState<SourceContentMode>('auto');
  const [exerciseRangeText, setExerciseRangeText] = useState('');
  const [pastedText, setPastedText] = useState('');
  const [pastedTextName, setPastedTextName] = useState('课堂逐字稿.txt');
  const [useMock, setUseMock] = useState(initialCapabilities.mode === 'unconfigured');
  const [ingesting, setIngesting] = useState(false);
  const [ingested, setIngested] = useState<WebIngestResponse | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rangeValidationError = useMemo(() => {
    if (contentMode === 'lecture' || !exerciseRangeText.trim()) return null;
    try {
      parsePageRanges(exerciseRangeText);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, [contentMode, exerciseRangeText]);

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rangeValidationError) return;
    setError(null);
    setIngesting(true);
    try {
      const form = new FormData();
      form.append('title', title.trim());
      if (description.trim()) form.append('description', description.trim());
      if (pastedText.trim()) {
        form.append('pastedText', pastedText);
        form.append('pastedTextName', pastedTextName.trim() || '粘贴逐字稿.txt');
      }
      form.append('contentMode', contentMode);
      if (contentMode !== 'lecture' && exerciseRangeText.trim()) {
        form.append('exercisePageRanges', exerciseRangeText.trim());
      }
      for (const f of files) form.append('files', f);
      const res = await fetch('/api/courses', { method: 'POST', body: form });
      const data = (await res.json()) as WebIngestResponse & { error?: string };
      if (!res.ok) throw new Error(data.error || '导入与预分析失败');
      setIngested(data);
      setJob(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIngesting(false);
    }
  };

  const reconfigureIngestedSources = async (
    updates: Array<{
      sourceId: string;
      contentMode: SourceContentMode;
      exercisePageRanges: PageRange[];
    }>,
  ) => {
    if (!ingested) return;
    const res = await fetch(`/api/courses/${encodeURIComponent(ingested.course.id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'configure_sources',
        updates,
        allowRechapterize: true,
      }),
    });
    const data = (await res.json()) as WebIngestResponse & { error?: string };
    if (!res.ok) throw new Error(data.error || '更新习题模式失败');
    setIngested(data);
  };

  const startBuild = async (mode: 'trial' | 'full') => {
    if (!ingested) return;
    setError(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(ingested.course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode, maxChapters: 1, useMock }),
      });
      const d = (await res.json()) as { job?: Job; error?: string };
      if (!res.ok || !d.job) throw new Error(d.error || '启动构建任务失败');
      setJob(d.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="page-wrap stack" style={{ gap: 20 }}>
      <div className="page-head" style={{ marginBottom: 2 }}>
        <div>
          <h1 className="page-title">导入课程资料</h1>
          <p className="page-sub">
            上传 PDF 讲义/习题册、SRT/VTT 字幕或粘贴课堂逐字稿；第一步纯本地解析切章并预估费用。
          </p>
        </div>
        <Link href="/" className="btn btn-sm">
          返回工作台
        </Link>
      </div>

      {error && <div className="notice-strip notice-danger">{error}</div>}

      <div className="grid-2" style={{ alignItems: 'start' }}>
        <form onSubmit={handleIngest} className="surface-sheet stack" style={{ gap: 15 }}>
          <div className="field">
            <label htmlFor="course-title">课程名称 *</label>
            <input
              id="course-title"
              className="input"
              required
              placeholder="如：自动控制原理 · 第一章"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="course-desc">备注（可选）</label>
            <input
              id="course-desc"
              className="input"
              placeholder="教材版本、授课老师或考试范围"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="course-files">讲义与字幕文件（.pdf / .srt / .vtt / .md / .txt）</label>
            <input
              id="course-files"
              type="file"
              multiple
              accept=".pdf,.srt,.vtt,.md,.markdown,.txt"
              className="input"
              style={{ height: 'auto', padding: '7px 10px' }}
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            />
            {files.length > 0 && (
              <div className="row" style={{ gap: 6 }}>
                {files.map((f, i) => (
                  <span key={i} className="tag mono num">
                    {f.name} · {Math.max(1, Math.round(f.size / 1024))} KB
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="field" data-testid="import-exercise-mode-field">
            <div className="row-between">
              <label>PDF 习题模式</label>
              <div className="segmented" role="group" aria-label="PDF 习题模式选择">
                {(
                  [
                    ['auto', '自动识别'],
                    ['exercise', '习题模式'],
                    ['lecture', '纯讲义'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`seg-btn${contentMode === mode ? ' active' : ''}`}
                    style={{ height: 26, fontSize: 12.5, padding: '0 10px' }}
                    onClick={() => setContentMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {contentMode !== 'lecture' ? (
              <>
                <input
                  id="exercise-page-ranges"
                  className="input mono"
                  style={{ height: 33, fontSize: 13 }}
                  placeholder={
                    contentMode === 'exercise'
                      ? '页码区间：留空表示整份 PDF 为习题册；或填如 12-24, 35-42'
                      : '可选：补充指定习题页区间（如 12-24, 35-42），其余页自动检测'
                  }
                  value={exerciseRangeText}
                  onChange={(e) => setExerciseRangeText(e.target.value)}
                />
                {rangeValidationError ? (
                  <span className="field-hint" style={{ color: 'var(--danger)' }}>
                    {rangeValidationError}
                  </span>
                ) : (
                  <span className="field-hint">
                    {contentMode === 'exercise'
                      ? '习题章按每 2 页分批全量拆出原题并自动匹配书末答案页，突破每章 4–6 题上限。'
                      : '自动识别题号密集页与参考答案页，也可手工附加习题页区间。'}
                  </span>
                )}
              </>
            ) : (
              <span className="field-hint">
                整份 PDF 固定按常规讲义章节提炼三层笔记与配套练习题。
              </span>
            )}
          </div>

          <div className="field">
            <div className="row-between">
              <label htmlFor="paste-body">粘贴逐字稿（可选）</label>
              <input
                id="paste-name"
                aria-label="逐字稿文件名"
                className="input mono"
                style={{ width: 170, height: 26, fontSize: 12, padding: '2px 8px' }}
                value={pastedTextName}
                onChange={(e) => setPastedTextName(e.target.value)}
              />
            </div>
            <textarea
              id="paste-body"
              className="textarea"
              placeholder="粘贴飞书妙记、通义听悟导出的带时间戳文本或纯文本段落…"
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
            />
          </div>

          <div className="row-between" style={{ paddingTop: 4 }}>
            <span className="muted">本地解析不消耗 API 额度</span>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={ingesting || Boolean(rangeValidationError)}
            >
              {ingesting ? '解析中…' : '解析并预估'}
            </button>
          </div>
        </form>

        <div className="stack">
          {!ingested ? (
            <div className="surface-sheet stack" style={{ gap: 12 }}>
              <h3 style={{ fontSize: 15.5 }}>构建流程说明</h3>
              <div className="stack" style={{ gap: 10, fontSize: 13.5, color: 'var(--ink-2)' }}>
                <div>
                  <strong style={{ color: 'var(--ink)' }}>1. 本地解析与习题页识别</strong>
                  <div className="muted" style={{ marginTop: 2 }}>
                    提取 PDF 目录/书签、自动检测扫描页、公式页与习题/答案页，并与逐字稿做单调对齐。
                  </div>
                </div>
                <div>
                  <strong style={{ color: 'var(--ink)' }}>2. 首章试跑，无缝升级全课</strong>
                  <div className="muted" style={{ marginTop: 2 }}>
                    先试跑第 1 章检验公式与拆题质量，随后全课构建会自动跳过已落盘章节与习题批次。
                  </div>
                </div>
                <div>
                  <strong style={{ color: 'var(--ink)' }}>3. 当前环境状态</strong>
                  <div className="muted" style={{ marginTop: 2 }}>
                    {initialCapabilities.mode === 'multimodal'
                      ? `多模态已就绪（${initialCapabilities.vlmModel || initialCapabilities.llmModel}），支持扫描页识图。`
                      : initialCapabilities.mode === 'text_only'
                        ? `纯文本模型已就绪（${initialCapabilities.llmModel}），扫描页支持手动补录文字并单章重建。`
                        : '尚未配置 API Key，解析后可勾选「离线演练」体验完整任务流。'}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <EstimateCard
              estimate={ingested.estimate}
              chapterCount={ingested.chapters.length}
              courseId={ingested.course.id}
              course={ingested.course}
              chapters={ingested.chapters}
              useMock={useMock}
              onToggleMock={setUseMock}
              onStartBuild={startBuild}
              onReconfigureSources={reconfigureIngestedSources}
              showOpenLink
            />
          )}

          {job && ingested && (
            <div className="stack" style={{ gap: 12 }}>
              <JobMonitor jobId={job.id} />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <Link href={`/courses/${ingested.course.id}`} className="btn btn-primary">
                  进入课程
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
