import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  DEMO_COURSE_ID,
  EXCEL_MAX_CELL_CHARS,
  EXCEL_XLSX_COL_WIDTHS,
  EXCEL_XLSX_HEADERS,
  EXCEL_XLSX_MIME,
  ReadOnlyDemoError,
  applyPdfParentGroups,
  buildAnkiCards,
  buildSyntheticPdf,
  buildUniquePdfGroupTitles,
  chapterizeCourse,
  exportCardsToExcelXlsx,
  filterAndSortFlashcardsForReview,
  filterQuestionsByMastery,
  formatCourseUnitSummary,
  formatExcelCsv,
  formatExcelXlsx,
  groupChaptersByParent,
  parseExcelCsv,
  parsePdfFile,
  readZipArchiveEntries,
  resolveChapterIdsForScope,
  summarizeMastery,
  type AnkiCard,
  type Chapter,
  type MockCallLedgerEntry,
  type PdfPageSpec,
  type Question,
  type QuestionMasteryEntry,
} from '../src/index.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-v021-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

const readLedger = async (p: string): Promise<MockCallLedgerEntry[]> =>
  (await fs.readFile(p, 'utf8').catch(() => ''))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as MockCallLedgerEntry);

function createBookmarklessLecturePdf(topic: string, pageCount = 4): Buffer {
  const pages: PdfPageSpec[] = Array.from({ length: pageCount }, (_, i) => ({
    lines: [
      {
        text: `本页详细阐述${topic}中的传递函数建模、微分方程拉普拉斯变换与闭环系统动态特性分析（页码 ${i + 1}）。`,
        size: 11,
      },
      {
        text: `在线性定常系统中，输入输出满足叠加原理与齐次性，可通过零初始条件下的象函数比值定义传递函数并分析极点分布。`,
        size: 11,
      },
    ],
  }));
  return buildSyntheticPdf({ title: topic, pages });
}

function createExercisePdf(): Buffer {
  const pages: PdfPageSpec[] = [
    {
      lines: [
        { text: '第二章 综合习题', size: 14, bold: true },
        { text: '习题2-1 求闭环传递函数 G(s) = K / (s(s+1) + K) 的特征方程。', size: 11 },
        { text: '答：s^2 + s + K = 0', size: 11 },
        { text: '习题2-2 判断系统 s^3 + 2s^2 + s + 2 = 0 的劳斯稳定性。', size: 11 },
        { text: '答：临界稳定，存在共轭虚根 +-j。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '习题2-3 求一阶系统 T*dc/dt + c = r(t) 的单位阶跃响应。', size: 11 },
        { text: '答：c(t) = 1 - e^{-t/T}', size: 11 },
        { text: '习题2-4 简述负反馈对系统灵敏度的改善作用。', size: 11 },
        { text: '答：开环增益越大，闭环对前向通道参数摄动的灵敏度越低。', size: 11 },
      ],
    },
  ];
  return buildSyntheticPdf({ title: '控制系统的数学模型习题', pages });
}

describe('v0.2.1 Upgrades: Append Sources, Multi-PDF Parent Grouping, Separated Review Filters, Native .xlsx & Assets', () => {
  it('appends new exercise PDF & pasted text to a legacy v0.1 course with ZERO re-run on completed old chapters and preserves mastery.jsonl', async () => {
    const dir = await mkTmp();
    const dataDir = path.join(dir, 'data');
    const ledgerPath = path.join(dir, 'append-ledger.jsonl');
    const svc = new CourseNotesService({ dataDir });

    // 1. Create a v0.1-style course (chapterizerVersion omitted) with 1 bookmark-less 4-page PDF
    const pdf1 = createBookmarklessLecturePdf('自动控制的一般概念', 4);
    const created = await svc.createCourse({
      title: '自动控制原理',
      files: [{ name: '01_自动控制的一般概念.pdf', buffer: pdf1 }],
    });
    const rawCourse = (await svc.getCourse(created.id))!;
    await svc.store.saveCourse({ ...rawCourse, chapterizerVersion: undefined });

    const ing1 = await svc.ingestCourse(created.id);
    expect(ing1.chapters).toHaveLength(1);
    const oldChId = ing1.chapters[0]!.id;

    // 2. Build old chapter completely and mark a mastery entry on it
    const j1 = await svc.startBuildJob(created.id, {
      mode: 'full',
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(j1.status).toBe('completed');
    const ledgerAfterRun1 = await readLedger(ledgerPath);
    expect(ledgerAfterRun1.filter((e) => e.unitKey === `chapter:${oldChId}`)).toHaveLength(1);

    const oldQuestions = await svc.getCourseQuestions(created.id);
    expect(oldQuestions.length).toBeGreaterThanOrEqual(1);
    const trackedQ = oldQuestions[0]!;
    await svc.setQuestionMastery(created.id, {
      questionId: trackedQ.id,
      status: 'wrong',
      lastAnswer: 'C',
    });

    // 3. Append a 2nd PDF with explicit v0.2 exercise mode to the legacy v0.1 course!
    const pdf2 = createExercisePdf();
    const appended = await svc.appendSourcesToCourse(created.id, {
      files: [
        {
          name: '02_控制系统的数学模型_习题.pdf',
          buffer: pdf2,
          contentMode: 'exercise',
        },
      ],
    });
    expect(appended.addedSources).toHaveLength(1);
    expect(appended.addedChapters).toHaveLength(1);
    expect(appended.chapters).toHaveLength(2);
    expect(appended.course.status).toBe('partial');

    // Old chapter keeps exact ID, lecture kind, and gets its own PDF filename sourceGroupTitle;
    // New appended PDF enjoys v0.2 exercise mode and gets its own distinct sourceGroupTitle!
    expect(appended.chapters[0]).toMatchObject({
      id: oldChId,
      kind: 'lecture',
      sourceGroupTitle: '01_自动控制的一般概念',
    });
    expect(appended.chapters[1]).toMatchObject({
      id: 'ch_02',
      kind: 'exercise',
      sourceGroupTitle: '02_控制系统的数学模型_习题',
    });

    // Overview immediately reports old chapter STILL 'ready' (inputHash untouched!) and new chapter 'pending'
    const ovBeforeBuild2 = (await svc.getCourseOverview(created.id))!;
    expect(ovBeforeBuild2.chapters[0]!.notesStatus).toBe('ready');
    expect(ovBeforeBuild2.chapters[1]!.notesStatus).toBe('pending');

    // 4. Full build: MUST strictly skip old ch_01 (ZERO duplicate LLM calls!) and build ONLY ch_02!
    const j2 = await svc.startBuildJob(created.id, {
      mode: 'full',
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(j2.status).toBe('completed');

    const ledgerAfterRun2 = await readLedger(ledgerPath);
    const newCalls = ledgerAfterRun2.slice(ledgerAfterRun1.length);
    expect(newCalls.some((e) => e.unitKey === `chapter:${oldChId}`)).toBe(false);
    expect(newCalls.some((e) => e.unitKey.startsWith('exercise_batch:ch_02:'))).toBe(true);

    // Existing mastery.jsonl record is 100% preserved!
    const masteryAfter = await svc.getCourseMastery(created.id);
    expect(masteryAfter.items[trackedQ.id]?.status).toBe('wrong');

    // 5. Append pasted text as well -> continues numbering at ch_03 without disturbing ch_01/ch_02
    const appendedTxt = await svc.appendSourcesToCourse(created.id, {
      pastedText: '00:00:10 课堂补充讲解拉普拉斯变换初值定理与终值定理适用条件。',
      pastedTextName: '第3次课堂补充.txt',
    });
    expect(appendedTxt.addedChapters).toHaveLength(1);
    expect(appendedTxt.addedChapters[0]!.id).toBe('ch_03');
    expect(appendedTxt.addedChapters[0]!.parentTitle).toBe('第3次课堂补充');

    // 6. ReadOnly defense-in-depth blocks appendSourcesToCourse with 403 READONLY_DEMO
    const ro = new CourseNotesService({ dataDir, readOnly: true });
    await expect(
      ro.appendSourcesToCourse(created.id, { pastedText: 'forbidden' }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ReadOnlyDemoError && e.statusCode === 403 && e.code === 'READONLY_DEMO',
    );
  });

  it('auto-groups single bookmark-less PDF and multi-PDF courses by PDF filename and formats section/handout copy accurately', async () => {
    const dir = await mkTmp();
    const pdfPath1 = path.join(dir, '讲义一.pdf');
    const pdfPath2 = path.join(dir, '讲义二.pdf');
    await fs.writeFile(pdfPath1, createBookmarklessLecturePdf('第一讲绪论', 8));
    await fs.writeFile(pdfPath2, createBookmarklessLecturePdf('第二讲建模', 8));

    const p1 = await parsePdfFile(pdfPath1, 'src_1', '讲义一.pdf', false);
    const p2 = await parsePdfFile(pdfPath2, 'src_2', '讲义二.pdf', false);
    const now = new Date().toISOString();
    const src1 = {
      id: 'src_1',
      courseId: 'c_multi',
      order: 0,
      kind: 'pdf' as const,
      name: '讲义一.pdf',
      relativePath: 'raw/01_讲义一.pdf',
      byteSize: 100,
      sha256: 's1',
      pageCount: p1.pageCount,
      pages: p1.pages,
      outline: p1.outline,
      charCount: p1.charCount,
      createdAt: now,
    };
    const src2 = {
      id: 'src_2',
      courseId: 'c_multi',
      order: 1,
      kind: 'pdf' as const,
      name: '讲义二.pdf',
      relativePath: 'raw/02_讲义二.pdf',
      byteSize: 100,
      sha256: 's2',
      pageCount: p2.pageCount,
      pages: p2.pages,
      outline: p2.outline,
      charCount: p2.charCount,
      createdAt: now,
    };

    // Single bookmark-less PDF cut into 2 sections -> grouped under PDF filename (without .pdf)
    const singleChs = chapterizeCourse({
      courseId: 'c_single',
      sources: [src1],
      segmentsBySource: new Map([['src_1', p1.segments]]),
      scanWarnings: [],
    });
    expect(singleChs).toHaveLength(2);
    expect(singleChs.every((c) => c.sourceGroupTitle === '讲义一')).toBe(true);
    const singleGroups = groupChaptersByParent(singleChs, [src1]);
    expect(singleGroups).toHaveLength(1);
    expect(singleGroups[0]).toMatchObject({ isGroup: true, title: '讲义一' });

    const singleSummary = formatCourseUnitSummary(
      {
        isDemo: false,
        sources: [src1],
        stats: { chapterCount: 2, completedChapterCount: 1, questionCount: 0, ankiCardCount: 0 },
      },
      singleChs,
    );
    expect(singleSummary.unitLabel).toBe('节');
    expect(singleSummary.cardSummary).toBe('1/2 节');

    // Multi-PDF course -> 2 distinct collapsible groups, NEVER mixing PDF2's sections into PDF1
    const multiChs = chapterizeCourse({
      courseId: 'c_multi',
      sources: [src1, src2],
      segmentsBySource: new Map([
        ['src_1', p1.segments],
        ['src_2', p2.segments],
      ]),
      scanWarnings: [],
    });
    expect(multiChs).toHaveLength(4);
    expect(multiChs.slice(0, 2).every((c) => c.sourceGroupTitle === '讲义一')).toBe(true);
    expect(multiChs.slice(2, 4).every((c) => c.sourceGroupTitle === '讲义二')).toBe(true);

    const multiGroups = groupChaptersByParent(multiChs, [src1, src2]);
    expect(multiGroups).toHaveLength(2);
    expect(multiGroups.map((g) => g.title)).toEqual(['讲义一', '讲义二']);
    expect(multiGroups[0]!.chapterIds).toEqual(['ch_01', 'ch_02']);
    expect(multiGroups[1]!.chapterIds).toEqual(['ch_03', 'ch_04']);

    const multiSummary = formatCourseUnitSummary(
      {
        isDemo: false,
        sources: [src1, src2],
        stats: { chapterCount: 4, completedChapterCount: 2, questionCount: 0, ankiCardCount: 0 },
      },
      multiChs,
    );
    expect(multiSummary.cardSummary).toBe('2 份讲义 · 2/4 节');

    // Legacy un-migrated on-disk chapters (parentTitle & sourceGroupTitle omitted) also group & scope-filter cleanly
    const legacyFlat: Chapter[] = singleChs.map((c) => ({
      ...c,
      parentTitle: undefined,
      sourceGroupTitle: undefined,
      level: 0,
    }));
    const enriched = applyPdfParentGroups(legacyFlat, [src1]);
    expect(enriched.every((c) => c.sourceGroupTitle === '讲义一')).toBe(true);
    const scopeIds = resolveChapterIdsForScope(legacyFlat, { parentTitle: '讲义一' }, [src1]);
    expect([...(scopeIds ?? [])]).toEqual(['ch_01', 'ch_02']);

    // Collision-free PDF group titles even when real filename contains "(2)" (Audit P2 #9)
    const collidingTitlesA = buildUniquePdfGroupTitles([
      { id: 'p1', kind: 'pdf', name: 'a.pdf', order: 0 },
      { id: 'p2', kind: 'pdf', name: 'a (2).pdf', order: 1 },
      { id: 'p3', kind: 'pdf', name: 'a.pdf', order: 2 },
    ]);
    expect([
      collidingTitlesA.get('p1'),
      collidingTitlesA.get('p2'),
      collidingTitlesA.get('p3'),
    ]).toEqual(['a', 'a (2)', 'a (3)']);
    const collidingTitlesB = buildUniquePdfGroupTitles([
      { id: 'p1', kind: 'pdf', name: 'a.pdf', order: 0 },
      { id: 'p2', kind: 'pdf', name: 'a.pdf', order: 1 },
      { id: 'p3', kind: 'pdf', name: 'a (2).pdf', order: 2 },
    ]);
    expect(new Set(collidingTitlesB.values()).size).toBe(3);
    expect([
      collidingTitlesB.get('p1'),
      collidingTitlesB.get('p2'),
      collidingTitlesB.get('p3'),
    ]).toEqual(['a', 'a (2)', 'a (2) (2)']);
  });

  it('preserves original bookmark parentTitle when appending a 2nd PDF and never resurrects previously reset_scope mastery (Audit P1 #1)', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    // Create PDF #1 with a root bookmark "第三章" wrapping 2 sub-bookmarks so chapters get parentTitle='第三章'
    const pdf1 = buildSyntheticPdf({
      title: '高等数学上册',
      bookmarks: [
        { title: '第三章', page: 1, level: 0 },
        { title: '3.1 微分中值定理', page: 1, level: 1 },
        { title: '3.2 洛必达法则', page: 2, level: 1 },
      ],
      pages: [
        { lines: [{ text: '3.1 罗尔定理与拉格朗日中值定理的证明与几何解释。', size: 12 }] },
        { lines: [{ text: '3.2 洛必达法则处理 0/0 与无穷比无穷型未定式极限。', size: 12 }] },
      ],
    });
    const created = await svc.createCourse({
      title: '高数双讲义回归',
      files: [{ name: '01_上册讲义.pdf', buffer: pdf1 }],
    });
    const ing1 = await svc.ingestCourse(created.id);
    expect(ing1.chapters).toHaveLength(2);
    expect(ing1.chapters.every((c) => c.parentTitle === '第三章')).toBe(true);

    const j1 = await svc.startBuildJob(created.id, {
      mode: 'full',
      useMock: true,
      awaitCompletion: true,
    });
    expect(j1.status).toBe('completed');

    const qs1 = await svc.getCourseQuestions(created.id);
    expect(qs1.length).toBeGreaterThanOrEqual(4);
    const qInCh1 = qs1.find((q) => q.chapterId === 'ch_01')!;
    const qInCh2 = qs1.find((q) => q.chapterId === 'ch_02')!;

    // 1. Mark wrong on ch_01 & ch_02, then reset by bookmark parentTitle='第三章'
    await svc.setQuestionMastery(created.id, { questionId: qInCh1.id, status: 'wrong' });
    await svc.setQuestionMastery(created.id, { questionId: qInCh2.id, status: 'review' });
    await svc.resetCourseMastery(created.id, { parentTitle: '第三章' });

    // 2. Also simulate an uncompacted legacy mastery.jsonl where a pre-v0.2.1 `reset_scope{ parentTitle: '第三章' }`
    //    (WITHOUT chapterIds snapshot) followed an earlier `set` record!
    await svc.store.appendMasteryRecord(created.id, {
      op: 'set',
      questionId: qInCh1.id,
      chapterId: qInCh1.chapterId,
      entry: {
        questionId: qInCh1.id,
        chapterId: qInCh1.chapterId,
        dedupeHash: qInCh1.dedupeHash,
        status: 'wrong',
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      at: '2026-01-01T00:00:00.000Z',
    });
    await svc.store.appendMasteryRecord(created.id, {
      op: 'reset_scope',
      parentTitle: '第三章',
      at: '2026-01-01T00:01:00.000Z',
    });

    expect((await svc.getCourseMastery(created.id)).summary.needsReview).toBe(0);

    // 3. Append PDF #2!
    const pdf2 = createBookmarklessLecturePdf('第四章不定积分', 4);
    const appended = await svc.appendSourcesToCourse(created.id, {
      files: [{ name: '02_下册讲义.pdf', buffer: pdf2 }],
    });

    // Old chapters MUST preserve original parentTitle='第三章' AND get outer sourceGroupTitle='01_上册讲义'
    expect(appended.chapters[0]).toMatchObject({
      id: 'ch_01',
      parentTitle: '第三章',
      sourceGroupTitle: '01_上册讲义',
    });
    expect(appended.chapters[1]).toMatchObject({
      id: 'ch_02',
      parentTitle: '第三章',
      sourceGroupTitle: '01_上册讲义',
    });
    expect(appended.chapters[2]).toMatchObject({
      id: 'ch_03',
      sourceGroupTitle: '02_下册讲义',
    });

    // Cleared mastery inside '第三章' MUST stay empty (NEVER resurrects after appending PDF #2!)
    const masteryAfterAppend = await svc.getCourseMastery(created.id);
    expect(Object.keys(masteryAfterAppend.items)).toHaveLength(0);
    expect(masteryAfterAppend.summary.needsReview).toBe(0);

    // Both old bookmark scope ('第三章') and new PDF group scope ('01_上册讲义') resolve cleanly
    const byOldBookmark = resolveChapterIdsForScope(
      appended.chapters,
      { parentTitle: '第三章' },
      appended.course.sources,
    );
    const byPdfGroup = resolveChapterIdsForScope(
      appended.chapters,
      { parentTitle: '01_上册讲义' },
      appended.course.sources,
    );
    expect([...(byOldBookmark ?? [])]).toEqual(['ch_01', 'ch_02']);
    expect([...(byPdfGroup ?? [])]).toEqual(['ch_01', 'ch_02']);
  });

  it('strictly separates needs_review (wrong + review, wrong-first) from unmarked new questions across Quiz and Flashcards', () => {
    const mkQ = (id: string): Question => ({
      id,
      courseId: 'crs_1',
      chapterId: 'ch_01',
      type: 'short_answer',
      difficulty: 'medium',
      stem: `题目 ${id}`,
      answer: `答案 ${id}`,
      explanation: `解析 ${id}`,
      citations: [],
      inferred: false,
      confidence: 'high',
      dedupeHash: `hash_${id}`,
    });
    const questions = [mkQ('q1'), mkQ('q2'), mkQ('q3'), mkQ('q4'), mkQ('q5')];
    const masteryMap: Record<string, QuestionMasteryEntry> = {
      q1: {
        questionId: 'q1',
        chapterId: 'ch_01',
        dedupeHash: 'hash_q1',
        status: 'mastered',
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      q2: {
        questionId: 'q2',
        chapterId: 'ch_01',
        dedupeHash: 'hash_q2',
        status: 'review',
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      q3: {
        questionId: 'q3',
        chapterId: 'ch_01',
        dedupeHash: 'hash_q3',
        status: 'wrong',
        attempts: 2,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };

    const summary = summarizeMastery(questions, masteryMap);
    expect(summary).toEqual({
      total: 5,
      mastered: 1,
      review: 1,
      wrong: 1,
      needsReview: 2,
      unmarked: 2,
      unmastered: 4,
    });

    // needs_review MUST strictly return wrong first, then review, ZERO unmarked questions!
    expect(
      filterQuestionsByMastery(questions, masteryMap, 'needs_review').map((q) => q.id),
    ).toEqual(['q3', 'q2']);
    // unmarked MUST strictly return only q4 & q5!
    expect(filterQuestionsByMastery(questions, masteryMap, 'unmarked').map((q) => q.id)).toEqual([
      'q4',
      'q5',
    ]);
    // mastered & backward-compat unmastered remain exact
    expect(filterQuestionsByMastery(questions, masteryMap, 'mastered').map((q) => q.id)).toEqual([
      'q1',
    ]);
    expect(filterQuestionsByMastery(questions, masteryMap, 'unmastered').map((q) => q.id)).toEqual([
      'q2',
      'q3',
      'q4',
      'q5',
    ]);

    // Flashcard builder & browser review filter honor needs_review vs unmastered strictly
    const needsReviewCards = buildAnkiCards({
      courseId: 'crs_1',
      notesList: [],
      questions,
      reviewMode: 'needs_review',
      masteryMap,
    });
    expect(needsReviewCards.map((c) => c.questionId)).toEqual(['q3', 'q2']);

    const unmasteredCards = buildAnkiCards({
      courseId: 'crs_1',
      notesList: [],
      questions,
      onlyUnmastered: true,
      masteryMap,
    });
    expect(unmasteredCards.map((c) => c.questionId)).toEqual(['q3', 'q2', 'q4', 'q5']);

    const unmarkedCards = buildAnkiCards({
      courseId: 'crs_1',
      notesList: [],
      questions,
      reviewMode: 'unmarked',
      masteryMap,
    });
    expect(unmarkedCards.map((c) => c.questionId)).toEqual(['q4', 'q5']);

    const allCards = buildAnkiCards({ courseId: 'crs_1', notesList: [], questions });
    expect(
      filterAndSortFlashcardsForReview(allCards, masteryMap, undefined, 'needs_review').map(
        (c) => c.questionId,
      ),
    ).toEqual(['q3', 'q2']);
    expect(
      filterAndSortFlashcardsForReview(allCards, masteryMap, undefined, 'unmarked').map(
        (c) => c.questionId,
      ),
    ).toEqual(['q4', 'q5']);
    expect(
      filterAndSortFlashcardsForReview(allCards, masteryMap, undefined, 'unmastered').map(
        (c) => c.questionId,
      ),
    ).toEqual(['q3', 'q2', 'q4', 'q5']);
  });

  it('exports formatted native .xlsx workbook with PK magic, exact headers, widths 42/68/24, wrapText, top-align, pine-teal bold header, freeze pane, and clean math text', async () => {
    const cards: AnkiCard[] = [
      {
        id: 'c1',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'formula',
        front: '写出 <b>拉格朗日中值定理</b><br>当 x<0 且 y>1 时是否成立？',
        back: '$$f(b)-f(a) = f\'(\\xi)(b-a)$$<hr><div class="cn-cite">条件：闭区间连续</div>',
        tags: ['course-notes', 'ch_01', 'formula'],
        citations: [{ kind: 'pdf', label: 'pdf:p2', page: 2, confidence: 'high' }],
        dedupeHash: 'hx1',
      },
      {
        id: 'c2',
        courseId: 'crs_1',
        chapterId: 'ch_02',
        kind: 'question',
        front: '=HYPERLINK("http://evil") 文本测试',
        back: '-1+1',
        tags: ['course-notes', 'ch_02', 'question', 'wrong'],
        citations: [],
        dedupeHash: 'hx2',
      },
      {
        id: 'c3',
        courseId: 'crs_1',
        chapterId: 'ch_02',
        kind: 'question',
        front: '超长单元格截断验证',
        back: 'A'.repeat(35_000),
        tags: ['course-notes', 'ch_02', 'question'],
        citations: [],
        dedupeHash: 'hx3',
      },
    ];
    const chTitles = new Map([
      ['ch_01', '第一章 微分中值定理'],
      ['ch_02', '第二章 泰勒展开'],
    ]);

    // CSV path MUST strictly guard =, +, -, @, TAB, CR against formula/DDE injection (Audit P2 #8)
    const parsedCsv = parseExcelCsv(formatExcelCsv(cards.slice(0, 2)));
    expect(parsedCsv.rows[1]!.front).toBe('\'=HYPERLINK("http://evil") 文本测试');
    expect(parsedCsv.rows[1]!.back).toBe("'-1+1");

    // Verify BOTH browser-safe STORE mode and Node DEFLATE mode
    const browserXlsx = formatExcelXlsx(cards, {
      sheetName: '溯记闪卡',
      chapterTitleMap: chTitles,
    });
    const nodeXlsx = exportCardsToExcelXlsx(cards, {
      sheetName: '溯记闪卡',
      chapterTitleMap: chTitles,
    });

    for (const buf of [browserXlsx, nodeXlsx]) {
      // ZIP PK\x03\x04 magic bytes
      expect(Array.from(buf.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

      const entries = readZipArchiveEntries(buf, (d) => new Uint8Array(inflateRawSync(d)));
      expect(entries.has('[Content_Types].xml')).toBe(true);
      expect(entries.has('_rels/.rels')).toBe(true);
      expect(entries.has('xl/workbook.xml')).toBe(true);
      expect(entries.has('xl/_rels/workbook.xml.rels')).toBe(true);
      expect(entries.has('xl/styles.xml')).toBe(true);
      expect(entries.has('xl/sharedStrings.xml')).toBe(true);
      expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);

      const sheetXml = new TextDecoder().decode(entries.get('xl/worksheets/sheet1.xml')!);
      expect(sheetXml).toContain(
        `<col min="1" max="1" width="${EXCEL_XLSX_COL_WIDTHS[0]}" customWidth="1"/>`,
      );
      expect(sheetXml).toContain(
        `<col min="2" max="2" width="${EXCEL_XLSX_COL_WIDTHS[1]}" customWidth="1"/>`,
      );
      expect(sheetXml).toContain(
        `<col min="3" max="3" width="${EXCEL_XLSX_COL_WIDTHS[2]}" customWidth="1"/>`,
      );
      expect(sheetXml).toContain(
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
      );

      const stylesXml = new TextDecoder().decode(entries.get('xl/styles.xml')!);
      expect(stylesXml).toContain('<b/>');
      expect(stylesXml).toContain('FFE7F2F2');
      expect(stylesXml).toContain('wrapText="1"');
      expect(stylesXml).toContain('vertical="top"');

      const sstXml = new TextDecoder().decode(entries.get('xl/sharedStrings.xml')!);
      for (const header of EXCEL_XLSX_HEADERS) {
        expect(sstXml).toContain(header);
      }
      expect(sstXml).toContain('写出 拉格朗日中值定理\n当 x&lt;0 且 y&gt;1 时是否成立？');
      expect(sstXml).not.toContain('&lt;b&gt;');
      expect(sstXml).not.toContain('&lt;br&gt;');
      expect(sstXml).toContain('来源：pdf:p2');
      expect(sstXml).toContain('第一章 微分中值定理');
      // .xlsx cells use shared strings (t="s") -> NO ugly leading apostrophe added!
      expect(sstXml).toContain('=HYPERLINK(&quot;http://evil&quot;) 文本测试');
      expect(sstXml).not.toContain('&apos;=HYPERLINK');
      expect(sstXml).toContain('-1+1');
      // 35,000-char cell MUST be truncated to <= 32,767 chars (Excel hard limit)
      const truncatedMatch = /<t xml:space="preserve">(A+[^<]*)<\/t>/.exec(sstXml);
      expect(truncatedMatch?.[1]?.length).toBeLessThanOrEqual(EXCEL_MAX_CELL_CHARS);
      expect(truncatedMatch?.[1]).toContain('已截断');
    }

    // Service-level export writes excel.xlsx separately and handles 0-card needs_review cleanly
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    await svc.ensureDemoCourse();

    const fullXlsx = await svc.exportAnkiCsv(DEMO_COURSE_ID, {
      format: 'excel-xlsx',
      writeFile: true,
    });
    expect(fullXlsx.filename.endsWith('_excel.xlsx')).toBe(true);
    expect(fullXlsx.contentType).toBe(EXCEL_XLSX_MIME);
    expect(fullXlsx.outputPath?.endsWith('excel.xlsx')).toBe(true);
    expect(fullXlsx.buffer?.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    // 0 marked wrong/review -> needs_review export returns valid 0-row .xlsx without throwing
    const emptyReviewXlsx = await svc.exportAnkiCsv(DEMO_COURSE_ID, {
      format: 'excel-xlsx',
      reviewMode: 'needs_review',
    });
    expect(emptyReviewXlsx.cardCount).toBe(0);
    expect(emptyReviewXlsx.buffer?.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  });

  it('ships valid 6-size tracenote.ico matching web favicon and strictly pure-ASCII CRLF Windows launcher/shortcut scripts', async () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
    const icoBuf = await fs.readFile(path.join(repoRoot, 'assets', 'tracenote.ico'));
    const faviconBuf = await fs.readFile(
      path.join(repoRoot, 'packages', 'web', 'public', 'favicon.ico'),
    );
    expect(icoBuf.equals(faviconBuf)).toBe(true);
    expect(icoBuf.readUInt16LE(0)).toBe(0);
    expect(icoBuf.readUInt16LE(2)).toBe(1); // ICO type
    const count = icoBuf.readUInt16LE(4);
    expect(count).toBe(6);

    const sizes: number[] = [];
    for (let i = 0; i < count; i++) {
      const w = icoBuf[6 + i * 16]!;
      sizes.push(w === 0 ? 256 : w);
    }
    expect(sizes).toEqual([16, 32, 48, 64, 128, 256]);

    // Verify all Windows .bat and .vbs scripts are strictly pure ASCII (immune to GBK/CP936 issues)
    const scripts = [
      '启动溯记.vbs',
      '一键启动.bat',
      '停止溯记.bat',
      '创建桌面快捷方式.vbs',
      'scripts/portable-launcher.vbs',
      'scripts/portable-launcher.bat',
      'scripts/portable-stop.bat',
      'scripts/portable-shortcut.vbs',
      'scripts/local-silent.vbs',
    ];
    for (const rel of scripts) {
      const raw = await fs.readFile(path.join(repoRoot, rel));
      expect(
        raw.every((b) => b < 128),
        `${rel} must be strictly pure ASCII`,
      ).toBe(true);
    }

    // Verify all pdftoppm subprocess invocations hide console windows on Windows
    const pdfVlmSrc = await fs.readFile(
      path.join(repoRoot, 'packages', 'core', 'src', 'parsers', 'pdf-vlm.ts'),
      'utf8',
    );
    const execCalls = pdfVlmSrc.match(/execFileAsync\([\s\S]*?\);/g) ?? [];
    expect(execCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of execCalls) {
      expect(call, 'every pdftoppm execFileAsync call must pass windowsHide: true').toContain(
        'windowsHide: true',
      );
    }
  });
});
