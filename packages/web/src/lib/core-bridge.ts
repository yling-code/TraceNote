import { NextResponse } from 'next/server';
import { CourseNotesError, CourseNotesService, resolveDefaultDataDir } from '@course-notes/core';

const g = globalThis as typeof globalThis & {
  __cnSvc?: { dir: string; svc: CourseNotesService };
  __cnBoot?: Map<string, Promise<void>>;
};

export function getService(): CourseNotesService {
  const dir = resolveDefaultDataDir();
  if (!g.__cnSvc || g.__cnSvc.dir !== dir) {
    g.__cnSvc = { dir, svc: new CourseNotesService({ dataDir: dir }) };
  }
  return g.__cnSvc.svc;
}

export async function ensureBootstrapped(): Promise<CourseNotesService> {
  const svc = getService();
  const dir = resolveDefaultDataDir();
  g.__cnBoot ??= new Map();
  let pending = g.__cnBoot.get(dir);
  if (!pending) {
    pending = (async () => {
      await svc.ensureDemoCourse();
      await svc.resumeInterruptedJobs({ autoResume: true, awaitCompletion: false });
    })().catch((err) => {
      g.__cnBoot?.delete(dir);
      throw err;
    });
    g.__cnBoot.set(dir, pending);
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
