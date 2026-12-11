import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  DEMO_COURSE_ID,
  EXCEL_CSV_HEADERS,
  ReadOnlyDemoError,
  buildAnkiCards,
  filterQuestionsByMastery,
  formatAnkiCsv,
  formatExcelCsv,
  groupChaptersByParent,
  parseAnkiCsv,
  parseExcelCsv,
  parsePageRanges,
  type AnkiCard,
  type Chapter,
} from '../src/index.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-mastery-anki-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Mastery Persistence (mastery.jsonl), Purified Flashcards, Dual CSV Export & ReadOnly Guard', () => {
  it('persists mastered/review/wrong states in mastery.jsonl, rebinds by dedupeHash after ID changes, and supports scope reset', async () => {
    const dir = await mkTmp();
    const dataDir = path.join(dir, 'data');
    const svc1 = new CourseNotesService({ dataDir });
    await svc1.ensureDemoCourse();

    const qs = await svc1.getCourseQuestions(DEMO_COURSE_ID);
    expect(qs).toHaveLength(12);

    const r1 = await svc1.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: qs[0]!.id,
      status: 'mastered',
      lastAnswer: 'B',
    });
    expect(r1.entry?.attempts).toBe(1);
    expect(r1.summary).toMatchObject({ total: 12, mastered: 1, unmastered: 11 });

    await svc1.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[1]!.id, status: 'wrong' });
    const r2 = await svc1.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: qs[1]!.id,
      status: 'review',
    });
    expect(r2.entry?.attempts).toBe(2);
    expect(r2.entry?.status).toBe('review');

    await svc1.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[2]!.id, status: 'wrong' });

    // Fresh service instance reads persisted mastery.jsonl identically
    const svc2 = new CourseNotesService({ dataDir });
    const loaded = await svc2.getCourseMastery(DEMO_COURSE_ID);
    expect(loaded.summary).toEqual({
      total: 12,
      mastered: 1,
      review: 1,
      wrong: 1,
      needsReview: 2,
      unmarked: 9,
      unmastered: 11,
    });
    expect(filterQuestionsByMastery(qs, loaded.items, 'mastered')).toHaveLength(1);
    expect(filterQuestionsByMastery(qs, loaded.items, 'unmastered')).toHaveLength(11);
    expect(filterQuestionsByMastery(qs, loaded.items, 'wrong').map((q) => q.id)).toEqual([
      qs[2]!.id,
    ]);

    // P0-5: Simulate question ID change (same dedupeHash) -> mastery auto-rebinds!
    const qArt = (await svc2.store.loadChapterQuestions(DEMO_COURSE_ID, 'ch_01'))!;
    const renamed = {
      ...qArt,
      questions: qArt.questions.map((q) =>
        q.id === qs[2]!.id ? { ...q, id: 'ch_01_rebuilt_q99' } : q,
      ),
    };
    await svc2.store.saveChapterQuestions(DEMO_COURSE_ID, renamed);
    const rebound = await svc2.getCourseMastery(DEMO_COURSE_ID);
    expect(rebound.items['ch_01_rebuilt_q99']?.status).toBe('wrong');

    // Clear single question & reset chapter
    await svc2.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[0]!.id, status: null });
    expect((await svc2.getCourseMastery(DEMO_COURSE_ID)).summary.mastered).toBe(0);
    await svc2.resetCourseMastery(DEMO_COURSE_ID, { chapterId: 'ch_01' });
    expect((await svc2.getCourseMastery(DEMO_COURSE_ID)).summary.wrong).toBe(0);
    expect((await svc2.getCourseMastery(DEMO_COURSE_ID)).summary.review).toBe(0);
  });

  it('purifies flashcards (no filler summary cards), toggles includeConcepts/onlyUnmastered, and handles all-mastered 0-card export gracefully', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    await svc.ensureDemoCourse();

    const defaultCards = await svc.getCourseAnkiCards(DEMO_COURSE_ID);
    expect(defaultCards).toHaveLength(27);
    expect(defaultCards.some((c) => c.kind === 'concept')).toBe(false);
    expect(defaultCards.some((c) => c.front.includes('核心结论是什么'))).toBe(false);
    expect(defaultCards.some((c) => c.front.includes('考前必须确认的关键考点是什么'))).toBe(false);

    const withConcepts = await svc.getCourseAnkiCards(DEMO_COURSE_ID, { includeConcepts: true });
    expect(withConcepts).toHaveLength(33);
    expect(withConcepts.filter((c) => c.kind === 'concept')).toHaveLength(6);

    // Mark 10 questions mastered, 1 wrong, 1 review
    const qs = await svc.getCourseQuestions(DEMO_COURSE_ID);
    for (let i = 0; i < 10; i++) {
      await svc.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[i]!.id, status: 'mastered' });
    }
    await svc.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[10]!.id, status: 'review' });
    await svc.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[11]!.id, status: 'wrong' });

    const unmastered = await svc.getCourseAnkiCards(DEMO_COURSE_ID, { onlyUnmastered: true });
    expect(unmastered).toHaveLength(2);
    expect(unmastered.every((c) => c.kind === 'question')).toBe(true);
    // Priority ordering: wrong first, then review
    expect(unmastered[0]!.questionId).toBe(qs[11]!.id);
    expect(unmastered[0]!.tags).toContain('wrong');
    expect(unmastered[1]!.questionId).toBe(qs[10]!.id);
    expect(unmastered[1]!.tags).toContain('review');

    // Mark ALL questions mastered -> onlyUnmastered export returns valid 0-row header-only CSV (no 400 error!)
    await svc.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[10]!.id, status: 'mastered' });
    await svc.setQuestionMastery(DEMO_COURSE_ID, { questionId: qs[11]!.id, status: 'mastered' });
    const emptyAnki = await svc.exportAnkiCsv(DEMO_COURSE_ID, {
      format: 'anki-csv',
      onlyUnmastered: true,
    });
    expect(emptyAnki.cardCount).toBe(0);
    expect(parseAnkiCsv(emptyAnki.csv).rows).toHaveLength(0);

    const emptyExcel = await svc.exportAnkiCsv(DEMO_COURSE_ID, {
      format: 'excel-csv',
      onlyUnmastered: true,
    });
    expect(emptyExcel.cardCount).toBe(0);
    const parsedEmptyExcel = parseExcelCsv(emptyExcel.csv);
    expect(parsedEmptyExcel.hasBom).toBe(true);
    expect(parsedEmptyExcel.headerRow).toEqual([...EXCEL_CSV_HEADERS]);
    expect(parsedEmptyExcel.rows).toHaveLength(0);
  });

  it('exports valid UTF-8 BOM excel-csv (Chinese 3-col headers, zero HTML tags, strict CSV formula-injection guard, separate file from anki.csv)', async () => {
    const cards: AnkiCard[] = [
      {
        id: 'c1',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'formula',
        front: '写出 <b>罗尔定理</b><br>条件 & 结论',
        back: '$$f\'(\\xi) = 0$$<hr><div class="cn-cite">附加说明</div>',
        tags: ['course-notes', 'ch_01', 'formula'],
        citations: [{ kind: 'pdf', label: 'pdf:p1', page: 1, confidence: 'high' }],
        dedupeHash: 'h1',
      },
      {
        id: 'c2',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'question',
        front: '=HYPERLINK("http://evil") 注入测试',
        back: '-1/2',
        tags: ['course-notes', 'ch_01', 'question'],
        citations: [],
        dedupeHash: 'h2',
      },
      {
        id: 'c3',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'question',
        front: '-SUM(A1:A5) 负号公式测试',
        back: '@CMD("calc")',
        tags: ['course-notes'],
        citations: [],
        dedupeHash: 'h3',
      },
    ];

    const excelCsv = formatExcelCsv(cards);
    expect(excelCsv.startsWith('\uFEFF')).toBe(true);
    expect(excelCsv).not.toContain('sep=,');
    expect(excelCsv).toContain('\r\n');
    expect(excelCsv).not.toMatch(/<(?:b|br|div|hr)[^>]*>/i);

    const parsed = parseExcelCsv(excelCsv);
    expect(parsed.hasBom).toBe(true);
    expect(parsed.headerRow).toEqual([...EXCEL_CSV_HEADERS]);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0]!.front).toBe('写出 罗尔定理\n条件 & 结论');
    expect(parsed.rows[0]!.back).toContain('来源：pdf:p1');
    expect(parsed.rows[1]!.front.startsWith("'=HYPERLINK")).toBe(true);
    // Strict CSV formula/DDE guard neutralizes leading -, +, =, @, TAB, CR
    expect(parsed.rows[1]!.back).toBe("'-1/2");
    // Formula-like "-SUM(...)" and "@CMD(...)" MUST be prefixed
    expect(parsed.rows[2]!.front.startsWith("'-SUM")).toBe(true);
    expect(parsed.rows[2]!.back.startsWith("'@CMD")).toBe(true);

    // Verify service export writes separate excel.csv and never clobbers anki.csv
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    await svc.ensureDemoCourse();
    const ankiOut = await svc.exportAnkiCsv(DEMO_COURSE_ID, {
      format: 'anki-csv',
      writeFile: true,
    });
    const excelOut = await svc.exportAnkiCsv(DEMO_COURSE_ID, {
      format: 'excel-csv',
      writeFile: true,
    });
    expect(ankiOut.outputPath?.endsWith('anki.csv')).toBe(true);
    expect(excelOut.outputPath?.endsWith('excel.csv')).toBe(true);
    expect((await fs.readFile(ankiOut.outputPath!, 'utf8')).startsWith('\uFEFF')).toBe(false);
    expect((await fs.readFile(excelOut.outputPath!, 'utf8')).startsWith('\uFEFF')).toBe(true);
  });

  it('groups contiguous sub-chapters by parentTitle, parses page ranges, and enforces core readOnly defense-in-depth (403 READONLY_DEMO)', async () => {
    expect(parsePageRanges('12-24, 30, 20-26')).toEqual([
      { start: 12, end: 26 },
      { start: 30, end: 30 },
    ]);
    expect(() => parsePageRanges('15-10')).toThrow();

    const chBase = {
      courseId: 'c1',
      origin: 'pdf_outline' as const,
      pdfSegmentIds: [],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 500,
      warnings: [],
    };
    const chs: Array<Chapter & { notesStatus: 'ready' | 'pending' }> = [
      {
        ...chBase,
        id: 'ch_01',
        index: 1,
        title: '第1章 导论',
        level: 0,
        kind: 'lecture',
        pageStart: 1,
        pageEnd: 3,
        notesStatus: 'ready',
      },
      {
        ...chBase,
        id: 'ch_02',
        index: 2,
        title: '2.1 微分',
        parentTitle: '第2章 微分学',
        level: 1,
        kind: 'lecture',
        pageStart: 4,
        pageEnd: 10,
        notesStatus: 'ready',
      },
      {
        ...chBase,
        id: 'ch_03',
        index: 3,
        title: '2.2 习题',
        parentTitle: '第2章 微分学',
        level: 1,
        kind: 'exercise',
        pageStart: 11,
        pageEnd: 16,
        notesStatus: 'pending',
      },
      {
        ...chBase,
        id: 'ch_04',
        index: 4,
        title: '第3章 积分',
        level: 0,
        kind: 'lecture',
        pageStart: 17,
        pageEnd: 22,
        notesStatus: 'ready',
      },
    ];
    const grouped = groupChaptersByParent(chs);
    expect(grouped).toHaveLength(3);
    expect(grouped[0]!.isGroup).toBe(false);
    expect(grouped[1]).toMatchObject({
      isGroup: true,
      title: '第2章 微分学',
      pageStart: 4,
      pageEnd: 16,
      chapterIds: ['ch_02', 'ch_03'],
      readyCount: 1,
      hasExercise: true,
    });
    expect(grouped[2]!.isGroup).toBe(false);

    // Core readOnly=true defense-in-depth (P1-7)
    const dir = await mkTmp();
    const writer = new CourseNotesService({ dataDir: dir });
    await writer.ensureDemoCourse();

    const ro = new CourseNotesService({ dataDir: dir, readOnly: true });
    // Reads & exports succeed without writing
    const ov = await ro.getCourseOverview(DEMO_COURSE_ID);
    expect(ov?.course.id).toBe(DEMO_COURSE_ID);
    const exp = await ro.exportAnkiCsv(DEMO_COURSE_ID, { format: 'excel-csv' });
    expect(exp.outputPath).toBeUndefined();
    expect(exp.cardCount).toBe(27);

    // Every write method throws ReadOnlyDemoError (403, code=READONLY_DEMO)
    const checkRoErr = async (p: Promise<unknown>) => {
      await expect(p).rejects.toSatisfy(
        (e: unknown) =>
          e instanceof ReadOnlyDemoError && e.statusCode === 403 && e.code === 'READONLY_DEMO',
      );
    };
    await checkRoErr(ro.saveConfig({ vlm: null }));
    await checkRoErr(ro.createCourse({ title: 'x', pastedText: 'hello' }));
    await checkRoErr(ro.deleteCourse(DEMO_COURSE_ID));
    await checkRoErr(ro.startBuildJob(DEMO_COURSE_ID, { useMock: true }));
    await checkRoErr(
      ro.setQuestionMastery(DEMO_COURSE_ID, { questionId: 'ch_01_q1', status: 'mastered' }),
    );
    await checkRoErr(ro.resetCourseMastery(DEMO_COURSE_ID));
    await checkRoErr(
      ro.saveManualPageText(DEMO_COURSE_ID, { sourceId: 'src_demo_pdf', page: 6, text: 'abc' }),
    );
    await checkRoErr(ro.generateMoreQuestions(DEMO_COURSE_ID, 'ch_01', { useMock: true }));
    await checkRoErr(
      ro.updateCourseSourceModes(DEMO_COURSE_ID, [
        { sourceId: 'src_demo_pdf', contentMode: 'lecture' },
      ]),
    );

    // Unused import check safeguard
    expect(typeof buildAnkiCards).toBe('function');
  });

  it('preserves math inequalities (< and >), literal entities, +1/2 in Excel CSV, currency $5/$10 in Anki HTML, and human-readable chapter title in #deck (Audit #4 & P3)', async () => {
    const cards: AnkiCard[] = [
      {
        id: 'c_ineq',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'question',
        front: '当 x<0 时函数单调递减，若 y>1 则级数收敛；矩阵 a & b；字面量 &lt;div&gt; 与 &amp;',
        back: '+1/2',
        tags: ['course-notes', 'ch_01', 'question'],
        citations: [],
        dedupeHash: 'h_ineq',
      },
      {
        id: 'c_curr',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'question',
        front: '商品价格从 $5 涨到 $10，而极限满足 $x < 0$ 且 $y > 1$。',
        back: '答案：+SUM(A1:A3)',
        tags: ['course-notes'],
        citations: [],
        dedupeHash: 'h_curr',
      },
    ];

    const excelCsv = formatExcelCsv(cards);
    const parsedExcel = parseExcelCsv(excelCsv);
    // Inequalities x<0 ... y>1 and literal entities &lt;/&amp; MUST NOT be eaten or decoded!
    expect(parsedExcel.rows[0]!.front).toBe(
      '当 x<0 时函数单调递减，若 y>1 则级数收敛；矩阵 a & b；字面量 &lt;div&gt; 与 &amp;',
    );
    // CSV formula guard strictly neutralizes leading +, -, =, @, TAB, CR
    expect(parsedExcel.rows[0]!.back).toBe("'+1/2");

    // Currency "$5 ... $10" must NOT become inline MathJax while "$x < 0$" and "$y > 1$" DO
    const ankiCsv = formatAnkiCsv(cards, '高等数学::第一章');
    const parsedAnki = parseAnkiCsv(ankiCsv);
    expect(parsedAnki.rows[1]!.front).toContain('$5 涨到 $10');
    expect(parsedAnki.rows[1]!.front).not.toContain('\\(5 涨到 \\)');
    expect(parsedAnki.rows[1]!.front).toContain('\\(x &lt; 0\\)');
    expect(parsedAnki.rows[1]!.front).toContain('\\(y &gt; 1\\)');

    // Service export uses human-readable chapter title in #deck instead of internal ch_01
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    await svc.ensureDemoCourse();
    const ch1Title = (await svc.store.loadChapters(DEMO_COURSE_ID))[0]!.title;
    const chExport = await svc.exportAnkiCsv(DEMO_COURSE_ID, {
      format: 'anki-csv',
      chapterId: 'ch_01',
    });
    const parsedDeck = parseAnkiCsv(chExport.csv);
    expect(parsedDeck.headers['deck']).toContain(`::${ch1Title}`);
    expect(parsedDeck.headers['deck']).not.toContain('::ch_01');
  });

  it('serializes concurrent mastery writes atomically and preserves historical orphan records during compaction (Audit #5)', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    await svc.ensureDemoCourse();
    const qs = await svc.getCourseQuestions(DEMO_COURSE_ID);
    expect(qs.length).toBeGreaterThanOrEqual(10);

    // Seed an orphan historical record (for future dedupeHash rebinding) + 402 log lines to trigger compaction
    const orphanEntry = {
      questionId: 'ch_old_rebuilt_q99',
      chapterId: 'ch_01',
      dedupeHash: 'orphan_hash_keep1',
      status: 'wrong' as const,
      attempts: 3,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await svc.store.appendMasteryRecord(DEMO_COURSE_ID, {
      op: 'set',
      questionId: orphanEntry.questionId,
      chapterId: orphanEntry.chapterId,
      entry: orphanEntry,
      at: orphanEntry.updatedAt,
    });
    for (let i = 0; i < 401; i++) {
      await svc.store.appendMasteryRecord(DEMO_COURSE_ID, {
        op: 'set',
        questionId: qs[0]!.id,
        chapterId: qs[0]!.chapterId,
        entry: {
          questionId: qs[0]!.id,
          chapterId: qs[0]!.chapterId,
          dedupeHash: qs[0]!.dedupeHash,
          status: 'review',
          attempts: i + 1,
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
        at: '2026-01-02T00:00:00.000Z',
      });
    }

    // Fire 10 concurrent mastery updates across 10 different questions right at the compaction threshold!
    await Promise.all(
      qs.slice(0, 10).map((q, idx) =>
        svc.setQuestionMastery(DEMO_COURSE_ID, {
          questionId: q.id,
          status: idx % 2 === 0 ? 'mastered' : 'wrong',
        }),
      ),
    );

    // Zero lost updates across all 10 concurrent writes
    const latest = await svc.getCourseMastery(DEMO_COURSE_ID);
    expect(latest.summary.mastered).toBe(5);
    expect(latest.summary.wrong).toBe(5);

    // Compaction ran (recordCount << 400) AND preserved the historical orphan entry!
    const rawAfter = await svc.store.loadCourseMasteryMap(DEMO_COURSE_ID);
    expect(rawAfter.recordCount).toBeLessThan(50);
    expect(rawAfter.items['ch_old_rebuilt_q99']?.dedupeHash).toBe('orphan_hash_keep1');
  });
});
