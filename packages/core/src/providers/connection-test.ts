import { checkPdftoppmAvailable } from '../parsers/pdf-vlm.js';
import { resolveEffectiveVlm } from '../storage/config-store.js';
import { PDFTOPPM_MISSING_HINT } from '../types/constants.js';
import type { AppConfig, ProviderConfig } from '../types/schemas.js';
import { isMaskedApiKey } from '../utils/text-utils.js';

/** Minimal valid 1x1 white PNG (68 bytes) retained for backward-compatible exports/tests. */
export const MINIMAL_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** Minimal valid 32x32 white PNG (95 bytes) compatible with VLMs enforcing min image dimensions (e.g. Qwen-VL >10px / 28px patches). */
export const MINIMAL_VLM_PING_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NMQ0AAAwDoPo33arYsQQMkB6LQCAQCAQCgUAg+BIMi1X0pjxKe0gAAAAASUVORK5CYII=';

export interface ModelConnectionTestInput {
  target: 'llm' | 'vlm';
  draft?: Partial<ProviderConfig>;
  /** Optional profile ID whose stored key should be used as the security-gate owner when testing a profile. */
  profileId?: string;
  savedConfig: AppConfig;
  timeoutMs?: number;
}

export interface ModelConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  pdftoppmAvailable?: boolean;
  error?: string;
  hint?: string;
}

function classifyHttpErrorHint(status: number, target: 'llm' | 'vlm', rawText: string): string {
  if (status === 401 || status === 403) {
    return 'API Key 无效、已过期或无权访问该模型，请核对 API Key 与服务商控制台权限设置。';
  }
  if (status === 402) {
    return '账户余额不足或免费额度已耗尽，请前往服务商控制台充值后再测试。';
  }
  if (status === 404) {
    return '接口地址（Base URL）或模型名称（Model）不存在，请检查 Base URL 末尾是否需包含 /v1 以及模型 ID 拼写。';
  }
  if (status === 429) {
    return '触发接口限流（429），请稍等片刻后重试或降低并发数。';
  }
  if (status === 400 && target === 'vlm') {
    return '当前模型可能不支持图片输入（image_url）或请求参数不兼容，请确认所选模型为支持视觉识图的多模态模型。';
  }
  if (status >= 500) {
    return `上游模型服务暂时异常（HTTP ${status}），请稍后重试。`;
  }
  return `接口返回 HTTP ${status}${rawText ? `：${rawText.slice(0, 140)}` : ''}`;
}

function classifyNetworkErrorHint(err: unknown): string {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  if (/abort|timeout/i.test(msg)) {
    return '连接超时，请检查网络代理、防火墙设置以及 Base URL 是否可正常访问。';
  }
  return '无法连接到接口服务器，请检查网络连接、代理配置以及 Base URL 拼写（如 https://api.deepseek.com/v1）。';
}

function normalizeBaseUrlForCompare(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const pathname = u.pathname.replace(/\/+$/, '');
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${pathname}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

function isValidHttpBaseUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

interface ResolvedProviderTarget {
  ok: true;
  baseUrl: string;
  apiKey: string;
  model: string;
  baseCfg: ProviderConfig | null;
}

interface RejectedProviderTarget {
  ok: false;
  model: string;
  error: string;
  hint: string;
}

/**
 * Shared credential & Base URL security gate for connection tests and `/models` listing.
 * Never falls back to a saved API key when `draft.baseUrl` changes unless a fresh plaintext key is given.
 */
function resolveProviderTargetWithSecurityGate(
  input: {
    target: 'llm' | 'vlm';
    draft?: Partial<ProviderConfig>;
    profileId?: string;
    savedConfig: AppConfig;
  },
  opts: { requireModel: boolean; retryActionLabel: string; missingActionLabel: string },
): ResolvedProviderTarget | RejectedProviderTarget {
  const { target, draft, profileId, savedConfig } = input;
  let baseCfg: ProviderConfig | null = null;
  let savedOwner: ProviderConfig | null = null;

  const trimmedProfileId = profileId?.trim();
  if (trimmedProfileId) {
    // Strictly scope key ownership to the requested profile (NEVER fall back to top-level saved keys!)
    const prof = (savedConfig.profiles ?? []).find((p) => p.id === trimmedProfileId);
    if (prof) {
      if (target === 'llm') {
        baseCfg = prof.llm;
        savedOwner = prof.llm;
      } else {
        baseCfg =
          prof.vlm === 'same'
            ? prof.llm
              ? { ...prof.llm, supportsVision: true }
              : null
            : prof.vlm;
        savedOwner = prof.vlm && prof.vlm !== 'same' ? prof.vlm : prof.llm;
      }
    }
  } else if (target === 'llm') {
    baseCfg = savedConfig.llm;
    savedOwner = savedConfig.llm;
  } else {
    baseCfg = resolveEffectiveVlm(savedConfig);
    savedOwner = savedConfig.vlm && savedConfig.vlm !== 'same' ? savedConfig.vlm : savedConfig.llm;
  }

  const savedKey = savedOwner?.apiKey?.trim() ?? '';
  const savedBaseUrl = (savedOwner?.baseUrl ?? '').trim().replace(/\/+$/, '');
  const draftBaseUrlRaw = draft?.baseUrl?.trim() ?? '';
  const baseUrl = (draftBaseUrlRaw || (baseCfg?.baseUrl ?? savedBaseUrl))
    .trim()
    .replace(/\/+$/, '');
  const model = (draft?.model ?? baseCfg?.model ?? '').trim();

  const draftKeyTrimmed = draft?.apiKey?.trim() ?? '';
  const wantsSavedKeyFallback = !draftKeyTrimmed || isMaskedApiKey(draftKeyTrimmed);
  const savedBaseNorm = normalizeBaseUrlForCompare(savedBaseUrl);
  const requestedBaseNorm = normalizeBaseUrlForCompare(baseUrl);
  const baseUrlChanged =
    Boolean(draftBaseUrlRaw) && (!savedBaseNorm || requestedBaseNorm !== savedBaseNorm);

  if (wantsSavedKeyFallback && baseUrlChanged) {
    return {
      ok: false,
      model,
      error: `接口地址已变更，请重新填写 API Key 后再${opts.retryActionLabel}`,
      hint: '出于安全原因，修改 Base URL 后不会自动复用已保存的 API Key，请手动输入新接口对应的 API Key 后重试。',
    };
  }

  const apiKey = wantsSavedKeyFallback ? savedKey : draftKeyTrimmed;

  if (!baseUrl || (opts.requireModel && !model) || !apiKey) {
    const missing: string[] = [];
    if (!baseUrl) missing.push('Base URL');
    if (opts.requireModel && !model) missing.push('模型名称');
    if (!apiKey) missing.push('API Key');
    return {
      ok: false,
      model,
      error: `配置不完整（缺少 ${missing.join('、')}）`,
      hint: `请先填写完整的 ${missing.join('、')} 后${opts.missingActionLabel}。`,
    };
  }

  if (!isValidHttpBaseUrl(baseUrl)) {
    return {
      ok: false,
      model,
      error: `无效 Base URL：${baseUrl}`,
      hint: 'Base URL 必须以 http:// 或 https:// 开头（例如 https://api.deepseek.com/v1）。',
    };
  }

  return { ok: true, baseUrl, apiKey, model, baseCfg };
}

/**
 * Ping an LLM or VLM provider endpoint with minimal payload.
 * Security invariants:
 * - Never executes caller-supplied binary paths (reads pdftoppmPath strictly from savedConfig).
 * - Never sends a saved API key to a different baseUrl than the saved one (prevents key exfiltration).
 */
export async function testModelConnection(
  input: ModelConnectionTestInput,
): Promise<ModelConnectionTestResult> {
  const { target, draft, savedConfig } = input;
  const pdftoppmBinary = savedConfig.pdftoppmPath?.trim() || 'pdftoppm';

  const pdftoppmAvailable =
    target === 'vlm' ? await checkPdftoppmAvailable(pdftoppmBinary) : undefined;

  const resolved = resolveProviderTargetWithSecurityGate(
    { target, draft, profileId: input.profileId, savedConfig },
    { requireModel: true, retryActionLabel: '测试', missingActionLabel: '再测试连接' },
  );
  if (!resolved.ok) {
    return {
      ok: false,
      latencyMs: 0,
      model: resolved.model,
      pdftoppmAvailable,
      error: resolved.error,
      hint: resolved.hint,
    };
  }
  const { baseUrl, apiKey, model, baseCfg } = resolved;

  const timeoutMs = Math.min(
    input.timeoutMs ?? 20_000,
    draft?.timeoutMs ?? baseCfg?.timeoutMs ?? 20_000,
  );
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('Request timeout')), timeoutMs);
  const startedAt = Date.now();

  const body: Record<string, unknown> =
    target === 'vlm'
      ? {
          model,
          temperature: 0,
          max_tokens: 16,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Reply OK.' },
                {
                  type: 'image_url',
                  image_url: { url: `data:image/png;base64,${MINIMAL_VLM_PING_PNG_BASE64}` },
                },
              ],
            },
          ],
        }
      : {
          model,
          temperature: 0,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'Reply OK.' }],
        };

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const text = await res.text();

    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        model,
        pdftoppmAvailable,
        error: `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
        hint: classifyHttpErrorHint(res.status, target, text),
      };
    }

    let resolvedModel = model;
    try {
      const parsed = JSON.parse(text) as { model?: string };
      if (parsed.model) resolvedModel = parsed.model;
    } catch {
      /* keep requested model */
    }

    return {
      ok: true,
      latencyMs,
      model: resolvedModel,
      pdftoppmAvailable,
      hint: target === 'vlm' && pdftoppmAvailable === false ? PDFTOPPM_MISSING_HINT : undefined,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    return {
      ok: false,
      latencyMs,
      model,
      pdftoppmAvailable,
      error: err instanceof Error ? err.message : String(err),
      hint: classifyNetworkErrorHint(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface ProviderModelItem {
  id: string;
  ownedBy?: string;
}

export interface FetchProviderModelsInput {
  target: 'llm' | 'vlm';
  draft?: Partial<ProviderConfig>;
  /** Optional profile ID whose stored key should be used as the security-gate owner when listing models for a profile. */
  profileId?: string;
  savedConfig: AppConfig;
  timeoutMs?: number;
}

export interface FetchProviderModelsResult {
  ok: boolean;
  latencyMs: number;
  models: ProviderModelItem[];
  error?: string;
  hint?: string;
}

const MODELS_MAX_TIMEOUT_MS = 15_000;
const MODELS_MAX_BODY_BYTES = 2 * 1024 * 1024;
const MODELS_UNSUPPORTED_HINT = '该服务商暂不支持自动拉取模型列表，请手动填写模型标识';

async function readBodyWithByteLimit(
  res: Response,
  maxBytes: number,
): Promise<{ text: string; exceeded: boolean }> {
  if (!res.body) return { text: '', exceeded: false };
  const reader = res.body.getReader();
  const parts: string[] = [];
  const decoder = new TextDecoder();
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { text: '', exceeded: true };
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return { text: parts.join(''), exceeded: false };
  } finally {
    reader.releaseLock();
  }
}

function classifyModelsHttpErrorHint(
  status: number,
  target: 'llm' | 'vlm',
  rawText: string,
): string {
  if (status === 404 || status === 405) return MODELS_UNSUPPORTED_HINT;
  if (status === 401 || status === 403 || status === 402 || status === 429 || status >= 500) {
    return classifyHttpErrorHint(status, target, rawText);
  }
  return `接口返回 HTTP ${status}${rawText ? `：${rawText.slice(0, 140)}` : ''}，请检查 Base URL 与 API Key 后重试，或手动填写模型标识。`;
}

function parseProviderModelsPayload(payload: unknown): ProviderModelItem[] {
  let list: unknown[] | null = null;
  if (Array.isArray(payload)) {
    list = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.data)) list = obj.data;
    else if (Array.isArray(obj.models)) list = obj.models;
  }
  if (!list) return [];

  const byId = new Map<string, ProviderModelItem>();
  for (const item of list) {
    let id = '';
    let ownedBy: string | undefined;
    if (typeof item === 'string') {
      id = item.trim();
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      if (typeof obj.id === 'string') id = obj.id.trim();
      else if (typeof obj.name === 'string') id = obj.name.trim();
      if (typeof obj.owned_by === 'string' && obj.owned_by.trim()) {
        ownedBy = obj.owned_by.trim();
      } else if (typeof obj.ownedBy === 'string' && obj.ownedBy.trim()) {
        ownedBy = obj.ownedBy.trim();
      }
    }
    if (!id) continue;
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, ownedBy ? { id, ownedBy } : { id });
    } else if (!existing.ownedBy && ownedBy) {
      byId.set(id, { id, ownedBy });
    }
  }

  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Fetch `${baseUrl}/models` (OpenAI-compatible `/v1/models`) with strict timeout, response-size cap,
 * and the exact same saved-API-key exfiltration guard as `testModelConnection`.
 */
export async function fetchProviderModels(
  input: FetchProviderModelsInput,
): Promise<FetchProviderModelsResult> {
  const resolved = resolveProviderTargetWithSecurityGate(input, {
    requireModel: false,
    retryActionLabel: '获取模型列表',
    missingActionLabel: '再获取模型列表',
  });
  if (!resolved.ok) {
    return {
      ok: false,
      latencyMs: 0,
      models: [],
      error: resolved.error,
      hint: resolved.hint,
    };
  }
  const { baseUrl, apiKey, baseCfg } = resolved;

  const timeoutCandidates = [input.timeoutMs, input.draft?.timeoutMs, baseCfg?.timeoutMs].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
  );
  const timeoutMs = Math.max(
    1,
    Math.min(
      MODELS_MAX_TIMEOUT_MS,
      ...(timeoutCandidates.length ? timeoutCandidates : [MODELS_MAX_TIMEOUT_MS]),
    ),
  );
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('Request timeout')), timeoutMs);
  const startedAt = Date.now();

  try {
    const res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctrl.signal,
    });
    const { text, exceeded } = await readBodyWithByteLimit(res, MODELS_MAX_BODY_BYTES);
    const latencyMs = Math.max(1, Date.now() - startedAt);

    if (exceeded) {
      return {
        ok: false,
        latencyMs,
        models: [],
        error: '模型列表响应体超过 2 MiB 安全上限，已中止读取',
        hint: '服务商返回内容过大，请检查 Base URL 是否指向正确的 OpenAI 兼容接口，或手动填写模型标识。',
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        models: [],
        error: `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
        hint: classifyModelsHttpErrorHint(res.status, input.target, text),
      };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      return {
        ok: false,
        latencyMs,
        models: [],
        error: '模型列表响应不是合法 JSON',
        hint: '该服务商返回了非 JSON 响应，请检查 Base URL 是否需以 /v1 结尾，或手动填写模型标识。',
      };
    }

    const models = parseProviderModelsPayload(payload);
    if (models.length === 0) {
      return {
        ok: false,
        latencyMs,
        models: [],
        error: '接口未返回可识别的模型列表',
        hint: '未能从响应中解析出模型条目，请确认 Base URL 指向 OpenAI 兼容接口，或手动填写模型标识。',
      };
    }

    return { ok: true, latencyMs, models };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      models: [],
      error: err instanceof Error ? err.message : String(err),
      hint: classifyNetworkErrorHint(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
