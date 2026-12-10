import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  DEMO_COURSE_ID,
  DEMO_SEED_VERSION,
  buildSyntheticPdf,
  computeChapterInputHash,
  parsePdfFile,
  chapterizeCourse,
  classifySourceExercisePages,
  type Chapter,
  type Course,
  type PdfPageSpec,
  type Segment,
} from '../src/index.js';
import { createSynthetic20PagePdf } from './fixtures/synthetic-course.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-v02-compat-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('v0.2 Backward Compatibility with v0.1.0 ./data & Zero False-Positive Regression', () => {
  it('opens a pure v0.1.0 course directory without migration, keeps lecture inputHash ready, and purifies legacy Anki cards on read', async () => {
    const dir = await mkTmp();
    const dataDir = path.join(dir, 'data');
    const courseId = 'crs_legacy_v01';
    const cDir = path.join(dataDir, 'courses', courseId);
    await fs.mkdir(path.join(cDir, 'raw'), { recursive: true });
    await fs.mkdir(path.join(cDir, 'artifacts', 'parsed'), { recursive: true });
    await fs.mkdir(path.join(cDir, 'artifacts', 'notes'), { recursive: true });
    await fs.mkdir(path.join(cDir, 'artifacts', 'questions'), { recursive: true });

    const now = '2026-01-15T08:00:00.000Z';
    const rawPdfPath = path.join(cDir, 'raw', '01_legacy.pdf');
    await fs.writeFile(rawPdfPath, createSynthetic20PagePdf());

    const seg1: Segment = {
      id: 'seg_src_pdf_1_p1',
      sourceId: 'src_pdf_1',
      kind: 'pdf_page',
      index: 0,
      page: 1,
      pageKind: 'text',
      text: '第一章 极限与连续：数列极限的定义与性质。',
    };

    // Pure v0.1.0 chapter JSON (NO kind field, NO answerPageNumbers)
    const legacyChapter = {
      id: 'ch_01',
      courseId,
      index: 1,
      title: '第一章 极限与连续',
      level: 0,
      origin: 'pdf_outline',
      pdfSourceId: 'src_pdf_1',
      pageStart: 1,
      pageEnd: 1,
      pdfSegmentIds: [seg1.id],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 22,
      warnings: [],
    };

    const legacyHash = computeChapterInputHash({
      chapter: { ...legacyChapter, kind: 'lecture' } as Chapter,
      segments: [seg1],
      providerModel: 'deepseek-chat',
      pureTextMode: true,
      vlmVerifiedPages: new Set(),
    });

    // Pure v0.1.0 course.json (NO chapterizerVersion, NO demoSeedVersion, NO contentMode)
    const legacyCourse = {
      id: courseId,
      title: '旧版 v0.1.0 自建高数课',
      isDemo: false,
      modality: 'pdf_only',
      status: 'ready',
      sources: [
        {
          id: 'src_pdf_1',
          courseId,
          order: 0,
          kind: 'pdf',
          name: 'legacy.pdf',
          relativePath: 'raw/01_legacy.pdf',
          byteSize: 1000,
          sha256: 'deadbeef',
          pageCount: 1,
          pages: [
            {
              page: 1,
              kind: 'text',
              charCount: 22,
              imageOpCount: 0,
              mathSymbolCount: 0,
              garbledCount: 0,
              ocrStatus: 'not_needed',
            },
          ],
          charCount: 22,
          createdAt: now,
        },
      ],
      scanWarnings: [],
      stats: { chapterCount: 1, completedChapterCount: 1, questionCount: 1, ankiCardCount: 5 },
      createdAt: now,
      updatedAt: now,
    };

    // Pure v0.1.0 notes (NO hashModel, NO chapterKind)
    const legacyNotes = {
      schemaVersion: '1.0',
      promptVersion: 'v1.0',
      inputHash: legacyHash,
      courseId,
      chapterId: 'ch_01',
      chapterTitle: '第一章 极限与连续',
      generatedAt: now,
      providerModel: 'deepseek-chat',
      usage: { inputTokens: 100, outputTokens: 200, estimatedCost: 0.002, currency: 'CNY' },
      summary: {
        overview: '旧版概览',
        keyTakeaways: [
          {
            text: '核心结论一',
            citations: [
              {
                kind: 'pdf',
                label: 'pdf:p1',
                sourceId: 'src_pdf_1',
                segmentId: seg1.id,
                page: 1,
                confidence: 'high',
              },
            ],
            inferred: false,
            confidence: 'high',
          },
        ],
        examFocus: [
          {
            text: '高频考点一',
            citations: [
              {
                kind: 'pdf',
                label: 'pdf:p1',
                sourceId: 'src_pdf_1',
                segmentId: seg1.id,
                page: 1,
                confidence: 'high',
              },
            ],
            inferred: false,
            confidence: 'high',
          },
        ],
      },
      formulas: [
        {
          id: 'ch_01_f1',
          name: '极限定义',
          latex: '\\lim_{n\\to\\infty} a_n = A',
          variables: 'a_n 数列',
          citations: [
            {
              kind: 'pdf',
              label: 'pdf:p1',
              sourceId: 'src_pdf_1',
              segmentId: seg1.id,
              page: 1,
              confidence: 'high',
            },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
      full: {
        concepts: [
          {
            title: '数列极限',
            explanation: '描述无限趋近行为',
            citations: [
              {
                kind: 'pdf',
                label: 'pdf:p1',
                sourceId: 'src_pdf_1',
                segmentId: seg1.id,
                page: 1,
                confidence: 'high',
              },
            ],
            inferred: false,
            confidence: 'high',
          },
        ],
        derivations: [],
        examples: [],
        pitfalls: [
          {
            text: '忽略收敛前提',
            citations: [
              {
                kind: 'pdf',
                label: 'pdf:p1',
                sourceId: 'src_pdf_1',
                segmentId: seg1.id,
                page: 1,
                confidence: 'high',
              },
            ],
            inferred: false,
            confidence: 'high',
          },
        ],
      },
      supplements: [],
      warnings: [],
    };

    const legacyQuestions = {
      schemaVersion: '1.0',
      inputHash: legacyHash,
      courseId,
      chapterId: 'ch_01',
      generatedAt: now,
      questions: [
        {
          id: 'ch_01_q1',
          courseId,
          chapterId: 'ch_01',
          type: 'short_answer',
          difficulty: 'easy',
          stem: '简述数列极限唯一性。',
          answer: '收敛数列极限必唯一。',
          explanation: '反证法可证。',
          citations: [
            {
              kind: 'pdf',
              label: 'pdf:p1',
              sourceId: 'src_pdf_1',
              segmentId: seg1.id,
              page: 1,
              confidence: 'high',
            },
          ],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'abc123def4567890',
        },
      ],
    };

    // Legacy v0.1 anki-cards.json with filler summary & exam-focus cards
    const legacyAnki = [
      {
        id: 'card_old_1',
        courseId,
        chapterId: 'ch_01',
        kind: 'concept',
        front: '[速览要点 1 · 第一章]\n本章第 1 条核心结论是什么？',
        back: '核心结论一',
        tags: ['course-notes', 'ch_01', 'summary'],
        citations: [],
        dedupeHash: 'old1',
      },
      {
        id: 'card_old_2',
        courseId,
        chapterId: 'ch_01',
        kind: 'concept',
        front: '[高频考点 1 · 第一章]\n考前必须确认的关键考点是什么？',
        back: '高频考点一',
        tags: ['course-notes', 'ch_01', 'exam-focus'],
        citations: [],
        dedupeHash: 'old2',
      },
    ];

    await fs.writeFile(path.join(cDir, 'course.json'), JSON.stringify(legacyCourse, null, 2));
    await fs.writeFile(
      path.join(cDir, 'artifacts', 'parsed', 'src_pdf_1.json'),
      JSON.stringify([seg1], null, 2),
    );
    await fs.writeFile(
      path.join(cDir, 'artifacts', 'chapters.json'),
      JSON.stringify([legacyChapter], null, 2),
    );
    await fs.writeFile(
      path.join(cDir, 'artifacts', 'notes', 'ch_01.json'),
      JSON.stringify(legacyNotes, null, 2),
    );
    await fs.writeFile(
      path.join(cDir, 'artifacts', 'questions', 'ch_01.json'),
      JSON.stringify(legacyQuestions, null, 2),
    );
    await fs.writeFile(
      path.join(cDir, 'artifacts', 'anki-cards.json'),
      JSON.stringify(legacyAnki, null, 2),
    );

    const svc = new CourseNotesService({ dataDir });
    const overview = await svc.getCourseOverview(courseId);
    expect(overview).not.toBeNull();
    expect(overview!.chapters).toHaveLength(1);
    expect(overview!.chapters[0]!.kind).toBe('lecture');
    // Crucial: v0.1.0 lecture chapter MUST stay 'ready' without forcing paid rebuild!
    expect(overview!.chapters[0]!.notesStatus).toBe('ready');

    // Purified flashcards automatically exclude filler cards and concepts by default (1 formula + 1 pitfall + 1 question = 3)
    expect(overview!.ankiCardCount).toBe(3);
    const cardsDefault = await svc.getCourseAnkiCards(courseId);
    expect(cardsDefault.map((c) => c.kind).sort()).toEqual(['formula', 'pitfall', 'question']);
    expect(cardsDefault.some((c) => c.front.includes('核心结论是什么'))).toBe(false);

    const cardsWithConcepts = await svc.getCourseAnkiCards(courseId, { includeConcepts: true });
    expect(cardsWithConcepts).toHaveLength(4);
  });

  it('refreshes outdated v1 Demo course via demoSeedVersion while preserving existing mastery.jsonl', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    const seeded = await svc.ensureDemoCourse();
    expect(seeded.demoSeedVersion).toBe(DEMO_SEED_VERSION);

    const qs = await svc.getCourseQuestions(DEMO_COURSE_ID);
    expect(qs.length).toBe(12);
    await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: qs[0]!.id,
      status: 'wrong',
    });

    // Simulate legacy v1 Demo course.json (demoSeedVersion missing & old ankiCardCount=49)
    const oldDemo: Course = {
      ...seeded,
      demoSeedVersion: undefined,
      stats: { ...seeded.stats, ankiCardCount: 49 },
    };
    await svc.store.saveCourse(oldDemo);

    // Re-seeding refreshes Demo artifacts to v2 without wiping mastery.jsonl
    const refreshed = await svc.ensureDemoCourse();
    expect(refreshed.demoSeedVersion).toBe(DEMO_SEED_VERSION);
    expect(refreshed.stats.ankiCardCount).toBe(27);

    const mastery = await svc.getCourseMastery(DEMO_COURSE_ID);
    expect(mastery.items[qs[0]!.id]?.status).toBe('wrong');
    expect(mastery.summary.wrong).toBe(1);
  });

  it('has ZERO false-positive exercise misdetection on synthetic 20-page lecture PDF and Demo PDF (P2-8)', async () => {
    const dir = await mkTmp();
    const pdfPath = path.join(dir, 'lecture20.pdf');
    await fs.writeFile(pdfPath, createSynthetic20PagePdf());
    const parsed = await parsePdfFile(pdfPath, 'src_20', 'lecture20.pdf', false);
    const classified = classifySourceExercisePages(
      {
        contentMode: 'auto',
        outline: parsed.outline,
        pageCount: parsed.pageCount,
        pages: parsed.pages,
      },
      parsed.segments,
    );
    expect(classified.pages.every((p) => !p.isExercisePage)).toBe(true);

    const chapters = chapterizeCourse({
      courseId: 'c_test',
      sources: [
        {
          id: 'src_20',
          courseId: 'c_test',
          order: 0,
          kind: 'pdf',
          name: 'lecture20.pdf',
          relativePath: 'raw/lecture20.pdf',
          byteSize: 100,
          sha256: 'x',
          pageCount: parsed.pageCount,
          pages: classified.pages,
          outline: parsed.outline,
          charCount: parsed.charCount,
          createdAt: new Date().toISOString(),
        },
      ],
      segmentsBySource: new Map([['src_20', parsed.segments]]),
      scanWarnings: parsed.warnings,
      allowExerciseSplit: true,
    });
    expect(chapters).toHaveLength(6);
    expect(chapters.every((c) => c.kind === 'lecture')).toBe(true);
  });

  it('strictly freezes legacy v0.1 bookmark-less exercise-heavy PDFs at chunkPages=4 and kind=lecture even on re-ingest (Audit #3)', async () => {
    const dir = await mkTmp();
    const dataDir = path.join(dir, 'data');
    // Build a 12-page bookmark-less & heading-less PDF where 100% of pages look like exercise pages
    const exPages: PdfPageSpec[] = Array.from({ length: 12 }, (_, i) => ({
      lines: [
        {
          text: `习题${i + 1}-1 计算极限 lim_{x->0} sin(${i + 1}x)/x 并说明等价无穷小依据。`,
          size: 11,
        },
        { text: `答：极限值为 ${i + 1}，由 sin(u) ~ u 直接得到。`, size: 11 },
        { text: `习题${i + 1}-2 求函数 y = x^${i + 2} + e^x 的一阶与二阶导数。`, size: 11 },
        { text: `解：一阶导数为 ${i + 2}x^${i + 1} + e^x，二阶导数逐项求导可得。`, size: 11 },
      ],
    }));
    const pdfBuf = buildSyntheticPdf({ title: '无书签旧版习题PDF', pages: exPages });
    const pdfPath = path.join(dir, 'legacy-ex.pdf');
    await fs.writeFile(pdfPath, pdfBuf);

    const parsed = await parsePdfFile(pdfPath, 'src_leg', 'legacy-ex.pdf', false);
    const makeSource = () => ({
      id: 'src_leg',
      courseId: 'crs_v1_freeze',
      order: 0,
      kind: 'pdf' as const,
      name: 'legacy-ex.pdf',
      relativePath: 'raw/legacy-ex.pdf',
      byteSize: pdfBuf.length,
      sha256: 'abc',
      pageCount: parsed.pageCount,
      pages: parsed.pages,
      outline: parsed.outline,
      charCount: parsed.charCount,
      createdAt: new Date().toISOString(),
    });

    // Sanity check: in v0.2 mode (allowExerciseSplit=true), this same PDF uses chunkPages=10 & kind='exercise'
    const v2Chapters = chapterizeCourse({
      courseId: 'crs_v1_freeze',
      sources: [makeSource()],
      segmentsBySource: new Map([['src_leg', parsed.segments]]),
      scanWarnings: parsed.warnings,
      allowExerciseSplit: true,
    });
    expect(v2Chapters.map((c) => [c.id, c.kind, c.pageStart, c.pageEnd])).toEqual([
      ['ch_01', 'exercise', 1, 10],
      ['ch_02', 'exercise', 11, 12],
    ]);

    // Legacy v0.1 freeze mode (allowExerciseSplit=false): MUST stay chunkPages=4 & kind='lecture'
    const frozenChapters = chapterizeCourse({
      courseId: 'crs_v1_freeze',
      sources: [makeSource()],
      segmentsBySource: new Map([['src_leg', parsed.segments]]),
      scanWarnings: parsed.warnings,
      allowExerciseSplit: false,
    });

    // Exact v0.1 snapshot: 12 pages / 4 pages per chunk = 3 lecture chapters (NOT 10-page exercise chunks!)
    expect(
      frozenChapters.map((c) => ({
        id: c.id,
        kind: c.kind,
        pageStart: c.pageStart,
        pageEnd: c.pageEnd,
      })),
    ).toEqual([
      { id: 'ch_01', kind: 'lecture', pageStart: 1, pageEnd: 4 },
      { id: 'ch_02', kind: 'lecture', pageStart: 5, pageEnd: 8 },
      { id: 'ch_03', kind: 'lecture', pageStart: 9, pageEnd: 12 },
    ]);

    // End-to-end: legacy v0.1 course (chapterizerVersion omitted) re-ingested via CourseNotesService
    // must keep identical v0.1 chapter boundaries, kind='lecture', and zero paid re-runs!
    const svc = new CourseNotesService({ dataDir });
    const created = await svc.createCourse({
      title: '旧版 v0.1 冻结回归课',
      files: [{ name: 'legacy-ex.pdf', buffer: pdfBuf }],
    });
    // Downgrade course.json to legacy v0.1 (no chapterizerVersion)
    const loaded = (await svc.getCourse(created.id))!;
    await svc.store.saveCourse({ ...loaded, chapterizerVersion: undefined });

    const ing = await svc.ingestCourse(created.id);
    expect(ing.chapters).toHaveLength(3);
    expect(ing.chapters.every((c) => c.kind === 'lecture')).toBe(true);
    expect(ing.chapters.map((c) => [c.id, c.pageStart, c.pageEnd])).toEqual([
      ['ch_01', 1, 4],
      ['ch_02', 5, 8],
      ['ch_03', 9, 12],
    ]);

    const job1 = await svc.startBuildJob(created.id, {
      mode: 'trial',
      maxChapters: 1,
      useMock: true,
      awaitCompletion: true,
    });
    expect(job1.status).toBe('completed');

    // Re-ingest again (e.g., via estimate / job callback) -> ch_01 stays 'ready' with identical lecture hash!
    await svc.ingestCourse(created.id);
    const ov = (await svc.getCourseOverview(created.id))!;
    expect(ov.chapters[0]!.kind).toBe('lecture');
    expect(ov.chapters[0]!.notesStatus).toBe('ready');
  });
});
