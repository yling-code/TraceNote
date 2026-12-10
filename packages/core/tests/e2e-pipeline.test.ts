import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  SCAN_PAGE_WARNING_TEXT,
  checkPdftoppmAvailable,
  parseAnkiCsv,
  type Citation,
  type MockCallLedgerEntry,
} from '../src/index.js';
import {
  createSynthetic20PagePdf,
  createSynthetic30MinTranscriptSrt,
} from './fixtures/synthetic-course.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-e2e-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length)
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

const readLedger = async (p: string): Promise<MockCallLedgerEntry[]> =>
  (await fs.readFile(p, 'utf8').catch(() => ''))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as MockCallLedgerEntry);

describe('End-to-End Pipeline Acceptance (20-page PDF + 30-min Transcript)', () => {
  it('runs pure-text mode end-to-end: >=5 chapters, >=20 questions, >=50 Anki cards, 100% verifiable citations, scan warnings, and trial->full zero-duplicate reuse', async () => {
    const dir = await mkTmp();
    const ledgerPath = path.join(dir, 'ledger.jsonl');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const course = await svc.createCourse({
      title: '高等数学20页+30分钟端到端验收课',
      files: [
        { name: 'calculus-20p.pdf', buffer: createSynthetic20PagePdf() },
        { name: 'calculus-30m.srt', content: createSynthetic30MinTranscriptSrt() },
      ],
    });

    const ingested = await svc.ingestCourse(course.id);
    expect(ingested.chapters.length).toBeGreaterThanOrEqual(5);
    expect(ingested.estimate.mode).toBe('text_only');
    expect(ingested.estimate.detectedScanPages).toBe(2);
    expect(await readLedger(ledgerPath)).toHaveLength(0);

    // Trial (Ch1) -> Full upgrade must reuse Ch1 with 0 duplicate LLM calls
    const trialJob = await svc.startBuildJob(course.id, {
      mode: 'trial',
      maxChapters: 1,
      useMock: true,
      mockVlm: false,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(trialJob.status).toBe('completed');
    expect((await svc.getCourse(course.id))?.status).toBe('partial');

    const fullJob = await svc.startBuildJob(course.id, {
      mode: 'full',
      useMock: true,
      mockVlm: false,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(fullJob.status).toBe('completed');

    const ledger = await readLedger(ledgerPath);
    for (const ch of ingested.chapters)
      expect(ledger.filter((e) => e.kind === 'llm' && e.chapterId === ch.id)).toHaveLength(1);

    const finalCourse = (await svc.getCourse(course.id))!;
    expect(finalCourse.status).toBe('ready');
    expect(finalCourse.stats.chapterCount).toBeGreaterThanOrEqual(5);
    expect(finalCourse.stats.questionCount).toBeGreaterThanOrEqual(20);
    expect(finalCourse.stats.ankiCardCount).toBeGreaterThanOrEqual(50);

    const scanWarns = finalCourse.scanWarnings.filter((w) => w.kind === 'scanned');
    expect(scanWarns.map((w) => w.page)).toEqual([16, 20]);
    expect(scanWarns.every((w) => w.message.includes(SCAN_PAGE_WARNING_TEXT))).toBe(true);

    const validSegIds = new Set<string>();
    for (const src of finalCourse.sources) {
      for (const s of (await svc.getSourceSegments(course.id, src.id)).segments)
        validSegIds.add(s.id);
    }
    const assertCites = (cites: Citation[]) => {
      expect(cites.length).toBeGreaterThan(0);
      for (const c of cites) {
        if (c.kind === 'inferred') continue;
        expect(validSegIds.has(c.segmentId!)).toBe(true);
        if (c.kind === 'pdf') expect(c.page!).toBeGreaterThanOrEqual(1);
      }
    };

    const overview = (await svc.getCourseOverview(course.id))!;
    let totalSupplements = 0;
    for (const ch of overview.chapters) {
      const d = (await svc.getChapterDetail(course.id, ch.id))!;
      const n = d.notes!;
      [
        ...n.summary.keyTakeaways,
        ...n.summary.examFocus,
        ...n.full.pitfalls,
        ...n.formulas,
        ...n.full.concepts,
        ...n.full.derivations,
        ...n.full.examples,
        ...d.questions,
      ].forEach((item) => assertCites(item.citations));
      for (const s of n.supplements) {
        assertCites(s.citations);
        expect(s.evidence.matchedKeywords.length).toBeGreaterThan(0);
        totalSupplements++;
      }
    }
    expect(totalSupplements).toBeGreaterThanOrEqual(4);

    const parsedCsv = parseAnkiCsv((await svc.exportAnkiCsv(course.id)).csv);
    expect(parsedCsv.rows.length).toBe(finalCourse.stats.ankiCardCount);
    expect(parsedCsv.rows.length).toBeGreaterThanOrEqual(50);
    expect(parsedCsv.rows.some((r) => r.back.includes('\\[') && r.back.includes('来源：'))).toBe(
      true,
    );
  });

  it('handles single-modality (PDF-only & transcript-only) without oral supplements', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const pdfOnly = await svc.createCourse({
      title: '纯 PDF 课程',
      files: [{ name: 'only.pdf', buffer: createSynthetic20PagePdf() }],
    });
    expect(
      (await svc.startBuildJob(pdfOnly.id, { mode: 'trial', useMock: true, awaitCompletion: true }))
        .status,
    ).toBe('completed');
    const ch1 = await svc.getChapterDetail(pdfOnly.id, 'ch_01');
    expect(ch1?.chapter.alignment).toBeNull();
    expect(ch1?.notes?.supplements).toEqual([]);

    const trOnly = await svc.createCourse({
      title: '纯逐字稿课程',
      pastedText: createSynthetic30MinTranscriptSrt(),
    });
    expect(
      (await svc.startBuildJob(trOnly.id, { mode: 'trial', useMock: true, awaitCompletion: true }))
        .status,
    ).toBe('completed');
    const trCh1 = await svc.getChapterDetail(trOnly.id, 'ch_01');
    expect(trCh1?.chapter.alignment).toBeNull();
    expect(trCh1?.notes?.supplements).toEqual([]);
    expect(trCh1?.notes?.summary.keyTakeaways[0]?.citations[0]?.kind).toBe('transcript');
  });

  it('runs VLM OCR stage with pdftoppm and reuses cached VLM page artifacts on re-run', async () => {
    if (!(await checkPdftoppmAvailable())) return;
    const dir = await mkTmp();
    const ledgerPath = path.join(dir, 'vlm-ledger.jsonl');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const course = await svc.createCourse({
      title: '多模态 VLM 缓存验证',
      files: [{ name: '20p.pdf', buffer: createSynthetic20PagePdf() }],
    });

    expect(
      (
        await svc.startBuildJob(course.id, {
          mode: 'full',
          useMock: true,
          mockVlm: true,
          mockOptions: { ledgerPath },
          awaitCompletion: true,
        })
      ).status,
    ).toBe('completed');
    const l1 = await readLedger(ledgerPath);
    expect(l1.filter((e) => e.kind === 'vlm')).toHaveLength(4);

    expect(
      (
        await svc.startBuildJob(course.id, {
          mode: 'full',
          useMock: true,
          mockVlm: true,
          mockOptions: { ledgerPath },
          awaitCompletion: true,
        })
      ).status,
    ).toBe('completed');
    expect((await readLedger(ledgerPath)).length).toBe(l1.length);
  });
});
