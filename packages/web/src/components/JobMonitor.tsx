'use client';

import { useEffect, useState } from 'react';
import type { Job, JobLogEntry } from '@course-notes/core/shared';

const STAGE_NAME: Record<string, string> = {
  vlm_ocr: 'VLM 扫描/公式页识图',
  generate_chapters: '三层笔记与题库生成',
  build_anki: '题库去重与 Anki 派生',
};
const STATUS_META: Record<Job['status'], { label: string; cls: string }> = {
  queued: { label: '排队中', cls: 'pill pill-blue' },
  running: { label: '运行中', cls: 'pill pill-blue' },
  interrupted: { label: '已中断（可续跑）', cls: 'pill pill-amber' },
  cancelled: { label: '已取消（产物已保留）', cls: 'pill pill-amber' },
  failed: { label: '部分失败（可重试）', cls: 'pill pill-danger' },
  completed: { label: '已完成', cls: 'pill pill-green' },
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
  const [busy, setBusy] = useState(false);
  const [pollKey, setPollKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout> | undefined;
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
        if (d.job.status === 'queued' || d.job.status === 'running') timer = setTimeout(poll, 1000);
        else onJobDone?.(d.job);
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

  if (err) return <div className="banner banner-danger">{err}</div>;
  if (!job) return <div className="panel muted">正在加载任务状态…</div>;
  const sm = STATUS_META[job.status];
  const running = job.status === 'queued' || job.status === 'running';
  const resumable =
    job.status === 'cancelled' || job.status === 'interrupted' || job.status === 'failed';

  return (
    <div className="panel stack" style={{ gap: 11 }}>
      <div className="row-between">
        <div className="row">
          <strong className="mono">{job.id}</strong>
          <span className={sm.cls}>{sm.label}</span>
          <span className="pill">
            {job.mode === 'trial' ? '试跑模式' : '全课构建'}
            {job.useMock ? ' · Mock' : ''}
          </span>
        </div>
        <div className="row">
          {running && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={() => send('cancel')}
            >
              取消任务
            </button>
          )}
          {resumable && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => send(job.status === 'failed' ? 'retry' : 'resume')}
            >
              断点续跑（零重跑已完成章）
            </button>
          )}
        </div>
      </div>
      <div>
        <div className="row-between muted" style={{ fontSize: 12.5, marginBottom: 4 }}>
          <span>当前阶段：{STAGE_NAME[job.currentStage] ?? job.currentStage}</span>
          <span className="mono">{job.progressPercent}%</span>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${job.progressPercent}%` }} />
        </div>
      </div>
      <div className="grid-3">
        {job.stages.map((st) => (
          <div key={st.stage} className="panel-alt">
            <div style={{ fontSize: 13, fontWeight: 600 }}>{STAGE_NAME[st.stage] ?? st.stage}</div>
            <div className="muted mono" style={{ fontSize: 12, marginTop: 3 }}>
              状态：{st.status} · {st.completedUnits}/{st.totalUnits}
            </div>
          </div>
        ))}
      </div>
      {logs.length > 0 && (
        <div className="csv-preview mono" style={{ maxHeight: 140, fontSize: 12 }}>
          {logs
            .slice(-14)
            .map((l) => `[${l.at.slice(11, 19)}] [${l.level.toUpperCase()}] ${l.message}`)
            .join('\n')}
        </div>
      )}
    </div>
  );
}
