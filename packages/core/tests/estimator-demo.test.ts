import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  CURRENT_CHAPTERIZER_VERSION,
  DEMO_COURSE_ID,
  PROVIDER_PRESETS,
  ReadOnlyCourseError,
  ReadOnlyDemoError,
  SCAN_PAGE_WARNING_TEXT,
  SCHEMA_VERSION,
  buildSyntheticPdf,
  computeVlmPageInputHash,
  estimateCourseCost,
  isVlmPageArtifactValid,
  parseAnkiCsv,
  type Citation,
} from '../src/index.js';
import { createSynthetic20PagePdf } from './fixtures/synthetic-course.js';

const tmpDirs: string[] = [];

async function makeService(): Promise<CourseNotesService> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-demo-test-'));
  tmpDirs.push(dir);
  return new CourseNotesService({ dataDir: dir });
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Cost estimator (pure-text vs multimodal, trial vs full)', () => {
  it('computes scan/formula pages, trial cost <= full cost, and vlmPagesToProcess based on VLM config', async () => {
    const svc = await makeService();
    const course = await svc.createCourse({
      title: '费用预估测试课',
      files: [{ name: 'handout.pdf', buffer: createSynthetic20PagePdf() }],
    });

    // Pure-text mode (no VLM)
    const ingText = await svc.ingestCourse(course.id);
    expect(ingText.estimate.mode).toBe('text_only');
    expect(ingText.estimate.totalPdfPages).toBe(20);
    expect(ingText.estimate.detectedScanPages).toBe(2);
    expect(ingText.estimate.detectedFormulaPages).toBe(2); // p9 Maclaurin equations + p12 embedded formula images
    expect(ingText.estimate.vlmPagesToProcess).toBe(0);
    expect(ingText.estimate.trialScope.chapters).toBe(1);
    expect(ingText.estimate.trialScope.estimatedCost).toBeLessThan(ingText.estimate.estimatedCost);
    expect(ingText.estimate.warnings.some((w) => w.includes(SCAN_PAGE_WARNING_TEXT))).toBe(true);

    // Multimodal mode (Qwen-VL)
    await svc.saveConfig({
      llm: { ...PROVIDER_PRESETS.qwen, apiKey: 'sk-test-1234567890' },
      vlm: 'same',
    });
    const estMm = await svc.estimateCourse(course.id);
    expect(estMm.mode).toBe('multimodal');
    expect(estMm.vlmPagesToProcess).toBe(4); // 2 scanned (p16, p20) + 2 formula_dense (p9, p12)
    expect(estMm.estimatedCost).toBeGreaterThan(ingText.estimate.estimatedCost);
  });
});

describe('Built-in pre-generated Demo Course (zero API key)', () => {
  it('seeds idempotently, guards read-only builds, includes scan warning, and resolves 100% of citations to real segments', async () => {
    const svc = await makeService();
    const demo1 = await svc.ensureDemoCourse();
    const demo2 = await svc.ensureDemoCourse();

    expect(demo1.id).toBe(DEMO_COURSE_ID);
    expect(demo2.id).toBe(DEMO_COURSE_ID);
    expect(demo1.isDemo).toBe(true);
    expect(demo1.status).toBe('ready');
    expect(demo1.stats.chapterCount).toBe(3);
    expect(demo1.stats.questionCount).toBe(12);
    // v0.2 purified high-signal cards: 6 formula + 6 pitfall + 12 question + 3 supplement = 27
    expect(demo1.stats.ankiCardCount).toBeGreaterThanOrEqual(25);
    expect(demo1.stats.ankiCardCount).toBe(27);
    const demoWithConcepts = await svc.getCourseAnkiCards(DEMO_COURSE_ID, {
      includeConcepts: true,
    });
    expect(demoWithConcepts.length).toBe(33);
    expect(
      demoWithConcepts.some((c) => c.tags.includes('summary') || c.tags.includes('exam-focus')),
    ).toBe(false);
    expect(
      demo1.scanWarnings.some((w) => w.page === 6 && w.message.includes(SCAN_PAGE_WARNING_TEXT)),
    ).toBe(true);

    // Read-only guard
    await expect(svc.startBuildJob(DEMO_COURSE_ID, { useMock: true })).rejects.toThrow('只读');

    // Load all segments for citation resolution verification
    const allSegIds = new Set<string>();
    const pdfMaxPage = new Map<string, number>();
    for (const src of demo1.sources) {
      const { segments } = await svc.getSourceSegments(DEMO_COURSE_ID, src.id);
      for (const s of segments) allSegIds.add(s.id);
      if (src.kind === 'pdf' && src.pageCount) pdfMaxPage.set(src.id, src.pageCount);
    }

    const assertCitationsValid = (cites: Citation[]) => {
      expect(cites.length).toBeGreaterThan(0);
      for (const c of cites) {
        if (c.kind === 'inferred') continue;
        expect(c.segmentId).toBeDefined();
        expect(allSegIds.has(c.segmentId!)).toBe(true);
        if (c.kind === 'pdf') {
          expect(c.page).toBeGreaterThanOrEqual(1);
          expect(c.page!).toBeLessThanOrEqual(pdfMaxPage.get(c.sourceId!)!);
        }
      }
    };

    const overview = await svc.getCourseOverview(DEMO_COURSE_ID);
    expect(overview).not.toBeNull();
    for (const ch of overview!.chapters) {
      const detail = await svc.getChapterDetail(DEMO_COURSE_ID, ch.id);
      expect(detail?.notes).not.toBeNull();
      const n = detail!.notes!;
      for (const p of [...n.summary.keyTakeaways, ...n.summary.examFocus, ...n.full.pitfalls]) {
        assertCitationsValid(p.citations);
      }
      for (const f of n.formulas) assertCitationsValid(f.citations);
      for (const c of n.full.concepts) assertCitationsValid(c.citations);
      for (const d of n.full.derivations) assertCitationsValid(d.citations);
      for (const e of n.full.examples) assertCitationsValid(e.citations);
      for (const s of n.supplements) assertCitationsValid(s.citations);
      for (const q of detail!.questions) assertCitationsValid(q.citations);
      expect(n.supplements.length).toBeGreaterThanOrEqual(1);
    }

    const exp = await svc.exportAnkiCsv(DEMO_COURSE_ID);
    const parsed = parseAnkiCsv(exp.csv);
    expect(parsed.rows.length).toBe(demo1.stats.ankiCardCount);
  });
});

describe('v0.7.2 Cached VLM cost deduction & rechapterizeCourseKeepingVlm', () => {
  it('deducts valid cachedVlmPageKeys from vlmPagesToProcess, trialScope, and visual cost accurately', async () => {
    const svc = await makeService();
    const course = await svc.createCourse({
      title: 'VLM 缓存扣除预估测试课',
      files: [{ name: 'handout.pdf', buffer: createSynthetic20PagePdf() }],
    });
    const ing = await svc.ingestCourse(course.id);
    const pdfSrc = ing.course.sources[0]!;
    const vlmPages = (pdfSrc.pages ?? []).filter(
      (p) => p.kind === 'scanned' || p.kind === 'formula_dense',
    );
    expect(vlmPages.length).toBe(4);

    const mmConfig = {
      llm: { ...PROVIDER_PRESETS.qwen, apiKey: 'sk-test-vlm-cache-1234' },
      vlm: 'same' as const,
    };
    const imgPrice = mmConfig.llm.pricing.imagePerPage;

    // Without cachedVlmPageKeys: original behavior preserved
    const baseEst = estimateCourseCost(ing.course, ing.chapters, mmConfig);
    expect(baseEst.vlmPagesToProcess).toBe(4);
    expect(baseEst.cachedVlmPages).toBeUndefined();

    // Partial hit (2 valid VLM pages + 1 text page + 1 bogus key -> only 2 counted)
    const textPage = (pdfSrc.pages ?? []).find((p) => p.kind === 'text')!;
    const partialKeys = new Set([
      `${pdfSrc.id}:${vlmPages[0]!.page}`,
      `${pdfSrc.id}:${vlmPages[1]!.page}`,
      `${pdfSrc.id}:${textPage.page}`,
      'src_nonexistent:999',
    ]);
    const partialEst = estimateCourseCost(ing.course, ing.chapters, mmConfig, {
      cachedVlmPageKeys: partialKeys,
    });
    expect(partialEst.cachedVlmPages).toBe(2);
    expect(partialEst.vlmPagesToProcess).toBe(2);
    expect(partialEst.estimatedCost).toBeCloseTo(baseEst.estimatedCost - 2 * imgPrice, 4);

    // Full hit (all 4 VLM pages cached -> 0 vlmPagesToProcess, 0 visual cost, trialScope.vlmPages === 0)
    const allKeys = new Set(vlmPages.map((p) => `${pdfSrc.id}:${p.page}`));
    const fullEst = estimateCourseCost(ing.course, ing.chapters, mmConfig, {
      cachedVlmPageKeys: allKeys,
    });
    expect(fullEst.cachedVlmPages).toBe(4);
    expect(fullEst.vlmPagesToProcess).toBe(0);
    expect(fullEst.trialScope.vlmPages).toBe(0);
    expect(fullEst.estimatedCost).toBeCloseTo(baseEst.estimatedCost - 4 * imgPrice, 4);
  });

  it('rechapterizeCourseKeepingVlm clears old notes/questions while preserving disk VLM cache, mastery, and overrides', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-rechap-test-'));
    tmpDirs.push(dir);
    const svc = new CourseNotesService({ dataDir: dir });

    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 极限与连续', page: 1, level: 0 },
        { title: '第二章 扫描公式页', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 极限与连续', size: 16, bold: true },
            { text: '数列极限满足唯一性、有界性与保号性。', size: 11 },
          ],
        },
        { scanned: true },
      ],
    });

    await svc.saveConfig({
      llm: { ...PROVIDER_PRESETS.qwen, apiKey: 'sk-test-rechap-key-1234' },
      vlm: 'same',
    });

    const created = await svc.createCourse({
      title: '重切章保留识图测试课',
      files: [{ name: 'notes.pdf', buffer: pdfBuf }],
    });
    const ing = await svc.ingestCourse(created.id);
    const pdfSrc = ing.course.sources[0]!;
    const scanPage = (pdfSrc.pages ?? []).find((p) => p.kind === 'scanned');
    expect(scanPage).toBeDefined();

    // Persist a valid VLM page artifact for the active Qwen-VL model
    const vlmModel = PROVIDER_PRESETS.qwen.model;
    const vlmHash = computeVlmPageInputHash({
      sha256: pdfSrc.sha256,
      page: scanPage!.page,
      hashModel: vlmModel,
      promptTag: 'lec',
    });
    await svc.store.saveVlmPage(created.id, {
      schemaVersion: SCHEMA_VERSION,
      sourceId: pdfSrc.id,
      page: scanPage!.page,
      inputHash: vlmHash,
      hashModel: vlmModel,
      providerModel: vlmModel,
      text: "第二章扫描公式：拉格朗日中值定理 $f(b)-f(a)=f'(\\xi)(b-a)$。",
      createdAt: new Date().toISOString(),
    });

    // Build mock notes & questions (mockVlm: false so our real-model VLM cache isn't overwritten by mock-vlm), then record mastery + question override
    await svc.startBuildJob(created.id, {
      mode: 'full',
      useMock: true,
      mockVlm: false,
      awaitCompletion: true,
    });
    const builtQuestions = await svc.getCourseQuestions(created.id);
    expect(builtQuestions.length).toBeGreaterThan(0);
    const q0 = builtQuestions[0]!;
    await svc.setQuestionMastery(created.id, { questionId: q0.id, status: 'wrong' });
    await svc.updateQuestionOverride(created.id, q0.id, { userNote: '保留个人笔记标记' });

    // Live overview & estimateCourse reflect cached VLM page immediately
    const liveOverview = await svc.getCourseOverview(created.id);
    expect(liveOverview?.course.estimate?.cachedVlmPages).toBe(1);
    expect(liveOverview?.course.estimate?.vlmPagesToProcess).toBe(0);

    // Execute rechapterizeCourseKeepingVlm
    const rechap = await svc.rechapterizeCourseKeepingVlm(created.id);
    expect(rechap.course.chapterizerVersion).toBe(CURRENT_CHAPTERIZER_VERSION);
    expect(rechap.course.status).toBe('estimated');
    expect(rechap.course.stats.completedChapterCount).toBe(0);
    expect(rechap.preservedVlmPages).toBe(1);
    expect(rechap.estimate.cachedVlmPages).toBe(1);
    expect(rechap.estimate.vlmPagesToProcess).toBe(0);

    // Old derived notes & questions are cleared
    const afterOverview = await svc.getCourseOverview(created.id);
    expect(afterOverview?.chapters.every((c) => c.notesStatus === 'pending')).toBe(true);
    expect(afterOverview?.questionCount).toBe(0);

    // Disk VLM cache is 100% preserved and still passes isVlmPageArtifactValid
    const reloadedVlm = await svc.store.loadVlmPage(created.id, pdfSrc.id, scanPage!.page);
    expect(reloadedVlm).not.toBeNull();
    const updatedSrc = rechap.course.sources[0]!;
    const updatedScanMeta = (updatedSrc.pages ?? []).find((p) => p.page === scanPage!.page);
    expect(
      isVlmPageArtifactValid({
        artifact: reloadedVlm,
        source: updatedSrc,
        page: scanPage!.page,
        isExercisePage: updatedScanMeta?.isExercisePage,
        targetModel: vlmModel,
      }),
    ).toBe(true);

    // Mastery log & question overrides are 100% preserved on disk
    const masteryRaw = await fs.readFile(svc.store.masteryPath(created.id), 'utf8');
    expect(masteryRaw).toContain(q0.id);
    const savedOverrides = await svc.store.loadQuestionOverrides(created.id);
    expect(savedOverrides[q0.id]?.userNote).toBe('保留个人笔记标记');

    // Switching VLM model invalidates cachedVlmPages back to 0
    await svc.saveConfig({
      llm: { ...PROVIDER_PRESETS.qwen, apiKey: 'sk-test-rechap-key-1234', model: 'qwen-vl-plus' },
      vlm: 'same',
    });
    const afterSwitchEst = await svc.estimateCourse(created.id);
    expect(afterSwitchEst.cachedVlmPages).toBe(0);
    expect(afterSwitchEst.vlmPagesToProcess).toBe(1);

    // Built-in demo course and readOnly mode are strictly rejected
    await svc.ensureDemoCourse();
    await expect(svc.rechapterizeCourseKeepingVlm(DEMO_COURSE_ID)).rejects.toThrow(
      ReadOnlyCourseError,
    );
    const roSvc = new CourseNotesService({ dataDir: dir, readOnly: true });
    await expect(roSvc.rechapterizeCourseKeepingVlm(created.id)).rejects.toThrow(ReadOnlyDemoError);
  });
});
