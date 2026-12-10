import { PROVIDER_PRESETS } from '../types/constants.js';
import {
  AppConfigSchema,
  ProviderConfigSchema,
  type AppConfig,
  type ProviderConfig,
  type ProviderPreset,
} from '../types/schemas.js';
import { FSStore, readJsonIfExists, writeJsonAtomic } from './fs-store.js';

const maskKey = (k: string) => {
  const s = k.trim();
  return !s ? '' : s.length <= 8 ? '****' : `${s.slice(0, 3)}****${s.slice(-4)}`;
};

function envProvider(prefix: 'LLM' | 'VLM'): ProviderConfig | null {
  const apiKey = process.env[`COURSE_NOTES_${prefix}_API_KEY`]?.trim();
  const baseUrl = process.env[`COURSE_NOTES_${prefix}_BASE_URL`]?.trim();
  const model = process.env[`COURSE_NOTES_${prefix}_MODEL`]?.trim();
  const preset = process.env[`COURSE_NOTES_${prefix}_PRESET`]?.trim() as ProviderPreset | undefined;
  const currency = process.env[`COURSE_NOTES_${prefix}_CURRENCY`]?.trim() as
    'CNY' | 'USD' | undefined;
  if (!apiKey && !baseUrl && !model) return null;

  const key =
    preset && preset in PROVIDER_PRESETS ? preset : prefix === 'LLM' ? 'deepseek' : 'qwen';
  const def =
    key in PROVIDER_PRESETS ? PROVIDER_PRESETS[key as keyof typeof PROVIDER_PRESETS] : undefined;
  return ProviderConfigSchema.parse({
    ...def,
    preset: preset ?? def?.preset ?? 'custom',
    baseUrl: baseUrl || def?.baseUrl || 'https://api.deepseek.com/v1',
    apiKey: apiKey ?? '',
    model: model || def?.model || 'deepseek-chat',
    supportsVision: prefix === 'VLM' ? true : (def?.supportsVision ?? false),
    pricing: { ...(def?.pricing ?? {}), ...(currency ? { currency } : {}) },
  });
}

export class ConfigStore {
  constructor(private readonly store: FSStore) {}

  async load(): Promise<AppConfig> {
    const file =
      (await readJsonIfExists(this.store.configPath(), AppConfigSchema)) ??
      AppConfigSchema.parse({});
    const eLlm = envProvider('LLM');
    const eVlmMode = process.env.COURSE_NOTES_VLM_MODE?.trim().toLowerCase();
    const eVlm = envProvider('VLM');

    const llm = eLlm ? { ...eLlm, apiKey: eLlm.apiKey || file.llm?.apiKey || '' } : file.llm;
    const prevVlmKey = file.vlm && file.vlm !== 'same' ? file.vlm.apiKey : '';
    const vlm =
      eVlmMode === 'same'
        ? 'same'
        : eVlmMode === 'none' || eVlmMode === 'off'
          ? null
          : eVlm
            ? { ...eVlm, apiKey: eVlm.apiKey || prevVlmKey }
            : file.vlm;

    return AppConfigSchema.parse({
      llm,
      vlm,
      pdftoppmPath: process.env.COURSE_NOTES_PDFTOPPM_PATH?.trim() ?? file.pdftoppmPath,
    });
  }

  async save(patch: Partial<AppConfig>): Promise<AppConfig> {
    const ex =
      (await readJsonIfExists(this.store.configPath(), AppConfigSchema)) ??
      AppConfigSchema.parse({});
    const llm =
      patch.llm === undefined
        ? ex.llm
        : patch.llm === null
          ? null
          : {
              ...patch.llm,
              apiKey:
                patch.llm.apiKey.includes('****') && ex.llm ? ex.llm.apiKey : patch.llm.apiKey,
            };

    let vlm = ex.vlm;
    if (patch.vlm !== undefined) {
      if (patch.vlm === null || patch.vlm === 'same') vlm = patch.vlm;
      else {
        const prev = ex.vlm && ex.vlm !== 'same' ? ex.vlm.apiKey : '';
        vlm = {
          ...patch.vlm,
          supportsVision: true,
          apiKey: patch.vlm.apiKey.includes('****') ? prev : patch.vlm.apiKey,
        };
      }
    }

    const merged = AppConfigSchema.parse({
      llm,
      vlm,
      pdftoppmPath:
        patch.pdftoppmPath !== undefined ? patch.pdftoppmPath.trim() || undefined : ex.pdftoppmPath,
    });
    await writeJsonAtomic(this.store.configPath(), merged);
    return merged;
  }

  mask(cfg: AppConfig): AppConfig {
    return {
      ...cfg,
      llm: cfg.llm ? { ...cfg.llm, apiKey: maskKey(cfg.llm.apiKey) } : null,
      vlm:
        cfg.vlm && cfg.vlm !== 'same' ? { ...cfg.vlm, apiKey: maskKey(cfg.vlm.apiKey) } : cfg.vlm,
    };
  }
}

export const resolveEffectiveLlm = (cfg: AppConfig): ProviderConfig | null =>
  cfg.llm?.apiKey.trim() ? cfg.llm : null;

export const resolveEffectiveVlm = (cfg: AppConfig): ProviderConfig | null => {
  if (!cfg.vlm) return null;
  if (cfg.vlm === 'same')
    return cfg.llm?.apiKey.trim() ? { ...cfg.llm, supportsVision: true } : null;
  return cfg.vlm.apiKey.trim() ? cfg.vlm : null;
};
