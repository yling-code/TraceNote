import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  DEMO_COURSE_ID,
  PROVIDER_PRESETS,
  SCAN_PAGE_WARNING_TEXT,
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
