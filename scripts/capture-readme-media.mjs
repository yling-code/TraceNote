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

  // Deduplicate exact identical consecutive frames while preserving total dwell duration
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

async function seedIsolatedMediaData(dataDir) {
  const seedModUrl = pathToFileURL(
    path.join(REPO_ROOT, 'e2e', 'helpers', 'seed-workbook.mjs'),
  ).href;
  const coreModUrl = pathToFileURL(
    path.join(REPO_ROOT, 'packages', 'core', 'dist', 'index.js'),
  ).href;

  const { buildSyntheticWorkbookPdfBuffer, seedSyntheticWorkbookCourse } = await import(seedModUrl);
  const { CourseNotesService } = await import(coreModUrl);

  const prevEnv = {};
  for (const key of [...SENSITIVE_ENV_KEYS, 'COURSE_NOTES_DATA_DIR']) {
    prevEnv[key] = process.env[key];
    process.env[key] = key === 'COURSE_NOTES_DATA_DIR' ? dataDir : '';
  }

  try {
    const seeded = await seedSyntheticWorkbookCourse(dataDir);
    const svc = new CourseNotesService({ dataDir, readOnly: false });

    // 1. Add a clean Mermaid visual diagram to the first original book exercise (preserving official answer)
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
      });
    }

    // 2. Mark 1 demo course question as wrong so Home shows SM-2 due badges on both cards
    const demoQuestions = await svc.getCourseQuestions(DEMO_COURSE_ID);
    if (demoQuestions[0]) {
      await svc.setQuestionMastery(DEMO_COURSE_ID, {
        questionId: demoQuestions[0].id,
        status: 'wrong',
      });
    }

    // 3. Save synthetic workbook PDF inside isolated tempDir for /import upload screenshot
    const uploadPdfPath = path.join(dataDir, 'calculus-v04-workbook.pdf');
    fs.writeFileSync(uploadPdfPath, buildSyntheticWorkbookPdfBuffer());

    return {
      workbookCourseId: seeded.courseId,
      uploadPdfPath,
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
    const { workbookCourseId, uploadPdfPath } = await seedIsolatedMediaData(dataDir);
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

    // 01-home-demo.png: Light mode Home Workbench with SM-2 due badges & .zip bundle import entry
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await setTheme(page, 'light');
    await page.getByTestId('home-due-review-link').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    await saveShot(page, '01-home-demo.png');

    // 02-reader-pdf-jump.png: Light mode 3-pane reader on demo course (公式速查 + pdf:p2 jump)
    await page.goto(`${baseUrl}/courses/${DEMO_COURSE_ID}`, { waitUntil: 'networkidle' });
    await setTheme(page, 'light');
    await waitForPdfCanvas(page);
    await page.getByRole('tab', { name: /公式速查/ }).click();
    await page.locator('.notes-sheet button.cite-chip', { hasText: 'pdf:p2' }).first().click();
    await page.getByTestId('pdf-jump-notice').waitFor({ state: 'visible' });
    await waitForPdfCanvas(page);
    await saveShot(page, '02-reader-pdf-jump.png');

    // 03-reader-full-transcript-jump.png: Full Notes + Transcript jump highlight
    await page.getByRole('tab', { name: '完整笔记' }).click();
    await page
      .locator('.notes-sheet button.cite-chip', { hasText: 'transcript:03:46' })
      .first()
      .click();
    await page.waitForTimeout(350);
    await saveShot(page, '03-reader-full-transcript-jump.png');

    // 04-quiz-page.png: Light quiz page with 原书习题 / AI 巩固题 switcher, 3-state mistake book, visual diagram & AI tutor drawer
    await page.goto(`${baseUrl}/courses/${workbookCourseId}?tab=quiz`, {
      waitUntil: 'networkidle',
    });
    await setTheme(page, 'light');
    await page.getByTestId('quiz-origin-book').click();
    const firstQuizCard = page.getByTestId('quiz-question-card').first();
    await firstQuizCard.waitFor({ state: 'visible' });
    // Pick option A (wrong choice -> red highlight + answer reveal + Mermaid diagram + mastery bar)
    await firstQuizCard.locator('button.quiz-opt').first().click();
    await firstQuizCard
      .getByTestId('diagram-block-mermaid')
      .locator('.diagram-stage svg')
      .waitFor({ state: 'visible', timeout: 10_000 });
    // Expand 「追问 AI」 drawer & run 1 offline mock turn so readers see live AI tutoring with KaTeX
    await firstQuizCard.getByTestId('quiz-tutor-toggle-btn').click();
    const tutorDrawer = firstQuizCard.getByTestId('quiz-tutor-drawer');
    await tutorDrawer.getByTestId('quiz-tutor-input').fill('为什么有界数列不一定收敛？请举个反例');
    await tutorDrawer.getByTestId('quiz-tutor-send-btn').click();
    await tutorDrawer.getByTestId('quiz-tutor-msg-ai').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    // Reset scroll to top and size height to capture top toolbar + complete Card #1 with zero clipping
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    const quizBox = await firstQuizCard.boundingBox();
    const shotHeight = quizBox
      ? Math.min(1420, Math.max(960, Math.ceil(quizBox.y + quizBox.height + 36)))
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

    // 06-dark-theme-scan-warning.png: Dark graphite theme + scanned page manual paste editor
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

    // 07-import-estimate-job.png & 08-settings-advanced.png are captured AFTER the GIF so the GIF Home screen stays a clean 2-card workbench
    await hdCtx.close();

    // ==================== PART 2: Smooth 23-Second Looping Walkthrough GIF (1280x800 @ 1x) ====================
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

    // Act 1: Clean 2-card Home workbench with SM-2 due review badges (~2.6s)
    await gp.goto(baseUrl, { waitUntil: 'networkidle' });
    await setTheme(gp, 'light');
    await gp.getByTestId('home-due-review-link').first().waitFor({ state: 'visible' });
    await gp.waitForTimeout(250);
    await pushFrame('01-home', 1900);

    const openDemoBtn = gp.getByTestId('open-demo-reader');
    await showClickCue(gp, openDemoBtn);
    await pushFrame('02-home-click-reader', 700);
    await clearClickCue(gp);

    // Act 2: 3-pane reader -> 公式速查 -> click pdf:p2 jump (~6.2s)
    await openDemoBtn.click();
    await gp.waitForURL(new RegExp(`/courses/${DEMO_COURSE_ID}$`));
    await waitForPdfCanvas(gp);
    await pushFrame('03-reader-summary-p1', 1600);

    const formulaTab = gp.getByRole('tab', { name: /公式速查/ });
    await showClickCue(gp, formulaTab);
    await pushFrame('04-reader-click-formulas', 600);
    await clearClickCue(gp);
    await formulaTab.click();
    await gp.waitForTimeout(200);
    await pushFrame('05-reader-formulas-p1', 1400);

    const p2Chip = gp.locator('.notes-sheet button.cite-chip', { hasText: 'pdf:p2' }).first();
    await showClickCue(gp, p2Chip);
    await pushFrame('06-reader-click-p2', 650);
    await clearClickCue(gp);
    await p2Chip.click();
    await gp.getByTestId('pdf-jump-notice').waitFor({ state: 'visible' });
    await waitForPdfCanvas(gp);
    await pushFrame('07-reader-jumped-p2', 1900);

    // Act 3: Quiz page -> 原书习题 -> filter 含图题 -> expand original figure PDF -> reveal & mark wrong (~8.4s)
    await gp.goto(`${baseUrl}/courses/${workbookCourseId}?tab=quiz`, { waitUntil: 'networkidle' });
    await gp.getByTestId('quiz-origin-filter').waitFor({ state: 'visible' });
    await gp.waitForTimeout(200);
    await pushFrame('08-quiz-all', 1400);

    const bookOriginBtn = gp.getByTestId('quiz-origin-book');
    await showClickCue(gp, bookOriginBtn);
    await pushFrame('09-quiz-click-book', 600);
    await clearClickCue(gp);
    await bookOriginBtn.click();
    await gp.waitForTimeout(200);
    await pushFrame('10-quiz-book-only', 1200);

    // Switch to 含图题 chip so the calculation figure question 习题1-2 sits cleanly at top of viewport
    await gp.getByTestId('quiz-source-filter-figure').click();
    await gp.waitForTimeout(180);
    const gFigCard = gp.getByTestId('quiz-question-card').first();
    const expandBookPdfBtn = gFigCard.getByTestId('quiz-expand-source-pdf-btn');
    await showClickCue(gp, expandBookPdfBtn);
    await pushFrame('11-quiz-click-expand-pdf', 600);
    await clearClickCue(gp);
    await expandBookPdfBtn.click();
    await waitForPdfCanvas(gp, 'canvas.inline-pdf-canvas');
    await gp.evaluate(() => window.scrollTo(0, 0));
    await gp.waitForTimeout(180);
    await pushFrame('12-quiz-inline-pdf-open', 1900);

    // Collapse inline PDF, reveal answer + Mermaid diagram, mark 不会（入错题） with zero top clipping
    await gFigCard
      .getByTestId('quiz-stem-pdf-preview')
      .getByRole('button', { name: '收起' })
      .click();
    await gp.waitForTimeout(150);
    await gFigCard.getByRole('button', { name: '核对答案' }).click();
    await gFigCard
      .getByTestId('diagram-block-mermaid')
      .locator('.diagram-stage svg')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await gp.evaluate(() => window.scrollTo(0, 125));
    await gp.waitForTimeout(200);

    const wrongMarkBtn = gFigCard.getByTestId('quiz-mastery-btn-wrong');
    await showClickCue(gp, wrongMarkBtn);
    await pushFrame('13-quiz-click-wrong', 700);
    await clearClickCue(gp);
    await wrongMarkBtn.click();
    await gp.waitForTimeout(220);
    await pushFrame('14-quiz-marked-wrong-diagram', 2000);

    // Act 4: Dark Graphite theme + 3D Focus Flashcard flip (~5.4s)
    await gp.goto(`${baseUrl}/courses/${DEMO_COURSE_ID}?tab=anki`, { waitUntil: 'networkidle' });
    await gp.locator('.flashcard-3d').waitFor({ state: 'visible' });
    const themeBtn = gp.getByRole('button', { name: '切换亮暗主题' });
    await showClickCue(gp, themeBtn);
    await pushFrame('15-anki-light-click-dark', 750);
    await clearClickCue(gp);
    await themeBtn.click();
    await gp.waitForTimeout(300);
    await pushFrame('16-anki-dark-front', 1400);

    const gCard3d = gp.locator('.flashcard-3d');
    await showClickCue(gp, gCard3d);
    await pushFrame('17-anki-dark-click-flip', 550);
    await clearClickCue(gp);

    // Trigger 3D flip and capture smooth intermediate transition frames
    await gCard3d.click();
    for (let step = 0; step < 5; step++) {
      await gp.waitForTimeout(95);
      await pushFrame(`18-anki-flip-${step + 1}`, 95);
    }
    await gp.waitForTimeout(320);
    await pushFrame('19-anki-dark-back-settled', 2300);

    await gifCtx.close();

    // ==================== PART 3: Remaining HD Screenshots (Import & Settings) ====================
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

    // 07-import-estimate-job.png: Light Import page (3 tabs incl. .zip bundle + 4 PDF modes + full EstimateCard)
    await page2.goto(`${baseUrl}/import`, { waitUntil: 'networkidle' });
    await setTheme(page2, 'light');
    await page2.locator('#course-title').fill('高等数学习题精讲（第一章）');
    await page2.locator('#course-files').setInputFiles(uploadPdfPath);
    await page2.getByTestId('import-submit-btn').click();
    await page2
      .getByTestId('detected-exercise-notice')
      .waitFor({ state: 'visible', timeout: 15_000 });
    await page2.waitForTimeout(250);
    const importHeight = await page2.evaluate(() =>
      Math.min(1140, Math.max(820, document.body.scrollHeight + 20)),
    );
    await page2.setViewportSize({ width: 1280, height: importHeight });
    await page2.evaluate(() => window.scrollTo(0, 0));
    await page2.waitForTimeout(180);
    await saveShot(page2, '07-import-estimate-job.png');

    // 08-settings-advanced.png: Light Settings page (LLM & VLM test connection buttons + v0.4.0 Version & Updates card)
    await page2.setViewportSize({ width: 1280, height: 800 });
    await page2.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
    await setTheme(page2, 'light');
    await page2.getByRole('button', { name: '独立视觉模型' }).click();
    await page2.getByTestId('test-llm-connection-btn').waitFor({ state: 'visible' });
    await page2.getByTestId('test-vlm-connection-btn').waitFor({ state: 'visible' });
    await page2.getByTestId('version-update-section').waitFor({ state: 'visible' });
    await page2.waitForTimeout(200);
    const settingsHeight = await page2.evaluate(() =>
      Math.min(1040, Math.max(820, document.body.scrollHeight + 16)),
    );
    await page2.setViewportSize({ width: 1280, height: settingsHeight });
    await page2.evaluate(() => window.scrollTo(0, 0));
    await page2.waitForTimeout(150);
    await saveShot(page2, '08-settings-advanced.png');

    await hdCtx2.close();

    if (pageErrors.length > 0 || consoleErrors.length > 0) {
      throw new Error(
        `Browser runtime errors detected during capture:\npageErrors=${JSON.stringify(pageErrors)}\nconsoleErrors=${JSON.stringify(consoleErrors)}`,
      );
    }

    const totalDurationMs = gifFrames.reduce((acc, f) => acc + f.delayMs, 0);
    const gifBuf = encodeGifFromFrames(gifFrames);
    const gifOutPath = path.join(OUT_DIR, 'demo-walkthrough.gif');
    fs.writeFileSync(gifOutPath, gifBuf);
    console.log(
      `[GIF] demo-walkthrough.gif: ${gifFrames.length} frames, ${(totalDurationMs / 1000).toFixed(1)}s, ${(gifBuf.length / (1024 * 1024)).toFixed(2)} MB`,
    );

    if (dumpKeyframesDir) {
      fs.mkdirSync(dumpKeyframesDir, { recursive: true });
      const picks = [
        gifFrames[0],
        gifFrames[6],
        gifFrames[11],
        gifFrames[13],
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
