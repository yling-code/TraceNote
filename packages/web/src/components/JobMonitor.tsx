'use client';

import { useEffect, useRef, useState } from 'react';
import type { Job, JobLogEntry } from '@course-notes/core/shared';

function formatLocalLogTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const STAGE_NAME: Record<string, string> = {
  parse: '资料解析',
  chapterize: '章节切分',
  align: '音文对齐',
  estimate: '费用预估',
  vlm_ocr: '视觉识图',
  generate_chapters: '章节精炼',
  backfill_answers: '答案回填',
  build_anki: '题库闪卡',
};

const STAGE_STATUS_TEXT: Record<string, string> = {
  pending: '待执行',
  running: '进行中',
  completed: '已完成',
  skipped: '已跳过',
  failed: '失败',
};

const STATUS_META: Record<Job['status'], { label: string; cls: string }> = {
  queued: { label: '排队中', cls: 'tag tag-brand' },
  running: { label: '运行中', cls: 'tag tag-brand' },
  interrupted: { label: '已中断', cls: 'tag tag-amber' },
  cancelled: { label: '已取消', cls: 'tag tag-amber' },
  failed: { label: '部分失败', cls: 'tag tag-danger' },
  completed: { label: '已完成', cls: 'tag tag-green' },
};

export function JobMonitor({
  jobId,
  onJobDone,
}: {
  jobId: string;
  onJobDone?: (job: Job) => void;
}) {
  const [job, setJob] = useState<Job | null>(null);
  const [logs, setLogs] = useState<JobLogEntry[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pollKey, setPollKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const logBoxRef = useRef<HTMLPreElement | null>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (!showLogs || !logBoxRef.current || !stickToBottomRef.current) return;
    logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [logs, showLogs]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
        const d = (await res.json()) as { job?: Job; logs?: JobLogEntry[]; error?: string };
        if (!active) return;
        if (!res.ok || !d.job) {
          setErr(d.error || '任务查询失败');
          return;
        }
        setJob(d.job);
        setLogs(d.logs ?? []);
        if (d.job.status === 'failed') setShowLogs(true);
        if (d.job.status === 'queued' || d.job.status === 'running') {
          timer = setTimeout(poll, 1000);
        } else {
          onJobDone?.(d.job);
        }
      } catch (e) {
        if (active) setErr(String(e));
      }
    };

    poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, pollKey, onJobDone]);

  const send = async (action: 'cancel' | 'resume' | 'retry') => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const d = (await res.json()) as { job?: Job; error?: string };
      if (!res.ok || !d.job) throw new Error(d.error || '操作失败');
      setJob(d.job);
      setPollKey((k) => k + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (err) return <div className="notice-strip notice-danger">{err}</div>;
  if (!job) return <div className="surface-sheet muted">正在同步构建状态…</div>;

  const sm = STATUS_META[job.status];
  const running = job.status === 'queued' || job.status === 'running';
  const resumable =
    job.status === 'cancelled' || job.status === 'interrupted' || job.status === 'failed';
  const isBackfill = job.type === 'backfill_answers';

  const modeBadgeText = isBackfill
    ? `配套答案册回填${job.useMock ? ' · 演练' : ''}`
    : `${
        job.mode === 'trial'
          ? '首章试跑'
          : job.targetChapterIds.length > 0
            ? `选章构建 (${job.targetChapterIds.length})`
            : '全课构建'
      }${job.exerciseSolveMode === 'extract_only' ? ' · 仅拆原题' : ''}${job.useMock ? ' · 演练' : ''}`;

  return (
    <div className="surface-sheet stack" style={{ gap: 13 }} data-testid="job-monitor">
      <div className="row-between">
        <div className="row" style={{ gap: 8 }}>
          <strong style={{ fontSize: 15 }}>{isBackfill ? '答案回填进度' : '构建进度'}</strong>
          <span className={sm.cls}>{sm.label}</span>
          <span className="tag num">{modeBadgeText}</span>
        </div>

        <div className="row" style={{ gap: 8 }}>
          {logs.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() =>
                setShowLogs((v) => {
                  if (!v) stickToBottomRef.current = true;
                  return !v;
                })
              }
            >
              {showLogs ? '收起日志' : `运行日志 (${logs.length})`}
            </button>
          )}
          {running && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={() => send('cancel')}
            >
              取消
            </button>
          )}
          {resumable && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => send(job.status === 'failed' ? 'retry' : 'resume')}
            >
              {job.status === 'failed' ? '重试失败项' : isBackfill ? '继续回填' : '继续构建'}
            </button>
          )}
        </div>
      </div>

      <div>
        <div className="row-between muted" style={{ fontSize: 12.5, marginBottom: 6 }}>
          <span>当前阶段：{STAGE_NAME[job.currentStage] ?? job.currentStage}</span>
          <span className="mono num">{job.progressPercent}%</span>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${job.progressPercent}%` }} />
        </div>
      </div>

      <div className="pipeline-steps">
        {job.stages.map((st) => (
          <div key={st.stage} className="pipeline-step">
            <span style={{ fontWeight: 550, whiteSpace: 'nowrap' }}>
              {STAGE_NAME[st.stage] ?? st.stage}
            </span>
            <span className="mono muted num" style={{ fontSize: 12 }}>
              {STAGE_STATUS_TEXT[st.status] ?? st.status} · {st.completedUnits}/{st.totalUnits}
            </span>
          </div>
        ))}
      </div>

      {showLogs && logs.length > 0 && (
        <div>
          <pre
            ref={logBoxRef}
            className="csv-preview mono"
            style={{ maxHeight: 220, marginTop: 0 }}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
            }}
          >
            {logs
              .slice(-80)
              .map((l) => `[${formatLocalLogTime(l.at)}] ${l.message}`)
              .join('\n')}
          </pre>
          <div className="muted mono" style={{ fontSize: 11, marginTop: 5 }}>
            任务标识：{job.id}
          </div>
        </div>
      )}
    </div>
  );
}
