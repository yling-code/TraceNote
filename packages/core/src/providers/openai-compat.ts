import type { ProviderConfig } from '../types/schemas.js';
import type {
  LLMProvider, TextCompletionRequest, TextCompletionResponse,
  VLMProvider, VisionOcrRequest, VisionOcrResponse,
} from './types.js';

interface OpenAIChatResp {
  model?: string;
  choices?: Array<{ message?: { content?: string | Array<{ text?: string }> }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

const readMsg = (c?: string | Array<{ text?: string }>) =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('\n') : '';

async function sleepAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Aborted');
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new Error('Aborted')); };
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

  private async postChat(body: Record<string, unknown>, signal?: AbortSignal): Promise<OpenAIChatResp> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('Request timeout')), this.config.timeoutMs);
      const forward = () => ctrl.abort(signal?.reason ?? new Error('Aborted'));
      signal?.addEventListener('abort', forward, { once: true });
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.apiKey}` },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        const text = await res.text();
        if (res.ok) return JSON.parse(text) as OpenAIChatResp;
        if ((res.status === 429 || res.status >= 500) && attempt < 3) {
          await sleepAbort(Math.min(8000, 600 * 2 ** attempt), signal);
          continue;
        }
        throw new Error(`Provider HTTP ${res.status} (${this.config.model}): ${text.slice(0, 300)}`);
      } catch (err) {
        if (signal?.aborted || attempt === 3) throw err;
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
      model: this.config.model, temperature: req.temperature ?? 0.2,
      max_tokens: Math.min(req.maxOutputTokens, this.config.maxOutputTokens),
      messages: [{ role: 'system', content: req.systemPrompt }, { role: 'user', content: req.userPrompt }],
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
      content, model: data.model || this.config.model,
      finishReason: data.choices?.[0]?.finish_reason ?? 'stop',
      inputTokens, outputTokens,
      estimatedCost: Math.round(((inputTokens / 1e6) * p.inputPerMTok + (outputTokens / 1e6) * p.outputPerMTok) * 10000) / 10000,
      currency: p.currency,
    };
  }

  async ocrPage(req: VisionOcrRequest): Promise<VisionOcrResponse> {
    const data = await this.postChat({
      model: this.config.model, temperature: 0.1, max_tokens: Math.min(4096, this.config.maxOutputTokens),
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: req.prompt ?? '请精确识别本页讲义全部文字与数学公式，公式使用标准 LaTeX（$...$ / $$...$$），按原顺序输出纯文本，严禁编造。' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${req.pngBuffer.toString('base64')}` } },
        ],
      }],
    }, req.signal);
    const text = readMsg(data.choices?.[0]?.message?.content).trim();
    return {
      text, model: data.model || this.config.model,
      inputTokens: data.usage?.prompt_tokens ?? 1200,
      outputTokens: data.usage?.completion_tokens ?? Math.ceil(text.length / 1.6),
    };
  }
}
