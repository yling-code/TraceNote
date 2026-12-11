import { checkPdftoppmAvailable } from '../parsers/pdf-vlm.js';
import { resolveEffectiveVlm } from '../storage/config-store.js';
import { PDFTOPPM_MISSING_HINT } from '../types/constants.js';
import type { AppConfig, ProviderConfig } from '../types/schemas.js';

/** Minimal valid 1x1 white PNG (68 bytes) retained for backward-compatible exports/tests. */
export const MINIMAL_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** Minimal valid 32x32 white PNG (95 bytes) compatible with VLMs enforcing min image dimensions (e.g. Qwen-VL >10px / 28px patches). */
export const MINIMAL_VLM_PING_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NMQ0AAAwDoPo33arYsQQMkB6LQCAQCAQCgUAg+BIMi1X0pjxKe0gAAAAASUVORK5CYII=';

export interface ModelConnectionTestInput {
  target: 'llm' | 'vlm';
  draft?: Partial<ProviderConfig>;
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

  let baseCfg: ProviderConfig | null = null;
  let savedOwner: ProviderConfig | null = null;
  if (target === 'llm') {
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
  const wantsSavedKeyFallback = !draftKeyTrimmed || draftKeyTrimmed.includes('****');
  const savedBaseNorm = normalizeBaseUrlForCompare(savedBaseUrl);
  const requestedBaseNorm = normalizeBaseUrlForCompare(baseUrl);
  const baseUrlChanged =
    Boolean(draftBaseUrlRaw) && (!savedBaseNorm || requestedBaseNorm !== savedBaseNorm);

  if (wantsSavedKeyFallback && baseUrlChanged) {
    return {
      ok: false,
      latencyMs: 0,
      model,
      pdftoppmAvailable,
      error: '接口地址已变更，请重新填写 API Key 后再测试',
      hint: '出于安全原因，修改 Base URL 后不会自动复用已保存的 API Key，请手动输入新接口对应的 API Key 后重试。',
    };
  }

  const apiKey = wantsSavedKeyFallback ? savedKey : draftKeyTrimmed;

  if (!baseUrl || !model || !apiKey) {
    const missing: string[] = [];
    if (!baseUrl) missing.push('Base URL');
    if (!model) missing.push('模型名称');
    if (!apiKey) missing.push('API Key');
    return {
      ok: false,
      latencyMs: 0,
      model,
      pdftoppmAvailable,
      error: `配置不完整（缺少 ${missing.join('、')}）`,
      hint: `请先填写完整的 ${missing.join('、')} 后再测试连接。`,
    };
  }

  if (!isValidHttpBaseUrl(baseUrl)) {
    return {
      ok: false,
      latencyMs: 0,
      model,
      pdftoppmAvailable,
      error: `无效 Base URL：${baseUrl}`,
      hint: 'Base URL 必须以 http:// 或 https:// 开头（例如 https://api.deepseek.com/v1）。',
    };
  }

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
