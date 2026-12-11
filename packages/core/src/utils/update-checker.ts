import { APP_VERSION, TRACENOTE_REPO } from '../types/constants.js';

export type AppRuntimeMode = 'portable' | 'source' | 'docker';

export interface UpdatePortableAsset {
  name: string;
  downloadUrl: string;
  sizeBytes?: number;
}

export interface UpdateCheckResult {
  ok: boolean;
  checkedAt: string;
  currentVersion: string;
  latestVersion?: string;
  hasUpdate: boolean;
  runtimeMode: AppRuntimeMode;
  releaseName?: string;
  releaseUrl: string;
  publishedAt?: string;
  notes?: string;
  portableAsset?: UpdatePortableAsset;
  error?: string;
  hint?: string;
}

export interface UpdateCheckOptions {
  currentVersion?: string;
  repo?: string;
  runtimeMode?: AppRuntimeMode;
  timeoutMs?: number;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const MAX_RELEASE_NOTES_CHARS = 2400;

export function normalizeVersionString(raw: string): string {
  return raw.trim().replace(/^[vV]/, '');
}

export function parseSemver(raw: string): ParsedSemver | null {
  const clean = normalizeVersionString(raw);
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.').filter(Boolean) : [],
  };
}

/**
 * Compare two SemVer strings (`v0.3.2` vs `0.3.3`).
 * Returns -1 if a < b, 0 if equal (or unparseable), 1 if a > b.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia) ? Number(ia) : null;
    const nb = /^\d+$/.test(ib) ? Number(ib) : null;
    if (na !== null && nb !== null) return na < nb ? -1 : 1;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

export function isSafeGithubReleaseUrl(url: string, repo: string = TRACENOTE_REPO): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
      return false;
    }
    const prefix = `/${repo.toLowerCase()}/`;
    return parsed.pathname.toLowerCase().startsWith(prefix);
  } catch {
    return false;
  }
}

interface GithubReleaseAssetRaw {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface GithubReleasePayloadRaw {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  body?: unknown;
  assets?: unknown;
}

function trimReleaseNotes(body: unknown): string | undefined {
  if (typeof body !== 'string') return undefined;
  const cleaned = body.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= MAX_RELEASE_NOTES_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_RELEASE_NOTES_CHARS).trimEnd()}\n…`;
}

function pickPortableAsset(assets: unknown, repo: string): UpdatePortableAsset | undefined {
  if (!Array.isArray(assets)) return undefined;
  const normalized: UpdatePortableAsset[] = [];
  for (const item of assets as GithubReleaseAssetRaw[]) {
    if (typeof item?.name !== 'string' || typeof item?.browser_download_url !== 'string') continue;
    if (!isSafeGithubReleaseUrl(item.browser_download_url, repo)) continue;
    normalized.push({
      name: item.name,
      downloadUrl: item.browser_download_url,
      sizeBytes:
        typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : undefined,
    });
  }
  return (
    normalized.find((a) => /windows-portable.*\.zip$/i.test(a.name)) ??
    normalized.find((a) => /\.zip$/i.test(a.name))
  );
}

/**
 * Manual on-demand update checker against GitHub Latest Release.
 * Never throws on network or HTTP errors; returns structured status + friendly hints.
 */
export async function checkForUpdates(
  options: UpdateCheckOptions = {},
): Promise<UpdateCheckResult> {
  const checkedAt = new Date().toISOString();
  const repo = options.repo?.trim() || TRACENOTE_REPO;
  const currentVersion = normalizeVersionString(options.currentVersion ?? APP_VERSION);
  const runtimeMode: AppRuntimeMode = options.runtimeMode ?? 'source';
  const fallbackReleaseUrl = `https://github.com/${repo}/releases`;
  const apiUrl = options.apiUrl ?? `https://api.github.com/repos/${repo}/releases/latest`;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      checkedAt,
      currentVersion,
      hasUpdate: false,
      runtimeMode,
      releaseUrl: fallbackReleaseUrl,
      error: '当前运行环境不支持网络请求。',
      hint: '请直接打开 GitHub Releases 页面查看最新版本。',
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(apiUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `TraceNote/${currentVersion}`,
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      let hint = '请稍后重试，或直接打开 GitHub Releases 页面查看最新版本。';
      if (res.status === 403 || res.status === 429) {
        hint = 'GitHub API 访问频率受限，可直接点击下方链接前往 Releases 页面查看。';
      } else if (res.status === 404) {
        hint = '仓库尚未发布正式 Release，请稍后再试或查看提交记录。';
      }
      return {
        ok: false,
        checkedAt,
        currentVersion,
        hasUpdate: false,
        runtimeMode,
        releaseUrl: fallbackReleaseUrl,
        error: `GitHub Releases 查询失败（HTTP ${res.status}）`,
        hint,
      };
    }

    const data = (await res.json()) as GithubReleasePayloadRaw;
    const rawTag = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
    const latestVersion = normalizeVersionString(rawTag);
    if (!latestVersion || !parseSemver(latestVersion)) {
      return {
        ok: false,
        checkedAt,
        currentVersion,
        hasUpdate: false,
        runtimeMode,
        releaseUrl: fallbackReleaseUrl,
        error: '未能解析远端版本号格式。',
        hint: '请直接打开 GitHub Releases 页面核对最新版本。',
      };
    }

    const releaseUrl =
      typeof data.html_url === 'string' && isSafeGithubReleaseUrl(data.html_url, repo)
        ? data.html_url
        : fallbackReleaseUrl;

    const hasUpdate = compareSemver(currentVersion, latestVersion) < 0;
    const releaseName =
      typeof data.name === 'string' && data.name.trim() ? data.name.trim() : `v${latestVersion}`;
    const publishedAt =
      typeof data.published_at === 'string' && data.published_at.trim()
        ? data.published_at.trim()
        : undefined;

    return {
      ok: true,
      checkedAt,
      currentVersion,
      latestVersion,
      hasUpdate,
      runtimeMode,
      releaseName,
      releaseUrl,
      publishedAt,
      notes: trimReleaseNotes(data.body),
      portableAsset: pickPortableAsset(data.assets, repo),
    };
  } catch (err) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || /timeout/i.test(err.message));
    return {
      ok: false,
      checkedAt,
      currentVersion,
      hasUpdate: false,
      runtimeMode,
      releaseUrl: fallbackReleaseUrl,
      error: isAbort
        ? `连接 GitHub 超时（>${Math.round(timeoutMs / 1000)} 秒）`
        : err instanceof Error
          ? err.message
          : String(err),
      hint: '无法连接 GitHub（可能需要网络代理或稍后重试），也可直接前往 Releases 页面查看。',
    };
  }
}
