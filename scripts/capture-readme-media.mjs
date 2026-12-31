#!/usr/bin/env node
/* global document, fetch, localStorage, setTimeout, window */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import gifenc from 'gifenc';
import { PNG } from 'pngjs';

const { GIFEncoder, quantize, applyPalette } = gifenc;

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const WEB_DIR = path.join(REPO_ROOT, 'packages', 'web');
const OUT_DIR = path.join(REPO_ROOT, 'docs', 'screenshots');
const DEMO_COURSE_ID = 'crs_demo_calculus';

const SENSITIVE_ENV_KEYS = [
  'COURSE_NOTES_LLM_API_KEY',
  'COURSE_NOTES_LLM_BASE_URL',
  'COURSE_NOTES_LLM_MODEL',
  'COURSE_NOTES_LLM_PRESET',
  'COURSE_NOTES_LLM_CURRENCY',
  'COURSE_NOTES_VLM_MODE',
  'COURSE_NOTES_VLM_API_KEY',
  'COURSE_NOTES_VLM_BASE_URL',
  'COURSE_NOTES_VLM_MODEL',
  'COURSE_NOTES_VLM_PRESET',
  'COURSE_NOTES_VLM_CURRENCY',
  'COURSE_NOTES_PDFTOPPM_PATH',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY',
  'DASHSCOPE_API_KEY',
  'TRACENOTE_PORTABLE',
  'TRACENOTE_LOCAL_LAUNCHER',
  'TRACENOTE_SHUTDOWN_TOKEN',
  'VERCEL',
];

const SYSTEM_BROWSER_CANDIDATES = {
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ],
};

function resolveBrowserLaunchOptions() {
  const envExe = process.env.PLAYWRIGHT_BROWSER_EXECUTABLE?.trim();
  if (envExe && fs.existsSync(envExe)) return { executablePath: envExe };
  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) return {};
  } catch {
    // Fallback to system browser
  }
  for (const candidate of SYSTEM_BROWSER_CANDIDATES[process.platform] ?? []) {
    if (fs.existsSync(candidate)) return { executablePath: candidate };
  }
  return {};
}

function buildSanitizedEnv(dataDir) {
  const env = { ...process.env };
  for (const key of SENSITIVE_ENV_KEYS) env[key] = '';
  env.COURSE_NOTES_DATA_DIR = dataDir;
  env.COURSE_NOTES_READONLY_DEMO = '0';
  env.NEXT_TELEMETRY_DISABLED = '1';
  env.NODE_ENV = 'production';
  return env;
}

function tryListenPort(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(null));
    srv.listen(port, '127.0.0.1', () => {
      const addr = srv.address();
      const bound = typeof addr === 'object' && addr ? addr.port : port;
      srv.close(() => resolve(bound));
    });
  });
}

async function findFreePort(preferredPort) {
  return (await tryListenPort(preferredPort)) ?? (await tryListenPort(0));
}

function assertBuildReady() {
  const nextBin = path.join(WEB_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');
  const buildId = path.join(WEB_DIR, '.next', 'BUILD_ID');
  const coreDist = path.join(REPO_ROOT, 'packages', 'core', 'dist', 'index.js');
  const pdfWorker = path.join(WEB_DIR, 'public', 'pdfjs', 'pdf.worker.min.mjs');
  for (const [label, file] of [
    ['core build', coreDist],
    ['web build', buildId],
    ['pdfjs worker', pdfWorker],
    ['next bin', nextBin],
  ]) {
    if (!fs.existsSync(file)) {
      throw new Error(`Missing ${label} (${file}). Run "pnpm build" first.`);
    }
  }
  return nextBin;
}

function assertSafeTempDir(dir) {
  const resolved = path.resolve(dir).toLowerCase();
  const tmpRoot = path.resolve(os.tmpdir()).toLowerCase();
  const repoData = path.resolve(REPO_ROOT, 'data').toLowerCase();
  if (resolved.startsWith(repoData)) {
    throw new Error(`Privacy guard: refusing to touch repo ./data (${dir})`);
  }
  if (!resolved.startsWith(tmpRoot)) {
    throw new Error(`Privacy guard: dataDir must be under os.tmpdir() (${dir})`);
  }
}

async function waitForHealth(url, child, getLogs) {
  const deadline = Date.now() + 30_000;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Web server exited early (${child.exitCode}). Logs:\n${getLogs()}`);
    }
    try {
      const res = await fetch(`${url}/api/health`, { cache: 'no-store' });
      if (res.ok) {
        const body = await res.json();
        if (body.ok) {
          if (body.capabilities?.mode !== 'unconfigured') {
            throw new Error(
              `Privacy guard failed: expected keyless unconfigured mode, got ${body.capabilities?.mode}`,
            );
          }
          return;
        }
      }
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}/api/health (${lastErr}). Logs:\n${getLogs()}`);
}

async function removeDirWithRetry(dir) {
  for (let i = 0; i < 6; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

function optimizePng(rawBuf) {
  const decoded = PNG.sync.read(rawBuf);
  const reencoded = PNG.sync.write(decoded, {
    colorType: 2,
    inputHasAlpha: true,
    deflateLevel: 9,
    filterType: 4,
  });
  return reencoded.length < rawBuf.length ? reencoded : rawBuf;
}

async function saveShot(page, filename, options = {}) {
  await assertZeroKatexErrors(page, filename);
  const raw = await page.screenshot({ type: 'png', ...options });
  const optimized = optimizePng(raw);
  const dest = path.join(OUT_DIR, filename);
  fs.writeFileSync(dest, optimized);
  console.log(`[PNG] ${filename} (${(optimized.length / 1024).toFixed(1)} KB)`);
  return optimized;
}

async function assertZeroKatexErrors(page, label) {
  const errCount = await page.locator('.katex-error').count();
  if (errCount > 0) {
    throw new Error(`Detected ${errCount} .katex-error elements while capturing ${label}`);
  }
}

async function waitForPdfCanvas(page, selector = 'canvas.pdf-canvas') {
  const canvas = page.locator(selector).first();
  await canvas.waitFor({ state: 'visible', timeout: 15_000 });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const ready = await canvas.evaluate((el) => el.width > 0 && el.height > 0);
    if (ready) {
      await page.waitForTimeout(260);
      return;
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out waiting for PDF canvas render: ${selector}`);
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    localStorage.setItem('cn_theme', t);
  }, theme);
  await page.waitForTimeout(220);
}

async function showClickCue(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.evaluate(
    ({ x, y }) => {
      document.getElementById('tn-demo-cue')?.remove();
      const wrap = document.createElement('div');
      wrap.id = 'tn-demo-cue';
      wrap.style.cssText = [
        'position:fixed',
        `left:${x}px`,
        `top:${y}px`,
        'width:34px',
        'height:34px',
        'margin-left:-17px',
        'margin-top:-17px',
        'border-radius:999px',
        'border:3px solid #155e5f',
        'background:rgba(21,94,95,0.22)',
        'box-shadow:0 0 0 6px rgba(70,181,179,0.26)',
        'pointer-events:none',
        'z-index:99999',
      ].join(';');
      const dot = document.createElement('div');
      dot.style.cssText = [
        'position:absolute',
        'left:50%',
        'top:50%',
        'width:10px',
        'height:10px',
        'margin-left:-5px',
        'margin-top:-5px',
        'border-radius:999px',
        'background:#155e5f',
        'border:2px solid #ffffff',
      ].join(';');
      wrap.appendChild(dot);
      document.body.appendChild(wrap);
    },
    { x: cx, y: cy },
  );
  await page.waitForTimeout(80);
}

async function clearClickCue(page) {
  await page.evaluate(() => {
    document.getElementById('tn-demo-cue')?.remove();
  });
}

function encodeGifFromFrames(frames) {
  if (!frames.length) throw new Error('No GIF frames captured.');

  const deduped = [];
  for (const frame of frames) {
    const decoded = PNG.sync.read(frame.pngBuffer);
    const prev = deduped[deduped.length - 1];
    if (prev && Buffer.compare(prev.decoded.data, decoded.data) === 0) {
      prev.delayMs += frame.delayMs;
      continue;
    }
    deduped.push({ label: frame.label, decoded, delayMs: frame.delayMs });
  }

  const gif = GIFEncoder();
  for (let i = 0; i < deduped.length; i++) {
    const { decoded, delayMs } = deduped[i];
    const palette = quantize(decoded.data, 256);
    const index = applyPalette(decoded.data, palette);
    gif.writeFrame(index, decoded.width, decoded.height, {
      palette,
      delay: delayMs,
      ...(i === 0 ? { repeat: 0 } : {}),
      dispose: 1,
    });
  }

  gif.finish();
  return Buffer.from(gif.bytes());
}

/** Seed realistic multi-week study activity events inside isolated temp dataDir so the 12-week heatmap looks alive. */
function seedHeatmapActivityLog(dataDir, courseId, sampleQuestionId, sampleChapterId) {
  const actPath = path.join(dataDir, 'courses', courseId, 'study-activity.jsonl');
  const now = new Date();
  // Relative day offsets (0 = today) with varying intensity counts so all 4 heatmap levels appear
  const schedule = [
    [0, 5],
    [1, 3],
    [2, 6],
    [3, 2],
    [4, 4],
    [5, 3],
    [7, 2],
    [8, 5],
    [10, 4],
    [11, 2],
    [12, 7],
    [14, 3],
    [16, 1],
    [17, 4],
    [18, 6],
    [20, 2],
    [22, 5],
    [24, 3],
    [25, 2],
    [27, 4],
    [30, 6],
    [31, 2],
    [34, 3],
    [36, 5],
    [39, 1],
    [42, 4],
    [45, 3],
    [48, 6],
    [52, 2],
    [56, 4],
    [61, 3],
    [65, 5],
    [70, 2],
    [74, 3],
    [78, 1],
  ];
  const lines = [];
  for (const [daysAgo, count] of schedule) {
    const d = new Date(now.getTime() - daysAgo * 86_400_000);
    d.setHours(19, 30, 0, 0);
    const iso = d.toISOString();
    lines.push(
      JSON.stringify({
        id: `act_seed_${daysAgo}`,
        kind: 'practice',
        at: iso,
        questionId: sampleQuestionId,
        chapterId: sampleChapterId,
        count,
        status: 'mastered',
      }),
    );
  }
  fs.appendFileSync(actPath, `${lines.join('\n')}\n`, 'utf8');
}

async function seedIsolatedMediaData(dataDir) {
  const seedModUrl = pathToFileURL(
    path.join(REPO_ROOT, 'e2e', 'helpers', 'seed-workbook.mjs'),
  ).href;
  const coreModUrl = pathToFileURL(
    path.join(REPO_ROOT, 'packages', 'core', 'dist', 'index.js'),
  ).href;

  const { buildSyntheticWorkbookPdfBuffer, seedSyntheticWorkbookCourse } = await import(seedModUrl);
  const { BRIDGE_HASH_MODEL, CourseNotesService, SCHEMA_VERSION, computeVlmPageInputHash } =
    await import(coreModUrl);

  const prevEnv = {};
  for (const key of [...SENSITIVE_ENV_KEYS, 'COURSE_NOTES_DATA_DIR']) {
    prevEnv[key] = process.env[key];
    process.env[key] = key === 'COURSE_NOTES_DATA_DIR' ? dataDir : '';
  }

  try {
    const seeded = await seedSyntheticWorkbookCourse(dataDir);
    const svc = new CourseNotesService({ dataDir, readOnly: false });

    // Pin synthetic workbook course & assign category tag for v0.7 Home workbench showcase
    await svc.updateCourseMeta(seeded.courseId, {
      pinned: true,
      category: '高数核心',
    });

    // 1. Add Mermaid visual diagrams & mistake reason tags to original book exercises
    const wbQuestions = await svc.getCourseQuestions(seeded.courseId);
    const wbOverview = await svc.getCourseOverview(seeded.courseId);
    const chKindMap = new Map((wbOverview?.chapters ?? []).map((c) => [c.id, c.kind ?? 'lecture']));
    const bookQuestions = wbQuestions.filter(
      (q) =>
        (q.origin ?? (chKindMap.get(q.chapterId) === 'exercise' ? 'book' : 'ai_generated')) ===
        'book',
    );
    const firstBookQ = bookQuestions[0];
    const secondBookQ = bookQuestions[1];

    if (firstBookQ) {
      await svc.solveQuestion(seeded.courseId, firstBookQ.id, {
        mode: 'diagram_only',
        useMock: true,
      });
      await svc.setQuestionMastery(seeded.courseId, {
        questionId: firstBookQ.id,
        status: 'wrong',
        mistakeTag: 'concept',
      });
    }
    if (secondBookQ) {
      await svc.solveQuestion(seeded.courseId, secondBookQ.id, {
        mode: 'diagram_only',
        useMock: true,
      });
      await svc.setQuestionMastery(seeded.courseId, {
        questionId: secondBookQ.id,
        status: 'wrong',
        mistakeTag: 'formula',
      });
    }

    // Seed multi-week heatmap check-in history on isolated temp course
    if (firstBookQ) {
      seedHeatmapActivityLog(dataDir, seeded.courseId, firstBookQ.id, firstBookQ.chapterId);
    }

    // 2. Mark 1 demo course question as wrong so Home shows SM-2 due badges on both active cards
    const demoQuestions = await svc.getCourseQuestions(DEMO_COURSE_ID);
    if (demoQuestions[0]) {
      await svc.setQuestionMastery(DEMO_COURSE_ID, {
        questionId: demoQuestions[0].id,
        status: 'wrong',
        mistakeTag: 'formula',
      });
    }

    // 3. Create 1 small archived course so Home showcases v0.7 Archive Collapse cleanly
    const archivedCourse = await svc.createCourse({
      title: '线性代数期末速通（已结课归档）',
      pastedText:
        '第一章 行列式与矩阵变换\n矩阵可逆当且仅当行列式非零；相似矩阵具有相同的特征多项式与迹。',
    });
    await svc.ingestCourse(archivedCourse.id);
    await svc.updateCourseMeta(archivedCourse.id, { archived: true, category: '线代' });

    const uploadPdfPath = path.join(dataDir, 'calculus-v072-workbook.pdf');
    fs.writeFileSync(uploadPdfPath, buildSyntheticWorkbookPdfBuffer());

    return {
      workbookCourseId: seeded.courseId,
      uploadPdfPath,
      async seedBuildShowcaseCourse() {
        const prev = {};
        for (const key of [...SENSITIVE_ENV_KEYS, 'COURSE_NOTES_DATA_DIR']) {
          prev[key] = process.env[key];
          process.env[key] = key === 'COURSE_NOTES_DATA_DIR' ? dataDir : '';
        }
        try {
          const s = new CourseNotesService({ dataDir, readOnly: false });
          const created = await s.createCourse({
            title: '高等数学习题精讲（已缓存识图）',
            files: [
              {
                name: 'calculus-v072-workbook.pdf',
                kind: 'pdf',
                buffer: buildSyntheticWorkbookPdfBuffer(),
              },
            ],
          });
          const ing = await s.ingestCourse(created.id);
          const pdfSrc = ing.course.sources[0];
          const vlmPages = (pdfSrc?.pages ?? []).filter(
            (p) => p.kind === 'scanned' || p.kind === 'formula_dense',
          );
          for (const p of vlmPages) {
            await s.store.saveVlmPage(created.id, {
              schemaVersion: SCHEMA_VERSION,
              sourceId: pdfSrc.id,
              page: p.page,
              inputHash: computeVlmPageInputHash({
                sha256: pdfSrc.sha256,
                page: p.page,
                hashModel: BRIDGE_HASH_MODEL,
                promptTag: p.isExercisePage ? 'ex' : 'lec',
              }),
              hashModel: BRIDGE_HASH_MODEL,
              providerModel: 'bridge:demo-ocr',
              text: '已缓存 VLM 识图文本：牛顿-莱布尼茨公式与分部积分推导。',
              createdAt: new Date().toISOString(),
            });
          }
          await s.estimateCourse(created.id);
          return created.id;
        } finally {
          for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        }
      },
    };
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'dump-gif-keyframes': { type: 'string' },
    },
  });
  const dumpKeyframesDir = values['dump-gif-keyframes']
    ? path.resolve(values['dump-gif-keyframes'])
    : null;

  const nextBin = assertBuildReady();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracenote-media-'));
  assertSafeTempDir(dataDir);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log(`[Setup] Isolated temp COURSE_NOTES_DATA_DIR: ${dataDir}`);
  let child = null;
  let browser = null;

  try {
    const { workbookCourseId, seedBuildShowcaseCourse } = await seedIsolatedMediaData(dataDir);
    const port = await findFreePort(3120);
    const baseUrl = `http://127.0.0.1:${port}`;
    const logs = [];

    child = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(port)], {
      cwd: WEB_DIR,
      env: buildSanitizedEnv(dataDir),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout?.on('data', (c) => logs.push(c.toString('utf8')));
    child.stderr?.on('data', (c) => logs.push(c.toString('utf8')));

    await waitForHealth(baseUrl, child, () => logs.join(''));
    console.log(`[Setup] Isolated web server healthy at ${baseUrl} (keyless mode verified)`);

    browser = await chromium.launch({
      headless: true,
      ...resolveBrowserLaunchOptions(),
    });

    // ==================== PART 1: High-DPI Static Screenshots (1280x800 @ 2x) ====================
    const hdCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      locale: 'zh-CN',
    });
    const page = await hdCtx.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    // 01-home-demo.png: Light Home Workbench with 12-week heatmap, SM-2 due badges, pin/category/archive & .zip bundle import
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await setTheme(page, 'light');
    await page.getByTestId('home-study-heatmap-card').waitFor({ state: 'visible' });
    await page.getByTestId('home-due-review-link').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(260);
    const homeHeight = await page.evaluate(() =>
      Math.min(920, Math.max(800, document.body.scrollHeight + 16)),
    );
    await page.setViewportSize({ width: 1280, height: homeHeight });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(180);
    await saveShot(page, '01-home-demo.png');
    await page.setViewportSize({ width: 1280, height: 800 });

    // 02-reader-pdf-jump.png: Light 3-pane reader (PDF floating turn controls + draggable resizer + 公式速查 + pdf:p2 jump)
    await page.goto(`${baseUrl}/courses/${DEMO_COURSE_ID}`, { waitUntil: 'networkidle' });
    await setTheme(page, 'light');
    await waitForPdfCanvas(page);
    await page.getByRole('tab', { name: /公式速查/ }).click();
    await page.locator('.notes-sheet button.cite-chip', { hasText: 'pdf:p2' }).first().click();
    await page.getByTestId('pdf-jump-notice').waitFor({ state: 'visible' });
    await waitForPdfCanvas(page);
    // Hover over reader-pane-resizer briefly so the pine-smoke hairline is crisp, and hover PDF viewport
    await page.getByTestId('reader-pane-resizer').hover();
    await page.waitForTimeout(180);
    await saveShot(page, '02-reader-pdf-jump.png');

    // 03-reader-full-transcript-jump.png: Full Notes + Transcript jump highlight
    await page.getByRole('tab', { name: '完整笔记' }).click();
    await page
      .locator('.notes-sheet button.cite-chip', { hasText: 'transcript:03:46' })
      .first()
      .click();
    await page.waitForTimeout(350);
    await saveShot(page, '03-reader-full-transcript-jump.png');

    // 04-quiz-page.png: Light quiz page (原书/AI 分离, 专注单题切换, 错因标签, 三态错题本, Mermaid diagram & AI tutor drawer)
    await page.goto(`${baseUrl}/courses/${workbookCourseId}?tab=quiz`, {
      waitUntil: 'networkidle',
    });
    await setTheme(page, 'light');
    await page.getByTestId('quiz-origin-book').click();
    const firstQuizCard = page.getByTestId('quiz-question-card').first();
    await firstQuizCard.waitFor({ state: 'visible' });
    await firstQuizCard.locator('button.quiz-opt').first().click();
    await firstQuizCard
      .getByTestId('diagram-block-mermaid')
      .locator('.diagram-stage svg')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await firstQuizCard.getByTestId('quiz-tutor-toggle-btn').click();
    const tutorDrawer = firstQuizCard.getByTestId('quiz-tutor-drawer');
    await tutorDrawer.getByTestId('quiz-tutor-input').fill('为什么有界数列不一定收敛？请举个反例');
    await tutorDrawer.getByTestId('quiz-tutor-send-btn').click();
    await tutorDrawer.getByTestId('quiz-tutor-msg-ai').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    const quizBox = await firstQuizCard.boundingBox();
    const shotHeight = quizBox
      ? Math.min(1440, Math.max(960, Math.ceil(quizBox.y + quizBox.height + 36)))
      : 1280;
    await page.setViewportSize({ width: 1280, height: shotHeight });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await saveShot(page, '04-quiz-page.png');
    await page.setViewportSize({ width: 1280, height: 800 });

    // 05-anki-csv-preview.png: Light 3D focus flashcard studio + Anki/Excel dual export
    await page.goto(`${baseUrl}/courses/${DEMO_COURSE_ID}?tab=anki`, { waitUntil: 'networkidle' });
    await setTheme(page, 'light');
    const lightCard3d = page.locator('.flashcard-3d');
    await lightCard3d.waitFor({ state: 'visible' });
    await lightCard3d.click();
    await page.waitForTimeout(700);
    await saveShot(page, '05-anki-csv-preview.png');

    // 05b-anki-grid-overview.png: Light Flashcard grid overview
    await page.getByTestId('anki-toggle-concepts').click();
    await page.getByRole('button', { name: '网格总览' }).click();
    await page.locator('.mini-flashcard').nth(1).waitFor({ state: 'visible' });
    await page.locator('.mini-flashcard').nth(1).click();
    await page.waitForTimeout(300);
    await saveShot(page, '05b-anki-grid-overview.png');

    // 06-dark-theme-scan-warning.png: Dark graphite night-reading mode with Ctrl+K / Formula topbar & scanned page manual paste
    await page.goto(`${baseUrl}/courses/${workbookCourseId}`, { waitUntil: 'networkidle' });
    await setTheme(page, 'dark');
    await waitForPdfCanvas(page);
    await page.locator('.toc-item', { hasText: '第二章 导数积分与扫描补充' }).click();
    await page.getByTestId('scan-missing-pages-block').waitFor({ state: 'visible' });
    await page.getByTestId('scan-missing-pages-block').locator('button.cite-chip').first().click();
    await waitForPdfCanvas(page);
    await page.getByTestId('toggle-manual-override-btn').click();
    await page
      .getByTestId('manual-override-textarea')
      .fill("定积分牛顿-莱布尼茨公式：若 $F'(x)=f(x)$，则 $\\int_a^b f(x)\\,dx = F(b) - F(a)$。");
    await page.waitForTimeout(250);
    await saveShot(page, '06-dark-theme-scan-warning.png');

    // 06b-dark-anki-studio.png: Dark graphite 3D focus flashcard studio
    await page.goto(`${baseUrl}/courses/${DEMO_COURSE_ID}?tab=anki`, { waitUntil: 'networkidle' });
    await setTheme(page, 'dark');
    const darkCard3d = page.locator('.flashcard-3d');
    await darkCard3d.waitFor({ state: 'visible' });
    await darkCard3d.click();
    await page.waitForTimeout(700);
    await saveShot(page, '06b-dark-anki-studio.png');

    await hdCtx.close();

    // ==================== PART 2: Smooth Looping Walkthrough GIF (1280x800 @ 1x, <= 1.5 MB) ====================
    const gifCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
    });
    const gp = await gifCtx.newPage();
    gp.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    gp.on('pageerror', (e) => pageErrors.push(String(e)));

    const gifFrames = [];
    const pushFrame = async (label, delayMs) => {
      await assertZeroKatexErrors(gp, `gif:${label}`);
      const pngBuffer = await gp.screenshot({ type: 'png' });
      gifFrames.push({ label, pngBuffer, delayMs });
    };

    // Act 1: Home Workbench with 12-week study heatmap, pinned course & SM-2 due badges
    await gp.goto(baseUrl, { waitUntil: 'networkidle' });
    await setTheme(gp, 'light');
    await gp.getByTestId('home-study-heatmap-card').waitFor({ state: 'visible' });
    await gp.getByTestId('home-due-review-link').first().waitFor({ state: 'visible' });
    await gp.waitForTimeout(240);
    await pushFrame('01-home-heatmap', 1900);

    const openDemoBtn = gp.getByTestId('open-demo-reader');
    await showClickCue(gp, openDemoBtn);
    await pushFrame('02-home-click-reader', 650);
    await clearClickCue(gp);

    // Act 2: 3-pane reader -> 公式速查 -> click pdf:p2 citation jump
    await openDemoBtn.click();
    await gp.waitForURL(new RegExp(`/courses/${DEMO_COURSE_ID}$`));
    await waitForPdfCanvas(gp);
    await pushFrame('03-reader-summary-p1', 1500);

    const formulaTab = gp.getByRole('tab', { name: /公式速查/ });
    await showClickCue(gp, formulaTab);
    await pushFrame('04-reader-click-formulas', 550);
    await clearClickCue(gp);
    await formulaTab.click();
    await gp.waitForTimeout(200);
    await pushFrame('05-reader-formulas-p1', 1300);

    const p2Chip = gp.locator('.notes-sheet button.cite-chip', { hasText: 'pdf:p2' }).first();
    await showClickCue(gp, p2Chip);
    await pushFrame('06-reader-click-p2', 600);
    await clearClickCue(gp);
    await p2Chip.click();
    await gp.getByTestId('pdf-jump-notice').waitFor({ state: 'visible' });
    await waitForPdfCanvas(gp);
    await pushFrame('07-reader-jumped-p2', 1800);

    // Act 3: Quiz page -> 原书习题 -> Focus Single-Question Mode -> reveal + Mermaid diagram + mistake tag
    await gp.goto(`${baseUrl}/courses/${workbookCourseId}?tab=quiz`, { waitUntil: 'networkidle' });
    await gp.getByTestId('quiz-origin-filter').waitFor({ state: 'visible' });
    await gp.getByTestId('quiz-origin-book').click();
    await gp.waitForTimeout(180);
    const focusModeBtn = gp.getByTestId('quiz-view-mode-focus');
    await showClickCue(gp, focusModeBtn);
    await pushFrame('08-quiz-click-focus', 650);
    await clearClickCue(gp);
    await focusModeBtn.click();
    await gp.getByTestId('quiz-focus-nav').waitFor({ state: 'visible' });
    await gp.waitForTimeout(200);
    await pushFrame('09-quiz-focus-front', 1400);

    const focusCard = gp.getByTestId('quiz-question-card').first();
    const firstOpt = focusCard.locator('button.quiz-opt').first();
    await showClickCue(gp, firstOpt);
    await pushFrame('10-quiz-focus-click-opt', 600);
    await clearClickCue(gp);
    await firstOpt.click();
    await focusCard
      .getByTestId('diagram-block-mermaid')
      .locator('.diagram-stage svg')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await gp.evaluate(() => window.scrollTo(0, 340));
    await gp.waitForTimeout(220);
    await pushFrame('11-quiz-focus-answer-diagram', 2000);

    // Act 4: Dark Graphite theme + 3D Focus Flashcard flip
    await gp.goto(`${baseUrl}/courses/${DEMO_COURSE_ID}?tab=anki`, { waitUntil: 'networkidle' });
    await gp.locator('.flashcard-3d').waitFor({ state: 'visible' });
    const themeBtn = gp.getByRole('button', { name: '切换亮暗主题' });
    await showClickCue(gp, themeBtn);
    await pushFrame('12-anki-click-dark', 650);
    await clearClickCue(gp);
    await themeBtn.click();
    await gp.waitForTimeout(280);
    await pushFrame('13-anki-dark-front', 1300);

    const gCard3d = gp.locator('.flashcard-3d');
    await showClickCue(gp, gCard3d);
    await pushFrame('14-anki-dark-click-flip', 500);
    await clearClickCue(gp);

    await gCard3d.click();
    for (let step = 0; step < 4; step++) {
      await gp.waitForTimeout(105);
      await pushFrame(`15-anki-flip-${step + 1}`, 105);
    }
    await gp.waitForTimeout(320);
    await pushFrame('16-anki-dark-back-settled', 2200);

    await gifCtx.close();

    // ==================== PART 3: Remaining HD Screenshots (Build/Estimate & Settings v0.7.2) ====================
    const hdCtx2 = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      locale: 'zh-CN',
    });
    const page2 = await hdCtx2.newPage();
    page2.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page2.on('pageerror', (e) => pageErrors.push(String(e)));

    // 07-import-estimate-job.png: Build & Estimate tab (rechapterize keep-VLM button + Zero-API Subscription Bridge + cached VLM deduction + PDF/PPTX mode config)
    const buildShowcaseId = await seedBuildShowcaseCourse();
    await page2.goto(`${baseUrl}/courses/${buildShowcaseId}?tab=build`, {
      waitUntil: 'networkidle',
    });
    await setTheme(page2, 'light');
    await page2.getByTestId('build-rechapterize-btn').waitFor({ state: 'visible' });
    await page2.getByTestId('zero-api-subscription-panel').waitFor({ state: 'visible' });
    await page2.getByTestId('estimate-cached-vlm-notice').waitFor({ state: 'visible' });
    await page2.waitForTimeout(240);
    const buildHeight = await page2.evaluate(() =>
      Math.min(1380, Math.max(840, document.body.scrollHeight + 24)),
    );
    await page2.setViewportSize({ width: 1280, height: buildHeight });
    await page2.evaluate(() => window.scrollTo(0, 0));
    await page2.waitForTimeout(180);
    await saveShot(page2, '07-import-estimate-job.png');

    // 08-settings-advanced.png: Light Settings page (Multi-Model Profiles + Fetch Models + Test Connection + v0.7.2 Version & Updates)
    await page2.setViewportSize({ width: 1280, height: 800 });
    await page2.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
    await setTheme(page2, 'light');
    // Create 2 synthetic demo profiles using fake placeholder strings (immediately masked as **** by API)
    await page2.locator('#llm-key').fill('sk-demo-placeholder-0001');
    await page2.getByTestId('profile-save-as-btn').click();
    await page2.getByTestId('profile-name-input').fill('主力 DeepSeek');
    await page2.getByTestId('profile-save-confirm-btn').click();
    await page2.getByTestId('model-profile-chip').first().waitFor({ state: 'visible' });

    await page2.getByRole('button', { name: '通义千问 VL' }).click();
    await page2.locator('#llm-key').fill('sk-demo-placeholder-0002');
    await page2.getByTestId('profile-save-as-btn').click();
    await page2.getByTestId('profile-name-input').fill('多模态 Qwen-VL');
    await page2.getByTestId('profile-save-confirm-btn').click();
    await page2.getByTestId('model-profile-chip').nth(1).waitFor({ state: 'visible' });

    // Switch back to 主力 DeepSeek, wait for activation notice, then expand Independent VLM
    await page2.getByTestId('model-profile-chip').filter({ hasText: '主力 DeepSeek' }).click();
    await page2.getByText('已切换并激活模型配置方案').waitFor({ state: 'visible' });
    await page2.waitForTimeout(150);
    await page2.getByRole('button', { name: '独立视觉模型' }).click();
    await page2.getByTestId('fetch-llm-models-btn').waitFor({ state: 'visible' });
    await page2.getByTestId('test-llm-connection-btn').waitFor({ state: 'visible' });
    await page2.getByTestId('test-vlm-connection-btn').waitFor({ state: 'visible' });
    await page2.getByTestId('version-update-section').waitFor({ state: 'visible' });
    await page2.waitForTimeout(220);
    const settingsHeight = await page2.evaluate(() =>
      Math.min(1280, Math.max(840, document.body.scrollHeight + 20)),
    );
    await page2.setViewportSize({ width: 1280, height: settingsHeight });
    await page2.evaluate(() => window.scrollTo(0, 0));
    await page2.waitForTimeout(160);
    await saveShot(page2, '08-settings-advanced.png');

    await hdCtx2.close();

    if (pageErrors.length > 0 || consoleErrors.length > 0) {
      throw new Error(
        `Browser runtime errors detected during capture:\npageErrors=${JSON.stringify(pageErrors)}\nconsoleErrors=${JSON.stringify(consoleErrors)}`,
      );
    }

    const totalDurationMs = gifFrames.reduce((acc, f) => acc + f.delayMs, 0);
    const gifBuf = encodeGifFromFrames(gifFrames);
    const gifSizeMb = gifBuf.length / (1024 * 1024);
    if (gifSizeMb > 1.5) {
      throw new Error(`demo-walkthrough.gif exceeded 1.5 MB budget (${gifSizeMb.toFixed(2)} MB)`);
    }
    const gifOutPath = path.join(OUT_DIR, 'demo-walkthrough.gif');
    fs.writeFileSync(gifOutPath, gifBuf);
    console.log(
      `[GIF] demo-walkthrough.gif: ${gifFrames.length} frames, ${(totalDurationMs / 1000).toFixed(1)}s, ${gifSizeMb.toFixed(2)} MB`,
    );

    if (dumpKeyframesDir) {
      fs.mkdirSync(dumpKeyframesDir, { recursive: true });
      const picks = [
        gifFrames[0],
        gifFrames[6],
        gifFrames[8],
        gifFrames[10],
        gifFrames[gifFrames.length - 1],
      ].filter(Boolean);
      for (const frame of picks) {
        const dest = path.join(dumpKeyframesDir, `gif-keyframe-${frame.label}.png`);
        fs.writeFileSync(dest, frame.pngBuffer);
      }
      console.log(`[Debug] Dumped ${picks.length} GIF keyframes to ${dumpKeyframesDir}`);
    }
  } finally {
    await browser?.close().catch(() => undefined);
    if (child && child.exitCode === null) {
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await Promise.race([done, new Promise((r) => setTimeout(r, 4000))]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await removeDirWithRetry(dataDir);
    console.log('[Cleanup] Stopped isolated server and deleted temporary data directory.');
  }
}

await main();
