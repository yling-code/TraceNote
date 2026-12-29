import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CourseNotesService, type MockCallLedgerEntry } from '../src/index.js';
import {
  createSynthetic20PagePdf,
  createSynthetic30MinTranscriptSrt,
} from './fixtures/synthetic-course.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-kr-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length)
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

async function waitFor(fn: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Condition not met within ${ms}ms`);
}

const readLedger = async (p: string): Promise<MockCallLedgerEntry[]> =>
  (await fs.readFile(p, 'utf8'))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as MockCallLedgerEntry);

describe('Crash Recovery & Real Child-Process Kill -> Resume Verification', () => {
  it('hard-kills child CLI mid-build, resumes in a fresh process boot, and executes ZERO duplicate calls for completed chapters', async () => {
    const dir = await mkTmp();
    const dataDir = path.join(dir, 'data'),
      ledgerPath = path.join(dir, 'ledger.jsonl');
    const pdfPath = path.join(dir, 'course-20p.pdf'),
      srtPath = path.join(dir, 'course-30m.srt');
    await Promise.all([
      fs.writeFile(pdfPath, createSynthetic20PagePdf()),
      fs.writeFile(srtPath, createSynthetic30MinTranscriptSrt()),
    ]);

    const cliBin = path.resolve(import.meta.dirname, '../../cli/dist/index.js');
    const child = spawn(
      process.execPath,
      [
        cliBin,
        'build',
        '--title',
        '断点续跑压测',
        '--pdf',
        pdfPath,
        '--transcript',
        srtPath,
        '--mock',
        '--mock-ledger',
        ledgerPath,
        '--mock-delay',
        '220',
        '--data-dir',
        dataDir,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const childPid = child.pid!;
    let exited = false;
    child.on('exit', () => {
      exited = true;
    });

    const reader = new CourseNotesService({ dataDir });
    let courseId = '';
    await waitFor(async () => {
      const list = await reader.listCourses();
      if (!list.length) return false;
      courseId = list[0]!.id;
      const [nf, qf] = await Promise.all([
        fs.readdir(path.join(dataDir, 'courses', courseId, 'artifacts', 'notes')).catch(() => []),
        fs
          .readdir(path.join(dataDir, 'courses', courseId, 'artifacts', 'questions'))
          .catch(() => []),
      ]);
      const nDone = new Set(nf.filter((f) => f.endsWith('.json')));
      const qDone = qf.filter((f) => f.endsWith('.json') && nDone.has(f));
      return qDone.length >= 2;
    });

    child.kill('SIGKILL');
    await waitFor(async () => exited, 5_000);

    const preKillNotes = new Set(
      (await fs.readdir(path.join(dataDir, 'courses', courseId, 'artifacts', 'notes')))
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, '')),
    );
    const preKillQuestions = new Set(
      (await fs.readdir(path.join(dataDir, 'courses', courseId, 'artifacts', 'questions')))
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, '')),
    );
    // A chapter is only considered fully persisted pre-kill when BOTH notes and questions finished writing before SIGKILL
    const preKill = [...preKillNotes].filter((id) => preKillQuestions.has(id));
    expect(preKill.length).toBeGreaterThanOrEqual(2);
    expect(preKill.length).toBeLessThan(6);
    expect((await reader.listJobs(courseId))[0]!.status).toBe('running');

    // Fresh service boot -> detects interrupted job via bootId mismatch & resumes
    const restarted = new CourseNotesService({ dataDir });
    const resumed = await restarted.resumeInterruptedJobs({
      autoResume: true,
      awaitCompletion: true,
      useMock: true,
      mockOptions: { ledgerPath },
    });
    expect(resumed).toHaveLength(1);
    expect(resumed[0]!.status).toBe('completed');
    expect(resumed[0]!.progressPercent).toBe(100);

    const finalCourse = await restarted.getCourse(courseId);
    expect(finalCourse?.status).toBe('ready');
    expect(finalCourse?.stats.completedChapterCount).toBe(6);
    expect(finalCourse?.stats.questionCount).toBeGreaterThanOrEqual(20);
    expect(finalCourse?.stats.ankiCardCount).toBeGreaterThanOrEqual(50);

    const entries = await readLedger(ledgerPath);
    for (const doneId of preKill) {
      expect(
        entries.filter((e) => e.kind === 'llm' && e.chapterId === doneId && e.pid === process.pid),
      ).toHaveLength(0);
      expect(
        entries.filter((e) => e.kind === 'llm' && e.chapterId === doneId && e.pid === childPid),
      ).toHaveLength(1);
    }
    for (const remId of ['ch_01', 'ch_02', 'ch_03', 'ch_04', 'ch_05', 'ch_06'].filter(
      (id) => !preKill.includes(id),
    )) {
      expect(
        entries.filter((e) => e.kind === 'llm' && e.chapterId === remId && e.pid === process.pid),
      ).toHaveLength(1);
    }
  });

  it('supports live cancellation preserving completed chapters and subsequent resume without re-running completed units', async () => {
    const dir = await mkTmp();
    const ledgerPath = path.join(dir, 'cancel-ledger.jsonl');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const course = await svc.createCourse({
      title: '取消续跑测试',
      files: [{ name: '20p.pdf', buffer: createSynthetic20PagePdf() }],
    });
    await svc.ingestCourse(course.id);

    const started = await svc.startBuildJob(course.id, {
      mode: 'full',
      useMock: true,
      mockOptions: { ledgerPath, delayMs: 150 },
      awaitCompletion: false,
    });
    await waitFor(async () => (await svc.store.loadChapterNotes(course.id, 'ch_01')) !== null);

    expect((await svc.cancelJob(started.id)).status).toBe('cancelled');
    const resumed = await svc.resumeJob(started.id, {
      useMock: true,
      mockOptions: { ledgerPath, delayMs: 0 },
      awaitCompletion: true,
    });
    expect(resumed.status).toBe('completed');

    const entries = await readLedger(ledgerPath);
    for (const chId of ['ch_01', 'ch_02', 'ch_03', 'ch_04', 'ch_05', 'ch_06']) {
      expect(entries.filter((e) => e.chapterId === chId)).toHaveLength(1);
    }
  });
});
