import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { CourseNotesService } from '@course-notes/core';

const g = globalThis as typeof globalThis & {
  __cnSvc?: { dir: string; svc: CourseNotesService };
  __cnBoot?: Map<string, Promise<void>>;
};

export function resolveDataDir(): string {
  if (process.env.COURSE_NOTES_DATA_DIR?.trim()) return path.resolve(process.env.COURSE_NOTES_DATA_DIR.trim());
  const cwd = process.cwd();
  const root = path.resolve(cwd, '..', '..');
  return path.basename(cwd) === 'web' && fs.existsSync(path.join(root, 'pnpm-workspace.yaml')) ? path.join(root, 'data') : path.join(cwd, 'data');
}

export function getService(): CourseNotesService {
  const dir = resolveDataDir();
  if (!g.__cnSvc || g.__cnSvc.dir !== dir) g.__cnSvc = { dir, svc: new CourseNotesService({ dataDir: dir }) };
  return g.__cnSvc.svc;
}

export async function ensureBootstrapped(): Promise<CourseNotesService> {
  const svc = getService();
  const dir = resolveDataDir();
  g.__cnBoot ??= new Map();
  let p = g.__cnBoot.get(dir);
  if (!p) {
    p = (async () => {
      await svc.ensureDemoCourse();
      await svc.resumeInterruptedJobs({ autoResume: true, awaitCompletion: false });
    })().catch((err) => { g.__cnBoot?.delete(dir); throw err; });
    g.__cnBoot.set(dir, p);
  }
  await p;
  return svc;
}

export function jsonError(err: unknown, fallback = 500): NextResponse {
  const msg = err instanceof Error ? err.message : String(err);
  const status = msg.includes('不存在') ? 404 : /不能为空|至少上传|只读|尚无|请先|不支持/.test(msg) ? 400 : fallback;
  return NextResponse.json({ error: msg }, { status });
}
