import os from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { CourseNotesError, CourseNotesService, resolveDefaultDataDir } from '@course-notes/core';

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
  const msg = err instanceof Error ? err.message : String(err);
  return NextResponse.json({ error: msg }, { status: fallback });
}
