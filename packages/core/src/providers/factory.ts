import { resolveEffectiveLlm, resolveEffectiveVlm } from '../storage/config-store.js';
import type { AppConfig } from '../types/schemas.js';
import { MockProvider, type MockProviderOptions } from './mock-provider.js';
import { OpenAICompatProvider } from './openai-compat.js';
import type { LLMProvider, VLMProvider } from './types.js';

export interface ProviderBundle {
  llm: LLMProvider;
  vlm: VLMProvider | null;
  concurrency: number;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
}

export function createProviders(
  config: AppConfig,
  options?: {
    useMock?: boolean;
    mockVlm?: boolean;
    mockOptions?: MockProviderOptions;
  },
): ProviderBundle {
  if (options?.useMock) {
    const mock = new MockProvider(options.mockOptions);
    // In mock mode, allow VLM only if explicitly requested or VLM is configured in config
    const enableVlm = options.mockVlm ?? resolveEffectiveVlm(config) !== null;
    return {
      llm: mock,
      vlm: enableVlm ? mock : null,
      concurrency: 1,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
    };
  }

  const llmCfg = resolveEffectiveLlm(config);
  if (!llmCfg) {
    throw new Error(
      '尚未配置文本 LLM API Key。请先在设置页或 .env 中配置（如 DeepSeek），或使用 --mock 离线运行。',
    );
  }
  const vlmCfg = resolveEffectiveVlm(config);
  const llm = new OpenAICompatProvider(llmCfg);
  const vlm = vlmCfg ? new OpenAICompatProvider(vlmCfg) : null;

  return {
    llm,
    vlm,
    concurrency: llmCfg.concurrency,
    jsonMode: llmCfg.jsonMode,
    maxOutputTokens: llmCfg.maxOutputTokens,
  };
}
