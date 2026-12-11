import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  checkForUpdates,
  compareSemver,
  isSafeGithubReleaseUrl,
} from '../src/shared.js';

describe('Update Checker (SemVer comparison, safe URL validation & GitHub Release parsing)', () => {
  it('keeps APP_VERSION synchronized with workspace package.json versions', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    for (const rel of [
      'package.json',
      'packages/core/package.json',
      'packages/web/package.json',
      'packages/cli/package.json',
    ]) {
      const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8')) as {
        version: string;
      };
      expect(pkg.version, `Version mismatch in ${rel}`).toBe(APP_VERSION);
    }
  });

  it('compares SemVer versions accurately including leading v and prerelease tags', () => {
    expect(compareSemver('0.3.2', '0.3.3')).toBe(-1);
    expect(compareSemver('v0.3.3', '0.3.3')).toBe(0);
    expect(compareSemver('v0.3.10', 'v0.3.9')).toBe(1);
    expect(compareSemver('0.3.3-beta.1', '0.3.3')).toBe(-1);
    expect(compareSemver('0.3.3', '0.3.3-rc.1')).toBe(1);
    expect(compareSemver('0.3.3-beta.2', '0.3.3-beta.10')).toBe(-1);
    expect(compareSemver('not-a-semver', '0.3.3')).toBe(0);
  });

  it('strictly validates GitHub Release URLs against the expected repository', () => {
    expect(
      isSafeGithubReleaseUrl('https://github.com/yling-code/TraceNote/releases/tag/v0.3.4'),
    ).toBe(true);
    expect(
      isSafeGithubReleaseUrl(
        'https://github.com/yling-code/TraceNote/releases/download/v0.3.4/TraceNote-windows-portable-v0.3.4.zip',
      ),
    ).toBe(true);
    expect(isSafeGithubReleaseUrl('http://github.com/yling-code/TraceNote/releases')).toBe(false);
    expect(isSafeGithubReleaseUrl('https://evil.example/yling-code/TraceNote/releases')).toBe(
      false,
    );
    expect(isSafeGithubReleaseUrl('https://github.com/other/repo/releases/tag/v1.0.0')).toBe(false);
    expect(isSafeGithubReleaseUrl('javascript:alert(1)')).toBe(false);
  });

  it('detects available updates, extracts portable zip asset, and strips unsafe URLs', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.4.0',
          name: 'v0.4.0 离线体验升级',
          html_url: 'https://github.com/yling-code/TraceNote/releases/tag/v0.4.0',
          published_at: '2026-12-20T08:00:00Z',
          body: '### 新增\n- 更好的跨章复习视图\n- 修复若干公式渲染细节',
          assets: [
            {
              name: 'malicious.zip',
              browser_download_url: 'https://evil.example/payload.zip',
              size: 123,
            },
            {
              name: 'TraceNote-windows-portable-v0.4.0.zip',
              browser_download_url:
                'https://github.com/yling-code/TraceNote/releases/download/v0.4.0/TraceNote-windows-portable-v0.4.0.zip',
              size: 110 * 1024 * 1024,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res = await checkForUpdates({
      currentVersion: '0.3.3',
      runtimeMode: 'portable',
      fetchImpl: mockFetch,
    });

    expect(res.ok).toBe(true);
    expect(res.hasUpdate).toBe(true);
    expect(res.currentVersion).toBe('0.3.3');
    expect(res.latestVersion).toBe('0.4.0');
    expect(res.runtimeMode).toBe('portable');
    expect(res.releaseUrl).toBe('https://github.com/yling-code/TraceNote/releases/tag/v0.4.0');
    expect(res.notes).toContain('更好的跨章复习视图');
    expect(res.portableAsset?.name).toBe('TraceNote-windows-portable-v0.4.0.zip');
    expect(res.portableAsset?.downloadUrl).toContain('TraceNote-windows-portable-v0.4.0.zip');
  });

  it('reports up-to-date when currentVersion matches or exceeds latest release', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.3.3',
          html_url: 'https://github.com/yling-code/TraceNote/releases/tag/v0.3.3',
          published_at: '2026-12-12T00:00:00Z',
        }),
        { status: 200 },
      );

    const res = await checkForUpdates({
      currentVersion: '0.3.3',
      runtimeMode: 'source',
      fetchImpl: mockFetch,
    });
    expect(res.ok).toBe(true);
    expect(res.hasUpdate).toBe(false);
    expect(res.latestVersion).toBe('0.3.3');
  });

  it('handles HTTP rate limits and network errors gracefully without throwing', async () => {
    const rateLimited = await checkForUpdates({
      currentVersion: '0.3.3',
      fetchImpl: async () => new Response('rate limit', { status: 403 }),
    });
    expect(rateLimited.ok).toBe(false);
    expect(rateLimited.hasUpdate).toBe(false);
    expect(rateLimited.hint).toContain('频率受限');
    expect(rateLimited.releaseUrl).toBe('https://github.com/yling-code/TraceNote/releases');

    const networkFailed = await checkForUpdates({
      currentVersion: '0.3.3',
      fetchImpl: async () => {
        throw new Error('fetch failed');
      },
    });
    expect(networkFailed.ok).toBe(false);
    expect(networkFailed.hasUpdate).toBe(false);
    expect(networkFailed.hint).toContain('无法连接 GitHub');
  });
});
