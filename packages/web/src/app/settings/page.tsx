'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  PROVIDER_PRESETS,
  type AppConfig,
  type Capabilities,
  type ProviderConfig,
  type ProviderPreset,
} from '@course-notes/core/shared';

type VlmMode = 'none' | 'same' | 'separate';
const presetToCfg = (p: keyof typeof PROVIDER_PRESETS, apiKey = ''): ProviderConfig => ({
  ...PROVIDER_PRESETS[p],
  apiKey,
  timeoutMs: 90_000,
  concurrency: 2,
});

export default function SettingsPage() {
  const router = useRouter();
  const [llm, setLlm] = useState<ProviderConfig>(() => presetToCfg('deepseek'));
  const [vlmMode, setVlmMode] = useState<VlmMode>('none');
  const [vlm, setVlm] = useState<ProviderConfig>(() => presetToCfg('qwen'));
  const [pdftoppmPath, setPdftoppmPath] = useState('');
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/config')
      .then((r) => r.json())
      .then((d: { config?: AppConfig; capabilities?: Capabilities }) => {
        if (d.capabilities) setCaps(d.capabilities);
        if (d.config?.llm) setLlm(d.config.llm);
        setVlmMode(d.config?.vlm === 'same' ? 'same' : d.config?.vlm ? 'separate' : 'none');
        if (d.config?.vlm && d.config.vlm !== 'same') setVlm(d.config.vlm);
        setPdftoppmPath(d.config?.pdftoppmPath ?? '');
      })
      .catch(() => undefined);
  }, []);

  const applyPreset = (p: ProviderPreset) => {
    if (p in PROVIDER_PRESETS) {
      const next = presetToCfg(p as keyof typeof PROVIDER_PRESETS, llm.apiKey);
      setLlm(next);
      if (next.supportsVision && vlmMode === 'none') setVlmMode('same');
    } else {
      setLlm((c) => ({ ...c, preset: 'custom' }));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llm: llm.apiKey.trim() ? llm : null,
          vlm: vlmMode === 'none' ? null : vlmMode === 'same' ? 'same' : vlm,
          pdftoppmPath: pdftoppmPath.trim(),
        } satisfies Partial<AppConfig>),
      });
      const d = (await res.json()) as {
        config?: AppConfig;
        capabilities?: Capabilities;
        error?: string;
      };
      if (!res.ok) throw new Error(d.error || '保存失败');
      if (d.config?.llm) setLlm(d.config.llm);
      setPdftoppmPath(d.config?.pdftoppmPath ?? '');
      if (d.capabilities) setCaps(d.capabilities);
      router.refresh();
      setNotice('配置已保存到本地 data/config.json（API Key 已脱敏保护）。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="shell-narrow stack" style={{ gap: 18 }}>
      <div className="row-between">
        <div>
          <h1 style={{ fontSize: 25 }}>模型与运行环境设置</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            只需配置 1 个文本 LLM（如
            DeepSeek）即可跑通完整流程；如需解析扫描页与密集公式，可启用单多模态模型或拆分 VLM。
          </p>
        </div>
        <Link href="/" className="btn btn-sm">
          返回课程库
        </Link>
      </div>
      {caps && (
        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <strong>当前运行能力探测</strong>
            <span
              className={
                caps.mode === 'multimodal'
                  ? 'pill pill-green'
                  : caps.mode === 'text_only'
                    ? 'pill pill-blue'
                    : 'pill pill-amber'
              }
            >
              {caps.mode === 'multimodal'
                ? '多模态模式（LLM + VLM）'
                : caps.mode === 'text_only'
                  ? '纯文本模式'
                  : '未配置 Key（仅免 Key 示例 / Mock）'}
            </span>
          </div>
          <div className="row muted mono" style={{ fontSize: 12.5 }}>
            <span>文本 LLM：{caps.llmModel || '未配置'}</span>
            <span>· 视觉 VLM：{caps.vlmModel || '关闭'}</span>
            <span>· pdftoppm：{caps.hasPdftoppm ? '可用 ✓' : '未检测到'}</span>
          </div>
          {caps.pdftoppmHint && <div className="banner banner-amber">{caps.pdftoppmHint}</div>}
        </div>
      )}
      {notice && <div className="banner banner-blue">{notice}</div>}
      {error && <div className="banner banner-danger">{error}</div>}
      <form onSubmit={handleSave} className="panel stack" style={{ gap: 15 }}>
        <div className="row">
          <span className="muted">快速预设：</span>
          {(['deepseek', 'qwen', 'gemini', 'openai', 'custom'] as ProviderPreset[]).map((p) => (
            <button
              key={p}
              type="button"
              className={`btn btn-sm${llm.preset === p ? ' btn-primary' : ''}`}
              onClick={() => applyPreset(p)}
            >
              {p === 'deepseek'
                ? 'DeepSeek（低成本纯文本）'
                : p === 'qwen'
                  ? '通义千问 Qwen-VL'
                  : p === 'gemini'
                    ? 'Gemini (OpenAI 兼容)'
                    : p === 'openai'
                      ? 'OpenAI'
                      : '自定义 OpenAI 兼容'}
            </button>
          ))}
        </div>
        <div className="grid-2">
          <div className="field">
            <label>文本 LLM Base URL</label>
            <input
              className="input mono"
              value={llm.baseUrl}
              onChange={(e) => setLlm({ ...llm, baseUrl: e.target.value })}
            />
          </div>
          <div className="field">
            <label>文本 LLM Model</label>
            <input
              className="input mono"
              value={llm.model}
              onChange={(e) => setLlm({ ...llm, model: e.target.value })}
            />
          </div>
          <div className="field">
            <label>文本 LLM API Key（含 **** 保留原 Key，留空清除）</label>
            <input
              className="input mono"
              type="password"
              value={llm.apiKey}
              placeholder="sk-..."
              onChange={(e) => setLlm({ ...llm, apiKey: e.target.value })}
            />
          </div>
          <div className="field">
            <label>计价币种</label>
            <select
              className="select"
              value={llm.pricing.currency}
              onChange={(e) =>
                setLlm({
                  ...llm,
                  pricing: { ...llm.pricing, currency: e.target.value as 'CNY' | 'USD' },
                })
              }
            >
              <option value="CNY">CNY (人民币)</option>
              <option value="USD">USD (美元)</option>
            </select>
          </div>
        </div>
        <div className="grid-4 panel-alt">
          <div className="field">
            <label>JSON 输出模式</label>
            <select
              className="select"
              value={llm.jsonMode}
              onChange={(e) =>
                setLlm({ ...llm, jsonMode: e.target.value as ProviderConfig['jsonMode'] })
              }
            >
              <option value="json_object">json_object（推荐）</option>
              <option value="prompt_only">prompt_only（兼容降级）</option>
            </select>
          </div>
          <div className="field">
            <label>并发数 (1-6)</label>
            <input
              className="input mono"
              type="number"
              min={1}
              max={6}
              value={llm.concurrency}
              onChange={(e) =>
                setLlm({
                  ...llm,
                  concurrency: Math.min(6, Math.max(1, Number(e.target.value) || 1)),
                })
              }
            />
          </div>
          <div className="field">
            <label>最大输出 Token</label>
            <input
              className="input mono"
              type="number"
              min={1024}
              max={16384}
              step={256}
              value={llm.maxOutputTokens}
              onChange={(e) =>
                setLlm({
                  ...llm,
                  maxOutputTokens: Math.min(16384, Math.max(1024, Number(e.target.value) || 6144)),
                })
              }
            />
          </div>
          <div className="field">
            <label>单次超时 (ms)</label>
            <input
              className="input mono"
              type="number"
              min={5000}
              max={300000}
              step={5000}
              value={llm.timeoutMs}
              onChange={(e) =>
                setLlm({
                  ...llm,
                  timeoutMs: Math.min(300000, Math.max(5000, Number(e.target.value) || 90000)),
                })
              }
            />
          </div>
        </div>
        <div className="field">
          <label>扫描页 / 公式密集页视觉解析（VLM）模式</label>
          <div className="tabs">
            <button
              type="button"
              className={`tab${vlmMode === 'none' ? ' active' : ''}`}
              onClick={() => setVlmMode('none')}
            >
              关闭（纯文本模式）
            </button>
            <button
              type="button"
              className={`tab${vlmMode === 'same' ? ' active' : ''}`}
              onClick={() => setVlmMode('same')}
            >
              复用上方多模态模型
            </button>
            <button
              type="button"
              className={`tab${vlmMode === 'separate' ? ' active' : ''}`}
              onClick={() => setVlmMode('separate')}
            >
              独立视觉模型（LLM + VLM 拆分）
            </button>
          </div>
        </div>
        {vlmMode === 'separate' && (
          <div className="grid-3 panel-alt">
            <div className="field">
              <label>VLM Base URL</label>
              <input
                className="input mono"
                value={vlm.baseUrl}
                onChange={(e) => setVlm({ ...vlm, baseUrl: e.target.value })}
              />
            </div>
            <div className="field">
              <label>VLM Model</label>
              <input
                className="input mono"
                value={vlm.model}
                onChange={(e) => setVlm({ ...vlm, model: e.target.value })}
              />
            </div>
            <div className="field">
              <label>VLM API Key</label>
              <input
                className="input mono"
                type="password"
                value={vlm.apiKey}
                placeholder="sk-..."
                onChange={(e) => setVlm({ ...vlm, apiKey: e.target.value })}
              />
            </div>
          </div>
        )}
        <div className="field">
          <label>pdftoppm 可执行路径（留空则恢复默认从系统 PATH 探测）</label>
          <input
            className="input mono"
            value={pdftoppmPath}
            placeholder="pdftoppm"
            onChange={(e) => setPdftoppmPath(e.target.value)}
          />
        </div>
        <div>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? '保存中…' : '保存模型配置'}
          </button>
        </div>
      </form>
    </div>
  );
}
