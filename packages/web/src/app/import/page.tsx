'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { Capabilities, Job } from '@course-notes/core/shared';
import type { WebIngestResponse } from '@/lib/view-types';
import { JobMonitor } from '@/components/JobMonitor';

export default function ImportPage() {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [pastedText, setPastedText] = useState('');
  const [pastedTextName, setPastedTextName] = useState('课堂逐字稿.txt');
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [useMock, setUseMock] = useState(false);
  const [ingesting, setIngesting] = useState(false);
  const [ingested, setIngested] = useState<WebIngestResponse | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/config').then((r) => r.json()).then((d: { capabilities?: Capabilities }) => {
      if (d.capabilities) { setCaps(d.capabilities); if (d.capabilities.mode === 'unconfigured') setUseMock(true); }
    }).catch(() => undefined);
  }, []);

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setIngesting(true);
    try {
      const form = new FormData();
      form.append('title', title.trim());
      if (description.trim()) form.append('description', description.trim());
      if (pastedText.trim()) { form.append('pastedText', pastedText); form.append('pastedTextName', pastedTextName.trim() || '粘贴逐字稿.txt'); }
      for (const f of files) form.append('files', f);
      const res = await fetch('/api/courses', { method: 'POST', body: form });
      const data = (await res.json()) as WebIngestResponse & { error?: string };
      if (!res.ok) throw new Error(data.error || '导入与预分析失败');
      setIngested(data); setJob(null);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setIngesting(false); }
  };

  const startBuild = async (mode: 'trial' | 'full') => {
    if (!ingested) return;
    setError(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(ingested.course.id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode, maxChapters: 1, useMock }),
      });
      const d = (await res.json()) as { job?: Job; error?: string };
      if (!res.ok || !d.job) throw new Error(d.error || '启动构建任务失败');
      setJob(d.job);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  return (
    <div className="shell-narrow stack" style={{ gap: 18 }}>
      <div className="row-between">
        <div>
          <h1 style={{ fontSize: 25 }}>导入新课程（免费切章与费用预估）</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>支持上传多份 PDF 讲义 / SRT·VTT 字幕 / Markdown·TXT，或粘贴飞书妙记、通义听悟逐字稿。第一步完全免费。</p>
        </div>
        <Link href="/" className="btn btn-sm">返回课程库</Link>
      </div>
      {error && <div className="banner banner-danger">{error}</div>}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <form onSubmit={handleIngest} className="panel stack" style={{ gap: 13 }}>
          <div className="field"><label htmlFor="course-title">课程名称 *</label><input id="course-title" className="input" required placeholder="例如：线性代数第 3 讲：特征值与对角化" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div className="field"><label htmlFor="course-desc">课程备注（可选）</label><input id="course-desc" className="input" placeholder="教材版本、考试范围或学期" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          <div className="field">
            <label htmlFor="course-files">上传讲义或字幕文件（.pdf / .srt / .vtt / .md / .txt）</label>
            <input id="course-files" type="file" multiple accept=".pdf,.srt,.vtt,.md,.markdown,.txt" className="input" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
            {files.length > 0 && <div className="row" style={{ gap: 6 }}>{files.map((f, i) => <span key={i} className="pill mono">{f.name} ({Math.max(1, Math.round(f.size / 1024))} KB)</span>)}</div>}
          </div>
          <div className="field">
            <label htmlFor="paste-name">或直接粘贴网课逐字稿 / 飞书妙记 / 通义听悟文本</label>
            <input id="paste-name" className="input" value={pastedTextName} onChange={(e) => setPastedTextName(e.target.value)} placeholder="逐字稿显示名" />
            <textarea className="textarea" placeholder={'支持时间戳（00:05:10 开头、SRT/VTT）或纯分段文本…'} value={pastedText} onChange={(e) => setPastedText(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-primary" disabled={ingesting}>{ingesting ? '正在本地解析与免费预估…' : '第一步：免费解析、切章与费用预估'}</button>
        </form>

        <div className="stack">
          {!ingested ? (
            <div className="panel stack" style={{ gap: 10 }}>
              <h3 style={{ fontSize: 17 }}>费用透明与低门槛机制</h3>
              <p className="muted" style={{ margin: 0 }}>1. <strong>免费预分析</strong>：纯本地解析 PDF 文本/目录/扫描页与逐字稿，零 Token 消耗。</p>
              <p className="muted" style={{ margin: 0 }}>2. <strong>先试跑再全课</strong>：试跑第 1 章后升级全课，已完成章节按 <code className="mono">inputHash</code> 自动跳过、零重复计费。</p>
              <p className="muted" style={{ margin: 0 }}>3. <strong>运行模式</strong>：{caps?.mode === 'multimodal' ? '已配置多模态 VLM。' : caps?.mode === 'text_only' ? '纯文本模式（扫描页自动降级提示）。' : '未配置 API Key 时可勾选离线 Mock 演练完整任务流。'}</p>
            </div>
          ) : (
            <div className="panel stack" style={{ gap: 11 }}>
              <div className="row-between"><h3 style={{ fontSize: 18 }}>免费预估结果</h3><span className="pill pill-green">{ingested.chapters.length} 个稳定章节</span></div>
              <div className="grid-2">
                <div className="panel-alt"><div className="muted" style={{ fontSize: 12 }}>PDF 总页 / 扫描 / 公式</div><div className="mono" style={{ fontSize: 17, fontWeight: 700 }}>{ingested.estimate.totalPdfPages} / {ingested.estimate.detectedScanPages} / {ingested.estimate.detectedFormulaPages}</div></div>
                <div className="panel-alt"><div className="muted" style={{ fontSize: 12 }}>总字符 / 预估输入 Token</div><div className="mono" style={{ fontSize: 17, fontWeight: 700 }}>{ingested.estimate.totalChars} · ~{ingested.estimate.estimatedInputTokens}</div></div>
                <div className="panel-alt"><div className="muted" style={{ fontSize: 12 }}>试跑费用（前 {ingested.estimate.trialScope.chapters} 章）</div><div className="mono" style={{ fontSize: 17, fontWeight: 700, color: 'var(--teal)' }}>{ingested.estimate.currency} {ingested.estimate.trialScope.estimatedCost.toFixed(4)}</div></div>
                <div className="panel-alt"><div className="muted" style={{ fontSize: 12 }}>全课预估费用</div><div className="mono" style={{ fontSize: 17, fontWeight: 700, color: 'var(--accent-ink)' }}>{ingested.estimate.currency} {ingested.estimate.estimatedCost.toFixed(4)}</div></div>
              </div>
              <div className="muted" style={{ fontSize: 12.5 }}>定价假设：{ingested.estimate.pricingAssumption}</div>
              {ingested.estimate.warnings.map((w, i) => <div key={i} className="banner banner-amber">⚠ {w}</div>)}
              <label className="row" style={{ fontSize: 13.5 }}><input type="checkbox" checked={useMock} onChange={(e) => setUseMock(e.target.checked)} />使用离线 Mock 演练构建（不消耗 API 费用）</label>
              <div className="row">
                <button type="button" className="btn" onClick={() => startBuild('trial')}>试跑第 1 章</button>
                <button type="button" className="btn btn-primary" onClick={() => startBuild('full')}>立即全课构建</button>
                <Link href={`/courses/${ingested.course.id}`} className="btn">打开课程页 →</Link>
              </div>
            </div>
          )}
          {job && ingested && <div className="stack" style={{ gap: 10 }}><JobMonitor jobId={job.id} /><Link href={`/courses/${ingested.course.id}`} className="btn btn-primary">进入课程阅读三层笔记、刷题与导出 Anki →</Link></div>}
        </div>
      </div>
    </div>
  );
}
