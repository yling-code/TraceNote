import { z } from 'zod';
import { PROVIDER_PRESETS } from '../types/constants.js';
import {
  AppConfigSchema,
  ModelProfileSchema,
  ProviderConfigSchema,
  type AppConfig,
  type ModelProfile,
  type ProviderConfig,
  type ProviderPreset,
} from '../types/schemas.js';
import { isMaskedApiKey, maskApiKey } from '../utils/text-utils.js';
import { FSStore, ValidationError, readJsonIfExists, writeJsonAtomic } from './fs-store.js';

const MAX_MODEL_PROFILES = 20;

const maskKey = maskApiKey;

export function normalizeBaseUrlForCompare(raw?: string): string {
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

function maskProvider(cfg: ProviderConfig | null): ProviderConfig | null {
  return cfg ? { ...cfg, apiKey: maskKey(cfg.apiKey) } : null;
}

function maskVlm(vlm: ProviderConfig | 'same' | null): ProviderConfig | 'same' | null {
  return vlm && vlm !== 'same' ? { ...vlm, apiKey: maskKey(vlm.apiKey) } : vlm;
}

function cloneProvider(cfg: ProviderConfig | null): ProviderConfig | null {
  return cfg ? { ...cfg, pricing: { ...cfg.pricing } } : null;
}

function cloneVlm(vlm: ProviderConfig | 'same' | null): ProviderConfig | 'same' | null {
  return vlm && vlm !== 'same' ? cloneProvider(vlm) : vlm;
}

/**
 * Security red line: only backfill a masked (`****`) API key when the existing stored
 * provider belongs to the SAME owner (same top-level slot or same `profile.id`) AND
 * shares the exact same normalized `baseUrl`. Otherwise clear to `''` so tampering
 * `baseUrl` or forging a new profile ID can NEVER exfiltrate an old stored secret.
 */
function resolveMaskedProvider(
  incoming: ProviderConfig,
  existingSameOwner: ProviderConfig | null,
  forceVision: boolean,
): ProviderConfig {
  const rawKey = typeof incoming.apiKey === 'string' ? incoming.apiKey : '';
  let resolvedKey = rawKey;
  if (isMaskedApiKey(rawKey)) {
    const sameBase =
      Boolean(existingSameOwner) &&
      normalizeBaseUrlForCompare(incoming.baseUrl) !== '' &&
      normalizeBaseUrlForCompare(incoming.baseUrl) ===
        normalizeBaseUrlForCompare(existingSameOwner!.baseUrl);
    resolvedKey = sameBase ? existingSameOwner!.apiKey : '';
  }
  return ProviderConfigSchema.parse({
    ...incoming,
    ...(forceVision ? { supportsVision: true } : {}),
    apiKey: resolvedKey,
  });
}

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
      demoDismissed: file.demoDismissed ?? false,
      profiles: file.profiles ?? [],
      activeProfileId: file.activeProfileId?.trim() || undefined,
    });
  }

  async save(patch: Partial<AppConfig>): Promise<AppConfig> {
    return this.store.withConfigLock(() => this.saveUnlocked(patch));
  }

  /**
   * Perform read-modify-write on `config.json`. Caller MUST hold `this.store.withConfigLock(...)`.
   */
  async saveUnlocked(patch: Partial<AppConfig>): Promise<AppConfig> {
    try {
      const ex =
        (await readJsonIfExists(this.store.configPath(), AppConfigSchema)) ??
        AppConfigSchema.parse({});
      const exProfiles = ex.profiles ?? [];
      const exProfilesById = new Map(exProfiles.map((p) => [p.id, p]));
      const now = new Date().toISOString();

      // 1. Merge & validate profiles[] with strict same-id + same-baseUrl masked key backfill
      let nextProfiles: ModelProfile[] = exProfiles;
      if (patch.profiles !== undefined) {
        if (!Array.isArray(patch.profiles)) {
          throw new ValidationError('profiles 必须为数组');
        }
        if (patch.profiles.length > MAX_MODEL_PROFILES) {
          throw new ValidationError(`最多支持保存 ${MAX_MODEL_PROFILES} 套模型配置方案`);
        }
        const seenIds = new Set<string>();
        nextProfiles = patch.profiles.map((raw) => {
          if (!raw || typeof raw !== 'object') {
            throw new ValidationError('无效的模型配置方案条目');
          }
          const pre = ModelProfileSchema.parse({
            ...raw,
            updatedAt:
              typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
                ? raw.updatedAt.trim()
                : now,
          });
          if (seenIds.has(pre.id)) {
            throw new ValidationError(`模型配置方案 ID 重复：${pre.id}`);
          }
          seenIds.add(pre.id);

          const prev = exProfilesById.get(pre.id);
          const resolvedLlm =
            pre.llm === null ? null : resolveMaskedProvider(pre.llm, prev?.llm ?? null, false);
          const resolvedVlm =
            pre.vlm === null || pre.vlm === 'same'
              ? pre.vlm
              : resolveMaskedProvider(
                  pre.vlm,
                  prev?.vlm && prev.vlm !== 'same' ? prev.vlm : null,
                  true,
                );
          return ModelProfileSchema.parse({
            ...pre,
            llm: resolvedLlm,
            vlm: resolvedVlm,
          });
        });
      }

      // 2. Resolve activeProfileId (validate existence; clear if active profile was deleted)
      const profilesById = new Map(nextProfiles.map((p) => [p.id, p]));
      let nextActiveProfileId: string | undefined = ex.activeProfileId?.trim() || undefined;
      const explicitProfileSwitch =
        'activeProfileId' in patch &&
        (patch.activeProfileId as string | null | undefined) !== undefined;
      if ('activeProfileId' in patch) {
        const rawActive = patch.activeProfileId as string | null | undefined;
        if (rawActive === null || rawActive === undefined || String(rawActive).trim() === '') {
          nextActiveProfileId = undefined;
        } else {
          const trimmedId = String(rawActive).trim();
          if (!profilesById.has(trimmedId)) {
            throw new ValidationError(`模型配置方案不存在：${trimmedId}`);
          }
          nextActiveProfileId = trimmedId;
        }
      } else if (nextActiveProfileId && !profilesById.has(nextActiveProfileId)) {
        nextActiveProfileId = undefined;
      }

      // 3. Resolve active top-level llm / vlm
      const activeProfile = nextActiveProfileId ? profilesById.get(nextActiveProfileId) : undefined;
      const switchedToAnotherProfile =
        explicitProfileSwitch &&
        Boolean(activeProfile) &&
        nextActiveProfileId !== (ex.activeProfileId?.trim() || undefined);
      const shouldSyncFromProfile =
        Boolean(activeProfile) &&
        ((explicitProfileSwitch && patch.llm === undefined && patch.vlm === undefined) ||
          switchedToAnotherProfile ||
          (patch.profiles !== undefined && patch.llm === undefined && patch.vlm === undefined));

      let llm: ProviderConfig | null = ex.llm;
      let vlm: ProviderConfig | 'same' | null = ex.vlm;

      if (shouldSyncFromProfile && activeProfile) {
        llm = cloneProvider(activeProfile.llm);
        vlm = cloneVlm(activeProfile.vlm);
      } else {
        if (patch.llm !== undefined) {
          llm = patch.llm === null ? null : resolveMaskedProvider(patch.llm, ex.llm, false);
        }
        if (patch.vlm !== undefined) {
          if (patch.vlm === null || patch.vlm === 'same') {
            vlm = patch.vlm;
          } else {
            const prevVlm = ex.vlm && ex.vlm !== 'same' ? ex.vlm : null;
            vlm = resolveMaskedProvider(patch.vlm, prevVlm, true);
          }
        }
      }

      const merged = AppConfigSchema.parse({
        llm,
        vlm,
        pdftoppmPath:
          patch.pdftoppmPath !== undefined
            ? patch.pdftoppmPath.trim() || undefined
            : ex.pdftoppmPath,
        demoDismissed:
          patch.demoDismissed !== undefined
            ? Boolean(patch.demoDismissed)
            : (ex.demoDismissed ?? false),
        profiles: nextProfiles,
        ...(nextActiveProfileId ? { activeProfileId: nextActiveProfileId } : {}),
      });
      await writeJsonAtomic(this.store.configPath(), merged);
      return merged;
    } catch (err) {
      if (err instanceof ValidationError) throw err;
      if (err instanceof z.ZodError) {
        const issue = err.issues[0];
        throw new ValidationError(
          `配置校验失败${issue?.path?.length ? `（${issue.path.join('.')}）` : ''}：${issue?.message ?? err.message}`,
        );
      }
      throw err;
    }
  }

  mask(cfg: AppConfig): AppConfig {
    return {
      ...cfg,
      llm: maskProvider(cfg.llm),
      vlm: maskVlm(cfg.vlm),
      profiles: (cfg.profiles ?? []).map((p) => ({
        ...p,
        llm: maskProvider(p.llm),
        vlm: maskVlm(p.vlm),
      })),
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
