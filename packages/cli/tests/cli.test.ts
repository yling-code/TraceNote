import { execFile } from 'node:child_process';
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
} from '@course-notes/core';

const execFileAsync = promisify(execFile);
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

    // Verify CLI --help banner reports current v0.3.3 version
    const helpRes = await execFileAsync(process.execPath, [cliBin, '--help']);
    expect(helpRes.stdout).toContain('CLI v0.3.3');
  });
});
