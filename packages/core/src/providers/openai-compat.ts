import { sniffSlideImageFormat } from '../parsers/pptx-parser.js';
import { UpstreamProviderError } from '../storage/fs-store.js';
import { VLM_OCR_DEFAULT_PROMPT } from '../types/constants.js';
import type { ProviderConfig } from '../types/schemas.js';
import type {
  LLMProvider,
  TextCompletionRequest,
  TextCompletionResponse,
  VLMProvider,
  VisionOcrRequest,
  VisionOcrResponse,
} from './types.js';

interface OpenAIChatResp {
  model?: string;
  choices?: Array<{
    message?: { content?: string | Array<{ text?: string }> };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

class ProviderRequestError extends UpstreamProviderError {
  constructor(
    message: string,
    retryable: boolean,
    readonly status?: number,
  ) {
    super(message, retryable, status);
    this.name = 'ProviderRequestError';
  }
}

const readMsg = (c?: string | Array<{ text?: string }>) =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('\n') : '';

async function sleepAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Aborted');
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class OpenAICompatProvider implements LLMProvider, VLMProvider {
  readonly modelName: string;
  private readonly baseUrl: string;

  constructor(private readonly config: ProviderConfig) {
    this.modelName = config.model;
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
  }

  private async postChat(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<OpenAIChatResp> {
    const maxAttempts = 3;
    let timeoutRetries = 0;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort(new Error('Request timeout'));
      }, this.config.timeoutMs);
      const forward = () => ctrl.abort(signal?.reason ?? new Error('Aborted'));
      signal?.addEventListener('abort', forward, { once: true });
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        const text = await res.text();
        if (res.ok) return JSON.parse(text) as OpenAIChatResp;
        const retryable = res.status === 429 || res.status >= 500;
        const err = new ProviderRequestError(
          `Provider HTTP ${res.status} (${this.config.model}): ${text.slice(0, 300)}`,
          retryable,
          res.status,
        );
        if (!retryable || attempt >= maxAttempts - 1) throw err;
        await sleepAbort(Math.min(8000, 600 * 2 ** attempt), signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err instanceof ProviderRequestError && !err.retryable) throw err;
        if (timedOut) {
          timeoutRetries++;
          if (timeoutRetries > 1 || attempt >= maxAttempts - 1) throw err;
        } else if (attempt >= maxAttempts - 1) {
          throw err;
        }
        await sleepAbort(600 * 2 ** attempt, signal);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', forward);
      }
    }
    throw new Error('Unreachable');
  }

  async completeJson(req: TextCompletionRequest): Promise<TextCompletionResponse> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      temperature: req.temperature ?? 0.2,
      max_tokens: Math.min(req.maxOutputTokens, this.config.maxOutputTokens),
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
    };
    if (req.jsonMode === 'json_object' && this.config.jsonMode === 'json_object') {
      body.response_format = { type: 'json_object' };
    }
    const data = await this.postChat(body, req.signal);
    const content = readMsg(data.choices?.[0]?.message?.content);
    const inputTokens = data.usage?.prompt_tokens ?? Math.ceil(req.userPrompt.length / 1.6);
    const outputTokens = data.usage?.completion_tokens ?? Math.ceil(content.length / 1.6);
    const p = this.config.pricing;
    return {
      content,
      model: data.model || this.config.model,
      finishReason: data.choices?.[0]?.finish_reason ?? 'stop',
      inputTokens,
      outputTokens,
      estimatedCost:
        Math.round(
          ((inputTokens / 1e6) * p.inputPerMTok + (outputTokens / 1e6) * p.outputPerMTok) * 10000,
        ) / 10000,
      currency: p.currency,
    };
  }

  async ocrPage(req: VisionOcrRequest): Promise<VisionOcrResponse> {
    const allBuffers = [req.pngBuffer, ...(req.extraPngBuffers ?? [])];
    const pageCount = allBuffers.length;
    const messages: Array<Record<string, unknown>> = [];
    if (req.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: req.systemPrompt.trim() });
    }
    messages.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: req.prompt ?? VLM_OCR_DEFAULT_PROMPT,
        },
        ...allBuffers.map((buf) => {
          const mime = sniffSlideImageFormat(buf)?.mimeType ?? 'image/png';
          return {
            type: 'image_url',
            image_url: { url: `data:${mime};base64,${buf.toString('base64')}` },
          };
        }),
      ],
    });
    const data = await this.postChat(
      {
        model: this.config.model,
        temperature: 0.1,
        max_tokens: Math.min(6144, this.config.maxOutputTokens),
        messages,
      },
      req.signal,
    );
    const finishReason = data.choices?.[0]?.finish_reason ?? 'stop';
    if (finishReason === 'length') {
      throw new ProviderRequestError(
        `VLM 识图输出触发长度截断 (finish_reason=length，模型 ${this.config.model}，第 ${req.page} 页)，已拒绝落盘半截文本`,
        false,
      );
    }
    const text = readMsg(data.choices?.[0]?.message?.content).trim();
    const inputTokens = data.usage?.prompt_tokens ?? 1200 * pageCount;
    const outputTokens = data.usage?.completion_tokens ?? Math.ceil(text.length / 1.6);
    const p = this.config.pricing;
    const tokenCost = (inputTokens / 1e6) * p.inputPerMTok + (outputTokens / 1e6) * p.outputPerMTok;
    const imageCost = pageCount * (p.imagePerPage ?? 0);
    const estimatedCost = Math.round((tokenCost + imageCost) * 10000) / 10000;
    return {
      text,
      model: data.model || this.config.model,
      finishReason,
      inputTokens,
      outputTokens,
      estimatedCost,
      currency: p.currency,
    };
  }
}
