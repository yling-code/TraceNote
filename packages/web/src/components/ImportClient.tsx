'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  formatCourseUnitSummary,
  parsePageRanges,
  type Capabilities,
  type Course,
  type Job,
  type PageRange,
  type SourceContentMode,
} from '@course-notes/core/shared';
import type { WebAppendSourcesResponse, WebIngestResponse } from '@/lib/view-types';
import { EstimateCard } from '@/components/EstimateCard';
import { JobMonitor } from '@/components/JobMonitor';

type ImportMode = 'create' | 'append';

export function ImportClient({
  initialCapabilities,
  existingCourses = [],
  initialMode = 'create',
  initialCourseId,
}: {
  initialCapabilities: Capabilities;
  existingCourses?: Course[];
  initialMode?: ImportMode;
  initialCourseId?: string;
}) {
  const defaultTargetId = useMemo(() => {
    if (initialCourseId && existingCourses.some((c) => c.id === initialCourseId)) {
      return initialCourseId;
    }
    return existingCourses[0]?.id ?? '';
  }, [existingCourses, initialCourseId]);

  const [importMode, setImportMode] = useState<ImportMode>(() =>
    initialMode === 'append' && existingCourses.length > 0 ? 'append' : initialMode,
  );
  const [targetCourseId, setTargetCourseId] = useState<string>(defaultTargetId);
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
  const [addedChapterIds, setAddedChapterIds] = useState<string[]>([]);
  const [appendNotice, setAppendNotice] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedCourse = useMemo(
    () => existingCourses.find((c) => c.id === targetCourseId) ?? null,
    [existingCourses, targetCourseId],
  );

  const rangeValidationError = useMemo(() => {
    if (contentMode === 'lecture' || !exerciseRangeText.trim()) return null;
    try {
      parsePageRanges(exerciseRangeText);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, [contentMode, exerciseRangeText]);

  const switchMode = (next: ImportMode) => {
    setImportMode(next);
    setError(null);
    setAppendNotice(null);
    if (next === 'append' && !targetCourseId && existingCourses[0]) {
      setTargetCourseId(existingCourses[0].id);
    }
  };

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rangeValidationError) return;
    if (importMode === 'append' && !targetCourseId) {
      setError('请先选择要追加资料的已有课程。');
      return;
    }
    setError(null);
    setAppendNotice(null);
    setIngesting(true);
    try {
      const form = new FormData();
      if (importMode === 'create') {
        form.append('title', title.trim());
        if (description.trim()) form.append('description', description.trim());
      }
      if (pastedText.trim()) {
        form.append('pastedText', pastedText);
        form.append('pastedTextName', pastedTextName.trim() || '粘贴逐字稿.txt');
      }
      form.append('contentMode', contentMode);
      if (contentMode !== 'lecture' && exerciseRangeText.trim()) {
        form.append('exercisePageRanges', exerciseRangeText.trim());
      }
      for (const f of files) form.append('files', f);

      const endpoint =
        importMode === 'append'
          ? `/api/courses/${encodeURIComponent(targetCourseId)}/sources`
          : '/api/courses';
      const res = await fetch(endpoint, { method: 'POST', body: form });
      const data = (await res.json()) as Partial<WebAppendSourcesResponse> &
        WebIngestResponse & { error?: string };
      if (!res.ok) throw new Error(data.error || '导入与预分析失败');

      setIngested({
        course: data.course,
        chapters: data.chapters,
        estimate: data.estimate,
      });
      setJob(null);

      if (importMode === 'append') {
        const addedChs = data.addedChapters ?? [];
        const addedSrcs = data.addedSources ?? [];
        setAddedChapterIds(addedChs.map((c) => c.id));
        setAppendNotice(
          `已向「${data.course.title}」追加 ${addedSrcs.length} 份资料、新增 ${addedChs.length} 节；已有已完成章节已按缓存哈希锁定，后续构建零重跑、零重复计费。`,
        );
      } else {
        setAddedChapterIds([]);
      }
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

  const startBuild = async (mode: 'trial' | 'full', explicitChapterIds?: string[]) => {
    if (!ingested) return;
    setError(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(ingested.course.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'build',
          mode,
          maxChapters: 1,
          chapterIds: explicitChapterIds?.length ? explicitChapterIds : undefined,
          useMock,
        }),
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
            支持新建课程，或直接往已有课程续接新讲义 / 习题册与逐字稿；已完成旧节零重跑。
          </p>
        </div>
        <Link href="/" className="btn btn-sm">
          返回工作台
        </Link>
      </div>

      <div className="row-between" style={{ gap: 12 }}>
        <div
          className="segmented"
          role="tablist"
          aria-label="导入模式切换"
          data-testid="import-mode-switcher"
        >
          <button
            type="button"
            role="tab"
            aria-selected={importMode === 'create'}
            className={`seg-btn${importMode === 'create' ? ' active' : ''}`}
            onClick={() => switchMode('create')}
            data-testid="import-mode-create"
          >
            新建课程
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={importMode === 'append'}
            className={`seg-btn${importMode === 'append' ? ' active' : ''}`}
            onClick={() => switchMode('append')}
            data-testid="import-mode-append"
          >
            <span>追加到已有课程</span>
            {existingCourses.length > 0 && (
              <span className="seg-count">{existingCourses.length}</span>
            )}
          </button>
        </div>

        {importMode === 'append' && selectedCourse && (
          <Link href={`/courses/${selectedCourse.id}`} className="btn btn-sm btn-ghost">
            查看「{selectedCourse.title}」
          </Link>
        )}
      </div>

      {error && <div className="notice-strip notice-danger">{error}</div>}
      {appendNotice && (
        <div className="notice-strip notice-brand" data-testid="append-success-notice">
          <span>{appendNotice}</span>
        </div>
      )}

      <div className="grid-2" style={{ alignItems: 'start' }}>
        <form onSubmit={handleIngest} className="surface-sheet stack" style={{ gap: 15 }}>
          {importMode === 'create' ? (
            <>
              <div className="field">
                <label htmlFor="course-title">课程名称 *</label>
                <input
                  id="course-title"
                  className="input"
                  required
                  placeholder="如：自动控制原理"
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
            </>
          ) : (
            <div className="field">
              <label htmlFor="append-target-course">选择已有课程 *</label>
              {existingCourses.length > 0 ? (
                <>
                  <select
                    id="append-target-course"
                    className="select"
                    value={targetCourseId}
                    onChange={(e) => setTargetCourseId(e.target.value)}
                    data-testid="append-target-course-select"
                  >
                    {existingCourses.map((c) => {
                      const unit = formatCourseUnitSummary(c);
                      return (
                        <option key={c.id} value={c.id}>
                          {c.title}
                          {c.description ? ` · ${c.description}` : ''}（{unit.cardSummary}）
                        </option>
                      );
                    })}
                  </select>
                  <span className="field-hint">
                    新上传的 PDF 将按文件名独立成组并续接在已有章节之后；原已完成章节、VLM
                    缓存与错题记录 100% 保留且零重复计费。
                  </span>
                </>
              ) : (
                <div className="notice-strip notice-amber">
                  <span>当前尚无本地自建课程可追加，请先切换到「新建课程」导入第一份资料。</span>
                </div>
              )}
            </div>
          )}

          <div className="field">
            <label htmlFor="course-files">
              {importMode === 'append'
                ? '新增讲义 / 习题与字幕文件（.pdf / .srt / .vtt / .md / .txt）'
                : '讲义与字幕文件（.pdf / .srt / .vtt / .md / .txt）'}
            </label>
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
              disabled={
                ingesting ||
                Boolean(rangeValidationError) ||
                (importMode === 'append' && existingCourses.length === 0)
              }
              data-testid="import-submit-btn"
            >
              {ingesting ? '解析中…' : importMode === 'append' ? '追加并解析预估' : '解析并预估'}
            </button>
          </div>
        </form>

        <div className="stack">
          {!ingested ? (
            <div className="surface-sheet stack" style={{ gap: 12 }}>
              <h3 style={{ fontSize: 15.5 }}>
                {importMode === 'append' ? '增量追加说明' : '构建流程说明'}
              </h3>
              <div className="stack" style={{ gap: 10, fontSize: 13.5, color: 'var(--ink-2)' }}>
                {importMode === 'append' ? (
                  <>
                    <div>
                      <strong style={{ color: 'var(--ink)' }}>1. 老章节严格跳过，零重复计费</strong>
                      <div className="muted" style={{ marginTop: 2 }}>
                        仅解析本次新增的 PDF 或逐字稿，原有 PDF、VLM 缓存、已生成笔记与
                        mastery.jsonl 错题进度完整保留。
                      </div>
                    </div>
                    <div>
                      <strong style={{ color: 'var(--ink)' }}>2. 多讲义按文件名自动归组折叠</strong>
                      <div className="muted" style={{ marginTop: 2 }}>
                        多份 PDF 自动以去除 .pdf 后缀的文件名折叠分组，不同讲义的「第 1
                        节」不会混淆。
                      </div>
                    </div>
                    <div>
                      <strong style={{ color: 'var(--ink)' }}>
                        3. 新追加 PDF 即享 v0.2 习题模式
                      </strong>
                      <div className="muted" style={{ marginTop: 2 }}>
                        即使是早期创建的课程，新追加的习题 PDF 也能直接开启每 2 页全量拆题。
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <strong style={{ color: 'var(--ink)' }}>1. 本地解析与习题页识别</strong>
                      <div className="muted" style={{ marginTop: 2 }}>
                        提取 PDF
                        目录/书签、自动检测扫描页、公式页与习题/答案页，并与逐字稿做单调对齐。
                      </div>
                    </div>
                    <div>
                      <strong style={{ color: 'var(--ink)' }}>2. 首节试跑，无缝升级全课</strong>
                      <div className="muted" style={{ marginTop: 2 }}>
                        先试跑首节检验公式与拆题质量，随后全课构建会自动跳过已落盘章节与习题批次。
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
                  </>
                )}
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
              addedChapterCount={addedChapterIds.length}
              onToggleMock={setUseMock}
              onStartBuild={(mode) => startBuild(mode)}
              onBuildAddedChapters={
                addedChapterIds.length > 0 ? () => startBuild('full', addedChapterIds) : undefined
              }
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
