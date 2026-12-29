import { expect, test } from '@playwright/test';
import { startIsolatedWebServer, type IsolatedServerHandle } from './helpers/isolated-server';
import { attachErrorGuard } from './helpers/page-errors';

const DEMO_COURSE_ID = 'crs_demo_calculus';
const DEMO_COURSE_TITLE = '高等数学核心专题：微分中值定理与泰勒展开';

let server: IsolatedServerHandle;

test.describe('TraceNote v0.6.0 Read-Only Demo Mode (COURSE_NOTES_READONLY_DEMO=1)', () => {
  test.beforeAll(async () => {
    server = await startIsolatedWebServer({
      preferredPort: 3101,
      readOnlyDemo: true,
    });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test('f) Full read-only demo flow: home, reader, localStorage SM-2 quiz, 3D flashcards, and /settings guard', async ({
    page,
    request,
  }) => {
    const errors = attachErrorGuard(page);

    // 0. Static assets, pdf.js worker/cmaps, and demo seed health verification (Vercel parity)
    const healthRes = await request.get(`${server.url}/api/health`);
    expect(healthRes.status()).toBe(200);
    const healthBody = (await healthRes.json()) as {
      ok?: boolean;
      readOnlyDemo?: boolean;
      demoCourseId?: string;
    };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.readOnlyDemo).toBe(true);
    expect(healthBody.demoCourseId).toBe(DEMO_COURSE_ID);

    const workerRes = await request.get(`${server.url}/pdfjs/pdf.worker.min.mjs`);
    expect(workerRes.status()).toBe(200);
    expect(workerRes.headers()['content-type'] ?? '').toMatch(/javascript/i);

    const cmapRes = await request.get(`${server.url}/pdfjs/cmaps/UniGB-UCS2-H.bcmap`);
    expect(cmapRes.status()).toBe(200);

    const iconRes = await request.get(`${server.url}/icon.png`);
    expect(iconRes.status()).toBe(200);

    // 1. Home workbench in read-only mode
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await expect(page.locator('.notice-strip', { hasText: '在线只读演示' })).toBeVisible();
    await expect(page.getByRole('link', { name: '在线只读演示 · GitHub' })).toBeVisible();
    await expect(page.getByRole('link', { name: DEMO_COURSE_TITLE })).toBeVisible();
    await expect(page.getByTestId('home-import-bundle-btn')).toHaveCount(0);
    await expect(page.getByTestId('dismiss-demo-course-btn')).toHaveCount(0);
    await expect(page.getByTestId('home-pin-course-btn')).toHaveCount(0);
    await expect(page.getByTestId('home-archive-course-btn')).toHaveCount(0);
    await expect(page.getByTestId('home-study-heatmap-card')).toBeVisible();
    await expect(page.getByTestId('heatmap-day-cell')).toHaveCount(84);

    // 2. Reader: KaTeX + PDF jump + 1280x800 topbar zero clipping + Ctrl+K & Formula Handbook
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId('open-demo-reader').click();
    await expect(page).toHaveURL(new RegExp(`/courses/${DEMO_COURSE_ID}$`));

    const roTopbarOk = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="workspace-topbar"]');
      const els = Array.from(bar?.querySelectorAll('button, a') ?? []);
      return (
        document.documentElement.scrollWidth <= 1280 &&
        els.every((el) => {
          const r = el.getBoundingClientRect();
          return r.left >= 0 && r.right <= 1280;
        })
      );
    });
    expect(roTopbarOk).toBe(true);

    await expect(page.getByTestId('pdf-page-indicator')).toHaveText('p.1 / 6');
    await expect
      .poll(async () =>
        page
          .locator('canvas.pdf-canvas')
          .evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0),
      )
      .toBe(true);

    // Ctrl+K global search & Formula Handbook in readOnlyDemo
    await page.keyboard.press('Control+k');
    const searchModal = page.getByTestId('global-search-modal');
    await expect(searchModal).toBeVisible();
    await searchModal.getByTestId('global-search-input').fill('泰勒');
    await expect(searchModal.getByTestId('global-search-hit').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(searchModal).toBeHidden();

    await page.getByTestId('workspace-formula-handbook-btn').click();
    const handbookModal = page.getByTestId('formula-handbook-modal');
    await expect(handbookModal).toBeVisible();
    await expect(handbookModal.locator('.katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);
    await handbookModal.getByTestId('formula-handbook-close-btn').click();
    await expect(handbookModal).toBeHidden();

    await page.getByRole('tab', { name: /公式速查/ }).click();
    await expect(page.locator('.notes-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    await page.locator('.notes-sheet button.cite-chip', { hasText: 'pdf:p2' }).first().click();
    await expect(page.getByTestId('pdf-page-indicator')).toHaveText('p.2 / 6');

    // v0.7.0 readOnlyDemo reader edge button & page-jump input parity
    await page.getByTestId('pdf-edge-next-btn').click();
    await expect(page.getByTestId('pdf-page-indicator')).toHaveText('p.3 / 6');
    await page.getByTestId('pdf-page-indicator').click();
    await page.getByTestId('pdf-page-jump-input').fill('5');
    await page.getByTestId('pdf-page-jump-input').press('Enter');
    await expect(page.getByTestId('pdf-page-indicator')).toHaveText('p.5 / 6');

    // 3. Quiz: localStorage mastery + SM-2 due scheduling persistence (zero mutation / bridge UI exposed)
    await expect(page.getByRole('tab', { name: '构建' })).toHaveCount(0);
    await page.getByRole('tab', { name: /刷题/ }).click();
    const firstCard = page.getByTestId('quiz-question-card').first();
    await expect(firstCard).toBeVisible();
    await firstCard.locator('button.quiz-opt').first().click();
    await expect(firstCard.getByTestId('quiz-manual-bridge-btn')).toHaveCount(0);
    await expect(firstCard.getByTestId('quiz-more-actions-toggle')).toHaveCount(0);
    await expect(firstCard.getByTestId('quiz-generate-variants-btn')).toHaveCount(0);
    await firstCard.getByTestId('quiz-mastery-btn-wrong').click();
    await expect(firstCard.getByTestId('quiz-mastery-btn-wrong')).toHaveClass(/is-wrong/);
    await expect(page.getByTestId('quiz-filter-due-today').locator('.seg-count')).toHaveText('1');

    // v0.7.0 readOnlyDemo mistake tag & focus single-question mode parity (localStorage)
    await firstCard.getByTestId('quiz-mistake-tag-concept').click();
    await expect(firstCard.getByTestId('quiz-mistake-tag-concept')).toHaveClass(/active/);
    await page.getByTestId('quiz-view-mode-focus').click();
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(1);
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('quiz-focus-progress')).toContainText('第 2 /');
    await page.getByTestId('quiz-mistake-filter-concept').click();
    await expect(page.getByTestId('quiz-focus-progress')).toHaveText('第 1 / 1 题');
    await page.getByTestId('quiz-mistake-filter-all').click();
    await page.getByTestId('quiz-view-mode-list').click();

    // Verify localStorage entry exists and survives reload
    const storedRaw = await page.evaluate(
      (cid) => localStorage.getItem(`tracenote:mastery:v1:${cid}`),
      DEMO_COURSE_ID,
    );
    expect(storedRaw).toBeTruthy();

    await page.goto(`${server.url}/courses/${DEMO_COURSE_ID}?tab=quiz&filter=due_today`, {
      waitUntil: 'networkidle',
    });
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(1);

    // Home page reflects localStorage due count & heatmap activity
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('home-due-review-link')).toContainText('当前待复习 1 题');

    // 3b. Read-only Mock Exam powered purely by browser localStorage
    await page.goto(`${server.url}/courses/${DEMO_COURSE_ID}?tab=exam`, {
      waitUntil: 'networkidle',
    });
    await expect(page.getByTestId('exam-config-view')).toBeVisible();
    await page.getByTestId('exam-count-5').click();
    await page.getByTestId('exam-start-btn').click();
    await expect(page.getByTestId('exam-taking-view')).toBeVisible();
    const roFirstExamCard = page.getByTestId('exam-taking-question-card').first();
    const roChoice = roFirstExamCard.getByTestId('exam-choice-option').first();
    if ((await roChoice.count()) > 0) {
      await roChoice.click();
    } else {
      await roFirstExamCard.getByTestId('exam-answer-textarea').fill('本地演示作答');
    }
    await roFirstExamCard.getByTestId('exam-flag-btn').click();
    await page.getByTestId('exam-submit-paper-btn').click();
    await expect(page.getByTestId('exam-review-view')).toBeVisible();
    await page
      .getByTestId('exam-review-question-card')
      .first()
      .getByTestId('exam-grade-wrong')
      .click();
    await page.getByTestId('exam-save-record-btn').click();
    await expect(page.getByTestId('exam-save-success')).toBeVisible();
    await expect(page.getByTestId('exam-history-item')).toHaveCount(1);
    await expect(page.getByTestId('exam-history-delete-btn')).toHaveCount(0);

    await page.goto(server.url, { waitUntil: 'networkidle' });
    const roTodayCell = page.locator('[data-testid="heatmap-day-cell"].is-today');
    expect(Number(await roTodayCell.getAttribute('data-count'))).toBeGreaterThanOrEqual(1);

    // 4. 3D Flashcards: flip + localStorage mistake filter
    await page.goto(`${server.url}/courses/${DEMO_COURSE_ID}?tab=anki`, {
      waitUntil: 'networkidle',
    });
    const card3d = page.locator('.flashcard-3d');
    await expect(card3d).toBeVisible();
    await card3d.click();
    await expect(card3d).toHaveClass(/is-flipped/);
    await page.getByTestId('anki-filter-needs-review').click();
    await expect(card3d).toBeVisible();
    await expect(page.getByTestId('anki-download-btn')).toBeVisible();
    await expect(page.getByTestId('excel-download-btn')).toBeVisible();

    // 5. /settings shows read-only notice and never exposes API keys
    await page.goto(`${server.url}/settings`, { waitUntil: 'networkidle' });
    await expect(
      page.getByRole('heading', { name: '在线只读演示模式不保存 API Key' }),
    ).toBeVisible();
    await expect(page.locator('input[type="password"]')).toHaveCount(0);

    const cfgGet = await request.get(`${server.url}/api/config`);
    expect(cfgGet.status()).toBe(200);
    const cfgBody = (await cfgGet.json()) as {
      readOnlyDemo?: boolean;
      config?: { llm?: unknown; vlm?: unknown };
    };
    expect(cfgBody.readOnlyDemo).toBe(true);
    expect(cfgBody.config?.llm).toBeNull();
    expect(cfgBody.config?.vlm).toBeNull();

    const cfgPut = await request.put(`${server.url}/api/config`, {
      data: { llm: null },
    });
    expect(cfgPut.status()).toBe(403);
    const putBody = (await cfgPut.json()) as { code?: string };
    expect(putBody.code).toBe('READONLY_DEMO');

    errors.assertNoErrors();
  });
});
