import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  LLMExerciseBatchOutputSchema,
  OpenAICompatProvider,
  analyzeExercisePage,
  buildSyntheticPdf,
  classifySourceExercisePages,
  computeQuestionDedupeHash,
  createProviders,
  deduplicateQuestions,
  extractExerciseBatch,
  mergeExerciseBatchQuestions,
  splitDenseExercisePageText,
  splitExercisePageIntoProblemChunks,
  splitExercisePagesIntoBatches,
  type ExerciseSubPageCacheEntry,
  type LLMProvider,
  type MockCallLedgerEntry,
  type PdfPageSpec,
  type Question,
  type Segment,
  type Source,
} from '../src/index.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-ex-mode-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

/**
 * Builds a 12-page synthetic mixed lecture + exercise workbook PDF:
 * - p1-p2: Chapter 1 lecture ("第一章 极限与微分应用")
 * - p3-p8: Contiguous exercise pages ("习题一") containing 16 distinct numbered problems
 *          including similar math siblings (sin(x)/x vs tan(x)/x) and choice/calculation mix
 * - p9-p10: Answer key pages ("习题参考答案") for problems 1-9..1-16
 * - p11-p12: Chapter 2 standalone exercises ("第二章 积分综合习题", 4 problems)
 */
function createSyntheticExerciseWorkbookPdf(): Buffer {
  const pages: PdfPageSpec[] = [
    // p1-p2: Lecture
    {
      lines: [
        { text: '第一章 极限与微分应用', size: 16, bold: true },
        { text: '1.1 重要极限与等价无穷小替换原理', size: 13, bold: true },
        { text: '当 x 趋于零时，正弦与正切函数与自变量为等价无穷小。', size: 11 },
        { text: '利用洛必达法则与泰勒公式可系统化处理未定式极限。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '1.2 微分中值定理与函数单调性', size: 14, bold: true },
        { text: '闭区间连续且开区间可导的函数满足拉格朗日中值定理。', size: 11 },
        { text: '一阶导数符号决定单调区间，二阶导数符号决定凹凸性。', size: 11 },
      ],
    },
    // p3: Exercise 1-1..1-3
    {
      lines: [
        { text: '习题一', size: 15, bold: true },
        { text: '习题1-1 计算极限 lim_{x->0} sin(x)/x 的值。', size: 11 },
        { text: '答：1', size: 11 },
        { text: '习题1-2 计算极限 lim_{x->0} tan(x)/x 的值。', size: 11 },
        { text: '答：1', size: 11 },
        { text: '习题1-3 下列关于罗尔定理前提条件的判断正确的是？', size: 11 },
        {
          text: 'A. 只需开区间连续 B. 需闭区间连续开区间可导且端点相等 C. 只需可微 D. 无需端点相等',
          size: 11,
        },
        { text: '答案：B', size: 11 },
      ],
    },
    // p4: Exercise 1-4..1-6
    {
      lines: [
        { text: '习题1-4 计算极限 lim_{x->0} (1 - cos(x))/x^2 的值。', size: 11 },
        { text: '解：由泰勒展开 1-cos(x) ~ x^2/2，故极限为 1/2。', size: 11 },
        { text: '习题1-5 求函数 f(x) = x^3 - 3x 的单调递增区间。', size: 11 },
        { text: "解：求导得 f'(x) = 3(x^2-1)，单调递增区间为 (-inf,-1) 和 (1,+inf)。", size: 11 },
        { text: '习题1-6 求函数 f(x) = e^x - x 在 R 上的极小值点。', size: 11 },
        { text: '答：x = 0，极小值为 1。', size: 11 },
      ],
    },
    // p5: Exercise 1-7..1-9
    {
      lines: [
        { text: '习题1-7 证明对任意 x > 0 成立 ln(1+x) < x。', size: 11 },
        { text: '解：构造差函数 h(x) = x - ln(1+x)，导数恒正即证。', size: 11 },
        { text: '习题1-8 求极限 lim_{x->0} (e^x - 1)/x 的值。', size: 11 },
        { text: '答：1', size: 11 },
        { text: '习题1-9 计算极限 lim_{x->0} (sin(2x))/x。', size: 11 },
      ],
    },
    // p6: Exercise 1-10..1-12 (no inline answer -> will backfill from p9-p10!)
    {
      lines: [
        { text: '习题1-10 计算极限 lim_{x->0} (ln(1+3x))/x。', size: 11 },
        { text: '习题1-11 求函数 y = x^2 * e^x 的二阶导数。', size: 11 },
        { text: '习题1-12 下列函数在 x=0 处连续但不可导的是？', size: 11 },
        { text: 'A. x^2 B. |x| C. sin(x) D. e^x', size: 11 },
      ],
    },
    // p7: Exercise 1-13..1-14
    {
      lines: [
        { text: '习题1-13 计算曲线 y = x^3 - 3x^2 的拐点坐标。', size: 11 },
        { text: '习题1-14 求极限 lim_{x->inf} (1 + 2/x)^x。', size: 11 },
        { text: '解：化为标准第二重要极限形式得 e^2。', size: 11 },
      ],
    },
    // p8: Exercise 1-15..1-16
    {
      lines: [
        { text: '习题1-15 求函数 y = x + 1/x 在 (0,+inf) 上的最小值。', size: 11 },
        { text: '习题1-16 计算极限 lim_{x->0} (arctan(x) - x)/x^3。', size: 11 },
        { text: '解：利用 arctan(x) = x - x^3/3 + o(x^3) 得 -1/3。', size: 11 },
      ],
    },
    // p9: Answer Key 1
    {
      lines: [
        { text: '习题参考答案', size: 14, bold: true },
        { text: '1-9: 2', size: 11 },
        { text: '1-10: 3', size: 11 },
        { text: '1-11: (x^2 + 4x + 2)e^x', size: 11 },
        { text: '1-12: B', size: 11 },
      ],
    },
    // p10: Answer Key 2
    {
      lines: [
        { text: '习题参考答案（续）', size: 14, bold: true },
        { text: '1-13: (1, -2)', size: 11 },
        { text: '1-14: e^2', size: 11 },
        { text: '1-15: 2', size: 11 },
        { text: '1-16: -1/3', size: 11 },
      ],
    },
    // p11-p12: Chapter 2 standalone exercise
    {
      lines: [
        { text: '第二章 积分综合习题', size: 15, bold: true },
        { text: '1. 计算不定积分 int x*e^x dx。', size: 11 },
        { text: '答：(x-1)e^x + C', size: 11 },
        { text: '2. 计算定积分 int_0^1 x^2 dx。', size: 11 },
        { text: '答：1/3', size: 11 },
      ],
    },
    {
      lines: [
        { text: '3. 计算定积分 int_0^pi sin(x) dx。', size: 11 },
        { text: '答：2', size: 11 },
        { text: '4. 判断反常积分 int_1^inf 1/x^2 dx 的敛散性。', size: 11 },
        { text: '解：p = 2 > 1，收敛且积分值为 1。', size: 11 },
      ],
    },
  ];

  return buildSyntheticPdf({
    title: '高等数学讲义与习题册（12页合成测试）',
    bookmarks: [
      { title: '第一章 极限与微分应用', page: 1, level: 0 },
      { title: '第二章 积分综合习题', page: 11, level: 0 },
    ],
    pages,
  });
}

const readLedger = async (p: string): Promise<MockCallLedgerEntry[]> =>
  (await fs.readFile(p, 'utf8').catch(() => ''))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as MockCallLedgerEntry);

describe('Exercise Workbook Mode: Auto-Detection, Manual Override, 2-Page Batching & Resume', () => {
  it('auto-detects contiguous exercise pages, splits mixed chapter, extracts >10 original problems without 4-6 cap, merges answer keys, and preserves sibling math problems', async () => {
    const dir = await mkTmp();
    const ledgerPath = path.join(dir, 'ledger.jsonl');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const course = await svc.createCourse({
      title: '高数习题集端到端拆题验收',
      files: [{ name: 'workbook-12p.pdf', buffer: createSyntheticExerciseWorkbookPdf() }],
    });

    const ing = await svc.ingestCourse(course.id);
    // Chapter 1 splits into lecture (p1-p2) + exercise (p3-p10), plus Chapter 2 exercise (p11-p12)
    expect(ing.chapters).toHaveLength(3);
    expect(ing.chapters[0]).toMatchObject({
      kind: 'lecture',
      parentTitle: '第一章 极限与微分应用',
      pageStart: 1,
      pageEnd: 2,
    });
    expect(ing.chapters[1]).toMatchObject({
      kind: 'exercise',
      parentTitle: '第一章 极限与微分应用',
      pageStart: 3,
      pageEnd: 10,
    });
    expect(ing.chapters[1]!.answerPageNumbers).toEqual([9, 10]);
    expect(ing.chapters[2]).toMatchObject({
      kind: 'exercise',
      pageStart: 11,
      pageEnd: 12,
    });
    expect(ing.estimate.exerciseChapters).toBe(2);
    expect(ing.estimate.estimatedExerciseBatches).toBe(5); // 4 batches for p3-p10 + 1 batch for p11-p12

    const job = await svc.startBuildJob(course.id, {
      mode: 'full',
      exerciseBatchSize: 2,
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(job.status).toBe('completed');

    // Verify lossless extraction: Chapter 1 exercise chapter has ALL 16 problems (> 10, zero 4-6 cap!)
    const exDetail = (await svc.getChapterDetail(course.id, ing.chapters[1]!.id))!;
    expect(exDetail.questions.length).toBeGreaterThanOrEqual(15);
    expect(exDetail.questions.length).toBe(16);

    // Verify P0-4: similar math siblings (sin(x)/x AND tan(x)/x) BOTH preserved!
    expect(exDetail.questions.some((q) => q.stem.includes('sin(x)/x'))).toBe(true);
    expect(exDetail.questions.some((q) => q.stem.includes('tan(x)/x'))).toBe(true);

    // Verify P1-2: answer-key backfill from p9-p10 onto problem 1-10 & 1-13
    const q10 = exDetail.questions.find((q) => q.sourceNumber?.includes('1-10'));
    expect(q10).toBeDefined();
    expect(q10!.answer).toBe('3');
    expect(q10!.answerInferred).toBe(false);
    expect(q10!.citations.some((c) => c.page === 6)).toBe(true);
    expect(q10!.citations.some((c) => c.page === 9)).toBe(true);

    // Verify no fabricated lecture outlines on exercise chapter
    expect(exDetail.notes?.chapterKind).toBe('exercise');
    expect(exDetail.notes?.full.concepts).toEqual([]);
    expect(exDetail.notes?.full.derivations).toEqual([]);
    expect(exDetail.notes?.full.examples).toEqual([]);
    expect(exDetail.notes?.exerciseMeta?.totalBatches).toBe(4);
    expect(exDetail.notes?.exerciseMeta?.extractedCount).toBe(16);

    // Verify per-batch ledger entries (1 lecture ch + 4 ex batches + 1 ex batch = 6 LLM calls)
    const ledger1 = await readLedger(ledgerPath);
    expect(ledger1.filter((e) => e.unitKey.startsWith('exercise_batch:'))).toHaveLength(5);

    // Verify product-as-truth resume: re-running full build makes ZERO duplicate LLM calls!
    const rerun = await svc.startBuildJob(course.id, {
      mode: 'full',
      exerciseBatchSize: 2,
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(rerun.status).toBe('completed');
    const ledger2 = await readLedger(ledgerPath);
    expect(ledger2).toHaveLength(ledger1.length);

    // Verify overview reports all chapters ready (including exercise chapters!)
    const overview = (await svc.getCourseOverview(course.id))!;
    expect(overview.chapters.every((c) => c.notesStatus === 'ready')).toBe(true);
  });

  it('supports manual contentMode & exercisePageRanges override and guards against silent rechapterize when notes exist', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const course = await svc.createCourse({
      title: '手动标记习题区间测试',
      files: [
        {
          name: 'manual.pdf',
          buffer: createSyntheticExerciseWorkbookPdf(),
          contentMode: 'lecture',
        },
      ],
    });
    const ing1 = await svc.ingestCourse(course.id);
    expect(ing1.chapters.every((c) => c.kind === 'lecture')).toBe(true);
    expect(ing1.chapters).toHaveLength(2);

    // Before building notes, switching to exercise ranges works without resetDerivedArtifacts
    const pdfSrc = ing1.course.sources[0]!;
    const ing2 = await svc.updateCourseSourceModes(course.id, [
      {
        sourceId: pdfSrc.id,
        contentMode: 'exercise',
        exercisePageRanges: [{ start: 3, end: 8 }],
      },
    ]);
    expect(
      ing2.chapters.some((c) => c.kind === 'exercise' && c.pageStart === 3 && c.pageEnd === 8),
    ).toBe(true);

    // Build trial chapter, then try changing mode that alters chapter structure -> must require resetDerivedArtifacts
    await svc.startBuildJob(course.id, {
      mode: 'trial',
      maxChapters: 1,
      useMock: true,
      awaitCompletion: true,
    });
    await expect(
      svc.updateCourseSourceModes(course.id, [{ sourceId: pdfSrc.id, contentMode: 'lecture' }]),
    ).rejects.toThrow('resetDerivedArtifacts');

    const ing3 = await svc.updateCourseSourceModes(
      course.id,
      [{ sourceId: pdfSrc.id, contentMode: 'lecture' }],
      { resetDerivedArtifacts: true },
    );
    expect(ing3.chapters).toHaveLength(2);
    expect(ing3.chapters.every((c) => c.kind === 'lecture')).toBe(true);
  });

  it('resumes interrupted exercise batches with ZERO duplicate calls for already-persisted batches', async () => {
    const dir = await mkTmp();
    const ledgerPath = path.join(dir, 'resume-ledger.jsonl');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const course = await svc.createCourse({
      title: '拆题批次断点续跑验收',
      files: [{ name: 'wb.pdf', buffer: createSyntheticExerciseWorkbookPdf() }],
    });
    const ing = await svc.ingestCourse(course.id);
    const exCh = ing.chapters.find((c) => c.kind === 'exercise' && c.pageStart === 3)!;

    // First run builds all 4 batches of exCh
    const j1 = await svc.startBuildJob(course.id, {
      chapterIds: [exCh.id],
      exerciseBatchSize: 2,
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(j1.status).toBe('completed');
    const l1 = await readLedger(ledgerPath);
    expect(l1).toHaveLength(4);

    // Simulate mid-chapter crash after batches 1 & 2 completed: delete batch 3, batch 4, and chapter notes/questions
    const cDir = svc.store.courseDir(course.id);
    await fs.rm(path.join(cDir, 'artifacts', 'exercise-batches', `${exCh.id}_b03.json`), {
      force: true,
    });
    await fs.rm(path.join(cDir, 'artifacts', 'exercise-batches', `${exCh.id}_b04.json`), {
      force: true,
    });
    await fs.rm(path.join(cDir, 'artifacts', 'notes', `${exCh.id}.json`), { force: true });
    await fs.rm(path.join(cDir, 'artifacts', 'questions', `${exCh.id}.json`), { force: true });

    // Resume / re-run: MUST skip b01 & b02 (0 calls!) and run ONLY b03 & b04!
    const j2 = await svc.startBuildJob(course.id, {
      chapterIds: [exCh.id],
      exerciseBatchSize: 2,
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(j2.status).toBe('completed');

    const l2 = await readLedger(ledgerPath);
    const newCalls = l2.slice(l1.length);
    expect(newCalls.map((e) => e.unitKey)).toEqual([
      `exercise_batch:${exCh.id}:b03`,
      `exercise_batch:${exCh.id}:b04`,
    ]);
    // Assert zero duplicate calls for b01 & b02 in the resume run
    expect(
      newCalls.filter((e) => e.unitKey.endsWith(':b01') || e.unitKey.endsWith(':b02')),
    ).toHaveLength(0);

    // Final merged chapter still has all 16 problems intact!
    const detail = (await svc.getChapterDetail(course.id, exCh.id))!;
    expect(detail.questions).toHaveLength(16);
  });

  it('auto-subdivides 2-page exercise batch into Tier-2 single pages and Tier-3 concise retry on finish_reason=length', async () => {
    const src: Source = {
      id: 'src_ex',
      courseId: 'crs_1',
      order: 0,
      kind: 'pdf',
      name: 'dense.pdf',
      relativePath: 'raw/dense.pdf',
      byteSize: 100,
      sha256: 'abc',
      pageCount: 2,
      charCount: 300,
      createdAt: new Date().toISOString(),
    };
    const seg1: Segment = {
      id: 'seg_1',
      sourceId: 'src_ex',
      kind: 'pdf_page',
      index: 0,
      page: 1,
      pageKind: 'text',
      text: '习题1-1 求导数 y = x^2。\n答：2x',
    };
    const seg2: Segment = {
      id: 'seg_2',
      sourceId: 'src_ex',
      kind: 'pdf_page',
      index: 1,
      page: 2,
      pageKind: 'text',
      text: '习题1-2 求积分 int x dx。\n答：x^2/2 + C',
    };
    const ch = {
      id: 'ch_01',
      courseId: 'crs_1',
      index: 1,
      title: '密集习题',
      level: 0,
      kind: 'exercise' as const,
      origin: 'pdf_outline' as const,
      pdfSourceId: 'src_ex',
      pageStart: 1,
      pageEnd: 2,
      pdfSegmentIds: ['seg_1', 'seg_2'],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 100,
      warnings: [],
    };
    const batches = splitExercisePagesIntoBatches({
      chapter: ch,
      pdfSegments: [seg1, seg2],
      batchSize: 2,
    });
    expect(batches).toHaveLength(1);

    const calls: string[] = [];
    const truncatingLlm: LLMProvider = {
      modelName: 'test-trunc',
      async completeJson(req) {
        calls.push(req.meta?.unitKey ?? '');
        // Call 1 (2-page batch) -> length truncated -> triggers Tier 2 single-page split
        if (calls.length === 1) {
          return {
            content: '{"questions":[',
            model: 'test-trunc',
            finishReason: 'length',
            inputTokens: 100,
            outputTokens: 6144,
            estimatedCost: 0.01,
            currency: 'CNY',
          };
        }
        // Call 2 (p1 Tier 2) -> length truncated -> triggers Tier 3 concise retry
        if (calls.length === 2) {
          return {
            content: '{"questions":[',
            model: 'test-trunc',
            finishReason: 'length',
            inputTokens: 60,
            outputTokens: 6144,
            estimatedCost: 0.008,
            currency: 'CNY',
          };
        }
        // Call 3 (p1 Tier 3 concise) -> succeeds
        if (calls.length === 3) {
          expect(req.userPrompt).toContain('精简解析模式');
          return {
            content: JSON.stringify({
              questions: [
                {
                  sourceNumber: '习题1-1',
                  type: 'calculation',
                  difficulty: 'easy',
                  stem: '求导数 y = x^2',
                  answer: '2x',
                  explanation: '幂函数求导',
                  refs: ['P1'],
                },
              ],
              answerEntries: [],
              questionTypes: ['求导'],
              pitfalls: [],
              formulas: [],
            }),
            model: 'test-trunc',
            finishReason: 'stop',
            inputTokens: 60,
            outputTokens: 150,
            estimatedCost: 0.002,
            currency: 'CNY',
          };
        }
        // Call 4 (p2 Tier 2) -> succeeds
        return {
          content: JSON.stringify({
            questions: [
              {
                sourceNumber: '习题1-2',
                type: 'calculation',
                difficulty: 'easy',
                stem: '求积分 int x dx',
                answer: 'x^2/2 + C',
                explanation: '幂函数积分',
                refs: ['P2'],
              },
            ],
            answerEntries: [],
            questionTypes: ['积分'],
            pitfalls: [],
            formulas: [],
          }),
          model: 'test-trunc',
          finishReason: 'stop',
          inputTokens: 60,
          outputTokens: 150,
          estimatedCost: 0.002,
          currency: 'CNY',
        };
      },
    };

    const art = await extractExerciseBatch({
      courseId: 'crs_1',
      chapter: ch,
      batch: batches[0]!,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [src],
      segmentMap: new Map([
        ['seg_1', seg1],
        ['seg_2', seg2],
      ]),
      llm: truncatingLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: 'hash_b01',
    });

    expect(calls).toHaveLength(4);
    expect(art.questions.map((q) => q.sourceNumber)).toEqual(['习题1-1', '习题1-2']);
    expect(art.usage.attempts).toBe(4);
  });

  it('never silently truncates >40 questions / >60 answers and escalates saturated multi-page batches to lossless single-page split (Audit #1)', async () => {
    const rawQuestions = Array.from({ length: 48 }, (_, i) => ({
      sourceNumber: `习题${i + 1}`,
      type: 'calculation' as const,
      difficulty: 'medium' as const,
      stem: `求第 ${i + 1} 题极限 lim_{x->0} sin(${i + 1}x)/x`,
      answer: String(i + 1),
      explanation: `重要极限得 ${i + 1}`,
      refs: ['P1'],
    }));
    const rawAnswers = Array.from({ length: 72 }, (_, i) => ({
      sourceNumber: `${i + 1}`,
      answer: `ans_${i + 1}`,
      refs: ['P1'],
    }));
    const parsedDirect = LLMExerciseBatchOutputSchema.parse({
      questions: rawQuestions,
      answerEntries: rawAnswers,
      questionTypes: ['极限', '导数', '积分', '级数', '方程', '证明', '不等式'],
      pitfalls: Array.from({ length: 8 }, (_, i) => ({ text: `易错点${i + 1}`, refs: ['P1'] })),
      formulas: Array.from({ length: 6 }, (_, i) => ({
        name: `公式${i + 1}`,
        latex: `x^${i + 1}`,
        variables: 'x',
        refs: ['P1'],
      })),
    });
    expect(parsedDirect.questions).toHaveLength(48);
    expect(parsedDirect.answerEntries).toHaveLength(72);
    expect(parsedDirect.pitfalls).toHaveLength(8);
    expect(parsedDirect.formulas).toHaveLength(6);

    // Multi-page batch returning 40 questions triggers saturation -> subdivides to single pages -> keeps all 45!
    const src: Source = {
      id: 'src_sat',
      courseId: 'crs_sat',
      order: 0,
      kind: 'pdf',
      name: 'dense-sat.pdf',
      relativePath: 'raw/dense-sat.pdf',
      byteSize: 100,
      sha256: 'sat',
      pageCount: 2,
      charCount: 400,
      createdAt: new Date().toISOString(),
    };
    const seg1: Segment = {
      id: 's1',
      sourceId: 'src_sat',
      kind: 'pdf_page',
      index: 0,
      page: 1,
      pageKind: 'text',
      text: '密集习题页 1',
    };
    const seg2: Segment = {
      id: 's2',
      sourceId: 'src_sat',
      kind: 'pdf_page',
      index: 1,
      page: 2,
      pageKind: 'text',
      text: '密集习题页 2',
    };
    const ch = {
      id: 'ch_01',
      courseId: 'crs_sat',
      index: 1,
      title: '超高密习题',
      level: 0,
      kind: 'exercise' as const,
      origin: 'pdf_outline' as const,
      pdfSourceId: 'src_sat',
      pageStart: 1,
      pageEnd: 2,
      pdfSegmentIds: ['s1', 's2'],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 100,
      warnings: [],
    };
    const batch = splitExercisePagesIntoBatches({ chapter: ch, pdfSegments: [seg1, seg2] })[0]!;
    const unitKeys: string[] = [];
    const satLlm: LLMProvider = {
      modelName: 'test-sat',
      async completeJson(req) {
        unitKeys.push(req.meta?.unitKey ?? '');
        if (unitKeys.length === 1) {
          return {
            content: JSON.stringify({
              questions: rawQuestions.slice(0, 40),
              answerEntries: [],
              questionTypes: [],
              pitfalls: [],
              formulas: [],
            }),
            model: 'test-sat',
            finishReason: 'stop',
            inputTokens: 100,
            outputTokens: 3000,
            estimatedCost: 0.01,
            currency: 'CNY',
          };
        }
        if (unitKeys.length === 2) {
          return {
            content: JSON.stringify({
              questions: rawQuestions.slice(0, 23),
              answerEntries: [],
              questionTypes: [],
              pitfalls: [],
              formulas: [],
            }),
            model: 'test-sat',
            finishReason: 'stop',
            inputTokens: 60,
            outputTokens: 1500,
            estimatedCost: 0.005,
            currency: 'CNY',
          };
        }
        return {
          content: JSON.stringify({
            questions: rawQuestions.slice(23, 45).map((q) => ({ ...q, refs: ['P2'] })),
            answerEntries: [],
            questionTypes: [],
            pitfalls: [],
            formulas: [],
          }),
          model: 'test-sat',
          finishReason: 'stop',
          inputTokens: 60,
          outputTokens: 1500,
          estimatedCost: 0.005,
          currency: 'CNY',
        };
      },
    };
    const art = await extractExerciseBatch({
      courseId: 'crs_sat',
      chapter: ch,
      batch,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [src],
      segmentMap: new Map([
        ['s1', seg1],
        ['s2', seg2],
      ]),
      llm: satLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: 'hash_sat',
    });
    expect(unitKeys).toEqual([
      'exercise_batch:ch_01:b01',
      'exercise_batch:ch_01:b01_p1',
      'exercise_batch:ch_01:b01_p2',
    ]);
    expect(art.questions).toHaveLength(45);
  });

  it('preserves distinct cross-section questions sharing sourceNumber ("一、选择题 1" vs "二、填空题 1" vs "A组 1" vs "B组 1") while still merging true duplicates (Audit #2)', () => {
    const mkQ = (
      id: string,
      sourceNumber: string,
      type: Question['type'],
      stem: string,
      answer: string,
      page: number,
      options?: string[],
    ): Question => ({
      id,
      courseId: 'crs_1',
      chapterId: 'ch_01',
      sourceNumber,
      answerInferred: false,
      type,
      difficulty: 'medium',
      stem,
      options,
      answer,
      explanation: '解析',
      citations: [{ kind: 'pdf', label: `pdf:p${page}`, page, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: computeQuestionDedupeHash(stem, answer, options),
    });

    const qChoice1 = mkQ('q1', '1', 'choice', '下列函数在原点处连续但不可导的是哪一项？', 'B', 1, [
      'A. x^2',
      'B. |x|',
    ]);
    const qFill1 = mkQ(
      'q2',
      '第1题',
      'fill_blank',
      '计算不定积分 \\int e^{2x} dx = ____。',
      '0.5 e^{2x} + C',
      2,
    );
    const qGroupB1 = mkQ(
      'q3',
      '习题1',
      'calculation',
      '利用拉格朗日中值定理证明不等式 \\ln(1+x) < x (x>0)。',
      '构造差函数求导即可',
      3,
    );
    // True duplicate of qChoice1 re-extracted across boundary with longer explanation
    const qChoice1Dup: Question = {
      ...mkQ('q1_dup', '习题1', 'choice', '下列函数在原点处连续但不可导的是哪一项？', 'B', 2, [
        'A. x^2',
        'B. |x|',
      ]),
      explanation: '详细解析：绝对值函数在原点左右导数分别为 -1 与 +1，不相等。',
    };

    const merged = mergeExerciseBatchQuestions({
      batches: [
        {
          batchIndex: 1,
          pageStart: 1,
          pageEnd: 2,
          questions: [qChoice1, qFill1],
          answerEntries: [],
        },
        {
          batchIndex: 2,
          pageStart: 2,
          pageEnd: 3,
          questions: [qChoice1Dup, qGroupB1],
          answerEntries: [],
        },
      ],
    });
    expect(merged).toHaveLength(3);
    expect(merged.some((q) => q.type === 'choice' && q.explanation.includes('左右导数'))).toBe(
      true,
    );
    expect(merged.some((q) => q.type === 'fill_blank')).toBe(true);
    expect(merged.some((q) => q.type === 'calculation')).toBe(true);

    // Chapter-wide deduplicateQuestions in exercise mode must also keep all 3 distinct #1 problems
    const deduped = deduplicateQuestions(merged, {
      chapterKinds: new Map([['ch_01', 'exercise']]),
    });
    expect(deduped).toHaveLength(3);
  });

  it('caches completed single pages on partial batch failure and subdivides ultra-dense single pages into chunks on repeated length truncation (Audit #7)', async () => {
    const src: Source = {
      id: 'src_t3',
      courseId: 'crs_t3',
      order: 0,
      kind: 'pdf',
      name: 'dense-key.pdf',
      relativePath: 'raw/dense-key.pdf',
      byteSize: 100,
      sha256: 't3',
      pageCount: 2,
      charCount: 600,
      createdAt: new Date().toISOString(),
    };
    const denseAnswerLines = Array.from(
      { length: 20 },
      (_, i) => `${i + 1}. 参考答案条目第 ${i + 1} 题答案为 ${i * 3 + 1}`,
    ).join('\n');
    const splitPreview = splitDenseExercisePageText(denseAnswerLines);
    expect(splitPreview).not.toBeNull();
    expect(splitPreview![0]).toContain('1.');
    expect(splitPreview![1]).toContain('20.');

    const seg1: Segment = {
      id: 'seg_a1',
      sourceId: 'src_t3',
      kind: 'pdf_page',
      index: 0,
      page: 1,
      pageKind: 'text',
      text: '习题1-1 求函数导数 y = sin(x)\n答：cos(x)',
    };
    const seg2: Segment = {
      id: 'seg_a2',
      sourceId: 'src_t3',
      kind: 'pdf_page',
      index: 1,
      page: 2,
      pageKind: 'text',
      text: denseAnswerLines,
    };
    const ch = {
      id: 'ch_01',
      courseId: 'crs_t3',
      index: 1,
      title: '超密答案页测试',
      level: 0,
      kind: 'exercise' as const,
      origin: 'pdf_outline' as const,
      pdfSourceId: 'src_t3',
      pageStart: 1,
      pageEnd: 2,
      pdfSegmentIds: ['seg_a1', 'seg_a2'],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 600,
      warnings: [],
    };
    const batch = splitExercisePagesIntoBatches({ chapter: ch, pdfSegments: [seg1, seg2] })[0]!;
    const subCacheMap = new Map<number, ExerciseSubPageCacheEntry>();
    const subPageCache = {
      load: async (page: number) => subCacheMap.get(page) ?? null,
      save: async (page: number, entry: ExerciseSubPageCacheEntry) => {
        subCacheMap.set(page, entry);
      },
    };

    // Run 1: 2-page hits length -> p1 succeeds & caches -> p2 fails transiently with network error
    const run1Calls: string[] = [];
    const flakyLlm: LLMProvider = {
      modelName: 'test-t3',
      async completeJson(req) {
        const uk = req.meta?.unitKey ?? '';
        run1Calls.push(uk);
        if (uk === 'exercise_batch:ch_01:b01') {
          return {
            content: '{',
            model: 'test-t3',
            finishReason: 'length',
            inputTokens: 50,
            outputTokens: 6144,
            estimatedCost: 0.01,
            currency: 'CNY',
          };
        }
        if (uk === 'exercise_batch:ch_01:b01_p1') {
          return {
            content: JSON.stringify({
              questions: [
                {
                  sourceNumber: '习题1-1',
                  type: 'calculation',
                  difficulty: 'easy',
                  stem: '求函数导数 y = sin(x)',
                  answer: 'cos(x)',
                  explanation: '基本求导公式',
                  refs: ['P1'],
                },
              ],
              answerEntries: [],
              questionTypes: ['求导'],
              pitfalls: [],
              formulas: [],
            }),
            model: 'test-t3',
            finishReason: 'stop',
            inputTokens: 40,
            outputTokens: 120,
            estimatedCost: 0.002,
            currency: 'CNY',
          };
        }
        throw new Error('transient-502-on-p2');
      },
    };

    await expect(
      extractExerciseBatch({
        courseId: 'crs_t3',
        chapter: ch,
        batch,
        modality: 'pdf_only',
        pureTextMode: true,
        sources: [src],
        segmentMap: new Map([
          ['seg_a1', seg1],
          ['seg_a2', seg2],
        ]),
        llm: flakyLlm,
        jsonMode: 'json_object',
        maxOutputTokens: 6144,
        inputHash: 'hash_t3',
        subPageCache,
      }),
    ).rejects.toThrow('transient-502-on-p2');
    // p1 was persisted before p2 threw!
    expect(subCacheMap.has(1)).toBe(true);

    // Run 2 (Retry): p1 MUST NOT be called again (0 tokens!); p2 hits length twice -> splits into _c1 and _c2 -> succeeds!
    const run2Calls: string[] = [];
    const chunkedLlm: LLMProvider = {
      modelName: 'test-t3',
      async completeJson(req) {
        const uk = req.meta?.unitKey ?? '';
        run2Calls.push(uk);
        if (uk === 'exercise_batch:ch_01:b01_p2') {
          return {
            content: '{"answerEntries":[',
            model: 'test-t3',
            finishReason: 'length',
            inputTokens: 80,
            outputTokens: 6144,
            estimatedCost: 0.01,
            currency: 'CNY',
          };
        }
        if (uk === 'exercise_batch:ch_01:b01_p2_c1') {
          expect(req.userPrompt).toContain('页内分段拆解 第 1/2 段');
          return {
            content: JSON.stringify({
              questions: [],
              answerEntries: [{ sourceNumber: '1', answer: '1', refs: ['P2'] }],
              questionTypes: [],
              pitfalls: [],
              formulas: [],
            }),
            model: 'test-t3',
            finishReason: 'stop',
            inputTokens: 40,
            outputTokens: 100,
            estimatedCost: 0.002,
            currency: 'CNY',
          };
        }
        return {
          content: JSON.stringify({
            questions: [],
            answerEntries: [{ sourceNumber: '20', answer: '58', refs: ['P2'] }],
            questionTypes: [],
            pitfalls: [],
            formulas: [],
          }),
          model: 'test-t3',
          finishReason: 'stop',
          inputTokens: 40,
          outputTokens: 100,
          estimatedCost: 0.002,
          currency: 'CNY',
        };
      },
    };

    const art = await extractExerciseBatch({
      courseId: 'crs_t3',
      chapter: ch,
      batch,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [src],
      segmentMap: new Map([
        ['seg_a1', seg1],
        ['seg_a2', seg2],
      ]),
      llm: chunkedLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: 'hash_t3',
      subPageCache,
    });
    expect(run2Calls.some((k) => k.endsWith('_p1'))).toBe(false);
    expect(run2Calls).toEqual([
      'exercise_batch:ch_01:b01_p2',
      'exercise_batch:ch_01:b01_p2',
      'exercise_batch:ch_01:b01_p2_c1',
      'exercise_batch:ch_01:b01_p2_c2',
    ]);
    expect(art.questions).toHaveLength(1);
    expect(art.answerEntries).toHaveLength(2);
  });

  it('keeps dedupeHash and question IDs stable across answer backfill & batchSize changes, and reaches 100% progress on zero-page exercise chapters (Audit #8 & P3)', async () => {
    // Audit #8: dedupeHash ignores answer text so answer-key backfill never breaks mastery rebinding
    const hBefore = computeQuestionDedupeHash('计算极限 lim_{x->0} sin(2x)/x', '待解', undefined);
    const hAfter = computeQuestionDedupeHash('计算极限 lim_{x->0} sin(2x)/x', '2', undefined);
    expect(hBefore).toBe(hAfter);

    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const course = await svc.createCourse({
      title: '批次不变ID稳定性测试',
      files: [{ name: 'wb.pdf', buffer: createSyntheticExerciseWorkbookPdf() }],
    });
    const ing = await svc.ingestCourse(course.id);
    const exCh = ing.chapters.find((c) => c.kind === 'exercise' && c.pageStart === 3)!;

    await svc.startBuildJob(course.id, {
      chapterIds: [exCh.id],
      exerciseBatchSize: 2,
      useMock: true,
      awaitCompletion: true,
    });
    const qsBatch2 = (await svc.getChapterDetail(course.id, exCh.id))!.questions;
    expect(qsBatch2.length).toBe(16);
    const targetQ = qsBatch2[5]!;
    await svc.setQuestionMastery(course.id, { questionId: targetQ.id, status: 'wrong' });

    // Rebuild the exact same chapter with exerciseBatchSize: 1 -> IDs & mastery MUST stay 100% bound!
    await svc.store.clearDerivedCourseArtifacts(course.id);
    await svc.startBuildJob(course.id, {
      chapterIds: [exCh.id],
      exerciseBatchSize: 1,
      useMock: true,
      awaitCompletion: true,
    });
    const qsBatch1 = (await svc.getChapterDetail(course.id, exCh.id))!.questions;
    expect(qsBatch1.map((q) => q.id)).toEqual(qsBatch2.map((q) => q.id));
    const masteryAfter = await svc.getCourseMastery(course.id, { chapterId: exCh.id });
    expect(masteryAfter.items[targetQ.id]?.status).toBe('wrong');

    // P3: Zero-page exercise chapter must complete 100% of units (never stuck at 99%)
    const chapters = await svc.store.loadChapters(course.id);
    const emptyExCh = {
      ...exCh,
      id: 'ch_empty_ex',
      index: chapters.length + 1,
      title: '空页习题章测试',
      pdfSegmentIds: [],
    };
    await svc.store.saveChapters(course.id, [...chapters, emptyExCh]);
    const emptyJob = await svc.startBuildJob(course.id, {
      chapterIds: ['ch_empty_ex'],
      useMock: true,
      awaitCompletion: true,
    });
    expect(emptyJob.status).toBe('completed');
    const genStage = emptyJob.stages.find((s) => s.stage === 'generate_chapters')!;
    expect(genStage.completedUnits).toBe(genStage.totalUnits);
  });

  it('v0.2.2: detects bulleted Chinese workbook headings, boosts scanned exercise outlines, supports hydrated post-OCR detection, and rejects length-truncated VLM OCR', async () => {
    const samplePage = [
      '◆ 基础习题册',
      '习题2-26（上海交通大学 2013）由信号流图写出传递函数。',
      '习题2-27（上海交通大学 2012）由信号流图写出传递函数。',
    ].join('\n');
    const sig = analyzeExercisePage(samplePage);
    expect(sig.hasExerciseHeading).toBe(true);
    expect(sig.explicitProblemCount).toBe(2);
    expect(sig.isExercisePage).toBe(true);

    // Single-problem dense workbook page under ◆ 基础习题册 must also be detected
    const singleBigProblemPage = [
      '◆ 基础习题册',
      '习题6-14（华中科技大学 2025）已知某最小相位系统开环对数幅频特性渐近线如图所示，设计串联滞后-超前校正装置。',
      '[插图：对数幅频特性渐近线图]',
    ].join('\n');
    expect(analyzeExercisePage(singleBigProblemPage).isExercisePage).toBe(true);

    // Lecture pages with worked examples ("例 2-1", "解：①") or outline sub-lists ("1、", "（1）（2）（3）（4）") must NOT trigger exercise mode
    const workedExampleLecture = [
      '2.2 课程内容',
      "例 2-1 求解线性定常微分方程 y''+3y'+2y=2e^{-3t}。",
      '解：① 特征方程 \\lambda^2+3\\lambda+2=0',
      '例 2-2 已知传递函数求单位阶跃响应。',
      '解：利用拉氏变换求解。',
    ].join('\n');
    const outlineSublistLecture = [
      '2、常见函数的拉氏变换',
      '（1）单位阶跃函数',
      '（2）单位斜坡函数',
      '（3）单位加速度函数',
      '（4）单位脉冲函数',
      '课堂小结',
      '1、一阶系统的数学模型',
      '2、一阶系统的单位阶跃响应',
    ].join('\n');
    expect(analyzeExercisePage(workedExampleLecture).isExercisePage).toBe(false);
    expect(analyzeExercisePage(outlineSublistLecture).isExercisePage).toBe(false);

    // Scanned PDF with empty text layer under an exercise bookmark must still be boosted
    const emptyScannedSegs: Segment[] = [
      {
        id: 's1',
        sourceId: 'src_scan',
        kind: 'pdf_page',
        index: 0,
        page: 1,
        pageKind: 'scanned',
        text: '',
        originalText: '',
      },
      {
        id: 's2',
        sourceId: 'src_scan',
        kind: 'pdf_page',
        index: 1,
        page: 2,
        pageKind: 'scanned',
        text: '',
        originalText: '',
      },
    ];
    const scanPages = [
      {
        page: 1,
        charCount: 0,
        imageOpCount: 1,
        mathSymbolCount: 0,
        garbledCount: 0,
        kind: 'scanned' as const,
        ocrStatus: 'pending' as const,
      },
      {
        page: 2,
        charCount: 0,
        imageOpCount: 1,
        mathSymbolCount: 0,
        garbledCount: 0,
        kind: 'scanned' as const,
        ocrStatus: 'pending' as const,
      },
    ];
    const outlineBoosted = classifySourceExercisePages(
      {
        contentMode: 'auto',
        outline: [
          { title: '第一章 概述', page: 1, level: 0 },
          { title: '课后习题', page: 2, level: 0 },
        ],
        pageCount: 2,
        pages: scanPages,
      },
      emptyScannedSegs,
    );
    expect(outlineBoosted.pages[0]?.isExercisePage).toBe(false);
    expect(outlineBoosted.pages[1]?.isExercisePage).toBe(true);

    // Bookmark-less scanned PDF hydrated by VLM OCR: useHydratedText=true reads `seg.text` even when `originalText` is empty
    const hydratedSegs: Segment[] = [
      { ...emptyScannedSegs[0]!, text: '本章介绍传递函数基本定义与典型环节。', originalText: '' },
      { ...emptyScannedSegs[1]!, text: samplePage, originalText: '' },
    ];
    const rawOnly = classifySourceExercisePages(
      { contentMode: 'auto', outline: [], pageCount: 2, pages: scanPages },
      hydratedSegs,
    );
    expect(rawOnly.pages[1]?.isExercisePage).toBe(false);
    const postOcr = classifySourceExercisePages(
      { contentMode: 'auto', outline: [], pageCount: 2, pages: scanPages },
      hydratedSegs,
      { useHydratedText: true },
    );
    expect(postOcr.pages[0]?.isExercisePage).toBe(false);
    expect(postOcr.pages[1]?.isExercisePage).toBe(true);

    // OpenAICompatProvider.ocrPage uses strict anti-solving transcription prompt and rejects finish_reason='length'
    const capturedBodies: Array<Record<string, unknown>> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          model: 'test-vlm',
          choices: [{ message: { content: 'half-page...' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 500, completion_tokens: 4096 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    try {
      const vlm = new OpenAICompatProvider({
        preset: 'qwen',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'sk-test',
        model: 'test-vlm',
        supportsVision: true,
        jsonMode: 'json_object',
        maxOutputTokens: 6144,
        timeoutMs: 10_000,
        concurrency: 1,
        pricing: {
          inputPerMTok: 3,
          outputPerMTok: 9,
          imagePerPage: 0.015,
          currency: 'CNY',
          charsPerToken: 1.6,
        },
      });
      await expect(
        vlm.ocrPage({ pngBuffer: Buffer.from('fake-png'), page: 57, sourceId: 'src_scan' }),
      ).rejects.toThrow(/finish_reason=length/);
      const sentText = JSON.stringify(capturedBodies[0] ?? {});
      expect(sentText).toContain('严禁解答题目');
      expect(sentText).toContain('____');
    } finally {
      globalThis.fetch = origFetch;
    }

    // createProviders exposes vlmConcurrency matching configured concurrency (1..6) for parallel VLM scanning
    const bundle = createProviders({
      llm: {
        preset: 'custom',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'sk-llm',
        model: 'deepseek-fast',
        supportsVision: false,
        jsonMode: 'json_object',
        maxOutputTokens: 6144,
        timeoutMs: 90_000,
        concurrency: 5,
        pricing: {
          inputPerMTok: 2,
          outputPerMTok: 8,
          imagePerPage: 0,
          currency: 'CNY',
          charsPerToken: 1.6,
        },
      },
      vlm: {
        preset: 'qwen',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'sk-vlm',
        model: 'qwen3-vl-plus',
        supportsVision: true,
        jsonMode: 'json_object',
        maxOutputTokens: 6144,
        timeoutMs: 90_000,
        concurrency: 2,
        pricing: {
          inputPerMTok: 3,
          outputPerMTok: 9,
          imagePerPage: 0.015,
          currency: 'CNY',
          charsPerToken: 1.6,
        },
      },
    });
    expect(bundle.concurrency).toBe(5);
    expect(bundle.vlmConcurrency).toBe(5);
  });

  it('splits unanswered multi-problem pages into parallel per-problem calls with progress logs and resets stale resumed completedUnits', async () => {
    const page1Text = [
      '◆ 基础习题册',
      '',
      '习题4-12（哈尔滨工业大学 2020）某控制系统如图所示。',
      '（1）当控制器 G_c(s)=k/s，画出系统的闭环根轨迹图，并确定使系统闭环稳定的 k 值范围。',
      '（2）当控制器 G_c(s)=k(s+tau)/s 时，确定使任意 k>0 系统稳定的参数 tau 范围。',
      '',
      '【知识点三】参数根轨迹的绘制和分析',
      '',
      '习题4-13（哈尔滨工业大学 2015）已知单位负反馈系统的开环传递函数为 G(s)=(2s+3)/(s(s+1)(Ts+1))，试绘制 T 为参变量的根轨迹图的大致图形，并标出各特征值点。',
      '~60~',
    ].join('\n');

    const page2Text = [
      '◆ 基础习题册',
      '',
      '习题4-14（北京交通大学 2023）单位负反馈系统的开环传递函数为 G_K(s)=K(0.25s+1)/(s(0.5s+1))。',
      '（1）绘制根轨迹，标明分离点、会合点和使系统无超调的 K 的范围；',
      '（2）当为正反馈时，绘制根轨迹，并求使系统稳定的 K 值。',
      '',
      '习题4-15（西安电子科技大学 2023）已知某系统的开环传递函数 G(s)=K(2-s)/(s(s+3))，绘制 K 从零到无穷大变化时的根轨迹图，并确定最佳阻尼比时的 K 值。',
      '~61~',
    ].join('\n');

    // Unit checks on splitExercisePageIntoProblemChunks
    const p1Chunks = splitExercisePageIntoProblemChunks(page1Text);
    expect(p1Chunks).toHaveLength(2);
    expect(p1Chunks![0]).toContain('习题4-12');
    expect(p1Chunks![0]).not.toContain('【知识点三】');
    expect(p1Chunks![1]).toContain('【知识点三】');
    expect(p1Chunks![1]).toContain('习题4-13');
    expect(p1Chunks![1]).not.toContain('~60~');

    // Guardrails: inline answers or explicit back-references must NOT pre-split
    expect(splitExercisePageIntoProblemChunks(`${page1Text}\n答：0<k<4`)).toBeNull();
    expect(
      splitExercisePageIntoProblemChunks(
        page2Text.replace('已知某系统的开环传递函数', '续上题，若改为正反馈'),
      ),
    ).toBeNull();

    // End-to-end extractExerciseBatch: skips doomed Tier-1 2-page call and runs all 4 problems concurrently
    const src: Source = {
      id: 'src_rl',
      courseId: 'crs_rl',
      order: 0,
      kind: 'pdf',
      name: '04_根轨迹.pdf',
      relativePath: 'raw/04.pdf',
      byteSize: 200,
      sha256: 'rl4',
      pageCount: 2,
      charCount: page1Text.length + page2Text.length,
      createdAt: new Date().toISOString(),
    };
    const seg1: Segment = {
      id: 'seg_rl1',
      sourceId: 'src_rl',
      kind: 'pdf_page',
      index: 0,
      page: 37,
      pageKind: 'scanned',
      text: page1Text,
    };
    const seg2: Segment = {
      id: 'seg_rl2',
      sourceId: 'src_rl',
      kind: 'pdf_page',
      index: 1,
      page: 38,
      pageKind: 'scanned',
      text: page2Text,
    };
    const ch = {
      id: 'ch_47',
      courseId: 'crs_rl',
      index: 1,
      title: '第 10 节（p37-p38）',
      level: 0,
      kind: 'exercise' as const,
      origin: 'pdf_chunk' as const,
      pdfSourceId: 'src_rl',
      pageStart: 37,
      pageEnd: 38,
      pdfSegmentIds: ['seg_rl1', 'seg_rl2'],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: page1Text.length + page2Text.length,
      warnings: [],
    };
    const batch = splitExercisePagesIntoBatches({ chapter: ch, pdfSegments: [seg1, seg2] })[0]!;
    const seenUnitKeys: string[] = [];
    const progressLogs: string[] = [];
    const subCache = new Map<number, ExerciseSubPageCacheEntry>();
    let activeCalls = 0;
    let peakActive = 0;

    const parallelLlm: LLMProvider = {
      modelName: 'test-parallel',
      async completeJson(req) {
        const uk = req.meta?.unitKey ?? '';
        seenUnitKeys.push(uk);
        activeCalls++;
        peakActive = Math.max(peakActive, activeCalls);
        await new Promise((r) => setTimeout(r, 25));
        activeCalls--;

        const mainBody = req.userPrompt.split('## 本批待拆解 PDF 页面')[1] ?? req.userPrompt;
        const m = mainBody.match(/习题4-\d+/);
        const num = m ? m[0] : '习题未知';
        const ref = req.meta?.pdfRefs?.[0] ?? 'P37';
        return {
          content: JSON.stringify({
            questions: [
              {
                sourceNumber: num,
                answerInferred: true,
                type: 'calculation',
                difficulty: 'hard',
                stem: `${num} 根轨迹绘制与稳定性分析`,
                answer: `${num} 推导解答`,
                explanation: `${num} 解析`,
                refs: [ref],
              },
            ],
            answerEntries: [],
            questionTypes: ['根轨迹'],
            pitfalls: [],
            formulas: [],
          }),
          model: 'test-parallel',
          finishReason: 'stop',
          inputTokens: 200,
          outputTokens: 600,
          estimatedCost: 0.004,
          currency: 'CNY',
        };
      },
    };

    const art = await extractExerciseBatch({
      courseId: 'crs_rl',
      chapter: ch,
      batch,
      modality: 'pdf_only',
      pureTextMode: false,
      sources: [src],
      segmentMap: new Map([
        ['seg_rl1', seg1],
        ['seg_rl2', seg2],
      ]),
      llm: parallelLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 16384,
      inputHash: 'hash_rl',
      subConcurrency: 4,
      onProgress: (msg) => {
        progressLogs.push(msg);
      },
      subPageCache: {
        load: async (p) => subCache.get(p) ?? null,
        save: async (p, entry) => {
          subCache.set(p, entry);
        },
      },
    });

    // Zero wasted Tier-1 2-page call; ran all 4 single-problem calls in parallel with deterministic output order
    expect(seenUnitKeys).not.toContain('exercise_batch:ch_47:b01');
    expect(seenUnitKeys).toHaveLength(4);
    expect(peakActive).toBeGreaterThanOrEqual(2);
    expect(art.questions.map((q) => q.sourceNumber)).toEqual([
      '习题4-12',
      '习题4-13',
      '习题4-14',
      '习题4-15',
    ]);
    expect(subCache.has(37)).toBe(true);
    expect(subCache.has(38)).toBe(true);
    expect(progressLogs.some((l) => l.includes('跳过整批直拆单页/单题并行求解'))).toBe(true);
    expect(progressLogs.some((l) => l.includes('单页落盘'))).toBe(true);

    // Resuming a job with stale inflated completedUnits must reset to actual disk truth (preCachedUnits)
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const course = await svc.createCourse({
      title: '续跑进度校准测试',
      files: [{ name: 'wb.pdf', buffer: createSyntheticExerciseWorkbookPdf() }],
    });
    await svc.ingestCourse(course.id);
    const j1 = await svc.startBuildJob(course.id, {
      mode: 'full',
      useMock: true,
      awaitCompletion: true,
    });
    // Simulate stale job state where prior run recorded inflated completedUnits before artifact cleanup
    const loaded = (await svc.store.loadJob(j1.id, course.id))!;
    const genStage = loaded.stages.find((s) => s.stage === 'generate_chapters')!;
    const trueTotal = genStage.totalUnits;
    await svc.store.clearDerivedCourseArtifacts(course.id);
    await svc.store.saveJob({
      ...loaded,
      status: 'cancelled',
      stages: loaded.stages.map((s) =>
        s.stage === 'generate_chapters'
          ? { ...s, status: 'running', completedUnits: trueTotal + 50 }
          : s,
      ),
    });
    const resumed = await svc.resumeJob(j1.id, { useMock: true, awaitCompletion: true });
    expect(resumed.status).toBe('completed');
    const finalGen = resumed.stages.find((s) => s.stage === 'generate_chapters')!;
    expect(finalGen.completedUnits).toBe(trueTotal);
    expect(resumed.progressPercent).toBe(100);
  });
});
