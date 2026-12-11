import { checkPdftoppmAvailable } from '../parsers/pdf-vlm.js';
import { resolveEffectiveVlm } from '../storage/config-store.js';
import { PDFTOPPM_MISSING_HINT } from '../types/constants.js';
import type { AppConfig, ProviderConfig } from '../types/schemas.js';

/** Minimal valid 1x1 white PNG (68 bytes) for lightweight VLM vision connectivity ping. */
export const MINIMAL_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export interface ModelConnectionTestInput {
  target: 'llm' | 'vlm';
  draft?: Partial<ProviderConfig> & { pdftoppmPath?: string };
  pdftoppmPath?: string;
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

function resolveApiKeyWithFallback(draftKey: string | undefined, savedKey: string): string {
  const trimmed = draftKey?.trim() ?? '';
  if (!trimmed || trimmed.includes('****')) return savedKey.trim();
  return trimmed;
}

/**
 * Ping an LLM or VLM provider endpoint with minimal payload (falling back to stored unmasked key
 * when the draft key is blank or masked with `****`), returning latency and actionable Chinese hints.
 */
export async function testModelConnection(
  input: ModelConnectionTestInput,
): Promise<ModelConnectionTestResult> {
  const { target, draft, savedConfig } = input;
  const pdftoppmBinary =
    input.pdftoppmPath?.trim() ||
    draft?.pdftoppmPath?.trim() ||
    savedConfig.pdftoppmPath?.trim() ||
    'pdftoppm';

  const pdftoppmAvailable =
    target === 'vlm' ? await checkPdftoppmAvailable(pdftoppmBinary) : undefined;

  let baseCfg: ProviderConfig | null = null;
  let savedKey = '';
  if (target === 'llm') {
    baseCfg = savedConfig.llm;
    savedKey = savedConfig.llm?.apiKey ?? '';
  } else {
    baseCfg = resolveEffectiveVlm(savedConfig);
    savedKey =
      savedConfig.vlm && savedConfig.vlm !== 'same'
        ? savedConfig.vlm.apiKey
        : (savedConfig.llm?.apiKey ?? '');
  }

  const baseUrl = (draft?.baseUrl ?? baseCfg?.baseUrl ?? '').trim().replace(/\/+$/, '');
  const model = (draft?.model ?? baseCfg?.model ?? '').trim();
  const apiKey = resolveApiKeyWithFallback(draft?.apiKey, savedKey);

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
                  image_url: { url: `data:image/png;base64,${MINIMAL_1X1_PNG_BASE64}` },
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
