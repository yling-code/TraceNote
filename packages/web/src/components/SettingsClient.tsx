'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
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

const PRESET_LABEL: Record<ProviderPreset, string> = {
  deepseek: 'DeepSeek',
  qwen: '通义千问 VL',
  gemini: 'Gemini',
  openai: 'OpenAI',
  custom: '自定义兼容',
};

export function SettingsClient({
  initialConfig,
  initialCapabilities,
  readOnlyDemo = false,
  canShutdown = false,
  shutdownToken,
}: {
  initialConfig: AppConfig;
  initialCapabilities: Capabilities;
  readOnlyDemo?: boolean;
  canShutdown?: boolean;
  shutdownToken?: string;
}) {
  const router = useRouter();
  const [llm, setLlm] = useState<ProviderConfig>(
    () => initialConfig.llm ?? presetToCfg('deepseek'),
  );
  const [vlmMode, setVlmMode] = useState<VlmMode>(() =>
    initialConfig.vlm === 'same' ? 'same' : initialConfig.vlm ? 'separate' : 'none',
  );
  const [vlm, setVlm] = useState<ProviderConfig>(() =>
    initialConfig.vlm && initialConfig.vlm !== 'same' ? initialConfig.vlm : presetToCfg('qwen'),
  );
  const [pdftoppmPath, setPdftoppmPath] = useState(initialConfig.pdftoppmPath ?? '');
  const [caps, setCaps] = useState<Capabilities>(initialCapabilities);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [serverStopped, setServerStopped] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
          vlm:
            vlmMode === 'none'
              ? null
              : vlmMode === 'same'
                ? 'same'
                : { ...vlm, concurrency: llm.concurrency },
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
      setNotice('配置已保存至本地 data/config.json（密钥已脱敏）。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleStopLocalServer = async () => {
    if (readOnlyDemo || !canShutdown || !shutdownToken || stopping || serverStopped) return;
    const confirmed = window.confirm(
      '确定要停止溯记本地服务吗？\n停止后当前页面将断开连接，下次双击桌面快捷方式或「启动溯记」即可重新打开。',
    );
    if (!confirmed) return;
    setStopping(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/server/shutdown', {
        method: 'POST',
        headers: {
          'X-TraceNote-Shutdown-Token': shutdownToken,
        },
      });
      const d = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) throw new Error(d.error || '停止本地服务失败');
      setServerStopped(true);
      setNotice(d.message || '溯记本地服务已安全停止，现在可以关闭当前窗口。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="page-wrap stack" style={{ maxWidth: 880, gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 2 }}>
        <div>
          <h1 className="page-title">模型与环境设置</h1>
          <p className="page-sub">
            配置一个 OpenAI 兼容文本模型即可运行；启用视觉模型可解析扫描讲义与复杂公式页。
          </p>
        </div>
        <Link href="/" className="btn btn-sm">
          返回工作台
        </Link>
      </div>

      <div className="stat-strip" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="stat-cell">
          <div className="stat-label">文本生成 (LLM)</div>
          <div className="stat-value" style={{ fontSize: 14 }}>
            {caps.llmModel || '未配置'}
          </div>
        </div>
        <div className="stat-cell">
          <div className="stat-label">视觉识图 (VLM)</div>
          <div className="stat-value" style={{ fontSize: 14 }}>
            {caps.vlmModel || '已关闭'}
          </div>
        </div>
        <div className="stat-cell">
          <div className="stat-label">PDF 渲染引擎 (pdftoppm)</div>
          <div
            className="stat-value"
            style={{ fontSize: 14, color: caps.hasPdftoppm ? 'var(--green)' : 'var(--amber)' }}
          >
            {caps.hasPdftoppm ? '已就绪' : '未检测到'}
          </div>
        </div>
      </div>

      {caps.pdftoppmHint && <div className="notice-strip notice-amber">{caps.pdftoppmHint}</div>}
      {notice && <div className="notice-strip notice-brand">{notice}</div>}
      {error && <div className="notice-strip notice-danger">{error}</div>}

      <form onSubmit={handleSave} className="surface-sheet stack" style={{ gap: 18 }}>
        <div className="row-between">
          <strong style={{ fontSize: 15 }}>文本生成模型</strong>
          <div className="segmented" role="group" aria-label="快速预设">
            {(['deepseek', 'qwen', 'gemini', 'openai', 'custom'] as ProviderPreset[]).map((p) => (
              <button
                key={p}
                type="button"
                className={`seg-btn${llm.preset === p ? ' active' : ''}`}
                onClick={() => applyPreset(p)}
              >
                {PRESET_LABEL[p]}
              </button>
            ))}
          </div>
        </div>

        <div className="grid-2">
          <div className="field">
            <label htmlFor="llm-base-url">接口地址 (Base URL)</label>
            <input
              id="llm-base-url"
              className="input mono"
              value={llm.baseUrl}
              onChange={(e) => setLlm({ ...llm, baseUrl: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="llm-model">模型标识 (Model)</label>
            <input
              id="llm-model"
              className="input mono"
              value={llm.model}
              onChange={(e) => setLlm({ ...llm, model: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="llm-key">API Key（保留 **** 不修改，留空则清除）</label>
            <input
              id="llm-key"
              className="input mono"
              type="password"
              value={llm.apiKey}
              placeholder="sk-..."
              onChange={(e) => setLlm({ ...llm, apiKey: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="llm-currency">费用估算币种</label>
            <select
              id="llm-currency"
              className="select"
              value={llm.pricing.currency}
              onChange={(e) =>
                setLlm({
                  ...llm,
                  pricing: { ...llm.pricing, currency: e.target.value as 'CNY' | 'USD' },
                })
              }
            >
              <option value="CNY">CNY（人民币）</option>
              <option value="USD">USD（美元）</option>
            </select>
          </div>
        </div>

        <hr className="section-rule" />

        <div className="stack" style={{ gap: 12 }}>
          <div className="row-between">
            <div>
              <strong style={{ fontSize: 15 }}>扫描页与公式视觉解析 (VLM)</strong>
              <div className="field-hint">针对无文本层的扫描讲义或复杂排版公式页按需出图解析</div>
            </div>
            <div className="segmented" role="group" aria-label="视觉解析模式">
              <button
                type="button"
                className={`seg-btn${vlmMode === 'none' ? ' active' : ''}`}
                onClick={() => setVlmMode('none')}
              >
                关闭
              </button>
              <button
                type="button"
                className={`seg-btn${vlmMode === 'same' ? ' active' : ''}`}
                onClick={() => setVlmMode('same')}
              >
                复用当前模型
              </button>
              <button
                type="button"
                className={`seg-btn${vlmMode === 'separate' ? ' active' : ''}`}
                onClick={() => setVlmMode('separate')}
              >
                独立视觉模型
              </button>
            </div>
          </div>

          {vlmMode === 'separate' && (
            <div className="grid-3">
              <div className="field">
                <label htmlFor="vlm-url">视觉接口地址</label>
                <input
                  id="vlm-url"
                  className="input mono"
                  value={vlm.baseUrl}
                  onChange={(e) => setVlm({ ...vlm, baseUrl: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="vlm-model">视觉模型标识</label>
                <input
                  id="vlm-model"
                  className="input mono"
                  value={vlm.model}
                  onChange={(e) => setVlm({ ...vlm, model: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="vlm-key">视觉 API Key</label>
                <input
                  id="vlm-key"
                  className="input mono"
                  type="password"
                  value={vlm.apiKey}
                  placeholder="sk-..."
                  onChange={(e) => setVlm({ ...vlm, apiKey: e.target.value })}
                />
              </div>
            </div>
          )}
        </div>

        <details className="details-clean">
          <summary>高级运行参数（JSON 模式 · 并发 · 输出上限 · 超时 · Poppler 路径）</summary>
          <div className="stack" style={{ gap: 14, marginTop: 14 }}>
            <div className="grid-4">
              <div className="field">
                <label htmlFor="adv-json">结构化输出模式</label>
                <select
                  id="adv-json"
                  className="select"
                  value={llm.jsonMode}
                  onChange={(e) =>
                    setLlm({ ...llm, jsonMode: e.target.value as ProviderConfig['jsonMode'] })
                  }
                >
                  <option value="json_object">json_object（推荐）</option>
                  <option value="prompt_only">prompt_only（兼容）</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="adv-conc">并发数（识图与生成，1–6）</label>
                <input
                  id="adv-conc"
                  className="input mono num"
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
                <label htmlFor="adv-maxtok">最大输出 Token</label>
                <input
                  id="adv-maxtok"
                  className="input mono num"
                  type="number"
                  min={1024}
                  max={16384}
                  step={256}
                  value={llm.maxOutputTokens}
                  onChange={(e) =>
                    setLlm({
                      ...llm,
                      maxOutputTokens: Math.min(
                        16384,
                        Math.max(1024, Number(e.target.value) || 6144),
                      ),
                    })
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="adv-timeout">请求超时 (ms)</label>
                <input
                  id="adv-timeout"
                  className="input mono num"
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
              <label htmlFor="adv-pdftoppm">
                pdftoppm 可执行路径（留空则自动从系统 PATH 探测）
              </label>
              <input
                id="adv-pdftoppm"
                className="input mono"
                value={pdftoppmPath}
                placeholder="pdftoppm"
                onChange={(e) => setPdftoppmPath(e.target.value)}
              />
            </div>
          </div>
        </details>

        <div className="row-between" style={{ paddingTop: 6, borderTop: '1px solid var(--line)' }}>
          <span className="muted">本地配置文件：data/config.json</span>
          <button type="submit" className="btn btn-primary" disabled={saving || serverStopped}>
            {saving ? '保存中…' : '保存配置'}
          </button>
        </div>
      </form>

      {!readOnlyDemo && canShutdown && shutdownToken && (
        <section
          className="surface-sheet row-between"
          style={{ gap: 16 }}
          data-testid="local-server-control"
        >
          <div>
            <strong style={{ fontSize: 14.5 }}>本地后台服务控制</strong>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 3 }}>
              静默启动时后台日志位于 <span className="mono">data/logs/server.log</span>
              ；也可随时双击目录内的 <span className="mono">停止溯记.bat</span> 结束服务。
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-danger-ghost"
            disabled={stopping || serverStopped}
            onClick={handleStopLocalServer}
            data-testid="stop-local-server-btn"
          >
            {serverStopped ? '服务已停止' : stopping ? '正在停止…' : '停止本地服务'}
          </button>
        </section>
      )}
    </div>
  );
}
