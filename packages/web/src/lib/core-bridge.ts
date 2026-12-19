import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  CourseNotesError,
  CourseNotesService,
  resolveDefaultDataDir,
  type AppRuntimeMode,
} from '@course-notes/core';
import { cleanupStaleUploadTempFiles } from './course-upload';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function extractHostname(hostValue: string): string {
  const trimmed = hostValue.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end >= 0 ? trimmed.slice(0, end + 1) : '';
  }
  const colon = trimmed.indexOf(':');
  return colon >= 0 ? trimmed.slice(0, colon) : trimmed;
}

function normalizeHostForProtocol(host: string, protocol: string): string {
  const lower = host.trim().toLowerCase();
  if (protocol === 'http:' && lower.endsWith(':80')) return lower.slice(0, -3);
  if (protocol === 'https:' && lower.endsWith(':443')) return lower.slice(0, -4);
  return lower;
}

function extractEffectiveHost(req: Request): string {
  const explicitHost = req.headers.get('host')?.trim();
  if (explicitHost) return explicitHost.toLowerCase();
  try {
    return new URL(req.url).host.toLowerCase();
  } catch {
    return '';
  }
}

export type MutationContentTypeMode = 'json' | 'json-or-multipart' | 'optional-json' | 'any';

/**
 * Cross-site (CSRF / Origin / Referer / Sec-Fetch-Site / Host / Content-Type) guard for all
 * mutating API endpoints and sensitive probes such as `/api/config/test` (P1-1).
 */
export function assertSameOriginRequest(
  req: Request,
  opts?: { contentType?: MutationContentTypeMode },
): NextResponse | null {
  const effectiveHost = extractEffectiveHost(req);
  if (!effectiveHost || /\s/.test(effectiveHost)) {
    return NextResponse.json(
      { error: '无效的 Host 请求头。', code: 'FORBIDDEN_HOST' },
      { status: 403 },
    );
  }

  // Mitigate DNS rebinding when running in local-launcher / portable loopback-only mode
  const isLoopbackManaged =
    process.env.TRACENOTE_PORTABLE?.trim() === '1' ||
    process.env.TRACENOTE_LOCAL_LAUNCHER?.trim() === '1';
  if (isLoopbackManaged && process.env.TRACENOTE_ALLOW_REMOTE_HOST?.trim() !== '1') {
    const hostname = extractHostname(effectiveHost);
    if (!LOCAL_HOSTS.has(hostname)) {
      return NextResponse.json(
        { error: '仅允许本机回环地址访问写入接口。', code: 'FORBIDDEN_HOST' },
        { status: 403 },
      );
    }
  }

  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return NextResponse.json(
      {
        error: '拒绝跨站写入请求（Sec-Fetch-Site 必须为 same-origin）。',
        code: 'FORBIDDEN_ORIGIN',
      },
      { status: 403 },
    );
  }

  const originHeader = req.headers.get('origin')?.trim();
  if (originHeader) {
    let originUrl: URL;
    try {
      originUrl = new URL(originHeader);
    } catch {
      return NextResponse.json(
        { error: '无效的 Origin 请求头。', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }
    const originNorm = normalizeHostForProtocol(originUrl.host, originUrl.protocol);
    const targetNorm = normalizeHostForProtocol(effectiveHost, originUrl.protocol);
    if (
      (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') ||
      originNorm !== targetNorm
    ) {
      return NextResponse.json(
        { error: '拒绝跨源写入请求（Origin 与当前 Host 不匹配）。', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }
  } else {
    const refererHeader = req.headers.get('referer')?.trim();
    if (refererHeader) {
      let refUrl: URL;
      try {
        refUrl = new URL(refererHeader);
      } catch {
        return NextResponse.json(
          { error: '无效的 Referer 请求头。', code: 'FORBIDDEN_ORIGIN' },
          { status: 403 },
        );
      }
      const refNorm = normalizeHostForProtocol(refUrl.host, refUrl.protocol);
      const targetNorm = normalizeHostForProtocol(effectiveHost, refUrl.protocol);
      if ((refUrl.protocol !== 'http:' && refUrl.protocol !== 'https:') || refNorm !== targetNorm) {
        return NextResponse.json(
          {
            error: '拒绝跨源写入请求（Referer 与当前 Host 不匹配）。',
            code: 'FORBIDDEN_ORIGIN',
          },
          { status: 403 },
        );
      }
    }
  }

  const ctMode = opts?.contentType ?? 'any';
  if (ctMode !== 'any') {
    const rawCt = (req.headers.get('content-type') ?? '').trim().toLowerCase();
    const mime = rawCt.split(';')[0]?.trim() ?? '';
    if (ctMode === 'json') {
      if (mime !== 'application/json') {
        return NextResponse.json(
          {
            error: '请求 Content-Type 必须为 application/json。',
            code: 'UNSUPPORTED_MEDIA_TYPE',
          },
          { status: 415 },
        );
      }
    } else if (ctMode === 'optional-json') {
      if (mime && mime !== 'application/json') {
        return NextResponse.json(
          {
            error: '请求 Content-Type 必须为 application/json。',
            code: 'UNSUPPORTED_MEDIA_TYPE',
          },
          { status: 415 },
        );
      }
    } else if (ctMode === 'json-or-multipart') {
      if (mime !== 'application/json' && mime !== 'multipart/form-data') {
        return NextResponse.json(
          {
            error: '请求 Content-Type 必须为 application/json 或 multipart/form-data。',
            code: 'UNSUPPORTED_MEDIA_TYPE',
          },
          { status: 415 },
        );
      }
    }
  }

  return null;
}

/**
 * Read-request Host / cross-origin guard for sensitive local read endpoints such as
 * `GET /api/courses/[id]/bridge/tasks` (mitigates DNS rebinding & cross-site reads).
 */
export function assertSafeReadRequest(req: Request): NextResponse | null {
  const effectiveHost = extractEffectiveHost(req);
  if (!effectiveHost || /\s/.test(effectiveHost)) {
    return NextResponse.json(
      { error: '无效的 Host 请求头。', code: 'FORBIDDEN_HOST' },
      { status: 403 },
    );
  }

  const isLoopbackManaged =
    process.env.TRACENOTE_PORTABLE?.trim() === '1' ||
    process.env.TRACENOTE_LOCAL_LAUNCHER?.trim() === '1';
  if (isLoopbackManaged && process.env.TRACENOTE_ALLOW_REMOTE_HOST?.trim() !== '1') {
    const hostname = extractHostname(effectiveHost);
    if (!LOCAL_HOSTS.has(hostname)) {
      return NextResponse.json(
        { error: '仅允许本机回环地址访问桥接接口。', code: 'FORBIDDEN_HOST' },
        { status: 403 },
      );
    }
  }

  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return NextResponse.json(
      {
        error: '拒绝跨站读取请求（Sec-Fetch-Site 必须为 same-origin）。',
        code: 'FORBIDDEN_ORIGIN',
      },
      { status: 403 },
    );
  }

  const originHeader = req.headers.get('origin')?.trim();
  if (originHeader) {
    let originUrl: URL;
    try {
      originUrl = new URL(originHeader);
    } catch {
      return NextResponse.json(
        { error: '无效的 Origin 请求头。', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }
    const originNorm = normalizeHostForProtocol(originUrl.host, originUrl.protocol);
    const targetNorm = normalizeHostForProtocol(effectiveHost, originUrl.protocol);
    if (
      (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') ||
      originNorm !== targetNorm
    ) {
      return NextResponse.json(
        { error: '拒绝跨源读取请求（Origin 与当前 Host 不匹配）。', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }
  }

  return null;
}

/**
 * Unified mutation guard: checks read-only demo mode FIRST (403 READONLY_DEMO),
 * then validates same-origin CSRF/Host/Content-Type invariants.
 */
export function guardMutationRequest(
  req: Request,
  opts?: { contentType?: MutationContentTypeMode },
): NextResponse | null {
  const demoBlocked = readonlyDemoForbidden();
  if (demoBlocked) return demoBlocked;
  return assertSameOriginRequest(req, opts);
}

const g = globalThis as typeof globalThis & {
  __cnSvc?: { dir: string; readOnly: boolean; svc: CourseNotesService };
  __cnBoot?: Map<string, Promise<void>>;
};

export function isReadOnlyDemoMode(): boolean {
  const flag = process.env.COURSE_NOTES_READONLY_DEMO?.trim().toLowerCase();
  if (flag === '1' || flag === 'true') return true;
  if (flag === '0' || flag === 'false') return false;
  return process.env.VERCEL === '1';
}

export function getShutdownToken(): string | null {
  const token = process.env.TRACENOTE_SHUTDOWN_TOKEN?.trim();
  return token && token.length >= 16 ? token : null;
}

/**
 * Local shutdown route is enabled ONLY when launched by the TraceNote desktop/portable launcher
 * (`TRACENOTE_PORTABLE=1` or `TRACENOTE_LOCAL_LAUNCHER=1`) with an ephemeral per-boot token.
 * Plain Docker / LAN / Vercel / `next start` deployments never expose shutdown.
 */
export function isLocalShutdownEnabled(): boolean {
  if (isReadOnlyDemoMode()) return false;
  const portable = process.env.TRACENOTE_PORTABLE?.trim() === '1';
  const localManaged = process.env.TRACENOTE_LOCAL_LAUNCHER?.trim() === '1';
  return (portable || localManaged) && Boolean(getShutdownToken());
}

export function detectRuntimeMode(): AppRuntimeMode {
  if (process.env.TRACENOTE_PORTABLE?.trim() === '1') return 'portable';
  if (process.env.TRACENOTE_DOCKER?.trim() === '1') return 'docker';
  try {
    if (process.platform !== 'win32' && fs.existsSync('/.dockerenv')) return 'docker';
  } catch {
    /* ignore */
  }
  return 'source';
}

export function resolveWebDataDir(): string {
  const explicit = process.env.COURSE_NOTES_DATA_DIR?.trim();
  if (explicit) return resolveDefaultDataDir();
  if (isReadOnlyDemoMode() || process.env.VERCEL === '1') {
    return path.join(os.tmpdir(), 'tracenote-demo-data');
  }
  return resolveDefaultDataDir();
}

export function readonlyDemoForbidden(): NextResponse | null {
  if (!isReadOnlyDemoMode()) return null;
  return NextResponse.json(
    {
      error: '当前为在线只读演示模式，如需导入自己的 PDF 与配置模型 Key，请在本地运行 TraceNote。',
      code: 'READONLY_DEMO',
    },
    { status: 403 },
  );
}

export function getService(): CourseNotesService {
  const dir = resolveWebDataDir();
  const readOnly = isReadOnlyDemoMode();
  if (!g.__cnSvc || g.__cnSvc.dir !== dir || g.__cnSvc.readOnly !== readOnly) {
    g.__cnSvc = { dir, readOnly, svc: new CourseNotesService({ dataDir: dir, readOnly }) };
  }
  return g.__cnSvc.svc;
}

export async function ensureBootstrapped(): Promise<CourseNotesService> {
  const svc = getService();
  const dir = resolveWebDataDir();
  const readOnly = isReadOnlyDemoMode();
  const bootKey = `${dir}:${readOnly ? 'ro' : 'rw'}`;
  g.__cnBoot ??= new Map();
  let pending = g.__cnBoot.get(bootKey);
  if (!pending) {
    pending = (async () => {
      await svc.ensureDemoCourse();
      if (!readOnly) {
        void cleanupStaleUploadTempFiles().catch(() => undefined);
        void svc.store.cleanupStaleImportingDirs().catch(() => undefined);
        await svc.resumeInterruptedJobs({ autoResume: true, awaitCompletion: false });
      }
    })().catch((err) => {
      g.__cnBoot?.delete(bootKey);
      throw err;
    });
    g.__cnBoot.set(bootKey, pending);
  }
  await pending;
  return svc;
}

export function jsonError(err: unknown, fallback = 500): NextResponse {
  if (err instanceof CourseNotesError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
  }
  if (err instanceof SyntaxError) {
    return NextResponse.json(
      { error: '无效的 JSON 请求体。', code: 'VALIDATION_ERROR' },
      { status: 400 },
    );
  }
  // Never leak raw host filesystem paths, stack traces, or internal Zod/FS details to clients (C-P2-1)
  console.error('[TraceNote API Error]', err);
  const status = fallback >= 500 ? fallback : 500;
  return NextResponse.json(
    { error: '服务内部错误，请查看服务端日志。', code: 'INTERNAL_ERROR' },
    { status },
  );
}
