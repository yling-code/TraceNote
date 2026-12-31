import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEMO_COURSE_ID,
  EXCEL_CSV_HEADERS,
  buildSyntheticPdf,
  parseAnkiCsv,
  parseExcelCsv,
  writeZipArchiveToFile,
} from '@course-notes/core';

const execFileAsync = promisify(execFile);

function runCliWithStdin(
  args: string[],
  stdinText: string,
  envOverrides?: Record<string, string | undefined>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (envOverrides) {
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v === undefined) delete childEnv[k];
        else childEnv[k] = v;
      }
    }
    const child = spawn(process.execPath, [cliBin, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: childEnv,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdinText, 'utf8');
  });
}
const tmpDirs: string[] = [];

async function makeTmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-cli-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

const cliBin = path.resolve(import.meta.dirname, '../dist/index.js');

describe('course-notes CLI (status / build / export / questions / mastery / manual-page)', () => {
  it('seeds demo course via status --seed-demo, inspects status, and exports valid Anki CSV & Excel BOM CSV', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const outAnkiCsv = path.join(dir, 'demo-anki.csv');
    const outExcelCsv = path.join(dir, 'demo-excel.csv');

    const seedRes = await execFileAsync(process.execPath, [
      cliBin,
      'status',
      '--seed-demo',
      '--data-dir',
      dataDir,
    ]);
    expect(seedRes.stdout).toContain(DEMO_COURSE_ID);
    expect(seedRes.stdout).toContain('高等数学核心专题');

    const listRes = await execFileAsync(process.execPath, [
      cliBin,
      'status',
      '--data-dir',
      dataDir,
    ]);
    expect(listRes.stdout).toContain(DEMO_COURSE_ID);

    const exportAnki = await execFileAsync(process.execPath, [
      cliBin,
      'export',
      '--course',
      DEMO_COURSE_ID,
      '--format',
      'anki-csv',
      '--out',
      outAnkiCsv,
      '--data-dir',
      dataDir,
    ]);
    expect(exportAnki.stdout).toContain('已导出');

    const ankiText = await fs.readFile(outAnkiCsv, 'utf8');
    expect(ankiText.startsWith('\uFEFF')).toBe(false);
    const parsed = parseAnkiCsv(ankiText);
    expect(parsed.rows.length).toBeGreaterThanOrEqual(25);
    expect(parsed.rows.length).toBe(27);
    expect(parsed.headers['notetype']).toBe('Basic');

    // Dual export: Excel UTF-8 BOM CSV with Chinese 3-column header + include-concepts
    const exportExcel = await execFileAsync(process.execPath, [
      cliBin,
      'export',
      '--course',
      DEMO_COURSE_ID,
      '--format',
      'excel-csv',
      '--include-concepts',
      '--out',
      outExcelCsv,
      '--data-dir',
      dataDir,
    ]);
    expect(exportExcel.stdout).toContain('Excel 可读 CSV');
    const excelText = await fs.readFile(outExcelCsv, 'utf8');
    const parsedExcel = parseExcelCsv(excelText);
    expect(parsedExcel.hasBom).toBe(true);
    expect(parsedExcel.headerRow).toEqual([...EXCEL_CSV_HEADERS]);
    expect(parsedExcel.rows.length).toBe(33);

    // Native Excel .xlsx workbook export (PK\x03\x04 magic)
    const outExcelXlsx = path.join(dir, 'demo-excel.xlsx');
    const exportXlsx = await execFileAsync(process.execPath, [
      cliBin,
      'export',
      '--course',
      DEMO_COURSE_ID,
      '--format',
      'excel-xlsx',
      '--out',
      outExcelXlsx,
      '--data-dir',
      dataDir,
    ]);
    expect(exportXlsx.stdout).toContain('.xlsx');
    const xlsxBuf = await fs.readFile(outExcelXlsx);
    expect(Array.from(xlsxBuf.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it('runs build --estimate-only, build --mock, questions (再来一组), mastery, exercise build, and manual-page via CLI', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const mdPath = path.join(dir, 'notes.md');
    await fs.writeFile(
      mdPath,
      '# 第一章 线性空间\n\n向量空间满足加法交换律与数乘分配律。\n\n# 第二章 线性变换\n\n矩阵表示将线性变换映射为矩阵乘法。',
      'utf8',
    );

    const estRes = await execFileAsync(process.execPath, [
      cliBin,
      'build',
      '--title',
      'CLI线性代数测试',
      '--transcript',
      mdPath,
      '--estimate-only',
      '--data-dir',
      dataDir,
    ]);
    expect(estRes.stdout).toContain('免费预分析与费用预估');

    const buildRes = await execFileAsync(process.execPath, [
      cliBin,
      'build',
      '--title',
      'CLI线性代数完整测试',
      '--transcript',
      mdPath,
      '--mock',
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const built = JSON.parse(buildRes.stdout) as {
      course: { id: string };
      job: { status: string };
    };
    expect(built.job.status).toBe('completed');

    // CLI "再来一组" (questions subcommand)
    const moreRes = await execFileAsync(process.execPath, [
      cliBin,
      'questions',
      '--course',
      built.course.id,
      '--chapter',
      'ch_01',
      '--count',
      '3',
      '--mock',
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const more = JSON.parse(moreRes.stdout) as {
      added: Array<{ id: string }>;
      totalInChapter: number;
    };
    expect(more.added).toHaveLength(3);
    expect(more.totalInChapter).toBe(7);

    // CLI mastery marking + only-unmastered export
    const qId = more.added[0]!.id;
    const masteryRes = await execFileAsync(process.execPath, [
      cliBin,
      'mastery',
      '--course',
      built.course.id,
      '--set',
      `${qId}:wrong`,
      '--data-dir',
      dataDir,
    ]);
    expect(masteryRes.stdout).toContain('状态为 wrong');

    // CLI exercise-mode PDF + scanned page manual override
    const exPdfPath = path.join(dir, 'ex-scan.pdf');
    await fs.writeFile(
      exPdfPath,
      buildSyntheticPdf({
        bookmarks: [
          { title: '习题集一', page: 1, level: 0 },
          { title: '扫描页章', page: 3, level: 0 },
        ],
        pages: [
          {
            lines: [
              { text: '习题一', size: 15, bold: true },
              { text: '习题1-1 求 x^2 的导数。', size: 11 },
              { text: '答：2x', size: 11 },
              { text: '习题1-2 求 x^3 的导数。', size: 11 },
              { text: '答：3x^2', size: 11 },
            ],
          },
          {
            lines: [
              { text: '习题1-3 求 sin(x) 的导数。', size: 11 },
              { text: '答：cos(x)', size: 11 },
              { text: '习题1-4 求 cos(x) 的导数。', size: 11 },
              { text: '答：-sin(x)', size: 11 },
            ],
          },
          { scanned: true },
        ],
      }),
    );

    const exBuild = await execFileAsync(process.execPath, [
      cliBin,
      'build',
      '--title',
      'CLI习题与补录',
      '--pdf',
      exPdfPath,
      '--content-mode',
      'exercise',
      '--exercise-pages',
      '1-2',
      '--exercise-batch-pages',
      '2',
      '--mock',
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const exBuilt = JSON.parse(exBuild.stdout) as {
      course: { id: string; sources: Array<{ id: string }> };
      job: { status: string };
    };
    expect(exBuilt.job.status).toBe('completed');

    const manualRes = await execFileAsync(process.execPath, [
      cliBin,
      'manual-page',
      '--course',
      exBuilt.course.id,
      '--source',
      exBuilt.course.sources[0]!.id,
      '--page',
      '3',
      '--text',
      '第三页补录：定积分牛顿莱布尼茨公式及其几何意义。',
      '--regenerate',
      '--mock',
      '--data-dir',
      dataDir,
    ]);
    expect(manualRes.stdout).toContain('已保存');
    expect(manualRes.stdout).toContain('已重生成章节');

    // Verify CLI --help banner reports current v0.7.2 version and documents ingest & bridge subcommands
    const helpRes = await execFileAsync(process.execPath, [cliBin, '--help']);
    expect(helpRes.stdout).toContain('CLI v0.7.2');
    expect(helpRes.stdout).toContain('course-notes ingest');
    expect(helpRes.stdout).toContain('course-notes bridge');
  });

  it('runs zero-API agent bridge closed loop via real CLI subprocesses: ingest -> bridge list -> bridge export -> bridge import (file & stdin) -> bridge finalize -> status -> export', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const pdfPath = path.join(dir, 'agent-course.pdf');
    const answerPdfPath = path.join(dir, 'agent-answers.pdf');

    await fs.writeFile(
      pdfPath,
      buildSyntheticPdf({
        bookmarks: [
          { title: '第一章 概率基础', page: 1, level: 0 },
          { title: '第二章 课后练习', page: 2, level: 0 },
        ],
        pages: [
          {
            lines: [
              { text: '第一章 概率基础', size: 16, bold: true },
              { text: '条件概率公式 P(A|B) = P(AB) / P(B)，其中 P(B) > 0。', size: 11 },
              { text: '全概率公式与贝叶斯公式是统计推断的核心工具。', size: 11 },
            ],
          },
          {
            lines: [{ text: '习题2-1 已知 P(A)=0.4, P(B)=0.5, P(AB)=0.2，求 P(A|B)。', size: 11 }],
          },
          {
            lines: [{ text: '习题2-2 抛一枚均匀硬币两次，求至少出现一次正面的概率。', size: 11 }],
          },
        ],
      }),
    );

    await fs.writeFile(
      answerPdfPath,
      buildSyntheticPdf({
        pages: [
          {
            lines: [
              { text: '第二章 参考答案', size: 15, bold: true },
              { text: '习题2-1 答案：0.4。解析：P(A|B)=0.2/0.5=0.4。', size: 11 },
              { text: '习题2-2 答案：3/4。解析：1 - (1/2)^2 = 3/4。', size: 11 },
            ],
          },
        ],
      }),
    );

    // 1. Offline ingest (zero API calls)
    const ingestRes = await execFileAsync(process.execPath, [
      cliBin,
      'ingest',
      '--title',
      'CLI零API概率论',
      '--pdf',
      pdfPath,
      '--content-mode',
      'auto',
      '--exercise-pages',
      '2-3',
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const ingested = JSON.parse(ingestRes.stdout) as {
      courseId: string;
      chapters: Array<{ id: string; kind: string }>;
      bridgeTasks: { summary: { pending: number } };
    };
    expect(ingested.courseId).toMatch(/^crs_/);
    expect(ingested.chapters).toHaveLength(2);
    expect(ingested.chapters[0]!.kind).toBe('lecture');
    expect(ingested.chapters[1]!.kind).toBe('exercise');
    expect(ingested.bridgeTasks.summary.pending).toBe(2);

    // Append answer_key source via `ingest --course <id>`
    const appendIngestRes = await execFileAsync(process.execPath, [
      cliBin,
      'ingest',
      '--course',
      ingested.courseId,
      '--pdf',
      answerPdfPath,
      '--content-mode',
      'answer_key',
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const appended = JSON.parse(appendIngestRes.stdout) as {
      bridgeTasks: { solveMode: string };
    };
    expect(appended.bridgeTasks.solveMode).toBe('extract_only');

    // 2. bridge list --json
    const listRes = await execFileAsync(process.execPath, [
      cliBin,
      'bridge',
      'list',
      '--course',
      ingested.courseId,
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const listed = JSON.parse(listRes.stdout) as {
      solveMode: string;
      tasks: Array<{ taskId: string; kind: string; status: string }>;
    };
    expect(listed.solveMode).toBe('extract_only');
    expect(listed.tasks.map((t) => t.taskId)).toEqual([
      'lecture_chapter:ch_01',
      'exercise_batch:ch_02:b1',
    ]);

    // 3. bridge export (with --out file + --render-png graceful without pdftoppm)
    const promptOutPath = path.join(dir, 'ch01-prompt.txt');
    const exportRes = await execFileAsync(process.execPath, [
      cliBin,
      'bridge',
      'export',
      '--course',
      ingested.courseId,
      '--task',
      'lecture_chapter:ch_01',
      '--render-png',
      '--out',
      promptOutPath,
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const exported = JSON.parse(exportRes.stdout) as {
      taskId: string;
      allowedRefs: string[];
      combinedPrompt: string;
      outputPath: string;
    };
    expect(exported.taskId).toBe('lecture_chapter:ch_01');
    expect(exported.allowedRefs).toEqual(['P1-1']);
    expect(exported.outputPath).toBe(promptOutPath);
    const writtenPrompt = await fs.readFile(promptOutPath, 'utf8');
    expect(writtenPrompt).toContain('条件概率公式');

    // Safety guard: refuse overwriting course.json via --out
    const unsafeOut = await runCliWithStdin(
      [
        'bridge',
        'export',
        '--course',
        ingested.courseId,
        '--task',
        'lecture_chapter:ch_01',
        '--out',
        path.join(dataDir, 'courses', ingested.courseId, 'course.json'),
        '--data-dir',
        dataDir,
      ],
      '',
    );
    expect(unsafeOut.code).toBe(1);
    expect(unsafeOut.stderr).toContain('安全拦截');

    // 4a. bridge import via --file <path> (lecture_chapter:ch_01)
    const ch1PayloadPath = path.join(dir, 'ch01-result.json');
    await fs.writeFile(
      ch1PayloadPath,
      JSON.stringify({
        summary: {
          overview: '本章介绍条件概率与贝叶斯公式。',
          keyTakeaways: [{ text: '条件概率 $P(A|B)=P(AB)/P(B)$', refs: ['P1-1'] }],
          examFocus: [{ text: '贝叶斯公式与全概率公式联用', refs: ['P1-1'] }],
        },
        formulas: [
          {
            name: '条件概率公式',
            latex: 'P(A|B)=\\frac{P(AB)}{P(B)}',
            variables: 'P(B)>0',
            refs: ['P1-1'],
          },
        ],
        full: {
          concepts: [
            { title: '条件概率', explanation: '在事件 B 发生条件下 A 的概率。', refs: ['P1-1'] },
          ],
          derivations: [],
          examples: [],
          pitfalls: [{ text: '注意分母 $P(B)$ 必须大于 0', refs: ['P1-1'] }],
        },
        supplements: [],
        questions: [
          {
            type: 'short_answer',
            difficulty: 'easy',
            stem: '写出条件概率的定义公式。',
            answer: '$P(A|B)=\\frac{P(AB)}{P(B)}$',
            explanation: '当 $P(B)>0$ 时按定义直接写出。',
            refs: ['P1-1'],
          },
        ],
      }),
      'utf8',
    );

    const impFileRes = await execFileAsync(process.execPath, [
      cliBin,
      'bridge',
      'import',
      '--course',
      ingested.courseId,
      '--task',
      'lecture_chapter:ch_01',
      '--file',
      ch1PayloadPath,
      '--provider',
      'claude-cli-sub',
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const impFile = JSON.parse(impFileRes.stdout) as {
      courseStatus: string;
      stats: { completedChapterCount: number };
    };
    expect(impFile.courseStatus).toBe('partial');
    expect(impFile.stats.completedChapterCount).toBe(1);

    // 4b. bridge import via stdin `--file -` (exercise_batch:ch_02:b1 in extract_only)
    const stdinPayload = JSON.stringify({
      questions: [
        {
          sourceNumber: '习题2-1',
          answerInferred: false,
          type: 'calculation',
          difficulty: 'easy',
          stem: '已知 $P(A)=0.4, P(B)=0.5, P(AB)=0.2$，求 $P(A|B)$。',
          answer: '',
          explanation: '',
          refs: ['P1-2'],
        },
        {
          sourceNumber: '习题2-2',
          answerInferred: false,
          type: 'calculation',
          difficulty: 'easy',
          stem: '抛一枚均匀硬币两次，求至少出现一次正面的概率。',
          answer: '',
          explanation: '',
          refs: ['P1-3'],
        },
      ],
      answerEntries: [],
      questionTypes: ['概率计算题'],
      pitfalls: [],
      formulas: [],
    });

    const impStdinRes = await runCliWithStdin(
      [
        'bridge',
        'import',
        '--course',
        ingested.courseId,
        '--task',
        'exercise_batch:ch_02:b1',
        '--file',
        '-',
        '--provider',
        'codex-cli-sub',
        '--json',
        '--data-dir',
        dataDir,
      ],
      stdinPayload,
    );
    expect(impStdinRes.code, impStdinRes.stderr).toBe(0);
    const impStdin = JSON.parse(impStdinRes.stdout) as {
      courseStatus: string;
      details: { assembledChapter: boolean };
    };
    expect(impStdin.details.assembledChapter).toBe(true);
    expect(impStdin.courseStatus).toBe('ready');

    // 5. bridge finalize --json -> offline answer-key backfill + Anki rebuild!
    const finRes = await execFileAsync(process.execPath, [
      cliBin,
      'bridge',
      'finalize',
      '--course',
      ingested.courseId,
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const finalized = JSON.parse(finRes.stdout) as {
      course: { status: string };
      backfill: { ran: boolean; matchedCount: number };
      remainingTasks: { pending: number };
      stats: { ankiCardCount: number };
    };
    expect(finalized.course.status).toBe('ready');
    expect(finalized.backfill.ran).toBe(true);
    expect(finalized.backfill.matchedCount).toBe(2);
    expect(finalized.remainingTasks.pending).toBe(0);
    expect(finalized.stats.ankiCardCount).toBeGreaterThanOrEqual(4);

    // 6. status <courseId> --json verifies ready course & all chapters ready
    const statusRes = await execFileAsync(process.execPath, [
      cliBin,
      'status',
      ingested.courseId,
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const statusObj = JSON.parse(statusRes.stdout) as {
      course: { status: string; stats: { completedChapterCount: number; questionCount: number } };
      chapters: Array<{ notesStatus: string }>;
    };
    expect(statusObj.course.status).toBe('ready');
    expect(statusObj.course.stats.completedChapterCount).toBe(2);
    expect(statusObj.course.stats.questionCount).toBe(3);
    expect(statusObj.chapters.every((c) => c.notesStatus === 'ready')).toBe(true);

    // 7. export --format anki-csv verifies valid exported flashcards with backfilled answers
    const outAnkiCsv = path.join(dir, 'bridge-anki.csv');
    const ankiExpRes = await execFileAsync(process.execPath, [
      cliBin,
      'export',
      '--course',
      ingested.courseId,
      '--format',
      'anki-csv',
      '--out',
      outAnkiCsv,
      '--data-dir',
      dataDir,
    ]);
    expect(ankiExpRes.stdout).toContain('已导出');
    const ankiCsvText = await fs.readFile(outAnkiCsv, 'utf8');
    const parsedAnki = parseAnkiCsv(ankiCsvText);
    expect(parsedAnki.rows.length).toBeGreaterThanOrEqual(4);
    expect(ankiCsvText).toContain('0.4');
    expect(ankiCsvText).toContain('3/4');

    // 8. [C-P1-1 / C-P2-3 / C-P3-6 / D-P1-7 / C-P0-1] CLI hardening checks:
    // 8a. Refuses silently overwriting existing --out file without --force, allows with --force
    const overwriteBlocked = await runCliWithStdin(
      [
        'bridge',
        'export',
        '--course',
        ingested.courseId,
        '--task',
        'lecture_chapter:ch_01',
        '--out',
        promptOutPath,
        '--data-dir',
        dataDir,
      ],
      '',
    );
    expect(overwriteBlocked.code).toBe(1);
    expect(overwriteBlocked.stderr).toContain('--force');

    const overwriteForced = await runCliWithStdin(
      [
        'bridge',
        'export',
        '--course',
        ingested.courseId,
        '--task',
        'lecture_chapter:ch_01',
        '--out',
        promptOutPath,
        '--force',
        '--json',
        '--data-dir',
        dataDir,
      ],
      '',
    );
    expect(overwriteForced.code, overwriteForced.stderr).toBe(0);

    // 8b. Refuses writing to .lock or arbitrary internal files inside dataDir
    const lockBlocked = await runCliWithStdin(
      [
        'bridge',
        'export',
        '--course',
        ingested.courseId,
        '--task',
        'lecture_chapter:ch_01',
        '--out',
        path.join(dataDir, 'courses', ingested.courseId, '.lock'),
        '--force',
        '--data-dir',
        dataDir,
      ],
      '',
    );
    expect(lockBlocked.code).toBe(1);
    expect(lockBlocked.stderr).toContain('安全拦截');

    // 8c. Rejects invalid --exercise-batch-pages (NaN / 0 / >4)
    const badBatchArg = await runCliWithStdin(
      [
        'bridge',
        'list',
        '--course',
        ingested.courseId,
        '--exercise-batch-pages',
        'abc',
        '--data-dir',
        dataDir,
      ],
      '',
    );
    expect(badBatchArg.code).toBe(1);
    expect(badBatchArg.stderr).toContain('--exercise-batch-pages');

    // 8d. Rejects mismatched --snapshot hash
    const staleSnap = await runCliWithStdin(
      [
        'bridge',
        'import',
        '--course',
        ingested.courseId,
        '--task',
        'lecture_chapter:ch_01',
        '--file',
        ch1PayloadPath,
        '--snapshot',
        '0000000000000000',
        '--data-dir',
        dataDir,
      ],
      '',
    );
    expect(staleSnap.code).toBe(1);
    expect(staleSnap.stderr).toContain('快照已过期');

    // 8e. [C-P2-3] Explicit no-pdftoppm degraded branch (empty PATH + cleared COURSE_NOTES_PDFTOPPM_PATH)
    const noPopplerCli = await runCliWithStdin(
      [
        'bridge',
        'export',
        '--course',
        ingested.courseId,
        '--task',
        'lecture_chapter:ch_01',
        '--render-png',
        '--json',
        '--data-dir',
        dataDir,
      ],
      '',
      { PATH: '', Path: '', COURSE_NOTES_PDFTOPPM_PATH: undefined },
    );
    expect(noPopplerCli.code, noPopplerCli.stderr).toBe(0);
    const noPopplerParsed = JSON.parse(noPopplerCli.stdout) as {
      imagePaths: string[];
      meta: { hasPdftoppm?: boolean };
      warnings: string[];
    };
    expect(noPopplerParsed.imagePaths).toEqual([]);
    expect(noPopplerParsed.meta.hasPdftoppm).toBe(false);
    expect(noPopplerParsed.warnings.some((w) => w.includes('poppler-utils'))).toBe(true);
  });

  it('builds a native .pptx deck end-to-end via CLI `build --pptx ... --mock`', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const pptxPath = path.join(dir, 'cli-lecture.pptx');

    await writeZipArchiveToFile(pptxPath, [
      {
        name: 'ppt/presentation.xml',
        data: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`,
      },
      {
        name: 'ppt/slides/slide1.xml',
        data: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第一讲 梯度下降法</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>沿负梯度方向迭代更新参数以最小化目标函数，步长过大可能发散。</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      },
      {
        name: 'ppt/slides/slide2.xml',
        data: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>学习率衰减与动量加速</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>加入动量项可平滑震荡并加速收敛至局部极小值。</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      },
    ]);

    const buildRes = await execFileAsync(process.execPath, [
      cliBin,
      'build',
      '--title',
      'CLI原生PPTX构建测试',
      '--pptx',
      pptxPath,
      '--mock',
      '--json',
      '--data-dir',
      dataDir,
    ]);
    const built = JSON.parse(buildRes.stdout) as {
      course: {
        id: string;
        status: string;
        sources: Array<{ kind: string; pageCount?: number }>;
        stats: { chapterCount: number; questionCount: number };
      };
      job: { status: string };
    };
    expect(built.job.status).toBe('completed');
    expect(built.course.status).toBe('ready');
    expect(built.course.sources[0]!.kind).toBe('pptx');
    expect(built.course.sources[0]!.pageCount).toBe(2);
    expect(built.course.stats.chapterCount).toBeGreaterThanOrEqual(1);
    expect(built.course.stats.questionCount).toBeGreaterThanOrEqual(4);
  });
});
