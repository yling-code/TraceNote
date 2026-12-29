'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  APP_VERSION,
  PROVIDER_PRESETS,
  TRACENOTE_RELEASES_URL,
  isMaskedApiKey,
  type AppConfig,
  type AppRuntimeMode,
  type Capabilities,
  type ModelProfile,
  type ProviderConfig,
  type ProviderPreset,
  type UpdateCheckResult,
} from '@course-notes/core/shared';

type VlmMode = 'none' | 'same' | 'separate';

interface ConnectionTestViewResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  pdftoppmAvailable?: boolean;
  error?: string;
  hint?: string;
}

interface ProviderModelOption {
  id: string;
  ownedBy?: string;
}

interface ModelListViewState {
  open: boolean;
  query: string;
  models: ProviderModelOption[];
  error: string | null;
}

const createEmptyModelList = (): ModelListViewState => ({
  open: false,
  query: '',
  models: [],
  error: null,
});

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

const RUNTIME_MODE_LABEL: Record<AppRuntimeMode, string> = {
  portable: 'Windows 免安装便携版',
  source: '源码本地部署',
  docker: 'Docker 容器部署',
};

const UPDATE_CMD_BY_MODE: Record<Exclude<AppRuntimeMode, 'portable'>, string> = {
  source: 'git pull && pnpm install && pnpm build',
  docker: 'git pull && docker compose up -d --build',
};

function formatReleaseDate(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatBytesMb(bytes?: number): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SettingsClient({
  initialConfig,
  initialCapabilities,
  readOnlyDemo = false,
  canShutdown = false,
  shutdownToken,
  appVersion = APP_VERSION,
  runtimeMode = 'source',
}: {
  initialConfig: AppConfig;
  initialCapabilities: Capabilities;
  readOnlyDemo?: boolean;
  canShutdown?: boolean;
  shutdownToken?: string;
  appVersion?: string;
  runtimeMode?: AppRuntimeMode;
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
  const [profiles, setProfiles] = useState<ModelProfile[]>(() => initialConfig.profiles ?? []);
  const [activeProfileId, setActiveProfileId] = useState<string | undefined>(
    () => initialConfig.activeProfileId,
  );
  const [demoDismissed, setDemoDismissed] = useState<boolean>(() =>
    Boolean(initialConfig.demoDismissed),
  );
  const [restoringDemo, setRestoringDemo] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState(false);
  const [caps, setCaps] = useState<Capabilities>(initialCapabilities);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [serverStopped, setServerStopped] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [testingLlm, setTestingLlm] = useState(false);
  const [llmTestResult, setLlmTestResult] = useState<ConnectionTestViewResult | null>(null);
  const [testingVlm, setTestingVlm] = useState(false);
  const [vlmTestResult, setVlmTestResult] = useState<ConnectionTestViewResult | null>(null);

  const [fetchingModels, setFetchingModels] = useState<{ llm: boolean; vlm: boolean }>({
    llm: false,
    vlm: false,
  });
  const [modelLists, setModelLists] = useState<Record<'llm' | 'vlm', ModelListViewState>>(() => ({
    llm: createEmptyModelList(),
    vlm: createEmptyModelList(),
  }));
  const modelFetchAbortRef = useRef<Record<'llm' | 'vlm', AbortController | null>>({
    llm: null,
    vlm: null,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setModelLists((prev) =>
        prev.llm.open || prev.vlm.open
          ? { llm: { ...prev.llm, open: false }, vlm: { ...prev.vlm, open: false } }
          : prev,
      );
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      modelFetchAbortRef.current.llm?.abort();
      modelFetchAbortRef.current.vlm?.abort();
    };
  }, []);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [copiedUpdateCmd, setCopiedUpdateCmd] = useState(false);

  const handleCheckUpdate = async () => {
    if (readOnlyDemo || checkingUpdate || serverStopped) return;
    setCheckingUpdate(true);
    setCopiedUpdateCmd(false);
    try {
      const res = await fetch('/api/server/update-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = (await res.json()) as UpdateCheckResult & { error?: string };
      if (!res.ok) {
        setUpdateResult({
          ok: false,
          checkedAt: new Date().toISOString(),
          currentVersion: appVersion,
          hasUpdate: false,
          runtimeMode,
          releaseUrl: TRACENOTE_RELEASES_URL,
          error: data.error || `检查更新请求失败（HTTP ${res.status}）`,
          hint: '请稍后重试，或直接打开 GitHub Releases 查看最新版本。',
        });
      } else {
        setUpdateResult(data);
      }
    } catch (err) {
      setUpdateResult({
        ok: false,
        checkedAt: new Date().toISOString(),
        currentVersion: appVersion,
        hasUpdate: false,
        runtimeMode,
        releaseUrl: TRACENOTE_RELEASES_URL,
        error: err instanceof Error ? err.message : String(err),
        hint: '无法请求本地更新检查接口，请确认服务正常运行。',
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleCopyUpdateCmd = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedUpdateCmd(true);
      setTimeout(() => setCopiedUpdateCmd(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  const clearModelList = (target: 'llm' | 'vlm') => {
    modelFetchAbortRef.current[target]?.abort();
    modelFetchAbortRef.current[target] = null;
    setFetchingModels((prev) => (prev[target] ? { ...prev, [target]: false } : prev));
    setModelLists((prev) => ({ ...prev, [target]: createEmptyModelList() }));
  };

  const handleFetchModels = async (target: 'llm' | 'vlm') => {
    if (readOnlyDemo || serverStopped || fetchingModels[target]) return;
    modelFetchAbortRef.current[target]?.abort();
    const ctrl = new AbortController();
    modelFetchAbortRef.current[target] = ctrl;
    setFetchingModels((prev) => ({ ...prev, [target]: true }));
    setModelLists((prev) => ({
      ...prev,
      [target]: { ...prev[target], error: null },
    }));

    const draftCfg = target === 'llm' ? llm : vlm;
    try {
      const res = await fetch('/api/config/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target,
          ...(activeProfileId ? { profileId: activeProfileId } : {}),
          draft: {
            baseUrl: draftCfg.baseUrl,
            apiKey: draftCfg.apiKey,
            timeoutMs: draftCfg.timeoutMs,
          },
        }),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        models?: ProviderModelOption[];
        error?: string;
        hint?: string;
      };
      if (ctrl.signal.aborted || modelFetchAbortRef.current[target] !== ctrl) return;

      const models = Array.isArray(data.models)
        ? data.models.filter(
            (m): m is ProviderModelOption =>
              Boolean(m) && typeof m.id === 'string' && m.id.trim().length > 0,
          )
        : [];
      const ok = Boolean(res.ok && data.ok && models.length > 0);
      setModelLists((prev) => ({
        ...prev,
        [target]: ok
          ? { open: true, query: '', models, error: null }
          : {
              open: false,
              query: '',
              models: [],
              error:
                data.hint ||
                data.error ||
                (res.ok
                  ? '该服务商未返回可用模型，请手动填写模型标识。'
                  : `获取模型列表失败（HTTP ${res.status}）`),
            },
      }));
    } catch (err) {
      if (ctrl.signal.aborted || modelFetchAbortRef.current[target] !== ctrl) return;
      setModelLists((prev) => ({
        ...prev,
        [target]: {
          open: false,
          query: '',
          models: [],
          error: `获取模型列表请求异常：${err instanceof Error ? err.message : String(err)}`,
        },
      }));
    } finally {
      if (modelFetchAbortRef.current[target] === ctrl) {
        modelFetchAbortRef.current[target] = null;
        setFetchingModels((prev) => ({ ...prev, [target]: false }));
      }
    }
  };

  const renderModelListPanel = (target: 'llm' | 'vlm') => {
    const st = modelLists[target];
    const q = st.query.trim().toLowerCase();
    const filtered = q
      ? st.models.filter(
          (m) => m.id.toLowerCase().includes(q) || (m.ownedBy ?? '').toLowerCase().includes(q),
        )
      : st.models;
    const currentModel = target === 'llm' ? llm.model : vlm.model;

    const selectModel = (modelId: string) => {
      if (target === 'llm') {
        setLlm((prev) => ({ ...prev, model: modelId }));
        setLlmTestResult(null);
      } else {
        setVlm((prev) => ({ ...prev, model: modelId }));
        setVlmTestResult(null);
      }
      setModelLists((prev) => ({
        ...prev,
        [target]: { ...prev[target], open: false, query: '' },
      }));
    };

    return (
      <>
        {st.error && (
          <div
            className="notice-strip notice-danger"
            style={{ fontSize: 12.5, padding: '6px 10px' }}
            data-testid={`${target}-models-fetch-error`}
          >
            {st.error}
          </div>
        )}
        {st.open && st.models.length > 0 && (
          <div
            className="stack"
            style={{
              gap: 6,
              padding: 8,
              border: '1px solid var(--line-strong)',
              borderRadius: 8,
              background: 'var(--surface)',
              boxShadow: 'var(--shadow-card)',
              maxWidth: '100%',
              minWidth: 0,
            }}
            role="region"
            aria-label={target === 'llm' ? '可选文本模型列表' : '可选视觉模型列表'}
            data-testid={`${target}-models-panel`}
          >
            <div className="row-between" style={{ gap: 8, fontSize: 12, color: 'var(--ink-2)' }}>
              <span className="num">
                {q
                  ? `匹配 ${filtered.length} / 共 ${st.models.length} 个模型`
                  : `共 ${st.models.length} 个模型`}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ height: 22, padding: '0 6px', fontSize: 12 }}
                onClick={() =>
                  setModelLists((prev) => ({
                    ...prev,
                    [target]: { ...prev[target], open: false },
                  }))
                }
              >
                收起
              </button>
            </div>
            <div className="search-box search-box-compact">
              <input
                type="search"
                className="search-box-input"
                placeholder="搜索模型标识或归属…"
                aria-label={target === 'llm' ? '搜索文本模型候选' : '搜索视觉模型候选'}
                value={st.query}
                onChange={(e) =>
                  setModelLists((prev) => ({
                    ...prev,
                    [target]: { ...prev[target], query: e.target.value },
                  }))
                }
                data-testid={`${target}-models-filter`}
              />
            </div>
            <div
              className="stack"
              style={{ gap: 2, maxHeight: 180, overflowY: 'auto', minWidth: 0 }}
              role="listbox"
              aria-label="模型候选列表"
            >
              {filtered.length === 0 ? (
                <div className="field-hint" style={{ padding: '4px 6px' }}>
                  无匹配模型，可直接在上方输入框手动填写。
                </div>
              ) : (
                filtered.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="option"
                    aria-selected={currentModel === m.id}
                    className="btn btn-ghost"
                    style={{
                      width: '100%',
                      justifyContent: 'flex-start',
                      height: 'auto',
                      minHeight: 28,
                      padding: '4px 7px',
                      fontSize: 12,
                      borderRadius: 4,
                      textAlign: 'left',
                    }}
                    title={m.ownedBy ? `${m.id}（${m.ownedBy}）` : m.id}
                    onClick={() => selectModel(m.id)}
                    data-testid={`${target}-model-option`}
                  >
                    <span
                      className="mono"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {m.id}
                    </span>
                    {m.ownedBy && (
                      <span
                        style={{
                          fontSize: 11,
                          color: 'var(--muted)',
                          maxWidth: '45%',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        {m.ownedBy}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </>
    );
  };

  const applyPreset = (p: ProviderPreset) => {
    if (profileBusy || saving) return;
    clearModelList('llm');
    clearModelList('vlm');
    setLlmTestResult(null);
    if (vlmMode === 'same') setVlmTestResult(null);
    if (p in PROVIDER_PRESETS) {
      const targetPreset = PROVIDER_PRESETS[p as keyof typeof PROVIDER_PRESETS];
      const nextKey =
        isMaskedApiKey(llm.apiKey) && targetPreset.baseUrl !== llm.baseUrl ? '' : llm.apiKey;
      const next = presetToCfg(p as keyof typeof PROVIDER_PRESETS, nextKey);
      setLlm(next);
      if (next.supportsVision && vlmMode === 'none') setVlmMode('same');
    } else {
      setLlm((c) => ({ ...c, preset: 'custom' }));
    }
  };

  const runConnectionTest = async (target: 'llm' | 'vlm') => {
    if (readOnlyDemo || serverStopped) return;
    if (target === 'llm') {
      setTestingLlm(true);
      setLlmTestResult(null);
    } else {
      setTestingVlm(true);
      setVlmTestResult(null);
    }

    const draftCfg = target === 'llm' ? llm : vlmMode === 'same' ? llm : vlm;
    try {
      const res = await fetch('/api/config/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target,
          ...(activeProfileId ? { profileId: activeProfileId } : {}),
          draft: draftCfg,
        }),
      });
      const data = (await res.json()) as ConnectionTestViewResult & { error?: string };
      const normalized: ConnectionTestViewResult = {
        ok: Boolean(res.ok && data.ok),
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0,
        model: data.model || draftCfg.model,
        pdftoppmAvailable: data.pdftoppmAvailable,
        error: data.error,
        hint: data.hint,
      };
      if (target === 'llm') setLlmTestResult(normalized);
      else setVlmTestResult(normalized);
    } catch (err) {
      const fallback: ConnectionTestViewResult = {
        ok: false,
        latencyMs: 0,
        model: draftCfg.model,
        error: err instanceof Error ? err.message : String(err),
        hint: '请求测试接口失败，请确认本地服务正常运行。',
      };
      if (target === 'llm') setLlmTestResult(fallback);
      else setVlmTestResult(fallback);
    } finally {
      if (target === 'llm') setTestingLlm(false);
      else setTestingVlm(false);
    }
  };

  const buildDraftLlmPayload = (): ProviderConfig | null => (llm.apiKey.trim() ? llm : null);

  const buildDraftVlmPayload = (): ProviderConfig | 'same' | null =>
    vlmMode === 'none'
      ? null
      : vlmMode === 'same'
        ? 'same'
        : vlm.apiKey.trim()
          ? { ...vlm, concurrency: llm.concurrency }
          : null;

  const syncFromConfigResponse = (cfg?: AppConfig, nextCaps?: Capabilities) => {
    clearModelList('llm');
    clearModelList('vlm');
    setLlmTestResult(null);
    setVlmTestResult(null);
    if (cfg) {
      setProfiles(cfg.profiles ?? []);
      setActiveProfileId(cfg.activeProfileId);
      setLlm(cfg.llm ?? presetToCfg('deepseek'));
      const nextMode: VlmMode = cfg.vlm === 'same' ? 'same' : cfg.vlm ? 'separate' : 'none';
      setVlmMode(nextMode);
      if (cfg.vlm && cfg.vlm !== 'same') {
        setVlm(cfg.vlm);
      } else if (cfg.vlm === null) {
        setVlm(presetToCfg('qwen'));
      }
      setPdftoppmPath(cfg.pdftoppmPath ?? '');
      if (cfg.demoDismissed !== undefined) {
        setDemoDismissed(Boolean(cfg.demoDismissed));
      }
    }
    if (nextCaps) {
      setCaps(nextCaps);
    }
  };

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? null;

  const handleSelectProfile = async (profileId: string) => {
    if (readOnlyDemo || serverStopped || profileBusy || saving) return;
    setConfirmDeleteProfile(false);
    setCreatingProfile(false);
    if (profileId === activeProfileId) return;
    setProfileBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeProfileId: profileId }),
      });
      const d = (await res.json()) as {
        config?: AppConfig;
        capabilities?: Capabilities;
        error?: string;
      };
      if (!res.ok) throw new Error(d.error || '切换模型方案失败');
      syncFromConfigResponse(d.config, d.capabilities);
      const targetName =
        (d.config?.profiles ?? profiles).find((p) => p.id === profileId)?.name ?? profileId;
      router.refresh();
      setNotice(`已切换并激活模型配置方案「${targetName}」。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileBusy(false);
    }
  };

  const handleSaveAsNewProfile = async () => {
    if (readOnlyDemo || serverStopped || profileBusy || saving) return;
    setNotice(null);
    const trimmedName = newProfileName.trim();
    if (!trimmedName) {
      setError('请输入新配置方案的名称（1–40 字）。');
      return;
    }
    if (profiles.length >= 20) {
      setError('最多支持保存 20 套模型配置方案，请先删除不再使用的旧方案。');
      return;
    }
    if (isMaskedApiKey(llm.apiKey) || (vlmMode === 'separate' && isMaskedApiKey(vlm.apiKey))) {
      setError(
        '新建方案出于密钥安全隔离保护，请重新填写新方案的 API Key（不可直接复制已脱敏的 **** 密钥）。',
      );
      return;
    }

    setProfileBusy(true);
    setError(null);
    try {
      const newProfile: ModelProfile = {
        id: `prof_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: trimmedName,
        llm: buildDraftLlmPayload(),
        vlm: buildDraftVlmPayload(),
        updatedAt: new Date().toISOString(),
      };
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profiles: [...profiles, newProfile],
          activeProfileId: newProfile.id,
          pdftoppmPath: pdftoppmPath.trim(),
        }),
      });
      const d = (await res.json()) as {
        config?: AppConfig;
        capabilities?: Capabilities;
        error?: string;
      };
      if (!res.ok) throw new Error(d.error || '另存为模型方案失败');
      syncFromConfigResponse(d.config, d.capabilities);
      setCreatingProfile(false);
      setNewProfileName('');
      router.refresh();
      setNotice(`已另存并激活配置方案「${trimmedName}」（密钥已安全脱敏保存）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileBusy(false);
    }
  };

  const handleUpdateActiveProfile = async () => {
    if (readOnlyDemo || serverStopped || !activeProfile || profileBusy || saving) return;
    setProfileBusy(true);
    setConfirmDeleteProfile(false);
    setNotice(null);
    setError(null);
    try {
      const updatedEntry: ModelProfile = {
        ...activeProfile,
        llm: buildDraftLlmPayload(),
        vlm: buildDraftVlmPayload(),
        updatedAt: new Date().toISOString(),
      };
      const nextProfiles = profiles.map((p) => (p.id === activeProfile.id ? updatedEntry : p));
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profiles: nextProfiles,
          activeProfileId: activeProfile.id,
          pdftoppmPath: pdftoppmPath.trim(),
        }),
      });
      const d = (await res.json()) as {
        config?: AppConfig;
        capabilities?: Capabilities;
        error?: string;
      };
      if (!res.ok) throw new Error(d.error || '更新当前方案失败');
      syncFromConfigResponse(d.config, d.capabilities);
      router.refresh();
      setNotice(`已更新当前配置方案「${activeProfile.name}」。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileBusy(false);
    }
  };

  const handleDeleteActiveProfile = async () => {
    if (readOnlyDemo || serverStopped || !activeProfile || profileBusy || saving) return;
    const deletedName = activeProfile.name;
    const remaining = profiles.filter((p) => p.id !== activeProfile.id);
    const nextActive = remaining[0]?.id ?? null;
    setProfileBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profiles: remaining,
          activeProfileId: nextActive,
          ...(remaining.length === 0 ? { llm: null, vlm: null } : {}),
        }),
      });
      const d = (await res.json()) as {
        config?: AppConfig;
        capabilities?: Capabilities;
        error?: string;
      };
      if (!res.ok) throw new Error(d.error || '删除方案失败');
      syncFromConfigResponse(d.config, d.capabilities);
      setConfirmDeleteProfile(false);
      router.refresh();
      setNotice(
        remaining[0]
          ? `已删除方案「${deletedName}」，并切换至「${remaining[0].name}」。`
          : `已删除方案「${deletedName}」。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileBusy(false);
    }
  };

  const handleRestoreDemoCourse = async () => {
    if (readOnlyDemo || serverStopped || restoringDemo) return;
    setRestoringDemo(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch('/api/courses/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore' }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        restored?: boolean;
        error?: string;
      };
      if (!res.ok) throw new Error(d.error || '恢复内置示例课失败');
      setDemoDismissed(false);
      router.refresh();
      setNotice('内置示例课已恢复，返回课程工作台即可直接体验。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoringDemo(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const nextLlm = buildDraftLlmPayload();
      const nextVlm = buildDraftVlmPayload();
      const patchBody: Partial<AppConfig> = activeProfile
        ? {
            profiles: profiles.map((p) =>
              p.id === activeProfile.id
                ? {
                    ...p,
                    llm: nextLlm,
                    vlm: nextVlm,
                    updatedAt: new Date().toISOString(),
                  }
                : p,
            ),
            activeProfileId: activeProfile.id,
            pdftoppmPath: pdftoppmPath.trim(),
          }
        : {
            llm: nextLlm,
            vlm: nextVlm,
            pdftoppmPath: pdftoppmPath.trim(),
          };
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patchBody),
      });
      const d = (await res.json()) as {
        config?: AppConfig;
        capabilities?: Capabilities;
        error?: string;
      };
      if (!res.ok) throw new Error(d.error || '保存失败');
      syncFromConfigResponse(d.config, d.capabilities);
      router.refresh();
      setNotice(
        activeProfile
          ? `配置方案「${activeProfile.name}」已保存至本地 data/config.json（密钥已脱敏）。`
          : '配置已保存至本地 data/config.json（密钥已脱敏）。',
      );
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
            配置一个 OpenAI 兼容文本模型即可运行；启用视觉模型可解析扫描讲义与看原图解题。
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
        {!readOnlyDemo && (
          <div className="profiles-bar stack" style={{ gap: 10 }} data-testid="model-profiles-bar">
            <div className="row-between" style={{ gap: 10 }}>
              <div className="row" style={{ gap: 8, minWidth: 0 }}>
                <strong style={{ fontSize: 13.5 }}>模型配置方案</strong>
                {profiles.length > 0 ? (
                  <div
                    className="row"
                    style={{ gap: 6 }}
                    role="group"
                    aria-label="已保存模型配置方案"
                  >
                    {profiles.map((prof) => {
                      const isActive = prof.id === activeProfileId;
                      return (
                        <button
                          key={prof.id}
                          type="button"
                          className={`filter-chip${isActive ? ' active' : ''}`}
                          style={{ height: 27, padding: '0 10px', fontSize: 12.5 }}
                          disabled={profileBusy || saving || serverStopped}
                          aria-pressed={isActive}
                          title={prof.llm?.model ? `${prof.name} · ${prof.llm.model}` : prof.name}
                          onClick={() => void handleSelectProfile(prof.id)}
                          data-testid="model-profile-chip"
                          data-profile-id={prof.id}
                        >
                          <span>{prof.name}</span>
                          {prof.llm?.model && (
                            <span className="mono muted" style={{ fontSize: 11 }}>
                              {prof.llm.model}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    支持保存多套主力 / 备用模型密钥方案，一键无损切换
                  </span>
                )}
              </div>

              <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ height: 27, padding: '0 10px', fontSize: 12 }}
                  disabled={profileBusy || saving || serverStopped}
                  onClick={() => {
                    setConfirmDeleteProfile(false);
                    setCreatingProfile((prev) => {
                      if (!prev && !newProfileName.trim()) {
                        setNewProfileName(`${PRESET_LABEL[llm.preset]} (${llm.model})`);
                      }
                      return !prev;
                    });
                  }}
                  data-testid="profile-save-as-btn"
                >
                  另存为方案
                </button>
                {activeProfile && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 27, padding: '0 10px', fontSize: 12 }}
                      disabled={profileBusy || saving || serverStopped}
                      onClick={() => void handleUpdateActiveProfile()}
                      data-testid="profile-update-btn"
                    >
                      更新当前方案
                    </button>
                    {confirmDeleteProfile ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          style={{ height: 27, padding: '0 9px', fontSize: 12 }}
                          disabled={profileBusy || saving || serverStopped}
                          onClick={() => void handleDeleteActiveProfile()}
                          data-testid="profile-delete-confirm-btn"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ height: 27, padding: '0 7px', fontSize: 12 }}
                          disabled={profileBusy}
                          onClick={() => setConfirmDeleteProfile(false)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        style={{ height: 27, padding: '0 9px', fontSize: 12 }}
                        disabled={profileBusy || saving || serverStopped}
                        onClick={() => setConfirmDeleteProfile(true)}
                        data-testid="profile-delete-btn"
                      >
                        删除方案
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {creatingProfile && (
              <div
                className="row"
                style={{ gap: 8, flexWrap: 'nowrap' }}
                data-testid="profile-create-row"
              >
                <input
                  type="text"
                  className="input"
                  style={{ height: 30, fontSize: 13, maxWidth: 280 }}
                  maxLength={40}
                  autoFocus
                  placeholder="输入方案名称（如：主力 DeepSeek）"
                  aria-label="新配置方案名称"
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveAsNewProfile();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setCreatingProfile(false);
                    }
                  }}
                  data-testid="profile-name-input"
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ height: 30, padding: '0 12px', fontSize: 12.5 }}
                  disabled={profileBusy || !newProfileName.trim()}
                  onClick={() => void handleSaveAsNewProfile()}
                  data-testid="profile-save-confirm-btn"
                >
                  {profileBusy ? '保存中…' : '保存新方案'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ height: 30, padding: '0 8px', fontSize: 12.5 }}
                  disabled={profileBusy}
                  onClick={() => setCreatingProfile(false)}
                >
                  取消
                </button>
              </div>
            )}
          </div>
        )}

        <div className="row-between">
          <div className="row" style={{ gap: 8 }}>
            <strong style={{ fontSize: 15 }}>文本生成模型</strong>
            {!readOnlyDemo && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ height: 27, padding: '0 10px', fontSize: 12 }}
                disabled={testingLlm || serverStopped}
                onClick={() => void runConnectionTest('llm')}
                data-testid="test-llm-connection-btn"
              >
                {testingLlm ? '测试中…' : '测试连接'}
              </button>
            )}
          </div>
          <div className="segmented" role="group" aria-label="快速预设">
            {(['deepseek', 'qwen', 'gemini', 'openai', 'custom'] as ProviderPreset[]).map((p) => (
              <button
                key={p}
                type="button"
                className={`seg-btn${llm.preset === p ? ' active' : ''}`}
                disabled={profileBusy || saving || serverStopped}
                onClick={() => applyPreset(p)}
              >
                {PRESET_LABEL[p]}
              </button>
            ))}
          </div>
        </div>

        {llmTestResult && (
          <div
            className={`notice-strip ${llmTestResult.ok ? 'notice-brand' : 'notice-danger'}`}
            data-testid="llm-connection-test-result"
          >
            <div className="row" style={{ gap: 8 }}>
              <strong>{llmTestResult.ok ? '文本模型连接成功' : '文本模型连接失败'}</strong>
              {llmTestResult.model && <span className="tag mono">{llmTestResult.model}</span>}
              {llmTestResult.latencyMs > 0 && (
                <span className="mono num" style={{ fontSize: 12 }}>
                  {llmTestResult.latencyMs} ms
                </span>
              )}
              {!llmTestResult.ok && <span>{llmTestResult.hint || llmTestResult.error}</span>}
            </div>
          </div>
        )}

        <div className="grid-2">
          <div className="field">
            <label htmlFor="llm-base-url">接口地址 (Base URL)</label>
            <input
              id="llm-base-url"
              className="input mono"
              value={llm.baseUrl}
              onChange={(e) => {
                clearModelList('llm');
                setLlmTestResult(null);
                setLlm({ ...llm, baseUrl: e.target.value });
              }}
            />
          </div>
          <div className="field">
            <div className="row-between" style={{ gap: 8 }}>
              <label htmlFor="llm-model">模型标识 (Model)</label>
              {!readOnlyDemo && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ height: 25, padding: '0 8px', fontSize: 12 }}
                  disabled={fetchingModels.llm || serverStopped}
                  onClick={() => void handleFetchModels('llm')}
                  data-testid="fetch-llm-models-btn"
                >
                  {fetchingModels.llm ? '拉取中…' : '获取列表'}
                </button>
              )}
            </div>
            <input
              id="llm-model"
              className="input mono"
              value={llm.model}
              onChange={(e) => {
                setLlmTestResult(null);
                setLlm({ ...llm, model: e.target.value });
              }}
            />
            {renderModelListPanel('llm')}
          </div>
          <div className="field">
            <label htmlFor="llm-key">API Key（保留 **** 不修改，留空则清除）</label>
            <input
              id="llm-key"
              className="input mono"
              type="password"
              value={llm.apiKey}
              placeholder="sk-..."
              onChange={(e) => {
                clearModelList('llm');
                if (vlmMode === 'same') clearModelList('vlm');
                setLlmTestResult(null);
                setLlm({ ...llm, apiKey: e.target.value });
              }}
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
              <div className="row" style={{ gap: 8 }}>
                <strong style={{ fontSize: 15 }}>扫描页与公式视觉解析 (VLM)</strong>
                {!readOnlyDemo && vlmMode !== 'none' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ height: 27, padding: '0 10px', fontSize: 12 }}
                    disabled={testingVlm || serverStopped}
                    onClick={() => void runConnectionTest('vlm')}
                    data-testid="test-vlm-connection-btn"
                  >
                    {testingVlm ? '测试中…' : '测试连接'}
                  </button>
                )}
              </div>
              <div className="field-hint">
                针对无文本层的扫描讲义、复杂公式页或带图题按需出图解析
              </div>
            </div>
            <div className="segmented" role="group" aria-label="视觉解析模式">
              <button
                type="button"
                className={`seg-btn${vlmMode === 'none' ? ' active' : ''}`}
                onClick={() => {
                  setVlmMode('none');
                  setVlmTestResult(null);
                }}
              >
                关闭
              </button>
              <button
                type="button"
                className={`seg-btn${vlmMode === 'same' ? ' active' : ''}`}
                onClick={() => {
                  setVlmMode('same');
                  setVlmTestResult(null);
                }}
              >
                复用当前模型
              </button>
              <button
                type="button"
                className={`seg-btn${vlmMode === 'separate' ? ' active' : ''}`}
                onClick={() => {
                  setVlmMode('separate');
                  setVlmTestResult(null);
                }}
              >
                独立视觉模型
              </button>
            </div>
          </div>

          {vlmMode !== 'none' && vlmTestResult && (
            <div
              className={`notice-strip ${
                !vlmTestResult.ok
                  ? 'notice-danger'
                  : vlmTestResult.pdftoppmAvailable === false
                    ? 'notice-amber'
                    : 'notice-brand'
              }`}
              data-testid="vlm-connection-test-result"
            >
              <div className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ gap: 8 }}>
                  <strong>{vlmTestResult.ok ? '视觉模型连接成功' : '视觉模型连接失败'}</strong>
                  {vlmTestResult.model && <span className="tag mono">{vlmTestResult.model}</span>}
                  {vlmTestResult.latencyMs > 0 && (
                    <span className="mono num" style={{ fontSize: 12 }}>
                      {vlmTestResult.latencyMs} ms
                    </span>
                  )}
                  {vlmTestResult.pdftoppmAvailable !== undefined && (
                    <span
                      className={`tag ${
                        vlmTestResult.pdftoppmAvailable ? 'tag-green' : 'tag-amber'
                      }`}
                    >
                      {vlmTestResult.pdftoppmAvailable ? 'pdftoppm 已就绪' : 'pdftoppm 未检测到'}
                    </span>
                  )}
                </div>
                {(vlmTestResult.hint || (!vlmTestResult.ok && vlmTestResult.error)) && (
                  <div style={{ fontSize: 12.5 }}>{vlmTestResult.hint || vlmTestResult.error}</div>
                )}
              </div>
            </div>
          )}

          {vlmMode === 'separate' && (
            <div className="grid-3">
              <div className="field">
                <label htmlFor="vlm-url">视觉接口地址</label>
                <input
                  id="vlm-url"
                  className="input mono"
                  value={vlm.baseUrl}
                  onChange={(e) => {
                    clearModelList('vlm');
                    setVlmTestResult(null);
                    setVlm({ ...vlm, baseUrl: e.target.value });
                  }}
                />
              </div>
              <div className="field">
                <div className="row-between" style={{ gap: 8 }}>
                  <label htmlFor="vlm-model">视觉模型标识</label>
                  {!readOnlyDemo && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 25, padding: '0 8px', fontSize: 12 }}
                      disabled={fetchingModels.vlm || serverStopped}
                      onClick={() => void handleFetchModels('vlm')}
                      data-testid="fetch-vlm-models-btn"
                    >
                      {fetchingModels.vlm ? '拉取中…' : '获取列表'}
                    </button>
                  )}
                </div>
                <input
                  id="vlm-model"
                  className="input mono"
                  value={vlm.model}
                  onChange={(e) => {
                    setVlmTestResult(null);
                    setVlm({ ...vlm, model: e.target.value });
                  }}
                />
                {renderModelListPanel('vlm')}
              </div>
              <div className="field">
                <label htmlFor="vlm-key">视觉 API Key</label>
                <input
                  id="vlm-key"
                  className="input mono"
                  type="password"
                  value={vlm.apiKey}
                  placeholder="sk-..."
                  onChange={(e) => {
                    clearModelList('vlm');
                    setVlmTestResult(null);
                    setVlm({ ...vlm, apiKey: e.target.value });
                  }}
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
                onChange={(e) => {
                  setVlmTestResult(null);
                  setPdftoppmPath(e.target.value);
                }}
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

      {!readOnlyDemo && (
        <section
          className="surface-sheet stack"
          style={{ gap: 14 }}
          data-testid="version-update-section"
        >
          <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 14.5 }}>版本与更新</strong>
                <span className="tag mono">v{appVersion}</span>
                <span className="tag">{RUNTIME_MODE_LABEL[runtimeMode]}</span>
              </div>
              <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                仅在手动点击时访问 GitHub Releases 查询新版，平时纯本地离线运行；所有升级均保留{' '}
                <span className="mono">data/</span> 课程与错题数据。
              </div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {demoDismissed && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={restoringDemo || serverStopped}
                  onClick={() => void handleRestoreDemoCourse()}
                  data-testid="restore-demo-course-btn"
                >
                  {restoringDemo ? '正在恢复…' : '恢复内置示例课'}
                </button>
              )}
              <a
                href="https://github.com/yling-code/TraceNote/blob/main/CHANGELOG.md"
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm"
              >
                更新日志
              </a>
              <button
                type="button"
                className="btn btn-sm"
                disabled={checkingUpdate || serverStopped}
                onClick={() => void handleCheckUpdate()}
                data-testid="check-update-btn"
              >
                {checkingUpdate ? '正在检查…' : '检查更新'}
              </button>
            </div>
          </div>

          {updateResult && (
            <div
              className={`notice-strip ${!updateResult.ok ? 'notice-amber' : 'notice-brand'}`}
              data-testid="update-check-result"
            >
              {!updateResult.ok ? (
                <div className="stack" style={{ gap: 8 }}>
                  <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <strong>{updateResult.error || '未能完成版本检查'}</strong>
                    <a
                      href={updateResult.releaseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-sm"
                    >
                      前往 Releases 查看
                    </a>
                  </div>
                  {updateResult.hint && <div style={{ fontSize: 12.5 }}>{updateResult.hint}</div>}
                </div>
              ) : !updateResult.hasUpdate ? (
                <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <strong>当前已是最新版本</strong>
                    <span className="tag mono">v{updateResult.currentVersion}</span>
                    {formatReleaseDate(updateResult.publishedAt) && (
                      <span className="muted" style={{ fontSize: 12 }}>
                        发布于 {formatReleaseDate(updateResult.publishedAt)}
                      </span>
                    )}
                  </div>
                  <a
                    href={updateResult.releaseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-sm"
                  >
                    查看发布页
                  </a>
                </div>
              ) : (
                <div className="stack" style={{ gap: 10 }}>
                  <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <strong>发现新版本 v{updateResult.latestVersion}</strong>
                      <span className="tag mono">
                        v{updateResult.currentVersion} → v{updateResult.latestVersion}
                      </span>
                      {formatReleaseDate(updateResult.publishedAt) && (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {formatReleaseDate(updateResult.publishedAt)}
                        </span>
                      )}
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      {updateResult.runtimeMode === 'portable' && updateResult.portableAsset && (
                        <a
                          href={updateResult.portableAsset.downloadUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-sm btn-primary"
                        >
                          下载新版便携包
                          {formatBytesMb(updateResult.portableAsset.sizeBytes)
                            ? ` (${formatBytesMb(updateResult.portableAsset.sizeBytes)})`
                            : ''}
                        </a>
                      )}
                      {updateResult.runtimeMode !== 'portable' && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() =>
                            void handleCopyUpdateCmd(
                              UPDATE_CMD_BY_MODE[
                                updateResult.runtimeMode === 'docker' ? 'docker' : 'source'
                              ],
                            )
                          }
                        >
                          {copiedUpdateCmd ? '已复制命令 ✓' : '复制更新命令'}
                        </button>
                      )}
                      <a
                        href={updateResult.releaseUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-sm"
                      >
                        查看发布页
                      </a>
                    </div>
                  </div>

                  {updateResult.notes && (
                    <pre
                      style={{
                        margin: 0,
                        padding: '10px 12px',
                        borderRadius: 'var(--radius-sm, 6px)',
                        border: '1px solid var(--line)',
                        background: 'var(--bg-elevated, var(--surface))',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        fontFamily: 'inherit',
                        fontSize: 12.5,
                        lineHeight: 1.65,
                        maxHeight: 180,
                        overflowY: 'auto',
                      }}
                    >
                      {updateResult.notes}
                    </pre>
                  )}

                  <div style={{ fontSize: 12.5, lineHeight: 1.65 }}>
                    {updateResult.runtimeMode === 'portable' ? (
                      <>
                        <strong>升级方法：</strong>下载新版压缩包解压到新目录后，将当前目录的{' '}
                        <span className="mono">data/</span> 文件夹整体复制进去，即可 100%
                        无损保留全部课程、错题与模型配置。
                      </>
                    ) : updateResult.runtimeMode === 'docker' ? (
                      <>
                        <strong>升级方法：</strong>在仓库目录运行{' '}
                        <code className="mono">{UPDATE_CMD_BY_MODE.docker}</code>，挂载卷{' '}
                        <span className="mono">./data</span> 将完整保留。
                      </>
                    ) : (
                      <>
                        <strong>升级方法：</strong>Windows 可直接双击仓库根目录{' '}
                        <span className="mono">更新溯记.bat</span> 一键停服更新并重启；或运行{' '}
                        <code className="mono">{UPDATE_CMD_BY_MODE.source}</code>（也可直接让 AI
                        Agent 拉取最新代码重建，保留 <span className="mono">data/</span>）。
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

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
