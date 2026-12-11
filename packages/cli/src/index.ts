#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  APP_VERSION,
  CourseNotesService,
  parsePageRanges,
  type CreateSourceFileInput,
  type ExportFormat,
  type FlashcardReviewMode,
  type MasteryStatus,
  type MoreQuestionsFocus,
  type SourceContentMode,
} from '@course-notes/core';
import {
  formatCourseDetail,
  formatCourseList,
  formatEstimate,
  formatJobDetail,
} from './formatters.js';

const USAGE = `溯记 / 课程笔记工厂 (course-notes) CLI v${APP_VERSION}
用法：
  course-notes build       --title <名> [--pdf <f>] [--transcript <f>] [--course <id>] [--content-mode auto|lecture|exercise|answer_key] [--exercise-pages "12-24,30-35"] [--exercise-batch-pages 2] [--chapter <chId>] [--trial] [--max-chapters N] [--max-pages N] [--estimate-only] [--resume <jobId>] [--retry <jobId>] [--mock] [--data-dir <dir>]
  course-notes status      [courseId] [--job <jobId>] [--cancel <jobId>] [--seed-demo] [--json] [--data-dir <dir>]
  course-notes export      --course <id> [--format anki-csv|excel-csv|excel-xlsx|notes_md|mistakes_md] [--chapter <chId>] [--parent <title>] [--include-concepts] [--only-needs-review] [--only-unmastered] [--out <path|->] [--data-dir <dir>]
  course-notes questions   --course <id> --chapter <chId> [--count 5] [--focus mixed|choice|calculation|weak_points] [--mock] [--json] [--data-dir <dir>]
  course-notes mastery     --course <id> [--chapter <chId>] [--parent <title>] [--set <qId>:<mastered|review|wrong|clear>] [--reset] [--json] [--data-dir <dir>]
  course-notes manual-page --course <id> --source <srcId> --page <N> [--text <str> | --file <path> | --clear] [--regenerate] [--mock] [--json] [--data-dir <dir>]`;

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const arr = (v: unknown) =>
  typeof v === 'string'
    ? [v]
    : Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : [];

function parseContentMode(raw?: string): SourceContentMode | undefined {
  if (!raw) return undefined;
  if (raw === 'auto' || raw === 'lecture' || raw === 'exercise' || raw === 'answer_key') return raw;
  throw new Error(
    `无效 --content-mode："${raw}"（允许值：auto | lecture | exercise | answer_key）`,
  );
}

async function handleBuild(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      title: { type: 'string' },
      pdf: { type: 'string', multiple: true },
      transcript: { type: 'string', multiple: true },
      course: { type: 'string' },
      'content-mode': { type: 'string' },
      'exercise-pages': { type: 'string' },
      'exercise-batch-pages': { type: 'string' },
      chapter: { type: 'string', multiple: true },
      'reset-derived': { type: 'boolean', default: false },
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
  const exerciseBatchSize = v['exercise-batch-pages']
    ? Number(v['exercise-batch-pages'])
    : undefined;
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
      exerciseBatchSize,
      useMock: Boolean(v.mock),
      mockVlm: v['mock-vlm'] ? true : undefined,
      mockOptions,
      awaitCompletion: true,
    });
    const logs = await svc.getJobLogs(job.id, job.courseId, 20);
    console.log(v.json ? JSON.stringify({ job, logs }, null, 2) : formatJobDetail(job, logs));
    return job.status === 'completed' ? 0 : job.status === 'cancelled' ? 130 : 1;
  }

  const contentMode = parseContentMode(str(v['content-mode']));
  const exercisePageRanges = v['exercise-pages']
    ? parsePageRanges(str(v['exercise-pages'])!)
    : undefined;

  const maxChapters = v['max-chapters'] ? Number(v['max-chapters']) : undefined;
  const maxPages = v['max-pages'] ? Number(v['max-pages']) : undefined;
  const chapterIds = arr(v.chapter);
  const pdfs = arr(v.pdf);
  const trs = arr(v.transcript);
  let courseId = str(v.course);
  let ing;

  if (!courseId) {
    if (!pdfs.length && !trs.length) {
      console.error('参数错误：请传 --pdf / --transcript 或 --course <id>');
      return 2;
    }
    const files: CreateSourceFileInput[] = [
      ...pdfs.map((p) => ({
        name: path.basename(p),
        filePath: path.resolve(p),
        contentMode,
        exercisePageRanges,
      })),
      ...trs.map((p) => ({
        name: path.basename(p),
        filePath: path.resolve(p),
      })),
    ];
    const first = pdfs[0] ?? trs[0]!;
    courseId = (
      await svc.createCourse({
        title: str(v.title) || path.basename(first, path.extname(first)),
        files,
      })
    ).id;
    ing = await svc.ingestCourse(courseId, {
      trialMaxChapters: maxChapters,
      trialMaxPages: maxPages,
      exerciseBatchSize,
    });
  } else if (pdfs.length || trs.length) {
    const files: CreateSourceFileInput[] = [
      ...pdfs.map((p) => ({
        name: path.basename(p),
        filePath: path.resolve(p),
        contentMode,
        exercisePageRanges,
      })),
      ...trs.map((p) => ({
        name: path.basename(p),
        filePath: path.resolve(p),
      })),
    ];
    ing = await svc.appendSourcesToCourse(courseId, {
      files,
      estimateOptions: {
        trialMaxChapters: maxChapters,
        trialMaxPages: maxPages,
        exerciseBatchSize,
      },
    });
  } else {
    if (contentMode || exercisePageRanges) {
      const existing = await svc.getCourse(courseId);
      if (!existing) {
        console.error(`未找到课程：${courseId}`);
        return 1;
      }
      const pdfSources = existing.sources.filter((s) => s.kind === 'pdf');
      if (pdfSources.length) {
        await svc.updateCourseSourceModes(
          courseId,
          pdfSources.map((s) => ({
            sourceId: s.id,
            contentMode,
            exercisePageRanges,
          })),
          { resetDerivedArtifacts: Boolean(v['reset-derived']) },
        );
      }
    }
    ing = await svc.ingestCourse(courseId, {
      trialMaxChapters: maxChapters,
      trialMaxPages: maxPages,
      exerciseBatchSize,
    });
  }
  if (!v.json) console.log(formatEstimate(ing.course, ing.estimate));
  if (v['estimate-only']) {
    if (v.json) console.log(JSON.stringify(ing, null, 2));
    return 0;
  }

  const job = await svc.startBuildJob(courseId, {
    mode: v.trial ? 'trial' : 'full',
    maxChapters,
    maxPages,
    chapterIds: chapterIds.length ? chapterIds : undefined,
    exerciseBatchSize,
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
    const overview = await svc.getCourseOverview(positionals[0]);
    if (!overview) {
      console.error(`未找到课程：${positionals[0]}`);
      return 1;
    }
    const [mastery, missingScanPages] = await Promise.all([
      svc.getCourseMastery(overview.course.id),
      svc.getMissingScanPages(overview.course.id),
    ]);
    console.log(
      v.json
        ? JSON.stringify({ ...overview, mastery: mastery.summary, missingScanPages }, null, 2)
        : formatCourseDetail(overview.course, {
            chapters: overview.chapters,
            mastery: mastery.summary,
            missingScanPages,
          }),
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
      parent: { type: 'string' },
      'include-concepts': { type: 'boolean', default: false },
      'only-needs-review': { type: 'boolean', default: false },
      'only-unmastered': { type: 'boolean', default: false },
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
  const fmt = str(v.format) as ExportFormat | undefined;
  if (!cid || (fmt !== 'anki-csv' && fmt !== 'excel-csv' && fmt !== 'excel-xlsx')) {
    console.error(
      '参数错误：需指定 --course <id> 且 --format 为 anki-csv、excel-csv 或 excel-xlsx',
    );
    return 2;
  }

  const reviewMode: FlashcardReviewMode = v['only-needs-review']
    ? 'needs_review'
    : v['only-unmastered']
      ? 'unmastered'
      : 'all';

  const svc = new CourseNotesService({ dataDir: str(v['data-dir']) });
  const res = await svc.exportAnkiCsv(cid, {
    format: fmt,
    chapterId: str(v.chapter),
    parentTitle: str(v.parent),
    includeConcepts: Boolean(v['include-concepts']),
    reviewMode,
    onlyUnmastered: reviewMode === 'unmastered',
    writeFile: !v.out,
  });
  const outArg = str(v.out);
  if (outArg === '-') {
    if (fmt === 'excel-xlsx') {
      console.error('参数错误：excel-xlsx 为二进制工作簿，请使用 --out <文件路径.xlsx> 输出。');
      return 2;
    }
    process.stdout.write(res.csv);
    return 0;
  }
  const label =
    fmt === 'excel-xlsx'
      ? 'Excel 原生工作簿 (.xlsx)'
      : fmt === 'excel-csv'
        ? 'Excel 可读 CSV'
        : 'Anki CSV';
  if (outArg) {
    const resolved = path.resolve(outArg);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    if (fmt === 'excel-xlsx' && res.buffer) {
      await fs.writeFile(resolved, res.buffer);
    } else {
      await fs.writeFile(resolved, res.csv, 'utf8');
    }
    console.log(`已导出 ${res.cardCount} 张闪卡（${label}）至：${resolved}`);
    return 0;
  }
  console.log(`已导出 ${res.cardCount} 张闪卡（${label}）至：${res.outputPath ?? res.filename}`);
  return 0;
}

async function handleQuestions(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      course: { type: 'string' },
      chapter: { type: 'string' },
      count: { type: 'string' },
      focus: { type: 'string' },
      mock: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'data-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) {
    console.log(USAGE);
    return 0;
  }
  const cid = str(v.course);
  const chId = str(v.chapter);
  if (!cid || !chId) {
    console.error('参数错误：需指定 --course <id> 与 --chapter <chId>');
    return 2;
  }
  const focus = str(v.focus) as MoreQuestionsFocus | undefined;
  if (focus && !['mixed', 'choice', 'calculation', 'weak_points'].includes(focus)) {
    console.error(`参数错误：无效 --focus "${focus}"`);
    return 2;
  }

  const svc = new CourseNotesService({ dataDir: str(v['data-dir']) });
  const res = await svc.generateMoreQuestions(cid, chId, {
    count: v.count ? Number(v.count) : undefined,
    focus,
    useMock: Boolean(v.mock),
  });
  if (v.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `已为章节 ${chId} 追加 ${res.added.length} 道不重复新题（去重过滤 ${res.droppedDuplicates} 题，本章现共 ${res.totalInChapter} 题）。`,
    );
  }
  return 0;
}

async function handleMastery(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      course: { type: 'string' },
      chapter: { type: 'string' },
      parent: { type: 'string' },
      set: { type: 'string' },
      reset: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'data-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) {
    console.log(USAGE);
    return 0;
  }
  const cid = str(v.course);
  if (!cid) {
    console.error('参数错误：需指定 --course <id>');
    return 2;
  }
  const svc = new CourseNotesService({ dataDir: str(v['data-dir']) });

  if (v.reset) {
    await svc.resetCourseMastery(cid, {
      chapterId: str(v.chapter),
      parentTitle: str(v.parent),
    });
    const after = await svc.getCourseMastery(cid);
    console.log(
      v.json
        ? JSON.stringify(after, null, 2)
        : `已重置课程 ${cid} 掌握记录（剩余未掌握 ${after.summary.unmastered}/${after.summary.total}）。`,
    );
    return 0;
  }

  if (v.set) {
    const raw = str(v.set)!;
    const idx = raw.lastIndexOf(':');
    if (idx <= 0) {
      console.error('参数错误：--set 格式需为 <questionId>:<mastered|review|wrong|clear>');
      return 2;
    }
    const qId = raw.slice(0, idx);
    const st = raw.slice(idx + 1);
    if (!['mastered', 'review', 'wrong', 'clear'].includes(st)) {
      console.error(`参数错误：无效掌握状态 "${st}"`);
      return 2;
    }
    const res = await svc.setQuestionMastery(cid, {
      questionId: qId,
      status: st === 'clear' ? null : (st as MasteryStatus),
    });
    console.log(
      v.json
        ? JSON.stringify(res, null, 2)
        : `已更新题目 ${qId} 状态为 ${st}（已掌握 ${res.summary.mastered} / 错题与未掌握 ${res.summary.unmastered}）。`,
    );
    return 0;
  }

  const data = await svc.getCourseMastery(cid, {
    chapterId: str(v.chapter),
    parentTitle: str(v.parent),
  });
  if (v.json) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    const m = data.summary;
    console.log(
      `课程 ${cid} 刷题掌握汇总：共 ${m.total} 题 | 已掌握 ${m.mastered} | 再看一遍 ${m.review} | 不会(错题) ${m.wrong} | 未标记 ${m.unmarked}`,
    );
  }
  return 0;
}

async function handleManualPage(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      course: { type: 'string' },
      source: { type: 'string' },
      page: { type: 'string' },
      text: { type: 'string' },
      file: { type: 'string' },
      clear: { type: 'boolean', default: false },
      regenerate: { type: 'boolean', default: false },
      mock: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'data-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) {
    console.log(USAGE);
    return 0;
  }
  const cid = str(v.course);
  const sid = str(v.source);
  const pageNum = v.page ? Number(v.page) : NaN;
  if (!cid || !sid || !Number.isInteger(pageNum) || pageNum < 1) {
    console.error('参数错误：需指定 --course <id> --source <srcId> --page <N>');
    return 2;
  }

  const text = v.clear
    ? ''
    : v.file
      ? await fs.readFile(path.resolve(str(v.file)!), 'utf8')
      : (str(v.text) ?? '');
  if (!v.clear && !text.trim()) {
    console.error('参数错误：请通过 --text 或 --file 提供补录文本，或传 --clear 清空补录');
    return 2;
  }

  const svc = new CourseNotesService({ dataDir: str(v['data-dir']) });
  const saved = await svc.saveManualPageText(cid, { sourceId: sid, page: pageNum, text });
  let regeneratedJob = null;
  if (v.regenerate && saved.affectedChapterIds.length) {
    regeneratedJob = await svc.regenerateChapter(cid, saved.affectedChapterIds[0]!, {
      useMock: Boolean(v.mock),
      awaitCompletion: true,
    });
  }

  if (v.json) {
    console.log(JSON.stringify({ ...saved, job: regeneratedJob }, null, 2));
  } else {
    console.log(
      `已${v.clear ? '清空' : '保存'} ${sid} 第 ${pageNum} 页补录文本（受影响章：${saved.affectedChapterIds.join(', ') || '无'}，剩余缺失扫描页：${saved.remainingMissingPages.length}）。`,
    );
    if (regeneratedJob) {
      console.log(
        `已重生成章节 ${saved.affectedChapterIds[0]}（任务状态：${regeneratedJob.status}）。`,
      );
    }
  }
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
            : cmd === 'questions'
              ? await handleQuestions(rest)
              : cmd === 'mastery'
                ? await handleMastery(rest)
                : cmd === 'manual-page'
                  ? await handleManualPage(rest)
                  : (console.error(`未知命令：${cmd}\n${USAGE}`), 2);
    process.exit(code);
  } catch (err) {
    console.error(`执行失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

void main();
