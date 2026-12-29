import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  startIsolatedWebServer,
  SYNTHETIC_WORKBOOK_TITLE,
  type IsolatedServerHandle,
} from './helpers/isolated-server';
import { attachErrorGuard } from './helpers/page-errors';

const DEMO_COURSE_ID = 'crs_demo_calculus';
const DEMO_COURSE_TITLE = '高等数学核心专题：微分中值定理与泰勒展开';
const ROOT_PKG_VERSION = (
  JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')) as {
    version: string;
  }
).version;

let server: IsolatedServerHandle;

test.describe('TraceNote v0.6.2 Local Mode E2E Regression', () => {
  test.beforeAll(async () => {
    server = await startIsolatedWebServer({
      preferredPort: 3100,
      readOnlyDemo: false,
      seedSyntheticWorkbook: true,
    });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test('a) Home workbench: demo course, import & bundle entries, and light/dark theme toggle', async ({
    page,
  }) => {
    const errors = attachErrorGuard(page);

    await page.goto(server.url, { waitUntil: 'networkidle' });

    await expect(page.getByRole('heading', { name: '课程工作台' })).toBeVisible();
    await expect(page.getByRole('link', { name: DEMO_COURSE_TITLE })).toBeVisible();
    await expect(page.getByRole('link', { name: SYNTHETIC_WORKBOOK_TITLE })).toBeVisible();

    // Verify 12-week study check-in heatmap & KPI summary render cleanly on Home
    const homeHeatmap = page.getByTestId('home-study-heatmap-card');
    await expect(homeHeatmap).toBeVisible();
    await expect(homeHeatmap.getByTestId('heatmap-day-cell')).toHaveCount(84);
    await expect(homeHeatmap.getByTestId('home-kpi-streak')).toBeVisible();
    await expect(homeHeatmap.getByTestId('home-kpi-attempts')).toBeVisible();
    await expect(homeHeatmap.getByTestId('home-kpi-due')).toBeVisible();

    // Open & close .tracenote.zip bundle import modal
    const bundleBtn = page.getByTestId('home-import-bundle-btn');
    await expect(bundleBtn).toBeVisible();
    await bundleBtn.click();
    const bundleModal = page.getByTestId('bundle-import-modal');
    await expect(bundleModal).toBeVisible();
    await expect(bundleModal.getByTestId('bundle-dropzone')).toBeVisible();
    await bundleModal.getByRole('button', { name: '关闭弹窗' }).click();
    await expect(bundleModal).toBeHidden();

    // Toggle light -> dark -> light theme
    const themeToggle = page.getByRole('button', { name: '切换亮暗主题' });
    await expect(themeToggle).toBeVisible();
    const initialTheme = await page.evaluate(
      () => document.documentElement.dataset.theme ?? 'light',
    );
    await themeToggle.click();
    const toggledTheme = await page.evaluate(
      () => document.documentElement.dataset.theme ?? 'light',
    );
    expect(toggledTheme).not.toBe(initialTheme);
    await themeToggle.click();
    const restoredTheme = await page.evaluate(
      () => document.documentElement.dataset.theme ?? 'light',
    );
    expect(restoredTheme).toBe(initialTheme);

    // Navigate to /import entry and verify 3 import modes & 4 PDF modes
    await page.locator('.page-head a[href="/import"]').click();
    await expect(page).toHaveURL(/\/import$/);
    await expect(page.getByTestId('import-mode-create')).toBeVisible();
    await expect(page.getByTestId('import-mode-append')).toBeVisible();
    await expect(page.getByTestId('import-mode-bundle')).toBeVisible();
    await expect(page.getByTestId('import-content-mode-auto')).toBeVisible();
    await expect(page.getByTestId('import-content-mode-exercise')).toBeVisible();
    await expect(page.getByTestId('import-content-mode-lecture')).toBeVisible();
    await expect(page.getByTestId('import-content-mode-answer_key')).toBeVisible();

    errors.assertNoErrors();
  });

  test('b) 3-pane reader: layer switching, offline KaTeX zero errors, and pdf:p2 citation jump', async ({
    page,
  }) => {
    const errors = attachErrorGuard(page);

    await page.goto(`${server.url}/courses/${DEMO_COURSE_ID}`, { waitUntil: 'networkidle' });

    // Wait for initial PDF canvas render on p.1
    await expect(page.getByTestId('pdf-page-indicator')).toHaveText('p.1 / 6');
    const pdfCanvas = page.locator('canvas.pdf-canvas');
    await expect(pdfCanvas).toBeVisible();
    await expect
      .poll(async () => pdfCanvas.evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0))
      .toBe(true);

    // Check summary layer KaTeX rendering with zero errors
    await expect(page.locator('.notes-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // Switch to 公式速查 layer
    await page.getByRole('tab', { name: /公式速查/ }).click();
    await expect(page.getByText('拉格朗日中值公式')).toBeVisible();
    await expect(page.locator('.notes-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // Click pdf:p2 citation badge -> left PDF pane jumps to p.2
    const p2Badge = page.locator('.notes-sheet button.cite-chip', { hasText: 'pdf:p2' }).first();
    await expect(p2Badge).toBeVisible();
    await p2Badge.click();
    await expect(page.getByTestId('pdf-page-indicator')).toHaveText('p.2 / 6');
    await expect(page.getByTestId('pdf-jump-notice')).toContainText('已定位至讲义第 2 页');

    // Switch to 完整笔记 layer and confirm zero KaTeX errors
    await page.getByRole('tab', { name: '完整笔记' }).click();
    await expect(page.getByText('概念详解')).toBeVisible();
    await expect(page.getByText('关键推导')).toBeVisible();
    await expect(page.locator('.notes-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    errors.assertNoErrors();
  });

  test('c) Quiz & mistake book: origin split, 3-state mastery + clear, SM-2 due filter, inline PDF + Lightbox, AI tutor drawer, inline note edit', async ({
    page,
  }) => {
    const errors = attachErrorGuard(page);
    expect(server.workbookCourseId).toBeTruthy();

    await page.goto(`${server.url}/courses/${server.workbookCourseId}?tab=quiz`, {
      waitUntil: 'networkidle',
    });

    // Origin switcher: 全部题目 / 原书习题 / AI 巩固题
    await expect(page.getByTestId('quiz-origin-filter')).toBeVisible();
    const allCount = Number(
      await page.getByTestId('quiz-origin-all').locator('.seg-count').textContent(),
    );
    const bookCount = Number(
      await page.getByTestId('quiz-origin-book').locator('.seg-count').textContent(),
    );
    const aiCount = Number(
      await page.getByTestId('quiz-origin-ai').locator('.seg-count').textContent(),
    );
    expect(bookCount).toBeGreaterThan(0);
    expect(aiCount).toBeGreaterThan(0);
    expect(bookCount + aiCount).toBe(allCount);

    await page.getByTestId('quiz-origin-ai').click();
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(aiCount);

    await page.getByTestId('quiz-origin-book').click();
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(bookCount);

    // Original book inline PDF preview is collapsed by default
    await expect(page.getByTestId('quiz-stem-pdf-preview')).toHaveCount(0);

    const firstCard = page.getByTestId('quiz-question-card').first();
    await expect(firstCard).toBeVisible();

    // Expand inline original book PDF preview & open Lightbox zoom
    const expandPdfBtn = firstCard.getByTestId('quiz-expand-source-pdf-btn');
    await expect(expandPdfBtn).toBeVisible();
    await expandPdfBtn.click();

    const inlinePreview = firstCard.getByTestId('quiz-stem-pdf-preview');
    await expect(inlinePreview).toBeVisible();
    await expect
      .poll(async () =>
        inlinePreview
          .locator('canvas.inline-pdf-canvas')
          .evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0),
      )
      .toBe(true);

    await inlinePreview.getByTestId('quiz-stem-pdf-preview-zoom-btn').click();
    const lightbox = page.getByTestId('media-lightbox');
    await expect(lightbox).toBeVisible();
    await expect
      .poll(async () =>
        lightbox.locator('canvas').evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0),
      )
      .toBe(true);
    await lightbox.getByTestId('lightbox-close-btn').click();
    await expect(lightbox).toBeHidden();

    // Collapse inline PDF preview back cleanly
    await inlinePreview.getByRole('button', { name: '收起' }).click();
    await expect(inlinePreview).toHaveCount(0);

    // Reveal answer on first card (choice option or 核对答案 button)
    const choiceOpt = firstCard.locator('button.quiz-opt').first();
    if ((await choiceOpt.count()) > 0) {
      await choiceOpt.click();
    } else {
      await firstCard.getByRole('button', { name: /核对答案|展开状态/ }).click();
    }
    await expect(firstCard.getByTestId('quiz-mastery-actions')).toBeVisible();

    // 3-state mastery: 已掌握 -> 再看一遍 -> 不会（入错题） -> SM-2 当前已到期 -> 取消标记
    const masteredBtn = firstCard.getByTestId('quiz-mastery-btn-mastered');
    const reviewBtn = firstCard.getByTestId('quiz-mastery-btn-review');
    const wrongBtn = firstCard.getByTestId('quiz-mastery-btn-wrong');

    await masteredBtn.click();
    await expect(masteredBtn).toHaveClass(/is-mastered/);
    await expect(firstCard.getByTestId('quiz-clear-mastery-btn')).toBeVisible();
    await expect(page.getByTestId('quiz-filter-mastered').locator('.seg-count')).toHaveText('1');

    await reviewBtn.click();
    await expect(reviewBtn).toHaveClass(/is-review/);
    await expect(page.getByTestId('quiz-filter-needs-review').locator('.seg-count')).toHaveText(
      '1',
    );

    await wrongBtn.click();
    await expect(wrongBtn).toHaveClass(/is-wrong/);
    await expect(page.getByTestId('quiz-filter-due-today').locator('.seg-count')).toHaveText('1');
    await expect(firstCard.getByTestId('quiz-review-schedule-hint')).toHaveText('已到期');

    // Verify SM-2 当前已到期 filter isolates the due question
    await page.getByTestId('quiz-filter-due-today').click();
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(1);

    // Clear mastery independently via 取消标记
    const dueCard = page.getByTestId('quiz-question-card').first();
    await dueCard.getByTestId('quiz-clear-mastery-btn').click();
    await expect(page.getByTestId('quiz-filter-due-today').locator('.seg-count')).toHaveText('0');
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(0);

    // Return to 全部 filter on 原书习题
    await page.getByTestId('quiz-filter-all').click();
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(bookCount);

    // Expand 「追问 AI」 drawer and run offline mock follow-up turn
    const targetCard = page.getByTestId('quiz-question-card').first();
    await targetCard.getByTestId('quiz-tutor-toggle-btn').click();
    const tutorDrawer = targetCard.getByTestId('quiz-tutor-drawer');
    await expect(tutorDrawer).toBeVisible();
    await tutorDrawer.getByTestId('quiz-tutor-input').fill('请解释为什么这个结论在极限处成立？');
    await tutorDrawer.getByTestId('quiz-tutor-send-btn').click();
    await expect(tutorDrawer.getByTestId('quiz-tutor-msg-user')).toHaveCount(1);
    await expect(tutorDrawer.getByTestId('quiz-tutor-msg-ai')).toHaveCount(1);
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // Inline edit personal note and verify persistence across reload
    await targetCard.getByTestId('quiz-edit-answer-btn').click();
    const inlineEditor = targetCard.getByTestId('quiz-inline-editor');
    await expect(inlineEditor).toBeVisible();
    const customNote = '考前速记：收敛数列必有界，反之不成立（反例 $(-1)^n$）。';
    await inlineEditor.getByTestId('quiz-edit-note-input').fill(customNote);
    await inlineEditor.getByTestId('quiz-save-edit-btn').click();
    await expect(inlineEditor).toBeHidden();
    await expect(targetCard.getByTestId('quiz-user-note-display')).toContainText('考前速记');

    // Reload and verify persisted note survives
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('quiz-origin-book').click();
    const reloadedFirst = page.getByTestId('quiz-question-card').first();
    const reloadedChoice = reloadedFirst.locator('button.quiz-opt').first();
    if ((await reloadedChoice.count()) > 0) {
      await reloadedChoice.click();
    } else {
      await reloadedFirst.getByRole('button', { name: /核对答案|展开状态/ }).click();
    }
    await expect(reloadedFirst.getByTestId('quiz-user-note-display')).toContainText('考前速记');
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // v0.6.2 soft-hide -> disappears & hidden capsule count -> view hidden & restore -> undo flow
    const targetDomId = await reloadedFirst.getAttribute('id');
    expect(targetDomId).toBeTruthy();
    const stableTarget = page.locator(`#${targetDomId}`);
    const visibleBeforeHide = await page.getByTestId('quiz-question-card').count();
    expect(visibleBeforeHide).toBeGreaterThan(0);

    await stableTarget.getByTestId('hide-question-btn').click();
    await expect(stableTarget).toHaveCount(0);
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(visibleBeforeHide - 1);

    const toggleHiddenBtn = page.getByTestId('toggle-hidden-questions-btn');
    await expect(toggleHiddenBtn).toBeVisible();
    await expect(toggleHiddenBtn).toContainText('已隐藏');
    await expect(toggleHiddenBtn).toContainText('1');

    await toggleHiddenBtn.click();
    await expect(page.getByTestId('hidden-questions-panel')).toBeVisible();
    await expect(page.getByTestId('hidden-question-item')).toHaveCount(1);

    await page.getByTestId('unhide-question-btn').first().click();
    await expect(page.getByTestId('hidden-questions-panel')).toHaveCount(0);
    await expect(stableTarget).toHaveCount(1);
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(visibleBeforeHide);
    await expect(toggleHiddenBtn).toHaveCount(0);

    // Undo banner restores a freshly hidden question back to the active list
    await stableTarget.getByTestId('hide-question-btn').click();
    await expect(stableTarget).toHaveCount(0);
    await expect(page.getByTestId('hide-question-notice')).toBeVisible();
    await page.getByTestId('undo-hide-question-btn').click();
    await expect(stableTarget).toHaveCount(1);
    await expect(page.getByTestId('quiz-question-card')).toHaveCount(visibleBeforeHide);
    await expect(page.getByTestId('toggle-hidden-questions-btn')).toHaveCount(0);
    await expect(page.getByTestId('hide-question-notice')).toHaveCount(0);

    errors.assertNoErrors();
  });

  test('d) 3D Focus Flashcard studio: flip interaction, filter toggles, and export buttons', async ({
    page,
  }) => {
    const errors = attachErrorGuard(page);

    await page.goto(`${server.url}/courses/${DEMO_COURSE_ID}?tab=anki`, {
      waitUntil: 'networkidle',
    });

    const card3d = page.locator('.flashcard-3d');
    await expect(card3d).toBeVisible();
    await expect(card3d).not.toHaveClass(/is-flipped/);

    // Flip to back face and back to front face
    await card3d.click();
    await expect(card3d).toHaveClass(/is-flipped/);
    await expect(page.locator('.katex-error')).toHaveCount(0);
    await card3d.click();
    await expect(card3d).not.toHaveClass(/is-flipped/);

    // Filter switching
    await page.getByTestId('anki-filter-unmarked').click();
    await expect(page.getByTestId('anki-filter-unmarked')).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('anki-filter-all').click();
    await expect(page.getByTestId('anki-filter-all')).toHaveAttribute('aria-selected', 'true');

    const conceptsBtn = page.getByTestId('anki-toggle-concepts');
    await conceptsBtn.click();
    await expect(conceptsBtn).toHaveAttribute('aria-pressed', 'true');

    // Verify dual export buttons are visible
    await expect(page.getByTestId('anki-download-btn')).toBeVisible();
    await expect(page.getByTestId('excel-download-btn')).toBeVisible();

    errors.assertNoErrors();
  });

  test('e) Settings v0.6.2 & Check Update button + Export Share Bundle modal privacy defaults', async ({
    page,
  }) => {
    const errors = attachErrorGuard(page);

    // /settings page checks (dynamically matched against root package.json version)
    await page.goto(`${server.url}/settings`, { waitUntil: 'networkidle' });
    const versionSection = page.getByTestId('version-update-section');
    await expect(versionSection).toBeVisible();
    await expect(versionSection).toContainText(`v${ROOT_PKG_VERSION}`);
    await expect(versionSection).toContainText('v0.6.2');
    await expect(page.getByTestId('fetch-llm-models-btn')).toBeVisible();
    const checkUpdateBtn = page.getByTestId('check-update-btn');
    await expect(checkUpdateBtn).toBeVisible();
    await expect(checkUpdateBtn).toBeEnabled();
    await expect(page.locator('#llm-key')).toHaveValue('');

    // Course export bundle modal privacy defaults
    await page.goto(`${server.url}/courses/${DEMO_COURSE_ID}`, { waitUntil: 'networkidle' });
    await page.getByTestId('workspace-export-bundle-btn').click();
    const modal = page.getByTestId('export-bundle-modal');
    await expect(modal).toBeVisible();

    await expect(modal.getByTestId('bundle-check-raw-files')).toBeChecked();
    await expect(modal.getByTestId('bundle-check-user-overrides')).not.toBeChecked();
    await expect(modal.getByTestId('bundle-check-mastery')).not.toBeChecked();
    await expect(modal.getByTestId('confirm-export-bundle-btn')).toBeVisible();

    await modal.getByRole('button', { name: '关闭导出弹窗' }).click();
    await expect(modal).toBeHidden();

    errors.assertNoErrors();
  });

  test('f) Zero-API subscription bridge: Agent command copy, single-chapter prompt export & JSON import, reader/quiz sync, and single-question diagram bridge', async ({
    page,
  }) => {
    const errors = attachErrorGuard(page);

    // 1. Ingest a fresh unbuilt course in keyless isolated mode
    await page.goto(`${server.url}/import`, { waitUntil: 'networkidle' });
    const courseTitle = '自动控制原理：拉普拉斯变换零API桥接课';
    await page.locator('#course-title').fill(courseTitle);
    await page
      .locator('#paste-body')
      .fill(
        [
          '第一章 拉普拉斯变换与传递函数',
          '1.1 单边拉普拉斯变换定义：设函数 f(t) 在 t >= 0 上有定义，则其拉氏变换定义为 F(s) = \\int_0^{\\infty} f(t) e^{-st} dt。',
          '1.2 微分性质与传递函数：在零初始条件下，时域一阶导数对应复频域乘以复变量 s，由此可将常系数线性微分方程化为代数方程，求得系统传递函数 G(s) = C(s) / R(s)。',
          '1.3 一阶惯性环节典型形式：微分方程 T dc(t)/dt + c(t) = r(t) 在零初值下的传递函数为 G(s) = 1 / (Ts + 1)。',
        ].join('\n\n'),
      );
    await page.getByTestId('import-submit-btn').click();

    const openCourseLink = page.getByRole('link', { name: '查看课程' });
    await expect(openCourseLink).toBeVisible();
    const href = await openCourseLink.getAttribute('href');
    const idMatch = /\/courses\/(crs_[a-zA-Z0-9_-]+)/.exec(href ?? '');
    expect(idMatch?.[1]).toBeTruthy();
    const bridgeCourseId = idMatch![1]!;

    // 2. Open Build tab and verify Zero-API Subscription Mode panel is expanded by default
    await page.goto(`${server.url}/courses/${bridgeCourseId}?tab=build`, {
      waitUntil: 'networkidle',
    });
    const zeroApiPanel = page.getByTestId('zero-api-subscription-panel');
    await expect(zeroApiPanel).toBeVisible();
    await expect(page.getByTestId('zero-api-panel-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(page.getByTestId('zero-api-panel-body')).toBeVisible();

    const agentCmdBox = page.getByTestId('zero-api-agent-command');
    await expect(agentCmdBox).toBeVisible();
    await expect(agentCmdBox).toContainText(bridgeCourseId);
    await expect(agentCmdBox).toContainText('docs/AGENT_SKILL.md');
    await expect(agentCmdBox).toContainText('pnpm cli bridge');
    await expect(agentCmdBox).toContainText('finalize');

    const copyAgentBtn = page.getByTestId('zero-api-copy-agent-btn');
    await copyAgentBtn.click();
    await expect(copyAgentBtn).toContainText('已复制给 Agent');

    // 3. Open single-chapter manual bridge modal & export prompt
    await page.getByTestId('zero-api-open-chapter-bridge-btn').click();
    const chapterModal = page.getByTestId('chapter-bridge-modal');
    await expect(chapterModal).toBeVisible();

    const copyChapterPromptBtn = chapterModal.getByTestId('chapter-bridge-copy-prompt-btn');
    await expect(copyChapterPromptBtn).toBeEnabled();
    await expect(chapterModal.getByTestId('chapter-bridge-prompt-stats')).toContainText(
      /提示词\s*[\d,]+\s*字/,
    );
    await copyChapterPromptBtn.click();

    // Expand prompt preview to confirm exported content & extract real allowed citation ref
    await chapterModal.locator('details summary').click();
    const exportedPrompt = await chapterModal
      .getByTestId('chapter-bridge-prompt-preview')
      .inputValue();
    expect(exportedPrompt).toContain('拉普拉斯变换');
    const refMatch = /【允许引用的编号[^】]*】\s*([^\s,\n]+)/.exec(exportedPrompt);
    const allowedRef = refMatch?.[1] ?? 'T001';

    // 4. Paste valid structured chapter JSON and complete import
    const validChapterPayload =
      '```json\n' +
      JSON.stringify(
        {
          summary: {
            overview:
              '本节建立单边拉普拉斯变换与零初始条件下线性系统传递函数的复频域代数求解框架。',
            keyTakeaways: [
              {
                text: '零初值微分性质将时域求导转化为复频域乘因子 $s$。',
                refs: [allowedRef],
              },
            ],
            examFocus: [
              {
                text: '一阶惯性环节传递函数 $G(s)=\\frac{1}{Ts+1}$ 的标准形式。',
                refs: [allowedRef],
              },
            ],
          },
          formulas: [
            {
              name: '单边拉普拉斯变换定义式',
              latex: 'F(s) = \\int_{0}^{\\infty} f(t)e^{-st}\\,\\mathrm{d}t',
              variables: 's: 复频率, f(t): 时域原函数',
              conditions: 't \\ge 0 且广义积分收敛',
              refs: [allowedRef],
            },
          ],
          full: {
            concepts: [
              {
                title: '传递函数定义',
                explanation:
                  '零初始条件下，线性定常系统输出拉氏变换与输入拉氏变换之比 $G(s)=\\frac{C(s)}{R(s)}$。',
                refs: [allowedRef],
              },
            ],
            derivations: [
              {
                title: '一阶惯性环节传递函数推导',
                steps: [
                  '列写时域微分方程 $T\\frac{\\mathrm{d}c(t)}{\\mathrm{d}t} + c(t) = r(t)$',
                  '零初值下取拉氏变换得 $(Ts + 1)C(s) = R(s)$，即 $G(s) = \\frac{1}{Ts + 1}$',
                ],
                refs: [allowedRef],
              },
            ],
            examples: [],
            pitfalls: [
              {
                text: '应用传递函数前必须确认系统全部初始条件为零。',
                refs: [allowedRef],
              },
            ],
          },
          supplements: [],
          questions: [
            {
              type: 'short_answer',
              difficulty: 'easy',
              stem: '零初始条件下，微分方程 $T\\frac{\\mathrm{d}c(t)}{\\mathrm{d}t}+c(t)=r(t)$ 对应的传递函数 $G(s)$ 是什么？',
              answer: '$G(s) = \\frac{1}{Ts + 1}$',
              explanation: '两边取零初值拉氏变换得 $(Ts+1)C(s)=R(s)$，故 $G(s)=\\frac{1}{Ts+1}$。',
              refs: [allowedRef],
            },
          ],
        },
        null,
        2,
      ) +
      '\n```';

    await chapterModal.getByTestId('chapter-bridge-paste-input').fill(validChapterPayload);
    await chapterModal.getByTestId('chapter-bridge-import-btn').click();
    await expect(chapterModal.getByTestId('chapter-bridge-success')).toContainText('可直接阅读');

    // 5. Switch directly to Reader & verify imported notes + KaTeX formulas render immediately
    await chapterModal.getByTestId('chapter-bridge-open-reader-btn').click();
    await expect(chapterModal).toBeHidden();
    await expect(
      page.getByText(
        '本节建立单边拉普拉斯变换与零初始条件下线性系统传递函数的复频域代数求解框架。',
      ),
    ).toBeVisible();
    await expect(page.locator('.notes-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    await page.getByRole('tab', { name: /公式速查/ }).click();
    await expect(page.getByText('单边拉普拉斯变换定义式')).toBeVisible();
    await expect(page.locator('.notes-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // 6. Switch to Quiz & verify imported question + single-question diagram_only bridge preserving answer
    const quizTab = page.getByRole('tab', { name: /刷题/ });
    await expect(quizTab.locator('.seg-count')).toHaveText('1');
    await quizTab.click();

    const qCard = page.getByTestId('quiz-question-card').first();
    await expect(qCard).toBeVisible();
    await expect(qCard).toContainText('传递函数');
    await qCard.getByRole('button', { name: /核对答案/ }).click();
    await expect(qCard.locator('.quiz-answer-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    const quizBridgeBtn = qCard.getByTestId('quiz-manual-bridge-btn');
    await expect(quizBridgeBtn).toBeVisible();
    await quizBridgeBtn.click();

    const quizBridgeModal = page.getByTestId('quiz-bridge-modal');
    await expect(quizBridgeModal).toBeVisible();
    await quizBridgeModal.getByTestId('quiz-bridge-mode-diagram').click();
    await expect(quizBridgeModal.getByTestId('quiz-bridge-copy-prompt-btn')).toBeEnabled();
    await expect(quizBridgeModal.getByTestId('quiz-bridge-prompt-stats')).toContainText(
      /提示词\s*[\d,]+\s*字/,
    );

    const diagramOnlyPayload = JSON.stringify({
      diagram: {
        kind: 'svg',
        code: '<svg viewBox="0 0 360 88" xmlns="http://www.w3.org/2000/svg"><rect x="105" y="18" width="150" height="52" rx="6" fill="none" stroke="#155e5f" stroke-width="2"/><text x="180" y="49" text-anchor="middle" font-size="14" fill="#141920">1 / (Ts + 1)</text></svg>',
        caption: '一阶惯性环节传递函数方框图',
      },
    });
    await quizBridgeModal.getByTestId('quiz-bridge-paste-input').fill(diagramOnlyPayload);
    await quizBridgeModal.getByTestId('quiz-bridge-import-btn').click();
    await expect(quizBridgeModal).toBeHidden();

    // DiagramBlock renders immediately while original answer stays completely preserved
    await expect(qCard.locator('.diagram-stage svg')).toBeVisible();
    await expect(qCard.getByText('一阶惯性环节传递函数方框图')).toBeVisible();
    await expect(qCard.locator('.quiz-answer-sheet')).toContainText('答案：');
    await expect(qCard.locator('.quiz-answer-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    errors.assertNoErrors();
  });

  test('g) v0.6.0 Sprint UI: 1280x800 topbar zero clipping (light & dark), Ctrl+K search, Formula Handbook, Question Variants, and Mock Exam -> Mistake Book & Heatmap sync', async ({
    page,
  }) => {
    const errors = attachErrorGuard(page);
    expect(server.workbookCourseId).toBeTruthy();
    await page.setViewportSize({ width: 1280, height: 800 });

    // 1. Verify 1280x800 topbar zero overflow & zero right-edge clipping with all 5 tabs + tools in both themes
    await page.goto(`${server.url}/courses/${server.workbookCourseId}`, {
      waitUntil: 'networkidle',
    });
    const topbar = page.getByTestId('workspace-topbar');
    await expect(topbar).toBeVisible();
    await expect(page.getByTestId('workspace-tab-reader')).toBeVisible();
    await expect(page.getByTestId('workspace-tab-quiz')).toBeVisible();
    await expect(page.getByTestId('workspace-tab-exam')).toBeVisible();
    await expect(page.getByTestId('workspace-tab-anki')).toBeVisible();
    await expect(page.getByTestId('workspace-tab-build')).toBeVisible();
    await expect(page.getByTestId('workspace-global-search-btn')).toBeVisible();
    await expect(page.getByTestId('workspace-formula-handbook-btn')).toBeVisible();

    const assertTopbarWithin1280 = async (themeLabel: string) => {
      const metrics = await page.evaluate(() => {
        const docScrollWidth = document.documentElement.scrollWidth;
        const bar = document.querySelector('[data-testid="workspace-topbar"]');
        const titleEl = bar?.querySelector('.workspace-course-title') as HTMLElement | null;
        const titleStyle = titleEl ? window.getComputedStyle(titleEl) : null;
        const controls = Array.from(bar?.querySelectorAll('button, a') ?? []).filter((el) => {
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        });
        const boxes = controls.map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: (el.textContent ?? '').trim(),
            left: Math.round(r.left * 10) / 10,
            right: Math.round(r.right * 10) / 10,
            width: Math.round(r.width * 10) / 10,
          };
        });
        return {
          docScrollWidth,
          titleHasEllipsis: titleStyle?.textOverflow === 'ellipsis',
          titleHasTooltip: Boolean(titleEl?.getAttribute('title')),
          boxes,
        };
      });
      expect(
        metrics.docScrollWidth,
        `${themeLabel}: horizontal scroll overflow`,
      ).toBeLessThanOrEqual(1280);
      expect(metrics.titleHasEllipsis, `${themeLabel}: title ellipsis`).toBe(true);
      expect(metrics.titleHasTooltip, `${themeLabel}: title tooltip`).toBe(true);
      expect(metrics.boxes.length).toBeGreaterThanOrEqual(10);
      for (const b of metrics.boxes) {
        expect(b.width, `${themeLabel}: zero-width button ${b.text}`).toBeGreaterThan(0);
        expect(b.left, `${themeLabel}: left clipped ${b.text}`).toBeGreaterThanOrEqual(0);
        expect(b.right, `${themeLabel}: right clipped ${b.text}`).toBeLessThanOrEqual(1280);
      }
    };

    await assertTopbarWithin1280('light');
    // Also verify at 1280x720 viewport (P3 audit check)
    await page.setViewportSize({ width: 1280, height: 720 });
    await assertTopbarWithin1280('light-1280x720');
    await page.setViewportSize({ width: 1280, height: 800 });
    await topbar.getByRole('button', { name: '切换亮暗主题' }).click();
    await assertTopbarWithin1280('dark');
    await topbar.getByRole('button', { name: '切换亮暗主题' }).click();

    // 2. Global Instant Search (Ctrl+K) on Demo Course: formula jump & question jump
    await page.goto(`${server.url}/courses/${DEMO_COURSE_ID}`, { waitUntil: 'networkidle' });
    await page.keyboard.press('Control+k');
    const searchModal = page.getByTestId('global-search-modal');
    await expect(searchModal).toBeVisible();
    const searchInput = searchModal.getByTestId('global-search-input');
    await searchInput.fill('拉格朗日');
    await expect(searchModal.getByTestId('global-search-group-formula')).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);
    await searchInput.press('Enter');
    await expect(searchModal).toBeHidden();
    await expect(page.getByRole('tab', { name: /公式速查/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('.notes-sheet .katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // Press Ctrl+K again to search for a question and jump directly to Quiz card
    await page.goto(`${server.url}/courses/${server.workbookCourseId}`, {
      waitUntil: 'networkidle',
    });
    await page.keyboard.press('Control+k');
    await expect(searchModal).toBeVisible();
    await searchInput.fill('习题1-1');
    await expect(searchModal.getByTestId('global-search-group-question')).toBeVisible();
    await searchModal
      .getByTestId('global-search-group-question')
      .getByTestId('global-search-hit')
      .first()
      .click();
    await expect(searchModal).toBeHidden();
    await expect(page.getByTestId('workspace-tab-quiz')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.quiz-item.is-highlighted').first()).toBeVisible();

    // 3. Open Formula Handbook Modal & verify offline KaTeX zero errors + jump
    await page.getByTestId('workspace-formula-handbook-btn').click();
    const handbookModal = page.getByTestId('formula-handbook-modal');
    await expect(handbookModal).toBeVisible();
    await expect(handbookModal.getByTestId('formula-handbook-item').first()).toBeVisible();
    await expect(handbookModal.locator('.katex').first()).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);
    await expect(handbookModal.getByTestId('formula-handbook-export-md-btn')).toBeVisible();
    await expect(handbookModal.getByTestId('formula-handbook-print-btn')).toBeVisible();
    await handbookModal.getByTestId('formula-handbook-jump-btn').first().click();
    await expect(handbookModal).toBeHidden();
    await expect(page.getByTestId('workspace-tab-reader')).toHaveAttribute('aria-selected', 'true');

    // 4. Question Variants generation + locate badge 「原题变式」 + zero-API variant bridge prompt
    await page.getByTestId('workspace-tab-quiz').click();
    const firstQuizCard = page.getByTestId('quiz-question-card').first();
    await expect(firstQuizCard).toBeVisible();
    const optBtn = firstQuizCard.locator('button.quiz-opt').first();
    if ((await optBtn.count()) > 0) {
      await optBtn.click();
    } else {
      await firstQuizCard.getByRole('button', { name: /核对答案|展开状态/ }).click();
    }

    // Verify zero-API variant bridge modal opens cleanly on question_variant:<id>
    await firstQuizCard.getByTestId('quiz-manual-variant-bridge-btn').click();
    const varBridgeModal = page.getByTestId('quiz-bridge-modal');
    await expect(varBridgeModal).toBeVisible();
    await expect(varBridgeModal.getByTestId('quiz-bridge-mode-variant')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(varBridgeModal.getByTestId('quiz-bridge-copy-prompt-btn')).toBeEnabled();
    await varBridgeModal.getByRole('button', { name: '关闭单题桥接弹窗' }).click();
    await expect(varBridgeModal).toBeHidden();

    // Generate 2 mock variants & click locate button
    await firstQuizCard.getByTestId('quiz-generate-variants-btn').click();
    const varNotice = firstQuizCard.getByTestId('quiz-variant-result-notice');
    await expect(varNotice).toBeVisible();
    await varNotice.getByTestId('quiz-locate-variant-btn').click();
    await expect(page.getByTestId('quiz-variant-badge').first()).toContainText('原题变式');
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // 5. Timed Mock Exam: configure -> answer & flag -> submit & self-grade + sync mastery -> verify history & Home heatmap
    await page.getByTestId('workspace-tab-exam').click();
    await expect(page.getByTestId('exam-config-view')).toBeVisible();
    await expect(page.getByTestId('course-weak-chapters-card')).toBeVisible();
    await expect(page.getByTestId('chapter-mastery-ranking')).toBeVisible();

    await page.getByTestId('exam-count-5').click();
    await page.getByTestId('exam-duration-30').click();
    await page.getByTestId('exam-start-btn').click();

    // Immersive taking stage: answers strictly hidden, flag & answer sheet navigation
    const takingView = page.getByTestId('exam-taking-view');
    await expect(takingView).toBeVisible();
    await expect(page.getByTestId('exam-timer-display')).toContainText('剩余');
    await expect(takingView.locator('.quiz-answer-sheet')).toHaveCount(0);

    const takingCards = takingView.getByTestId('exam-taking-question-card');
    const paperCount = await takingCards.count();
    expect(paperCount).toBeGreaterThan(0);

    const q1 = takingCards.first();
    const q1Choice = q1.getByTestId('exam-choice-option').first();
    if ((await q1Choice.count()) > 0) {
      await q1Choice.click();
    } else {
      await q1.getByTestId('exam-answer-textarea').fill('x = 1');
    }
    await q1.getByTestId('exam-flag-btn').click();
    await expect(page.getByTestId('exam-nav-btn-1')).toHaveClass(/is-answered/);
    await expect(page.getByTestId('exam-nav-btn-1')).toHaveClass(/is-flagged/);

    if (paperCount >= 2) {
      await page.getByTestId('exam-nav-btn-2').click();
      const q2 = takingCards.nth(1);
      const q2Choice = q2.getByTestId('exam-choice-option').first();
      if ((await q2Choice.count()) > 0) {
        await q2Choice.click();
      } else {
        await q2.getByTestId('exam-answer-textarea').fill('初步推导草稿');
      }
    }

    await page.getByTestId('exam-submit-paper-btn').click();

    // Review & self-grade stage
    const reviewView = page.getByTestId('exam-review-view');
    await expect(reviewView).toBeVisible();
    await expect(page.getByTestId('exam-score-display')).toBeVisible();
    await expect(page.locator('.katex-error')).toHaveCount(0);

    // P3 Audit verification: actually emulate print media and verify .print-only sheet renders cleanly with white background & hidden topbar!
    await page.emulateMedia({ media: 'print' });
    const printCheck = await page.evaluate(() => {
      const sheet = document.querySelector(
        '[data-testid="exam-print-sheet"]',
      ) as HTMLElement | null;
      const topbarEl = document.querySelector(
        '[data-testid="workspace-topbar"]',
      ) as HTMLElement | null;
      return {
        sheetDisplay: sheet ? window.getComputedStyle(sheet).display : 'missing',
        sheetTextLen: sheet?.textContent?.trim().length ?? 0,
        topbarDisplay: topbarEl ? window.getComputedStyle(topbarEl).display : 'missing',
        bodyBg: window.getComputedStyle(document.body).backgroundColor,
      };
    });
    expect(printCheck.sheetDisplay).toBe('block');
    expect(printCheck.sheetTextLen).toBeGreaterThan(20);
    expect(printCheck.topbarDisplay).toBe('none');
    expect(printCheck.bodyBg).toBe('rgb(255, 255, 255)');
    const pdfBuf = await page.pdf({ format: 'A4', printBackground: true });
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    await page.emulateMedia({ media: 'screen' });

    // Self-grade Q1 as wrong and Q2 (if exists) as correct, ensure sync checkbox checked, and save
    const reviewCards = reviewView.getByTestId('exam-review-question-card');
    await reviewCards.first().getByTestId('exam-grade-wrong').click();
    if (paperCount >= 2) {
      await reviewCards.nth(1).getByTestId('exam-grade-correct').click();
    }
    const syncCheckbox = page.getByTestId('exam-sync-mastery-checkbox');
    await expect(syncCheckbox).toBeChecked();

    await page.getByTestId('exam-save-record-btn').click();
    await expect(page.getByTestId('exam-save-success')).toBeVisible();

    // Historical exam list updated with synced badge
    const historyList = page.getByTestId('exam-history-list');
    await expect(historyList).toBeVisible();
    await expect(historyList.getByTestId('exam-history-item').first()).toContainText(
      '已同步错题本',
    );

    // Verify mistake book in Quiz tab received the synced wrong question
    await page.getByTestId('workspace-tab-quiz').click();
    await expect(page.getByTestId('quiz-question-card').first()).toBeVisible();
    await expect
      .poll(async () =>
        Number(
          await page.getByTestId('quiz-filter-needs-review').locator('.seg-count').textContent(),
        ),
      )
      .toBeGreaterThanOrEqual(1);

    // Return to Home and verify today's check-in heatmap cell & total attempts updated
    await page.goto(server.url, { waitUntil: 'networkidle' });
    const todayCell = page.locator('[data-testid="heatmap-day-cell"].is-today');
    await expect(todayCell).toBeVisible();
    const todayCount = Number(await todayCell.getAttribute('data-count'));
    expect(todayCount).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('home-kpi-streak')).toContainText('1 天');

    errors.assertNoErrors();
  });
});
