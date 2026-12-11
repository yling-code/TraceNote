import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  ensureBootstrapped,
  getShutdownToken,
  isLocalShutdownEnabled,
  jsonError,
  readonlyDemoForbidden,
  resolveWebDataDir,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function extractHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end >= 0 ? trimmed.slice(0, end + 1) : '';
  }
  const colon = trimmed.indexOf(':');
  return colon >= 0 ? trimmed.slice(0, colon) : trimmed;
}

function timingSafeTokenMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

async function clearOwnPidFile(pidFile: string): Promise<void> {
  try {
    const raw = (await fs.readFile(pidFile, 'utf8')).trim();
    let recordedPid: number | null = null;
    let recordedServerPid: number | null = null;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { pid?: unknown; serverPid?: unknown };
      if (typeof parsed.pid === 'number') recordedPid = parsed.pid;
      if (typeof parsed.serverPid === 'number') recordedServerPid = parsed.serverPid;
    } else {
      const n = Number(raw.split(/\s+/)[0]);
      if (Number.isInteger(n) && n > 0) recordedPid = n;
    }
    if (
      (recordedPid === null && recordedServerPid === null) ||
      recordedPid === process.pid ||
      recordedServerPid === process.pid
    ) {
      await fs.rm(pidFile, { force: true }).catch(() => undefined);
    }
  } catch {
    /* ignore missing pid file */
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = readonlyDemoForbidden();
  if (blocked) return blocked;

  if (!isLocalShutdownEnabled()) {
    return NextResponse.json(
      {
        error: '当前运行环境未启用本地停服接口（仅便携版或本地静默启动器托管模式下可用）。',
        code: 'SHUTDOWN_DISABLED',
      },
      { status: 403 },
    );
  }

  // 1. Validate Host is strictly localhost (mitigates DNS rebinding & LAN exposure)
  const explicitHost = req.headers.get('host')?.trim();
  let effectiveHost = explicitHost || '';
  if (!effectiveHost) {
    try {
      effectiveHost = new URL(req.url).host;
    } catch {
      effectiveHost = '';
    }
  }
  const hostname = extractHostname(effectiveHost);
  if (!LOCAL_HOSTS.has(hostname)) {
    return NextResponse.json(
      { error: '仅允许本机回环地址访问停服接口。', code: 'FORBIDDEN_HOST' },
      { status: 403 },
    );
  }

  // 2. Validate browser Origin & Sec-Fetch-Site headers (mitigates cross-site / no-cors CSRF)
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return NextResponse.json(
      {
        error: '拒绝跨站停服请求（Sec-Fetch-Site 必须为 same-origin）。',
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
    const originHost = extractHostname(originUrl.host);
    if (
      !LOCAL_HOSTS.has(originHost) ||
      (effectiveHost && originUrl.host.toLowerCase() !== effectiveHost.toLowerCase())
    ) {
      return NextResponse.json(
        { error: '拒绝跨源停服请求（Origin 与本机 Host 不匹配）。', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }
  }

  // 3. Validate ephemeral per-boot shutdown token (cannot be guessed or sent via no-cors POST)
  const expectedToken = getShutdownToken();
  const providedToken = req.headers.get('x-tracenote-shutdown-token')?.trim() ?? '';
  if (!expectedToken || !timingSafeTokenMatch(expectedToken, providedToken)) {
    return NextResponse.json(
      { error: '停服凭证无效或缺失。', code: 'INVALID_SHUTDOWN_TOKEN' },
      { status: 403 },
    );
  }

  try {
    // 4. Guard against interrupting active build jobs or locked course mutations
    const svc = await ensureBootstrapped();
    const { activeJobs, lockedCourseIds } = await svc.getActiveWorkStatus();
    if (activeJobs.length > 0 || lockedCourseIds.length > 0) {
      return NextResponse.json(
        {
          error:
            '当前仍有正在进行的构建或课程写入任务，请等待完成或先取消任务后再停止本地服务，以免产生半成品数据。',
          code: 'ACTIVE_JOB_RUNNING',
          activeJobs: activeJobs.map((j) => ({ id: j.id, courseId: j.courseId, status: j.status })),
          lockedCourseIds,
        },
        { status: 409 },
      );
    }

    const pidFile = path.join(resolveWebDataDir(), 'server.pid');
    await clearOwnPidFile(pidFile);

    const isTestEnv =
      Boolean(process.env.VITEST) ||
      process.env.NODE_ENV === 'test' ||
      process.env.TRACENOTE_NO_SELF_EXIT === '1';

    if (!isTestEnv) {
      const timer = setTimeout(() => {
        process.exit(0);
      }, 250);
      timer.unref();
    }

    return NextResponse.json({
      ok: true,
      stopping: true,
      pid: process.pid,
      message: '溯记本地服务正在安全停止，您可以关闭当前窗口。',
    });
  } catch (err) {
    return jsonError(err);
  }
}
