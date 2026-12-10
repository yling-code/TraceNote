import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { DEMO_COURSE_ID, parseAnkiCsv } from '@course-notes/core';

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

describe('course-notes CLI (status / build / export)', () => {
  it('seeds demo course via status --seed-demo, inspects status, and exports valid Anki CSV', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const outCsv = path.join(dir, 'demo.csv');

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

    const exportRes = await execFileAsync(process.execPath, [
      cliBin,
      'export',
      '--course',
      DEMO_COURSE_ID,
      '--format',
      'anki-csv',
      '--out',
      outCsv,
      '--data-dir',
      dataDir,
    ]);
    expect(exportRes.stdout).toContain('已导出');

    const csvText = await fs.readFile(outCsv, 'utf8');
    const parsed = parseAnkiCsv(csvText);
    expect(parsed.rows.length).toBeGreaterThanOrEqual(30);
    expect(parsed.headers['notetype']).toBe('Basic');
  });

  it('runs build --estimate-only and build --mock purely via CLI on a transcript file', async () => {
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
      '--data-dir',
      dataDir,
    ]);
    expect(buildRes.stdout).toContain('completed');
    expect(buildRes.stdout).toContain('CLI线性代数完整测试');
  });
});
