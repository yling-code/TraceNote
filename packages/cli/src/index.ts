#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  APP_VERSION,
  CHAPTER_LIMITS,
  CourseNotesService,
  DEFAULT_BRIDGE_PROVIDER_LABEL,
  assertSafeBridgeTargetPath,
  parsePageRanges,
  writeFileAtomic,
  type BridgeQuestionSolveMode,
  type BridgeTaskKind,
  type CreateSourceFileInput,
  type ExerciseSolveMode,
  type ExportFormat,
  type FlashcardReviewMode,
  type MasteryStatus,
  type MoreQuestionsFocus,
  type SourceContentMode,
} from '@course-notes/core';
import {
  formatBridgeExportResult,
  formatBridgeFinalizeResult,
  formatBridgeImportResult,
  formatBridgeTaskList,
  formatCourseDetail,
  formatCourseList,
  formatEstimate,
  formatIngestBridgeSummary,
  formatJobDetail,
} from './formatters.js';

const MAX_BRIDGE_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MiB CLI file/stdin safety cap

const USAGE = `溯记 / 课程笔记工厂 (course-notes) CLI v${APP_VERSION}
用法：
  course-notes ingest      --title <名> [--course <id>] [--pdf <f>] [--pptx <f>] [--transcript <f>] [--content-mode auto|lecture|exercise|answer_key] [--exercise-pages "12-24,30-35"] [--exercise-batch-pages 2] [--json] [--data-dir <dir>]
  course-notes bridge      list     --course <id> [--kind vlm_page|lecture_chapter|exercise_batch|question_solve|question_variant] [--chapter <chId>] [--include-completed] [--solve-mode auto|extract_only|solve_all] [--mode solve|diagram_only] [--exercise-batch-pages 2] [--json] [--data-dir <dir>]
  course-notes bridge      export   --course <id> --task <taskId> [--render-png] [--out-dir <dir>] [--solve-mode auto|extract_only|solve_all] [--mode solve|diagram_only] [--exercise-batch-pages 2] [--out <file>] [--force] [--json] [--data-dir <dir>]
  course-notes bridge      import   --course <id> --task <taskId> --file <path|-> [--provider "${DEFAULT_BRIDGE_PROVIDER_LABEL}"] [--solve-mode auto|extract_only|solve_all] [--mode solve|diagram_only] [--exercise-batch-pages 2] [--snapshot <hash>] [--force] [--json] [--data-dir <dir>]
  course-notes bridge      finalize --course <id> [--solve-mode auto|extract_only|solve_all] [--exercise-batch-pages 2] [--json] [--data-dir <dir>]
  course-notes build       --title <名> [--pdf <f>] [--pptx <f>] [--transcript <f>] [--course <id>] [--content-mode auto|lecture|exercise|answer_key] [--exercise-pages "12-24,30-35"] [--exercise-batch-pages 2] [--chapter <chId>] [--trial] [--max-chapters N] [--max-pages N] [--estimate-only] [--resume <jobId>] [--retry <jobId>] [--mock] [--data-dir <dir>]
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

function parseSolveMode(raw?: string): ExerciseSolveMode | undefined {
  if (!raw) return undefined;
  if (raw === 'auto' || raw === 'extract_only' || raw === 'solve_all') return raw;
  throw new Error(`无效 --solve-mode："${raw}"（允许值：auto | extract_only | solve_all）`);
}

function parseQuestionMode(raw?: string): BridgeQuestionSolveMode | undefined {
  if (!raw) return undefined;
  if (raw === 'solve' || raw === 'diagram_only') return raw;
  throw new Error(`无效 --mode："${raw}"（允许值：solve | diagram_only）`);
}

function parseBridgeKinds(rawList: string[]): BridgeTaskKind[] | undefined {
  if (!rawList.length) return undefined;
  const out: BridgeTaskKind[] = [];
  for (const item of rawList) {
    for (const part of item.split(',')) {
      const k = part.trim();
      if (!k) continue;
      if (
        k !== 'vlm_page' &&
        k !== 'lecture_chapter' &&
        k !== 'exercise_batch' &&
        k !== 'question_solve' &&
        k !== 'question_variant'
      ) {
        throw new Error(
          `无效 --kind："${k}"（允许值：vlm_page | lecture_chapter | exercise_batch | question_solve | question_variant）`,
        );
      }
      if (!out.includes(k)) out.push(k);
    }
  }
  return out.length ? out : undefined;
}

function parseExerciseBatchPages(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `无效 --exercise-batch-pages："${raw}"（必须为 1–${CHAPTER_LIMITS.maxExerciseBatchPages} 之间的正整数）`,
    );
  }
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(n) || n < 1 || n > CHAPTER_LIMITS.maxExerciseBatchPages) {
    throw new Error(
      `无效 --exercise-batch-pages："${raw}"（必须为 1–${CHAPTER_LIMITS.maxExerciseBatchPages} 之间的正整数）`,
    );
  }
  return n;
}

function cliBaseCwd(): string {
  const initCwd = process.env.INIT_CWD?.trim();
  return initCwd ? path.resolve(initCwd) : process.cwd();
}

function resolveOptionalDataDir(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(cliBaseCwd(), trimmed);
}

function assertSafeCliPath(rawPath: string, label: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error(`非法 ${label} 路径：${rawPath}`);
  }
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(cliBaseCwd(), trimmed);
}

async function assertSafeBridgeOutputPath(
  rawPath: string,
  dataDir: string,
  mode: 'file' | 'dir',
  label: string,
): Promise<string> {
  return assertSafeBridgeTargetPath({
    rawPath,
    dataDir,
    mode,
    label,
    baseCwd: cliBaseCwd(),
  });
}

async function writeBridgeExportFileSafe(
  rawOutPath: string,
  dataDir: string,
  content: string,
  force: boolean,
): Promise<string> {
  const resolvedOut = await assertSafeBridgeOutputPath(rawOutPath, dataDir, 'file', '--out');
  await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
  // Re-verify canonical realpath after creating parent directory
  await assertSafeBridgeOutputPath(resolvedOut, dataDir, 'file', '--out');

  if (!force) {
    try {
      const handle = await fs.open(resolvedOut, 'wx');
      try {
        await handle.writeFile(content, 'utf8');
      } finally {
        await handle.close();
      }
      return resolvedOut;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(
          `安全拦截：输出文件已存在（${resolvedOut}），为防止静默覆盖请改用新路径或显式传入 --force。`,
        );
      }
      throw err;
    }
  }

  await writeFileAtomic(resolvedOut, content);
  return resolvedOut;
}

async function readBridgeImportInput(fileArg: string): Promise<string> {
  if (fileArg === '-') {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of process.stdin) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      total += buf.length;
      if (total > MAX_BRIDGE_IMPORT_BYTES) {
        throw new Error(
          `标准输入超过大小上限（${Math.round(MAX_BRIDGE_IMPORT_BYTES / (1024 * 1024))} MB）`,
        );
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }

  const resolved = assertSafeCliPath(fileArg, '--file');
  const st = await fs.stat(resolved).catch(() => null);
  if (!st || !st.isFile()) {
    throw new Error(`导入文件不存在或不是普通文件：${resolved}`);
  }
  if (st.size > MAX_BRIDGE_IMPORT_BYTES) {
    throw new Error(
      `导入文件超过大小上限（${Math.round(MAX_BRIDGE_IMPORT_BYTES / (1024 * 1024))} MB）：${resolved}`,
    );
  }
  return fs.readFile(resolved, 'utf8');
}

async function handleIngest(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      title: { type: 'string' },
      course: { type: 'string' },
      pdf: { type: 'string', multiple: true },
      pptx: { type: 'string', multiple: true },
      transcript: { type: 'string', multiple: true },
      'content-mode': { type: 'string' },
      'exercise-pages': { type: 'string' },
      'exercise-batch-pages': { type: 'string' },
      'solve-mode': { type: 'string' },
      'reset-derived': { type: 'boolean', default: false },
      'data-dir': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (v.help) {
    console.log(USAGE);
    return 0;
  }

  const contentMode = parseContentMode(str(v['content-mode']));
  const solveMode = parseSolveMode(str(v['solve-mode']));
  const exercisePageRanges = v['exercise-pages']
    ? parsePageRanges(str(v['exercise-pages'])!)
    : undefined;
  const exerciseBatchSize = parseExerciseBatchPages(str(v['exercise-batch-pages']));
  const pdfs = arr(v.pdf);
  const pptxs = arr(v.pptx);
  const trs = arr(v.transcript);
  let courseId = str(v.course);

  const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
  let ing;
  if (!courseId) {
    if (!pdfs.length && !pptxs.length && !trs.length) {
      console.error('参数错误：请传 --pdf / --pptx / --transcript 或 --course <id>');
      return 2;
    }
    const files: CreateSourceFileInput[] = [
      ...pdfs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pdf'),
        contentMode,
        exercisePageRanges,
      })),
      ...pptxs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pptx'),
        contentMode,
        exercisePageRanges,
      })),
      ...trs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--transcript'),
      })),
    ];
    const first = pdfs[0] ?? pptxs[0] ?? trs[0]!;
    courseId = (
      await svc.createCourse({
        title: str(v.title) || path.basename(first, path.extname(first)),
        files,
      })
    ).id;
    ing = await svc.ingestCourse(courseId, { exerciseBatchSize });
  } else if (pdfs.length || pptxs.length || trs.length) {
    const files: CreateSourceFileInput[] = [
      ...pdfs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pdf'),
        contentMode,
        exercisePageRanges,
      })),
      ...pptxs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pptx'),
        contentMode,
        exercisePageRanges,
      })),
      ...trs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--transcript'),
      })),
    ];
    ing = await svc.appendSourcesToCourse(courseId, {
      files,
      estimateOptions: { exerciseBatchSize },
    });
  } else {
    if (contentMode || exercisePageRanges) {
      const existing = await svc.getCourse(courseId);
      if (!existing) {
        console.error(`未找到课程：${courseId}`);
        return 1;
      }
      const pdfSources = existing.sources.filter((s) => s.kind === 'pdf' || s.kind === 'pptx');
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
    ing = await svc.ingestCourse(courseId, { exerciseBatchSize });
  }

  const bridgeTasks = await svc.listBridgeTasks(courseId, { solveMode, exerciseBatchSize });
  if (v.json) {
    console.log(
      JSON.stringify(
        {
          courseId: ing.course.id,
          course: ing.course,
          chapters: ing.chapters,
          estimate: ing.estimate,
          bridgeTasks,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      formatIngestBridgeSummary({
        course: ing.course,
        chapters: ing.chapters,
        bridgeTasks,
      }),
    );
  }
  return 0;
}

async function handleBridge(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub || sub === '-h' || sub === '--help') {
    console.log(USAGE);
    return 0;
  }

  if (sub === 'list') {
    const { values: v } = parseArgs({
      args: rest,
      options: {
        course: { type: 'string' },
        kind: { type: 'string', multiple: true },
        chapter: { type: 'string', multiple: true },
        'include-completed': { type: 'boolean', default: false },
        'solve-mode': { type: 'string' },
        mode: { type: 'string' },
        'exercise-batch-pages': { type: 'string' },
        'data-dir': { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    if (v.help) {
      console.log(USAGE);
      return 0;
    }
    const cid = str(v.course);
    if (!cid) {
      console.error('参数错误：bridge list 需指定 --course <id>');
      return 2;
    }
    const kinds = parseBridgeKinds(arr(v.kind));
    const chapterIds = arr(v.chapter);
    const solveMode = parseSolveMode(str(v['solve-mode']));
    const questionMode = parseQuestionMode(str(v.mode));
    const exerciseBatchSize = parseExerciseBatchPages(str(v['exercise-batch-pages']));
    const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
    const res = await svc.listBridgeTasks(cid, {
      kinds,
      chapterIds: chapterIds.length ? chapterIds : undefined,
      includeCompleted: Boolean(v['include-completed']),
      solveMode,
      questionMode,
      exerciseBatchSize,
    });
    console.log(v.json ? JSON.stringify(res, null, 2) : formatBridgeTaskList(res));
    return 0;
  }

  if (sub === 'export') {
    const { values: v } = parseArgs({
      args: rest,
      options: {
        course: { type: 'string' },
        task: { type: 'string' },
        'render-png': { type: 'boolean', default: false },
        'out-dir': { type: 'string' },
        'solve-mode': { type: 'string' },
        mode: { type: 'string' },
        'exercise-batch-pages': { type: 'string' },
        out: { type: 'string' },
        force: { type: 'boolean', default: false },
        'data-dir': { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    if (v.help) {
      console.log(USAGE);
      return 0;
    }
    const cid = str(v.course);
    const taskId = str(v.task);
    if (!cid || !taskId) {
      console.error('参数错误：bridge export 需指定 --course <id> --task <taskId>');
      return 2;
    }
    const solveMode = parseSolveMode(str(v['solve-mode']));
    const questionMode = parseQuestionMode(str(v.mode));
    const exerciseBatchSize = parseExerciseBatchPages(str(v['exercise-batch-pages']));

    const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
    const rawOutDir = str(v['out-dir']);
    const safeOutDir = rawOutDir
      ? await assertSafeBridgeOutputPath(rawOutDir, svc.store.dataDir, 'dir', '--out-dir')
      : undefined;

    const exported = await svc.exportBridgeTask(cid, taskId, {
      renderPng: Boolean(v['render-png']),
      outDir: safeOutDir,
      solveMode,
      questionMode,
      exerciseBatchSize,
    });

    const outArg = str(v.out);
    if (outArg && outArg !== '-') {
      const fileContent = outArg.toLowerCase().endsWith('.json')
        ? `${JSON.stringify(exported, null, 2)}\n`
        : exported.combinedPrompt;
      const resolvedOut = await writeBridgeExportFileSafe(
        outArg,
        svc.store.dataDir,
        fileContent,
        Boolean(v.force),
      );
      console.log(
        v.json
          ? JSON.stringify({ ...exported, outputPath: resolvedOut }, null, 2)
          : formatBridgeExportResult(exported, resolvedOut),
      );
      return 0;
    }

    if (outArg === '-') {
      process.stdout.write(v.json ? JSON.stringify(exported, null, 2) : exported.combinedPrompt);
      return 0;
    }

    console.log(v.json ? JSON.stringify(exported, null, 2) : formatBridgeExportResult(exported));
    return 0;
  }

  if (sub === 'import') {
    const { values: v } = parseArgs({
      args: rest,
      options: {
        course: { type: 'string' },
        task: { type: 'string' },
        file: { type: 'string' },
        provider: { type: 'string', default: DEFAULT_BRIDGE_PROVIDER_LABEL },
        'solve-mode': { type: 'string' },
        mode: { type: 'string' },
        'exercise-batch-pages': { type: 'string' },
        snapshot: { type: 'string' },
        force: { type: 'boolean', default: false },
        'data-dir': { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    if (v.help) {
      console.log(USAGE);
      return 0;
    }
    const cid = str(v.course);
    const taskId = str(v.task);
    const fileArg = str(v.file);
    if (!cid || !taskId || !fileArg) {
      console.error('参数错误：bridge import 需指定 --course <id> --task <taskId> --file <path|->');
      return 2;
    }
    const solveMode = parseSolveMode(str(v['solve-mode']));
    const questionMode = parseQuestionMode(str(v.mode));
    const exerciseBatchSize = parseExerciseBatchPages(str(v['exercise-batch-pages']));
    const rawText = await readBridgeImportInput(fileArg);

    const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
    const res = await svc.importBridgeResult(cid, taskId, {
      rawText,
      providerLabel: str(v.provider) ?? DEFAULT_BRIDGE_PROVIDER_LABEL,
      solveMode,
      questionMode,
      exerciseBatchSize,
      expectedSnapshotHash: str(v.snapshot),
      force: Boolean(v.force),
    });
    console.log(v.json ? JSON.stringify(res, null, 2) : formatBridgeImportResult(res));
    return 0;
  }

  if (sub === 'finalize') {
    const { values: v } = parseArgs({
      args: rest,
      options: {
        course: { type: 'string' },
        'solve-mode': { type: 'string' },
        'exercise-batch-pages': { type: 'string' },
        'data-dir': { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    if (v.help) {
      console.log(USAGE);
      return 0;
    }
    const cid = str(v.course);
    if (!cid) {
      console.error('参数错误：bridge finalize 需指定 --course <id>');
      return 2;
    }
    const solveMode = parseSolveMode(str(v['solve-mode']));
    const exerciseBatchSize = parseExerciseBatchPages(str(v['exercise-batch-pages']));
    const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
    const res = await svc.finalizeBridgeCourse(cid, { solveMode, exerciseBatchSize });
    console.log(v.json ? JSON.stringify(res, null, 2) : formatBridgeFinalizeResult(res));
    return 0;
  }

  console.error(`未知 bridge 子命令：${sub}\n允许值：list | export | import | finalize\n${USAGE}`);
  return 2;
}

async function handleBuild(args: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args,
    options: {
      title: { type: 'string' },
      pdf: { type: 'string', multiple: true },
      pptx: { type: 'string', multiple: true },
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

  const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
  const exerciseBatchSize = parseExerciseBatchPages(str(v['exercise-batch-pages']));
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
  const pptxs = arr(v.pptx);
  const trs = arr(v.transcript);
  let courseId = str(v.course);
  let ing;

  if (!courseId) {
    if (!pdfs.length && !pptxs.length && !trs.length) {
      console.error('参数错误：请传 --pdf / --pptx / --transcript 或 --course <id>');
      return 2;
    }
    const files: CreateSourceFileInput[] = [
      ...pdfs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pdf'),
        contentMode,
        exercisePageRanges,
      })),
      ...pptxs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pptx'),
        contentMode,
        exercisePageRanges,
      })),
      ...trs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--transcript'),
      })),
    ];
    const first = pdfs[0] ?? pptxs[0] ?? trs[0]!;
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
  } else if (pdfs.length || pptxs.length || trs.length) {
    const files: CreateSourceFileInput[] = [
      ...pdfs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pdf'),
        contentMode,
        exercisePageRanges,
      })),
      ...pptxs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--pptx'),
        contentMode,
        exercisePageRanges,
      })),
      ...trs.map((p) => ({
        name: path.basename(p),
        filePath: assertSafeCliPath(p, '--transcript'),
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
      const pdfSources = existing.sources.filter((s) => s.kind === 'pdf' || s.kind === 'pptx');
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
  const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });

  if (v['seed-demo']) {
    const demo = (await svc.ensureDemoCourse()) ?? (await svc.restoreDemoCourse());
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

  const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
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

  const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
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
  const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });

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

  const svc = new CourseNotesService({ dataDir: resolveOptionalDataDir(str(v['data-dir'])) });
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
      cmd === 'ingest'
        ? await handleIngest(rest)
        : cmd === 'bridge'
          ? await handleBridge(rest)
          : cmd === 'build'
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
