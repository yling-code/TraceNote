#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CourseNotesService, type CreateSourceFileInput } from '@course-notes/core';
import {
  formatCourseDetail,
  formatCourseList,
  formatEstimate,
  formatJobDetail,
} from './formatters.js';

const USAGE = `课程笔记工厂 (course-notes) CLI v0.1.0
用法：
  course-notes build  --title <名> [--pdf <f>] [--transcript <f>] [--course <id>] [--trial] [--max-chapters N] [--max-pages N] [--estimate-only] [--resume <jobId>] [--retry <jobId>] [--mock] [--data-dir <dir>]
  course-notes status [courseId] [--job <jobId>] [--cancel <jobId>] [--seed-demo] [--json] [--data-dir <dir>]
  course-notes export --course <id> [--format anki-csv] [--chapter <chId>] [--out <path|->] [--data-dir <dir>]`;

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const arr = (v: unknown) =>
  typeof v === 'string'
    ? [v]
    : Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : [];

async function handleBuild(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      title: { type: 'string' },
      pdf: { type: 'string', multiple: true },
      transcript: { type: 'string', multiple: true },
      course: { type: 'string' },
      trial: { type: 'boolean', default: false },
      'max-chapters': { type: 'string' },
      'max-pages': { type: 'string' },
      'estimate-only': { type: 'boolean', default: false },
      resume: { type: 'string' },
      retry: { type: 'string' },
      mock: { type: 'boolean', default: false },
      'mock-vlm': { type: 'boolean', default: false },
      'mock-ledger': { type: 'string' },
      'mock-delay': { type: 'string' },
      'data-dir': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) {
    console.log(USAGE);
    return 0;
  }

  const svc = new CourseNotesService({ dataDir: str(v['data-dir']) });
  const mockOptions =
    v['mock-ledger'] || v['mock-delay']
      ? {
          ledgerPath: str(v['mock-ledger']),
          delayMs: v['mock-delay'] ? Number(v['mock-delay']) : undefined,
        }
      : undefined;

  const resumeId = str(v.resume) ?? str(v.retry);
  if (resumeId) {
    const job = await svc.resumeJob(resumeId, {
      useMock: Boolean(v.mock),
      mockVlm: v['mock-vlm'] ? true : undefined,
      mockOptions,
      awaitCompletion: true,
    });
    const logs = await svc.getJobLogs(job.id, job.courseId, 20);
    console.log(v.json ? JSON.stringify({ job, logs }, null, 2) : formatJobDetail(job, logs));
    return job.status === 'completed' ? 0 : job.status === 'cancelled' ? 130 : 1;
  }

  let courseId = str(v.course);
  if (!courseId) {
    const pdfs = arr(v.pdf),
      trs = arr(v.transcript);
    if (!pdfs.length && !trs.length) {
      console.error('参数错误：请传 --pdf / --transcript 或 --course <id>');
      return 2;
    }
    const files: CreateSourceFileInput[] = [...pdfs, ...trs].map((p) => ({
      name: path.basename(p),
      filePath: path.resolve(p),
    }));
    const first = pdfs[0] ?? trs[0]!;
    courseId = (
      await svc.createCourse({
        title: str(v.title) || path.basename(first, path.extname(first)),
        files,
      })
    ).id;
  }

  const maxChapters = v['max-chapters'] ? Number(v['max-chapters']) : undefined;
  const maxPages = v['max-pages'] ? Number(v['max-pages']) : undefined;
  const ing = await svc.ingestCourse(courseId, {
    trialMaxChapters: maxChapters,
    trialMaxPages: maxPages,
  });
  if (!v.json) console.log(formatEstimate(ing.course, ing.estimate));
  if (v['estimate-only']) {
    if (v.json) console.log(JSON.stringify(ing, null, 2));
    return 0;
  }

  const job = await svc.startBuildJob(courseId, {
    mode: v.trial ? 'trial' : 'full',
    maxChapters,
    maxPages,
    useMock: Boolean(v.mock),
    mockVlm: v['mock-vlm'] ? true : undefined,
    mockOptions,
    awaitCompletion: true,
  });
  const finalCourse = await svc.getCourse(courseId);
  const logs = await svc.getJobLogs(job.id, courseId, 20);
  if (v.json) console.log(JSON.stringify({ course: finalCourse, job, logs }, null, 2));
  else {
    console.log('\n' + formatJobDetail(job, logs));
    if (finalCourse) console.log('\n' + formatCourseDetail(finalCourse));
  }
  return job.status === 'completed' ? 0 : job.status === 'cancelled' ? 130 : 1;
}

async function handleStatus(args: string[]): Promise<number> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      job: { type: 'string' },
      cancel: { type: 'string' },
      'seed-demo': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'data-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) {
    console.log(USAGE);
    return 0;
  }
  const svc = new CourseNotesService({ dataDir: str(v['data-dir']) });

  if (v['seed-demo']) {
    const demo = await svc.ensureDemoCourse();
    console.log(
      v.json ? JSON.stringify(demo, null, 2) : `已就绪内置示例课：\n${formatCourseDetail(demo)}`,
    );
    return 0;
  }
  if (v.cancel) {
    const job = await svc.cancelJob(v.cancel);
    console.log(
      v.json
        ? JSON.stringify(job, null, 2)
        : `已发送取消信号给任务 ${job.id}（状态：${job.status}）。`,
    );
    return 0;
  }
  if (v.job) {
    const job = await svc.getJob(v.job);
    if (!job) {
      console.error(`未找到任务：${v.job}`);
      return 1;
    }
    const logs = await svc.getJobLogs(job.id, job.courseId, 20);
    console.log(v.json ? JSON.stringify({ job, logs }, null, 2) : formatJobDetail(job, logs));
    return 0;
  }
  if (positionals[0]) {
    const c = await svc.getCourse(positionals[0]);
    if (!c) {
      console.error(`未找到课程：${positionals[0]}`);
      return 1;
    }
    console.log(
      v.json ? JSON.stringify(await svc.getCourseOverview(c.id), null, 2) : formatCourseDetail(c),
    );
    return 0;
  }
  const courses = await svc.listCourses();
  console.log(v.json ? JSON.stringify(courses, null, 2) : formatCourseList(courses));
  return 0;
}

async function handleExport(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      course: { type: 'string' },
      format: { type: 'string', default: 'anki-csv' },
      chapter: { type: 'string' },
      out: { type: 'string' },
      'data-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) {
    console.log(USAGE);
    return 0;
  }
  const cid = str(v.course);
  if (!cid || v.format !== 'anki-csv') {
    console.error('参数错误：需指定 --course <id> 且 --format anki-csv');
    return 2;
  }

  const svc = new CourseNotesService({ dataDir: str(v['data-dir']) });
  const res = await svc.exportAnkiCsv(cid, { chapterId: str(v.chapter), writeFile: !v.out });
  const outArg = str(v.out);
  if (outArg === '-') {
    process.stdout.write(res.csv);
    return 0;
  }
  if (outArg) {
    const resolved = path.resolve(outArg);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, res.csv, 'utf8');
    console.log(`已导出 ${res.cardCount} 张 Anki 卡片至：${resolved}`);
    return 0;
  }
  console.log(`已导出 ${res.cardCount} 张 Anki 卡片至：${res.outputPath ?? res.filename}`);
  return 0;
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '-h' || cmd === '--help') {
    console.log(USAGE);
    process.exit(0);
  }
  try {
    const code =
      cmd === 'build'
        ? await handleBuild(rest)
        : cmd === 'status'
          ? await handleStatus(rest)
          : cmd === 'export'
            ? await handleExport(rest)
            : (console.error(`未知命令：${cmd}\n${USAGE}`), 2);
    process.exit(code);
  } catch (err) {
    console.error(`执行失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

void main();
