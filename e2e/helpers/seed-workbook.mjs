import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const coreUrl = pathToFileURL(path.join(repoRoot, 'packages', 'core', 'dist', 'index.js')).href;
const { buildSyntheticPdf, CourseNotesService } = await import(coreUrl);

export const SYNTHETIC_WORKBOOK_TITLE = '高等数学进阶：极限讲义与同步习题册';

/**
 * Build a deterministic, privacy-safe 8-page synthetic textbook PDF containing:
 * - Pages 1-2: Lecture chapter (yields AI practice questions)
 * - Pages 3-5: Original textbook exercises including a figure question (yields book exercises)
 * - Page 6: Reference answer key for pages 3-5
 * - Pages 7-8: Chapter 2 lecture + simulated scanned page p.8 (yields scan warning & manual paste)
 */
export function buildSyntheticWorkbookPdfBuffer() {
  return buildSyntheticPdf({
    title: SYNTHETIC_WORKBOOK_TITLE,
    bookmarks: [
      { title: '第一章 极限与连续综合', page: 1, level: 0 },
      { title: '第二章 导数积分与扫描补充', page: 7, level: 0 },
    ],
    pages: [
      {
        lines: [
          { text: '第一章 极限与连续综合', size: 16, bold: true },
          { text: '1.1 数列极限与单调有界准则', size: 13, bold: true },
          { text: '若数列 {xn} 单调递增且有上界，则数列必收敛于某一有限极限 A。', size: 11 },
          { text: '常见等价无穷小：x -> 0 时，sin x ~ x, tan x ~ x, ln(1+x) ~ x。', size: 11 },
          { text: '1.2 两个重要极限与夹逼准则', size: 13, bold: true },
          {
            text: 'Formula: lim_{x->0} sin(x)/x = 1, lim_{x->inf} (1 + 1/x)^x = e',
            size: 12,
            bold: true,
          },
        ],
      },
      {
        lines: [
          { text: '1.3 函数的连续性与间断点分类', size: 14, bold: true },
          { text: '第一类间断点（左右极限均存在）：可去间断点、跳跃间断点。', size: 11 },
          { text: '第二类间断点（至少一侧极限不存在）：无穷间断点、震荡间断点。', size: 11 },
          {
            text: '闭区间连续函数必有最大值、最小值，并满足零点存在定理与介值定理。',
            size: 11,
          },
        ],
      },
      {
        lines: [
          { text: '习题一', size: 15, bold: true },
          { text: '习题1-1. 下列关于收敛数列的叙述中正确的是（ ）。', size: 11 },
          { text: 'A. 有界数列必收敛  B. 收敛数列必有界', size: 10 },
          { text: 'C. 单调数列必收敛  D. 发散数列必无界', size: 10 },
          { text: '习题1-2. 如图 1-1 所示，结合函数曲线求极限：', size: 11 },
          { text: 'lim_{x->0} (sin 3x)/(tan 5x) 的精确值。', size: 11 },
          { text: '习题1-3. 求重要极限 lim_{x->inf} (1 + 2/x)^{3x}。', size: 11 },
        ],
        embeddedFormulaImages: 1,
      },
      {
        lines: [
          { text: '习题1-4. 当 x -> 0 时，与 x^2 同阶的无穷小是（ ）。', size: 11 },
          { text: 'A. sin x  B. 1 - cos x  C. ln(1+x)  D. e^x - 1', size: 10 },
          { text: '习题1-5. 判别 f(x) = (sin x)/x 在 x = 0 处的间断点类型。', size: 11 },
          { text: '习题1-6. 证明方程 x^3 + 3x - 1 = 0 在 (0, 1) 内有实根。', size: 11 },
        ],
      },
      {
        lines: [
          { text: '习题1-7. 求极限 lim_{x->0} (e^x - 1 - x) / x^2。', size: 11 },
          { text: '习题1-8. 设 x1 = 1, x_{n+1} = sqrt(2 + xn)，求极限。', size: 11 },
        ],
      },
      {
        lines: [
          { text: '习题参考答案', size: 15, bold: true },
          { text: '习题1-1. B（收敛数列必有界，反例 (-1)^n 有界但发散）。', size: 11 },
          { text: '习题1-2. 3/5（由 sin 3x ~ 3x 与 tan 5x ~ 5x 直接替换）。', size: 11 },
          { text: '习题1-3. e^6（改写为 [(1 + 2/x)^{x/2}]^6 趋近于 e^6）。', size: 11 },
          { text: '习题1-4. B（1 - cos x ~ x^2 / 2 与 x^2 同阶）。', size: 11 },
          { text: '习题1-5. 可去间断点，补充定义 f(0) = 1 即可连续。', size: 11 },
          { text: '习题1-6. f(0)=-1<0, f(1)=3>0，由零点定理即得证。', size: 11 },
          { text: '习题1-7. 1/2（利用泰勒展开 e^x = 1 + x + x^2/2 + o(x^2)）。', size: 11 },
          { text: '习题1-8. 极限为 2（单调递增有上界，解 L = sqrt(2+L)）。', size: 11 },
        ],
      },
      {
        lines: [
          { text: '第二章 导数积分与扫描补充', size: 16, bold: true },
          { text: '2.1 导数定义与高阶求导', size: 13, bold: true },
          {
            text: '本章第 7 页为正常可提取公式文本层，第 8 页为模拟纯图片扫描讲义页。',
            size: 11,
          },
          {
            text: 'Formula: (uv)^(n) = sum_{k=0}^n C(n,k) u^(n-k) v^(k)',
            size: 12,
            bold: true,
          },
        ],
      },
      {
        scanned: true,
      },
    ],
  });
}

export async function seedSyntheticWorkbookCourse(dataDir) {
  const svc = new CourseNotesService({ dataDir, readOnly: false });
  await svc.ensureDemoCourse();

  const pdfBuf = buildSyntheticWorkbookPdfBuffer();
  const course = await svc.createCourse({
    title: SYNTHETIC_WORKBOOK_TITLE,
    description: '合成测试讲义 + 习题专章 + 模拟扫描页（仅用于 E2E 回归与公开演示）',
    files: [
      {
        name: 'calculus-v04-workbook.pdf',
        kind: 'pdf',
        buffer: pdfBuf,
        contentMode: 'auto',
        exercisePageRanges: [{ start: 3, end: 6 }],
      },
    ],
  });

  await svc.ingestCourse(course.id);

  const job = await svc.startBuildJob(course.id, {
    mode: 'full',
    useMock: true,
    awaitCompletion: true,
  });

  if (job.status !== 'completed') {
    throw new Error(
      `Synthetic workbook build did not complete: status=${job.status} error=${job.error ?? ''}`,
    );
  }

  const questions = await svc.getCourseQuestions(course.id);
  const overview = await svc.getCourseOverview(course.id);
  const chKindMap = new Map((overview?.chapters ?? []).map((c) => [c.id, c.kind ?? 'lecture']));

  let bookQuestionCount = 0;
  let aiQuestionCount = 0;
  for (const q of questions) {
    const origin =
      q.origin ?? (chKindMap.get(q.chapterId) === 'exercise' ? 'book' : 'ai_generated');
    if (origin === 'book') bookQuestionCount++;
    else aiQuestionCount++;
  }

  if (bookQuestionCount === 0 || aiQuestionCount === 0) {
    throw new Error(
      `Expected both book and AI questions in synthetic workbook, got book=${bookQuestionCount} ai=${aiQuestionCount}`,
    );
  }

  return {
    courseId: course.id,
    bookQuestionCount,
    aiQuestionCount,
  };
}

// CLI entrypoint when spawned from CJS Playwright worker
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const targetDir = process.argv[2];
  if (!targetDir) {
    console.error('Usage: node e2e/helpers/seed-workbook.mjs <isolatedDataDir>');
    process.exit(2);
  }
  const result = await seedSyntheticWorkbookCourse(targetDir);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
