import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CourseNotesError,
  CourseNotesService,
  DEMO_COURSE_ID,
  ReadOnlyCourseError,
  ReadOnlyDemoError,
  ValidationError,
  buildChapterRefContext,
  buildLectureChapterUserPrompt,
  buildSyntheticPdf,
  chapterizeCourse,
  computeQuestionDedupeHash,
  fetchProviderModels,
  generateChapterArtifacts,
  generateQuestionVariantsWithLLM,
  isLikelyFrontMatterPages,
  isNonContentMetaBookmarkTitle,
  LECTURE_CHAPTER_SYSTEM_PROMPT,
  materializeQuestionVariants,
  openZipArchive,
  parseBridgeTaskId,
  writeZipArchiveToFile,
  type LLMProvider,
  type Segment,
  type Source,
} from '../src/index.js';
import {
  AppConfigSchema,
  ExamLogRecordSchema,
  QuestionSchema,
  SCHEMA_VERSION,
  buildCourseGlobalIndex,
  collectCourseFormulaHandbook,
  computeStudyAnalytics,
  exportExamPaperToMarkdown,
  exportFormulaHandbookMarkdown,
  extractChoiceLetters,
  formatLocalDateKey,
  generateMockExamPaper,
  getFormulaCitationKey,
  gradeChoiceAnswer,
  gradeExamSubmission,
  mapExamOutcomeToMastery,
  resolveQuestionOrigin,
  searchCourseGlobal,
  suggestExamQuestionOutcome,
  type Chapter,
  type ChapterNotesJSON,
  type ExamSessionRecord,
  type MasteryLogRecord,
  type Question,
  type QuestionMasteryEntry,
} from '../src/shared.js';

const tmpDirs: string[] = [];

async function makeTmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-v06-sprint-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeTestChapters(): Chapter[] {
  return [
    {
      id: 'ch_01',
      courseId: 'crs_test',
      index: 1,
      title: '第一章 微分中值定理',
      level: 0,
      kind: 'lecture',
      origin: 'pdf_outline',
      pdfSourceId: 'src_1',
      pageStart: 1,
      pageEnd: 3,
      pdfSegmentIds: [],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 1200,
      warnings: [],
    },
    {
      id: 'ch_02',
      courseId: 'crs_test',
      index: 2,
      title: '第二章 泰勒公式与极限',
      level: 0,
      kind: 'lecture',
      origin: 'pdf_outline',
      pdfSourceId: 'src_1',
      pageStart: 4,
      pageEnd: 6,
      pdfSegmentIds: [],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 1400,
      warnings: [],
    },
    {
      id: 'ch_03',
      courseId: 'crs_test',
      index: 3,
      title: '第三章 课后习题集',
      level: 0,
      kind: 'exercise',
      origin: 'pdf_outline',
      pdfSourceId: 'src_1',
      pageStart: 7,
      pageEnd: 9,
      pdfSegmentIds: [],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 900,
      warnings: [],
    },
  ];
}

function makeTestQuestions(): Question[] {
  return [
    {
      id: 'q1',
      courseId: 'crs_test',
      chapterId: 'ch_01',
      type: 'choice',
      difficulty: 'easy',
      stem: '罗尔定理成立必须满足闭区间连续、开区间可导以及什么条件？',
      options: ['A. 端点函数值相等', 'B. 单调递增', 'C. 二阶可导', 'D. 有界即可'],
      answer: 'A',
      explanation: '罗尔定理三条件为闭区间连续、开区间可导、f(a)=f(b)。',
      citations: [{ kind: 'pdf', label: 'p.1', sourceId: 'src_1', page: 1, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'hash_q1',
    },
    {
      id: 'q2',
      courseId: 'crs_test',
      chapterId: 'ch_01',
      type: 'fill_blank',
      difficulty: 'medium',
      stem: '计算极限 $\\lim_{x\\to 0}\\frac{\\sin x}{2x}$ 的值为______。',
      answer: '$1/2$',
      explanation: '利用重要极限 $\\lim_{x\\to 0}\\frac{\\sin x}{x}=1$ 得 $1/2$。',
      citations: [{ kind: 'pdf', label: 'p.2', sourceId: 'src_1', page: 2, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'hash_q2',
    },
    {
      id: 'q3',
      courseId: 'crs_test',
      chapterId: 'ch_02',
      type: 'choice',
      difficulty: 'medium',
      stem: '使用泰勒展开求局部极限时，应优先选用哪种余项形式？',
      options: ['A. 拉格朗日余项', 'B. 佩亚诺余项', 'C. 积分余项', 'D. 柯西余项'],
      answer: 'B',
      explanation: '佩亚诺余项刻画局部高阶无穷小，最适合极限化简。',
      citations: [{ kind: 'pdf', label: 'p.5', sourceId: 'src_1', page: 5, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'hash_q3',
    },
    {
      id: 'q4',
      courseId: 'crs_test',
      chapterId: 'ch_02',
      type: 'short_answer',
      difficulty: 'medium',
      stem: '简述洛必达法则失效的典型情形及处理策略。',
      answer: '导数比值极限震荡不存在时法则失效，应改用等价无穷小或拆项约分。',
      explanation: '洛必达法则为充分非必要条件。',
      citations: [{ kind: 'pdf', label: 'p.4', sourceId: 'src_1', page: 4, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'hash_q4',
    },
    {
      id: 'q5',
      courseId: 'crs_test',
      chapterId: 'ch_03',
      sourceNumber: '习题3-1',
      type: 'calculation',
      difficulty: 'hard',
      stem: '求函数 $f(x)=x^3-3x$ 在 $[-2,2]$ 上的最大值与最小值。',
      answer: '最大值为 2，最小值为 -2',
      explanation: "求导 $f'(x)=3x^2-3=0$ 得驻点 $x=\\pm 1$，比较端点与驻点值即得。",
      userNote: '容易忘记比较闭区间端点 $x=-2$ 和 $x=2$！',
      stemImageIds: ['qimg_stem0001.png'],
      citations: [{ kind: 'pdf', label: 'p.7', sourceId: 'src_1', page: 7, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'hash_q5',
    },
    {
      id: 'q6',
      courseId: 'crs_test',
      chapterId: 'ch_03',
      sourceNumber: '习题3-2',
      type: 'choice',
      difficulty: 'easy',
      stem: '下列哪两个条件对多选正确？（多选示例）',
      options: ['A. 连续', 'B. 可导', 'C. 恒为常数', 'D. 必须为偶函数'],
      answer: 'A, B',
      explanation: '多选题需要同时满足连续与可导。',
      citations: [{ kind: 'pdf', label: 'p.8', sourceId: 'src_1', page: 8, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'hash_q6',
    },
    // Deliberate duplicate dedupeHash of q1 to test exam deduplication!
    {
      id: 'q1_dup',
      courseId: 'crs_test',
      chapterId: 'ch_01',
      type: 'choice',
      difficulty: 'easy',
      stem: '罗尔定理成立必须满足闭区间连续、开区间可导以及什么条件？',
      options: ['A. 端点函数值相等', 'B. 单调递增', 'C. 二阶可导', 'D. 有界即可'],
      answer: 'A',
      explanation: '重复题干，不得同时出现在同一张试卷。',
      citations: [{ kind: 'pdf', label: 'p.1', sourceId: 'src_1', page: 1, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'hash_q1',
    },
  ];
}

function makeTestNotes(): Map<string, ChapterNotesJSON> {
  const mk = (
    chapterId: string,
    chapterTitle: string,
    formulas: ChapterNotesJSON['formulas'],
    concepts: ChapterNotesJSON['full']['concepts'],
    derivations: ChapterNotesJSON['full']['derivations'],
    pitfalls: ChapterNotesJSON['full']['pitfalls'],
  ): ChapterNotesJSON => ({
    schemaVersion: SCHEMA_VERSION,
    promptVersion: 'v1.0',
    inputHash: `hash_${chapterId}`,
    courseId: 'crs_test',
    chapterId,
    chapterTitle,
    generatedAt: '2026-05-01T08:00:00.000Z',
    providerModel: 'mock',
    usage: { inputTokens: 100, outputTokens: 100, estimatedCost: 0, currency: 'CNY' },
    summary: { overview: `${chapterTitle}概览`, keyTakeaways: [], examFocus: [] },
    formulas,
    full: { concepts, derivations, examples: [], pitfalls },
    supplements: [],
    warnings: [],
  });

  const m = new Map<string, ChapterNotesJSON>();
  m.set(
    'ch_01',
    mk(
      'ch_01',
      '第一章 微分中值定理',
      [
        {
          id: 'f_1',
          name: '拉格朗日中值公式',
          latex: "\\frac{f(b)-f(a)}{b-a} = f'(\\xi)",
          variables: 'a, b 为区间端点，\\xi \\in (a,b)',
          conditions: '在 [a,b] 连续、(a,b) 可导',
          citations: [
            { kind: 'pdf', label: 'p.2', sourceId: 'src_1', page: 2, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
      [
        {
          title: '费马引理与驻点关系',
          explanation: '可导极值点必为驻点，反之不成立（反例 $y=x^3$）。',
          citations: [
            { kind: 'pdf', label: 'p.1', sourceId: 'src_1', page: 1, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
      [
        {
          title: '柯西中值定理辅助函数构造',
          steps: [
            '令 k=(f(b)-f(a))/(g(b)-g(a))',
            '构造 phi(x)=f(x)-f(a)-k(g(x)-g(a)) 应用罗尔定理',
          ],
          citations: [
            { kind: 'pdf', label: 'p.3', sourceId: 'src_1', page: 3, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
      [
        {
          text: '漏写闭区间连续条件会导致中值定理证明丢步骤分。',
          citations: [
            { kind: 'pdf', label: 'p.1', sourceId: 'src_1', page: 1, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
    ),
  );

  m.set(
    'ch_02',
    mk(
      'ch_02',
      '第二章 泰勒公式与极限',
      [
        // Duplicate of f_1 with extra spacing & math delimiters -> should deduplicate!
        {
          id: 'f_2_dup',
          name: '拉格朗日中值公式',
          latex: "$$\\frac{f(b) - f(a)}{b - a} = f'(\\xi) \\quad$$",
          variables: 'a, b 为端点',
          citations: [
            { kind: 'pdf', label: 'p.4', sourceId: 'src_1', page: 4, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
        {
          id: 'f_2_taylor',
          name: '带佩亚诺余项的泰勒公式',
          latex: 'f(x) = \\sum_{k=0}^n \\frac{f^{(k)}(x_0)}{k!}(x-x_0)^k + o((x-x_0)^n)',
          variables: 'x_0 为展开中心，o((x-x_0)^n) 为高阶无穷小',
          conditions: 'f 在 x_0 处具有 n 阶导数',
          citations: [
            { kind: 'pdf', label: 'p.5', sourceId: 'src_1', page: 5, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
      [
        {
          title: '上下同阶展开原则',
          explanation: '求分式极限时分子分母展开到同一最低非零阶次。',
          citations: [
            { kind: 'pdf', label: 'p.5', sourceId: 'src_1', page: 5, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
      [],
      [
        {
          text: '遇到震荡项盲目套用洛必达法则可能误判极限不存在。',
          citations: [
            { kind: 'pdf', label: 'p.4', sourceId: 'src_1', page: 4, confidence: 'high' },
          ],
          inferred: false,
          confidence: 'high',
        },
      ],
    ),
  );

  return m;
}

describe('v0.6.0 Sprint Features — Core Engines, Persistence, Bundle Privacy & Bridge', () => {
  it('1. Mock exam engine: chapter-balanced sampling, dedupeHash dedup, typeMix/origin/pool/seed, grading, mastery mapping & blank/answer Markdown export', () => {
    const chapters = makeTestChapters();
    const questions = makeTestQuestions();
    const nowMs = Date.parse('2026-05-10T10:00:00.000Z');

    const masteryMap: Record<string, QuestionMasteryEntry> = {
      q1: {
        questionId: 'q1',
        chapterId: 'ch_01',
        dedupeHash: 'hash_q1',
        status: 'wrong',
        attempts: 1,
        updatedAt: '2026-05-09T10:00:00.000Z',
        nextReviewAt: '2026-05-09T10:00:00.000Z',
      },
      q3: {
        questionId: 'q3',
        chapterId: 'ch_02',
        dedupeHash: 'hash_q3',
        status: 'review',
        attempts: 1,
        updatedAt: '2026-05-09T10:00:00.000Z',
        nextReviewAt: '2026-05-15T10:00:00.000Z', // future -> NOT due today
      },
      q5: {
        questionId: 'q5',
        chapterId: 'ch_03',
        dedupeHash: 'hash_q5',
        status: 'mastered',
        attempts: 2,
        updatedAt: '2026-05-08T10:00:00.000Z',
        nextReviewAt: '2026-05-20T10:00:00.000Z',
      },
    };

    // 1a. Full pool with seed determinism + zero duplicates (q1_dup dropped!)
    const paperA = generateMockExamPaper({
      courseId: 'crs_test',
      courseTitle: '高等数学',
      chapters,
      questions,
      masteryMap,
      count: 6,
      seed: 'fixed-seed-2026',
      nowMs,
    });
    const paperB = generateMockExamPaper({
      courseId: 'crs_test',
      courseTitle: '高等数学',
      chapters,
      questions,
      masteryMap,
      count: 6,
      seed: 'fixed-seed-2026',
      nowMs,
    });
    expect(paperA.questionCount).toBe(6);
    expect(paperA.questions.map((q) => q.questionId)).toEqual(
      paperB.questions.map((q) => q.questionId),
    );
    const dedupeSet = new Set(paperA.questions.map((q) => q.dedupeHash));
    expect(dedupeSet.size).toBe(6);

    // 1b. Chapter-balanced sampling when picking 3 from 3 chapters -> exactly 1 per chapter!
    const balanced = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions,
      count: 3,
      seed: 'balance-check',
      nowMs,
    });
    expect(balanced.questionCount).toBe(3);
    expect(new Set(balanced.questions.map((q) => q.chapterId)).size).toBe(3);

    // 1c. Origin filter ('book' vs 'ai_generated'), chapterIds multi-select, and pool filters
    const bookPaper = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions,
      origin: 'book',
      count: 10,
      seed: 'book-only',
      nowMs,
    });
    expect(bookPaper.questions.map((q) => q.questionId).sort()).toEqual(['q5', 'q6']);

    const aiPaper = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions,
      origin: 'ai_generated',
      chapterIds: ['ch_01', 'ch_02'],
      count: 10,
      seed: 'ai-only',
      nowMs,
    });
    expect(aiPaper.questions.every((q) => q.chapterId === 'ch_01' || q.chapterId === 'ch_02')).toBe(
      true,
    );
    expect(aiPaper.questionCount).toBe(4);

    const needsReviewPaper = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions,
      masteryMap,
      pool: 'needs_review',
      count: 10,
      nowMs,
    });
    expect(needsReviewPaper.questions.map((q) => q.questionId).sort()).toEqual(['q1', 'q3']);

    const dueTodayPaper = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions,
      masteryMap,
      pool: 'due_today',
      count: 10,
      nowMs,
    });
    expect(dueTodayPaper.questions.map((q) => q.questionId)).toEqual(['q1']);

    const unmarkedPaper = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions,
      masteryMap,
      pool: 'unmarked',
      count: 10,
      nowMs,
    });
    expect(unmarkedPaper.questions.map((q) => q.questionId).sort()).toEqual(['q2', 'q4', 'q6']);

    // 1d. TypeMix quota: 1 choice + 1 calculation = 2 questions
    const mixPaper = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions,
      typeMix: { choice: 1, calculation: 1 },
      seed: 'mix-seed',
      nowMs,
    });
    expect(mixPaper.questionCount).toBe(2);
    expect(mixPaper.questions.filter((q) => q.type === 'choice')).toHaveLength(1);
    expect(mixPaper.questions.filter((q) => q.type === 'calculation')).toHaveLength(1);

    // 1e. Grading: choice normalization ("a.", "A"), multi-choice partial ("A"), numeric fill_blank ("0.5" == "$1/2$"), manual override, unanswered
    const graded = gradeExamSubmission(
      paperA,
      [
        { questionId: 'q1', userAnswer: 'a.' }, // normalized lowercase + dot -> correct (5/5)
        { questionId: 'q2', userAnswer: '0.5' }, // numeric equivalence to $1/2$ -> correct (5/5)
        { questionId: 'q3', userAnswer: 'D' }, // wrong (0/5)
        { questionId: 'q4', userAnswer: '拆项约分', manualOutcome: 'partial' }, // manual override -> partial (5/10)
        { questionId: 'q5', userAnswer: '' }, // unanswered (0/15)
        { questionId: 'q6', userAnswer: 'A' }, // multi-choice subset -> auto partial (2.5/5)
      ],
      {
        startedAt: '2026-05-10T09:30:00.000Z',
        submittedAt: '2026-05-10T10:00:00.000Z',
      },
    );

    const byQ = new Map(graded.results.map((r) => [r.questionId, r]));
    expect(byQ.get('q1')?.outcome).toBe('correct');
    expect(byQ.get('q2')?.outcome).toBe('correct');
    expect(byQ.get('q3')?.outcome).toBe('wrong');
    expect(byQ.get('q4')?.outcome).toBe('partial');
    expect(byQ.get('q4')?.earnedPoints).toBe(5);
    expect(byQ.get('q5')?.outcome).toBe('unanswered');
    expect(byQ.get('q6')?.autoSuggestedOutcome).toBe('partial');
    expect(byQ.get('q6')?.earnedPoints).toBe(2.5);

    expect(graded.elapsedSec).toBe(1800);
    expect(graded.totalPoints).toBe(45);
    expect(graded.earnedPoints).toBe(17.5);
    expect(graded.weakChapterIds).toContain('ch_02');
    expect(graded.weakChapterIds).toContain('ch_03');
    expect(graded.weakChapterIds).not.toContain('ch_01'); // ch_01 scored 10/10 (100%)

    // 1f. Outcome -> Mastery mapping
    expect(mapExamOutcomeToMastery('correct')).toBe('mastered');
    expect(mapExamOutcomeToMastery('partial')).toBe('review');
    expect(mapExamOutcomeToMastery('wrong')).toBe('wrong');
    expect(mapExamOutcomeToMastery('unanswered')).toBeNull();

    // 1g. Markdown export: blank_paper MUST NOT leak any answer or explanation; answer_key MUST include them
    const blankMd = exportExamPaperToMarkdown(paperA, 'blank_paper');
    expect(blankMd).toContain('罗尔定理成立必须满足');
    expect(blankMd).toContain('qimg_stem0001.png');
    expect(blankMd).toContain('5 分');
    expect(blankMd).not.toContain('最大值为 2，最小值为 -2');
    expect(blankMd).not.toContain('佩亚诺余项刻画局部高阶无穷小');
    expect(blankMd).not.toContain('参考答案');

    const keyMd = exportExamPaperToMarkdown(paperA, 'answer_key');
    expect(keyMd).toContain('参考答案与解析');
    expect(keyMd).toContain('最大值为 2，最小值为 -2');
    expect(keyMd).toContain('佩亚诺余项刻画局部高阶无穷小');
    expect(keyMd).toContain('`[p.7]`');

    const combinedMd = exportExamPaperToMarkdown(paperA, 'combined');
    expect(combinedMd).toContain('**作答**');
    expect(combinedMd).toContain('## 参考答案与解析');
    expect(combinedMd).toContain('最大值为 2，最小值为 -2');
  });

  it('2. Study analytics: cross-midnight timezone heatmap, streaks, weak chapter ranking, and readonly localStorage compatibility', () => {
    const chapters = makeTestChapters();
    const questions = makeTestQuestions().filter((q) => q.id !== 'q1_dup');
    // Reference "today" in UTC+8 (+480): 2026-05-10 12:00 CST (2026-05-10T04:00:00Z)
    const nowMs = Date.parse('2026-05-10T04:00:00.000Z');

    // Cross-midnight timestamp: 2026-05-09T17:30:00Z is 2026-05-10 01:30 in UTC+8 (+480),
    // but 2026-05-09 in UTC (0)!
    const logs: MasteryLogRecord[] = [
      // Historical 4-day streak: May 1..4 (UTC+8)
      {
        op: 'set',
        questionId: 'q1',
        chapterId: 'ch_01',
        at: '2026-05-01T02:00:00.000Z',
        entry: {
          questionId: 'q1',
          chapterId: 'ch_01',
          dedupeHash: 'hash_q1',
          status: 'wrong',
          attempts: 1,
          updatedAt: '2026-05-01T02:00:00.000Z',
        },
      },
      {
        op: 'set',
        questionId: 'q2',
        chapterId: 'ch_01',
        at: '2026-05-02T02:00:00.000Z',
        entry: {
          questionId: 'q2',
          chapterId: 'ch_01',
          dedupeHash: 'hash_q2',
          status: 'mastered',
          attempts: 1,
          updatedAt: '2026-05-02T02:00:00.000Z',
        },
      },
      {
        op: 'set',
        questionId: 'q3',
        chapterId: 'ch_02',
        at: '2026-05-03T02:00:00.000Z',
        entry: {
          questionId: 'q3',
          chapterId: 'ch_02',
          dedupeHash: 'hash_q3',
          status: 'review',
          attempts: 1,
          updatedAt: '2026-05-03T02:00:00.000Z',
        },
      },
      {
        op: 'set',
        questionId: 'q4',
        chapterId: 'ch_02',
        at: '2026-05-04T02:00:00.000Z',
        entry: {
          questionId: 'q4',
          chapterId: 'ch_02',
          dedupeHash: 'hash_q4',
          status: 'mastered',
          attempts: 1,
          updatedAt: '2026-05-04T02:00:00.000Z',
        },
      },
      // Current 2-day streak in UTC+8: May 9 + May 10 (cross-midnight 17:30Z -> May 10 01:30+08:00)
      {
        op: 'set',
        questionId: 'q5',
        chapterId: 'ch_03',
        at: '2026-05-09T03:00:00.000Z',
        entry: {
          questionId: 'q5',
          chapterId: 'ch_03',
          dedupeHash: 'hash_q5',
          status: 'wrong',
          attempts: 1,
          updatedAt: '2026-05-09T03:00:00.000Z',
        },
      },
      {
        op: 'set',
        questionId: 'q6',
        chapterId: 'ch_03',
        at: '2026-05-09T17:30:00.000Z', // May 10 in UTC+8!
        entry: {
          questionId: 'q6',
          chapterId: 'ch_03',
          dedupeHash: 'hash_q6',
          status: 'wrong',
          attempts: 1,
          updatedAt: '2026-05-09T17:30:00.000Z',
        },
      },
    ];

    const utc8Analytics = computeStudyAnalytics({
      chapters,
      questions,
      masteryRecords: logs,
      days: 84,
      nowMs,
      tzOffsetMinutes: 480,
    });

    expect(utc8Analytics.heatmap).toHaveLength(84);
    expect(utc8Analytics.todayDate).toBe('2026-05-10');
    expect(utc8Analytics.streak.studiedToday).toBe(true);
    expect(utc8Analytics.streak.currentStreak).toBe(2);
    expect(utc8Analytics.streak.longestStreak).toBe(4);
    expect(utc8Analytics.streak.totalAttempts).toBe(6);

    // Same timestamps under UTC (0): 17:30Z stays on May 9 -> studiedToday=false, currentStreak=1 (yesterday active)
    const utc0Analytics = computeStudyAnalytics({
      chapters,
      questions,
      masteryRecords: logs,
      days: 14,
      nowMs,
      tzOffsetMinutes: 0,
    });
    expect(utc0Analytics.streak.studiedToday).toBe(false);
    expect(utc0Analytics.streak.currentStreak).toBe(1);
    const may9Utc0 = utc0Analytics.heatmap.find((d) => d.date === '2026-05-09')!;
    expect(may9Utc0.count).toBe(2);
    expect(may9Utc0.level).toBe(1);

    // Weak chapters ranking: ch_03 has 2/2 wrong (100% wrongDensity) -> MUST rank #1 weakest!
    // ch_01 has 1 wrong + 1 mastered (50% wrongDensity) -> #2; ch_02 has 1 review + 1 mastered -> #3
    expect(utc8Analytics.weakChapters.map((c) => c.chapterId)).toEqual(['ch_03', 'ch_01', 'ch_02']);
    expect(utc8Analytics.weakChapters[0]!.wrongDensity).toBe(1);
    expect(utc8Analytics.weakChapters[0]!.recommendedAction).toBe('drill_wrong');

    // Also works with browser readonly localStorage Record<string, QuestionMasteryEntry> + non-synced exam record!
    const localMap: Record<string, QuestionMasteryEntry> = {
      q5: {
        questionId: 'q5',
        chapterId: 'ch_03',
        dedupeHash: 'hash_q5',
        status: 'wrong',
        attempts: 3,
        updatedAt: '2026-05-10T02:00:00.000Z',
      },
    };
    const fakeExam: ExamSessionRecord = {
      id: 'exam_local1',
      courseId: 'crs_test',
      title: '冲刺卷',
      startedAt: '2026-05-10T01:00:00.000Z',
      submittedAt: '2026-05-10T01:30:00.000Z',
      elapsedSec: 1800,
      totalQuestions: 4,
      answeredCount: 4,
      correctCount: 3,
      partialCount: 0,
      wrongCount: 1,
      unansweredCount: 0,
      totalPoints: 20,
      earnedPoints: 15,
      scorePercent: 75,
      accuracy: 0.75,
      chapterScores: [],
      weakChapterIds: ['ch_03'],
      results: [],
      masterySynced: false,
    };
    const localAnalytics = computeStudyAnalytics({
      chapters,
      questions,
      masteryRecords: localMap,
      examRecords: [fakeExam],
      days: 14,
      nowMs,
      tzOffsetMinutes: 480,
    });
    const todayBucket = localAnalytics.heatmap[localAnalytics.heatmap.length - 1]!;
    expect(todayBucket.date).toBe('2026-05-10');
    // Snapshot-only map counts at most 1 per card (never dumps historical attempts: 3 onto a single day!)
    expect(todayBucket.count).toBe(5); // 1 snapshot practice + 4 unsynced exam questions
    expect(todayBucket.level).toBe(2);
    expect(localAnalytics.streak.averageExamScorePercent).toBe(75);
  });

  it('3. Global cross-chapter search & deduplicated formula handbook with Markdown export', () => {
    const chapters = makeTestChapters();
    const notesByChapter = makeTestNotes();
    const questions = makeTestQuestions().filter((q) => q.id !== 'q1_dup');

    const index = buildCourseGlobalIndex({
      courseId: 'crs_test',
      chapters,
      notesByChapterId: notesByChapter,
      questions,
    });
    expect(index.counts.formula).toBe(3);
    expect(index.counts.concept).toBe(3); // 2 concepts + 1 derivation
    expect(index.counts.pitfall).toBe(2);
    expect(index.counts.question).toBe(6);

    // Search across chapters for formula by LaTeX / name
    const fRes = searchCourseGlobal(index, '佩亚诺');
    expect(fRes.totalHits).toBeGreaterThanOrEqual(2);
    expect(fRes.hits[0]!.kind).toBe('formula');
    expect(fRes.hits[0]!.tab).toBe('reader');
    expect(fRes.hits[0]!.targetId).toBe('f_2_taylor');
    expect(fRes.hits[0]!.citations[0]?.page).toBe(5);

    // Search question by sourceNumber ("3-1") AND by userNote ("闭区间端点")
    const qNumRes = searchCourseGlobal(index, '3-1', { kinds: ['question'] });
    expect(qNumRes.hits[0]!.targetId).toBe('q5');
    expect(qNumRes.hits[0]!.tab).toBe('quiz');
    expect(qNumRes.hits[0]!.citations[0]?.page).toBe(7);

    const noteRes = searchCourseGlobal(index, '闭区间端点');
    expect(noteRes.hits.some((h) => h.targetId === 'q5' && h.matchedField === 'userNote')).toBe(
      true,
    );

    // Search derivation & pitfall
    const derivRes = searchCourseGlobal(index, '柯西中值定理辅助函数');
    expect(derivRes.hits[0]!.kind).toBe('concept');
    expect(derivRes.hits[0]!.subKind).toBe('derivation');

    const pitRes = searchCourseGlobal(index, '震荡项', { kinds: ['pitfall'] });
    expect(pitRes.hits).toHaveLength(1);
    expect(pitRes.hits[0]!.chapterId).toBe('ch_02');

    // Empty query returns counts + quick preview
    const emptyRes = searchCourseGlobal(index, '   ');
    expect(emptyRes.hits).toEqual([]);
    expect(emptyRes.counts.total).toBe(index.counts.total);
    expect(emptyRes.preview && emptyRes.preview.length).toBeGreaterThan(0);

    // Formula handbook: deduplicates identical (name + normalized LaTeX) across ch_01 & ch_02!
    const handbook = collectCourseFormulaHandbook(chapters, notesByChapter);
    expect(handbook.totalRawFormulas).toBe(3);
    expect(handbook.totalUniqueFormulas).toBe(2);
    expect(handbook.dedupedCount).toBe(1);
    expect(handbook.chapters).toHaveLength(2);
    const lagrange = handbook.formulas.find((f) => f.name === '拉格朗日中值公式')!;
    expect(lagrange.alsoInChapters?.map((c) => c.chapterId)).toEqual(['ch_02']);
    expect(lagrange.citations.map((c) => c.page)).toEqual([2, 4]);

    const handbookMd = exportFormulaHandbookMarkdown({
      courseTitle: '高等数学',
      handbook,
      exportedAt: '2026-05-10',
    });
    expect(handbookMd).toContain('# 高等数学 · 全书公式速查手账');
    expect(handbookMd).toContain('带佩亚诺余项的泰勒公式');
    expect(handbookMd).toContain('$$');
    expect(handbookMd).toContain('已去重合并 1 条重复公式');
  });

  it('4. Service persistence: exam submit + atomic SM-2 mastery sync + delete + global analytics cache + bundle privacy (exams.jsonl excluded by default)', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 导数讲义', page: 1, level: 0 },
        { title: '第二章 积分习题', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 导数讲义', size: 16, bold: true },
            { text: "导数定义与拉格朗日中值定理：(f(b)-f(a))/(b-a)=f'(xi)。", size: 11 },
          ],
        },
        {
          lines: [
            { text: '习题2-1 计算定积分 int_0^1 x dx。', size: 11 },
            { text: '答：1/2', size: 11 },
            { text: '习题2-2 求函数 y=x^2 的导数。', size: 11 },
            { text: '答：2x', size: 11 },
          ],
        },
      ],
    });

    const course = await svc.createCourse({
      title: 'v0.6 服务全链路测试课',
      files: [
        {
          name: 'sprint.pdf',
          kind: 'pdf',
          buffer: pdfBuf,
          exercisePageRanges: [{ start: 2, end: 2 }],
        },
      ],
    });
    await svc.ingestCourse(course.id);
    const job = await svc.startBuildJob(course.id, {
      mode: 'full',
      useMock: true,
      awaitCompletion: true,
    });
    expect(job.status).toBe('completed');

    // Generate mock exam via service & submit with syncMastery=true
    const paper = await svc.generateMockExam(course.id, { count: 4, seed: 'svc-exam-1' });
    expect(paper.questionCount).toBe(4);

    const submittedAt = '2026-05-10T08:00:00.000Z';
    const submitRes = await svc.submitExamSession(course.id, {
      paper,
      responses: [
        {
          questionId: paper.questions[0]!.questionId,
          userAnswer: paper.questions[0]!.answer,
          manualOutcome: 'correct',
        },
        {
          questionId: paper.questions[1]!.questionId,
          userAnswer: '部分',
          manualOutcome: 'partial',
        },
        { questionId: paper.questions[2]!.questionId, userAnswer: '错', manualOutcome: 'wrong' },
        { questionId: paper.questions[3]!.questionId, userAnswer: '' }, // unanswered -> untouched!
      ],
      startedAt: '2026-05-10T07:45:00.000Z',
      submittedAt,
      syncMastery: true,
    });
    expect(submitRes.syncedMasteryCount).toBe(3); // unanswered skipped
    expect(submitRes.record.masterySynced).toBe(true);
    expect(submitRes.masterySummary?.mastered).toBe(1);
    expect(submitRes.masterySummary?.review).toBe(1);
    expect(submitRes.masterySummary?.wrong).toBe(1);

    const masteryAfter = await svc.getCourseMastery(course.id);
    expect(masteryAfter.items[paper.questions[0]!.questionId]?.status).toBe('mastered');
    expect(masteryAfter.items[paper.questions[0]!.questionId]?.nextReviewAt).toBeTruthy();
    expect(masteryAfter.items[paper.questions[1]!.questionId]?.status).toBe('review');
    expect(masteryAfter.items[paper.questions[2]!.questionId]?.status).toBe('wrong');
    expect(masteryAfter.items[paper.questions[3]!.questionId]).toBeUndefined();

    // History listing + global analytics + course analytics
    const history = await svc.listExamSessions(course.id);
    expect(history).toHaveLength(1);
    expect(history[0]!.id).toBe(submitRes.record.id);

    const courseAnalytics = await svc.getCourseStudyAnalytics(course.id, {
      nowMs: Date.parse('2026-05-10T10:00:00.000Z'),
      tzOffsetMinutes: 480,
    });
    // Synced exam should NOT double-count 3 mastery writes + 3 exam questions as 6!
    expect(courseAnalytics.streak.totalAttempts).toBe(3);
    expect(courseAnalytics.streak.totalExamSessions).toBe(1);

    const global1 = await svc.getGlobalStudyAnalytics({
      nowMs: Date.parse('2026-05-10T10:00:00.000Z'),
      tzOffsetMinutes: 480,
    });
    expect(global1.streak.totalAttempts).toBe(3);
    expect(global1.streak.totalExamSessions).toBe(1);

    // Course bundle privacy: default export MUST NOT leak exams.jsonl!
    const privBundle = await svc.exportCourseBundle(course.id);
    try {
      const zip = await openZipArchive(privBundle.tempZipPath);
      try {
        expect(zip.getEntry('exams.jsonl')).toBeUndefined();
        expect(zip.getEntry('mastery.jsonl')).toBeUndefined();
      } finally {
        await zip.close();
      }
    } finally {
      await privBundle.cleanup();
    }

    // Opt-in includeMastery=true packages exams.jsonl and restores it on import with rewritten courseId!
    let importedCourseId = '';
    const fullBundle = await svc.exportCourseBundle(course.id, { includeMastery: true });
    try {
      const zip = await openZipArchive(fullBundle.tempZipPath);
      try {
        expect(zip.getEntry('exams.jsonl')).toBeDefined();
      } finally {
        await zip.close();
      }
      const imported = await svc.importCourseBundle(fullBundle.tempZipPath, {
        titleOverride: '导入含模考记录课',
      });
      importedCourseId = imported.course.id;
      expect(imported.stats.importedExamCount).toBe(1);
      const importedExams = await svc.listExamSessions(imported.course.id);
      expect(importedExams).toHaveLength(1);
      expect(importedExams[0]!.courseId).toBe(imported.course.id);
    } finally {
      await fullBundle.cleanup();
    }

    // Global analytics aggregates across both original & imported courses (2 exam sessions total)
    const globalBoth = await svc.getGlobalStudyAnalytics({
      nowMs: Date.parse('2026-05-10T10:00:00.000Z'),
      tzOffsetMinutes: 480,
    });
    expect(globalBoth.streak.totalExamSessions).toBe(2);

    // Delete single exam session cleanly from original course -> global drops to 1
    expect(await svc.deleteExamSession(course.id, submitRes.record.id)).toBe(true);
    expect(await svc.deleteExamSession(course.id, submitRes.record.id)).toBe(false);
    expect(await svc.listExamSessions(course.id)).toHaveLength(0);

    const globalAfterDeleteOne = await svc.getGlobalStudyAnalytics({
      nowMs: Date.parse('2026-05-10T10:00:00.000Z'),
      tzOffsetMinutes: 480,
    });
    expect(globalAfterDeleteOne.streak.totalExamSessions).toBe(1);

    // Delete imported course -> global drops to 0 (cache invalidated cleanly)
    await svc.deleteCourse(importedCourseId);
    const global2 = await svc.getGlobalStudyAnalytics({
      nowMs: Date.parse('2026-05-10T10:00:00.000Z'),
      tzOffsetMinutes: 480,
    });
    expect(global2.streak.totalExamSessions).toBe(0);
  });

  it('5. Same-concept variant generation (API mock + dedup + questions-extra persistence + Anki refresh) AND zero-API question_variant bridge task', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 微分基础', page: 1, level: 0 },
        { title: '第二章 课后习题', page: 2, level: 0 },
      ],
      pages: [
        { lines: [{ text: '第一章 微分基础：导数定义与链式法则。', size: 12 }] },
        {
          lines: [
            { text: '习题2-1 求函数 y = x^3 + 2x 的导数。', size: 11 },
            { text: '答：3x^2 + 2', size: 11 },
          ],
        },
      ],
    });

    const course = await svc.createCourse({
      title: '变式出题与桥接测试课',
      files: [
        {
          name: 'variants.pdf',
          kind: 'pdf',
          buffer: pdfBuf,
          exercisePageRanges: [{ start: 2, end: 2 }],
        },
      ],
    });
    await svc.ingestCourse(course.id);
    await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });

    const exQuestions = await svc.getCourseQuestions(course.id, { chapterId: 'ch_02' });
    const srcQ = exQuestions[0]!;
    expect(srcQ.sourceNumber).toBe('习题2-1');
    await svc.updateQuestionOverride(course.id, srcQ.id, {
      userNote: '经常把常数项求导写错，需重点练习多项式求导。',
    });

    const ankiBefore = (await svc.getCourseAnkiCards(course.id)).length;

    // 5a. API mode (useMock: true) -> persists into questions-extra/, marks variantOfQuestionId/variantOfLabel,
    //     classified as 'ai_generated' even in exercise chapter, and refreshes Anki flashcards!
    const varRes = await svc.generateQuestionVariants(course.id, srcQ.id, {
      count: 2,
      useMock: true,
    });
    expect(varRes.added).toHaveLength(2);
    for (const v of varRes.added) {
      expect(v.variantOfQuestionId).toBe(srcQ.id);
      expect(v.variantOfLabel).toBe('习题2-1');
      expect(v.sourceNumber).toBeUndefined();
      expect(resolveQuestionOrigin(v, 'exercise')).toBe('ai_generated');
    }

    const extraArt = await svc.store.loadChapterExtraQuestions(course.id, 'ch_02');
    expect(extraArt?.questions.length).toBe(2);
    const ankiAfter = (await svc.getCourseAnkiCards(course.id)).length;
    expect(ankiAfter).toBeGreaterThan(ankiBefore);

    // Invalid count rejected with ValidationError
    await expect(
      svc.generateQuestionVariants(course.id, srcQ.id, { count: 4 as 3, useMock: true }),
    ).rejects.toThrow(ValidationError);

    // Demo course rejected with ReadOnlyCourseError
    await svc.ensureDemoCourse();
    const demoQs = await svc.getCourseQuestions(DEMO_COURSE_ID);
    await expect(
      svc.generateQuestionVariants(DEMO_COURSE_ID, demoQs[0]!.id, { count: 1, useMock: true }),
    ).rejects.toThrow(ReadOnlyCourseError);

    // Readonly demo service rejects mutation with ReadOnlyDemoError and blocks non-demo search/analytics/formulas
    const roSvc = new CourseNotesService({ dataDir: path.join(dir, 'data'), readOnly: true });
    await expect(
      roSvc.generateQuestionVariants(course.id, srcQ.id, { count: 1, useMock: true }),
    ).rejects.toThrow(ReadOnlyDemoError);
    await expect(roSvc.searchCourse(course.id, '导数')).rejects.toThrow(ReadOnlyDemoError);
    await expect(roSvc.getCourseFormulaHandbook(course.id)).rejects.toThrow(ReadOnlyDemoError);
    await expect(roSvc.getCourseStudyAnalytics(course.id)).rejects.toThrow(ReadOnlyDemoError);
    await expect(roSvc.listExamSessions(course.id)).rejects.toThrow(ReadOnlyDemoError);
    const roDemoSearch = await roSvc.searchCourse(DEMO_COURSE_ID, '拉格朗日');
    expect(roDemoSearch.totalHits).toBeGreaterThanOrEqual(1);

    // 5b. Zero-API Bridge 5th task: question_variant:<questionId>
    expect(parseBridgeTaskId(`question_variant:${srcQ.id}`)).toEqual({
      kind: 'question_variant',
      questionId: srcQ.id,
      canonicalId: `question_variant:${srcQ.id}`,
    });
    expect(parseBridgeTaskId(`question_variant:${srcQ.id}:c3`)).toEqual({
      kind: 'question_variant',
      questionId: srcQ.id,
      variantCount: 3,
      canonicalId: `question_variant:${srcQ.id}:c3`,
    });

    // Default bridge task queue MUST NOT be polluted by on-demand question_variant tasks!
    const defaultQueue = await svc.listBridgeTasks(course.id);
    expect(defaultQueue.tasks.some((t) => t.kind === 'question_variant')).toBe(false);

    // Explicit kinds: ['question_variant'] surfaces variant tasks cleanly
    const varQueue = await svc.listBridgeTasks(course.id, {
      kinds: ['question_variant'],
      includeCompleted: true,
    });
    expect(varQueue.tasks.some((t) => t.taskId === `question_variant:${srcQ.id}`)).toBe(true);
    expect(varQueue.tasks.find((t) => t.taskId === `question_variant:${srcQ.id}`)?.status).toBe(
      'completed',
    );

    // Export bridge prompt includes source stem & userNote
    const exported = await svc.exportBridgeTask(course.id, `question_variant:${srcQ.id}:c2`);
    expect(exported.kind).toBe('question_variant');
    expect(exported.userPrompt).toContain('习题2-1');
    expect(exported.userPrompt).toContain('经常把常数项求导写错');

    // Duplicate-only bridge import MUST be rejected with ValidationError
    await expect(
      svc.importBridgeResult(course.id, `question_variant:${srcQ.id}`, {
        rawText: JSON.stringify({
          questions: [
            {
              type: srcQ.type,
              difficulty: srcQ.difficulty,
              stem: srcQ.stem,
              answer: srcQ.answer,
              explanation: srcQ.explanation,
              refs: ['P2'],
            },
          ],
        }),
      }),
    ).rejects.toThrow(ValidationError);

    // Fresh non-duplicate bridge variant import succeeds and appends to questions-extra/
    const imp = await svc.importBridgeResult(course.id, `question_variant:${srcQ.id}:c2`, {
      providerLabel: 'claude-sub-variant',
      expectedSnapshotHash: exported.snapshotHash,
      rawText:
        '```json\n' +
        JSON.stringify({
          questions: [
            {
              type: 'calculation',
              difficulty: 'medium',
              stem: '【桥接变式】求函数 $g(t) = 4t^3 - 5t + 9$ 的导数，并验证常数项导数为零。',
              answer: "$g'(t) = 12t^2 - 5$",
              explanation: '逐项求导，常数 9 的导数为 0，得 $12t^2 - 5$。',
              refs: ['P2'],
            },
          ],
        }) +
        '\n```',
    });
    expect(imp.kind).toBe('question_variant');
    expect(imp.details.questionCount).toBe(1);

    const extraAfterBridge = await svc.store.loadChapterExtraQuestions(course.id, 'ch_02');
    expect(extraAfterBridge?.questions.length).toBe(3);
    const bridgeVar = extraAfterBridge!.questions[2]!;
    expect(bridgeVar.variantOfQuestionId).toBe(srcQ.id);
    expect(bridgeVar.variantOfLabel).toBe('习题2-1');
    expect(resolveQuestionOrigin(bridgeVar, 'exercise')).toBe('ai_generated');

    // Backward compatibility: legacy question JSON without variantOfQuestionId / variantOfLabel parses cleanly
    const legacyParsed = QuestionSchema.parse({
      id: 'legacy_q1',
      courseId: 'crs_old',
      chapterId: 'ch_01',
      type: 'short_answer',
      difficulty: 'easy',
      stem: '旧版题干',
      answer: '旧版答案',
      explanation: '旧版解析',
      citations: [],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'legacy_hash',
    });
    expect(legacyParsed.variantOfQuestionId).toBeUndefined();
    expect(legacyParsed.variantOfLabel).toBeUndefined();
  });

  it('6. Dual-model audit P0/P1/P2 regressions: exam grading confirmation, choice/fill-blank/math normalization, typeMix strict quotas, seed determinism & math-preserving dedupe', () => {
    const chapters = makeTestChapters();

    // P0: Subjective & low-confidence fill-blank MUST return pending_review (0 points, NOT 50% partial or 100% mastered)
    const subjPaper = generateMockExamPaper({
      courseId: 'crs_audit',
      chapters,
      questions: [
        {
          id: 'qa_subj',
          courseId: 'crs_audit',
          chapterId: 'ch_01',
          type: 'short_answer',
          difficulty: 'medium',
          stem: '证明闭区间连续函数必有最大值。',
          answer: '由有界性与确界原理可得',
          explanation: '解析步骤',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'h_qa_subj',
        },
        {
          id: 'qa_long_fill',
          courseId: 'crs_audit',
          chapterId: 'ch_01',
          type: 'fill_blank',
          difficulty: 'medium',
          stem: '完整叙述牛顿莱布尼茨公式的条件与结论______。',
          answer:
            '若函数在闭区间上连续且存在原函数则定积分等于原函数在区间端点处的增量之差且与分法无关',
          explanation: '长参考填空',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'h_qa_long',
        },
        {
          id: 'qa_calc_exact',
          courseId: 'crs_audit',
          chapterId: 'ch_02',
          type: 'calculation',
          difficulty: 'hard',
          stem: '推导并计算结果。',
          answer: '42',
          explanation: '推导步骤',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'h_qa_calc',
        },
      ],
      count: 3,
      seed: 'p0-confirm-seed',
    });

    const unconfirmed = gradeExamSubmission(subjPaper, [
      { questionId: 'qa_subj', userAnswer: '完全不会瞎写一通' },
      { questionId: 'qa_long_fill', userAnswer: 'asdf' },
      { questionId: 'qa_calc_exact', userAnswer: '42' }, // exact conclusion match on subjective still needs manual review!
    ]);
    expect(unconfirmed.pendingReviewCount).toBe(3);
    expect(unconfirmed.earnedPoints).toBe(0);
    for (const r of unconfirmed.results) {
      expect(r.outcome).toBe('pending_review');
      expect(r.needsManualReview).toBe(true);
      expect(r.earnedPoints).toBe(0);
      expect(mapExamOutcomeToMastery(r.outcome)).toBeNull();
    }

    // P1: Choice answer normalization (multi-choice with option body "A. 甲，B. 乙", NFKC, $, 【】, 。, 和/与)
    expect(extractChoiceLetters('A. 甲，B. 乙')).toEqual(['A', 'B']);
    expect(
      gradeChoiceAnswer({ answer: 'A. 甲，B. 乙', options: ['A. 甲', 'B. 乙', 'C. 丙'] }, 'A. 甲'),
    ).toBe(false);
    const multiSuggestSingle = suggestExamQuestionOutcome(
      { type: 'choice', answer: 'A. 甲，B. 乙', options: ['A. 甲', 'B. 乙', 'C. 丙'] },
      'A',
    );
    expect(multiSuggestSingle.outcome).toBe('partial');
    const multiSuggestBoth = suggestExamQuestionOutcome(
      { type: 'choice', answer: 'A. 甲，B. 乙', options: ['A. 甲', 'B. 乙', 'C. 丙'] },
      'A和B',
    );
    expect(multiSuggestBoth.outcome).toBe('correct');
    for (const variant of ['A。', '$A$', 'Ａ', '【A】', '(A)']) {
      expect(
        suggestExamQuestionOutcome(
          { type: 'choice', answer: 'A', options: ['A. 1', 'B. 2'] },
          variant,
        ).outcome,
      ).toBe('correct');
    }
    expect(
      suggestExamQuestionOutcome(
        { type: 'choice', answer: 'A, C', options: ['A. 1', 'B. 2', 'C. 3'] },
        'AC。',
      ).outcome,
    ).toBe('correct');

    // P1 & P2: Fill-blank Unicode minus, braces, \dfrac, rounding, zero tolerance, complex LaTeX pending_review, multi-blank ratio & unordered roots
    expect(suggestExamQuestionOutcome({ type: 'fill_blank', answer: '-2' }, '−2').outcome).toBe(
      'correct',
    );
    expect(
      suggestExamQuestionOutcome({ type: 'fill_blank', answer: '$x^{2}$' }, 'x^2').outcome,
    ).toBe('correct');
    expect(
      suggestExamQuestionOutcome({ type: 'fill_blank', answer: '$\\dfrac{1}{2}$' }, '0.5').outcome,
    ).toBe('correct');
    expect(
      suggestExamQuestionOutcome({ type: 'fill_blank', answer: '$\\frac{1}{3}$' }, '0.333').outcome,
    ).toBe('correct');
    // Reference 0 MUST reject 0.0000005 (not fooled by loose 1e-6 absolute tolerance)
    expect(
      suggestExamQuestionOutcome({ type: 'fill_blank', answer: '0' }, '0.0000005').outcome,
    ).toBe('wrong');
    // Unverified complex LaTeX expression -> pending_review (NOT auto-wrong!)
    expect(
      suggestExamQuestionOutcome({ type: 'fill_blank', answer: '$\\sin^2 x + \\cos^2 x$' }, '$1$')
        .outcome,
    ).toBe('pending_review');
    // Multi-blank unordered roots (`1; 2` vs `2; 1`) and proportional partial credit (1/5 vs 4/5)
    expect(suggestExamQuestionOutcome({ type: 'fill_blank', answer: '1; 2' }, '2; 1').outcome).toBe(
      'correct',
    );
    const mbPaper = generateMockExamPaper({
      courseId: 'crs_mb',
      questions: [
        {
          id: 'q_mb',
          courseId: 'crs_mb',
          chapterId: 'ch_01',
          type: 'fill_blank',
          difficulty: 'medium',
          stem: '依次填 5 个空',
          answer: '1; 2; 3; 4; 5',
          explanation: '五空题',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'h_q_mb',
        },
      ],
      pointsByType: { fill_blank: 10 },
      count: 1,
      seed: 'mb-seed',
    });
    const oneOfFive = gradeExamSubmission(mbPaper, [
      { questionId: 'q_mb', userAnswer: '1; 9; 9; 9; 9' },
    ]);
    const fourOfFive = gradeExamSubmission(mbPaper, [
      { questionId: 'q_mb', userAnswer: '1; 2; 3; 4; 9' },
    ]);
    expect(oneOfFive.earnedPoints).toBe(2); // 1/5 of 10
    expect(fourOfFive.earnedPoints).toBe(8); // 4/5 of 10

    // P1: Math-preserving dedupeHash & exam dedupe MUST NOT collide `\frac{1}{23}` vs `\frac{12}{3}` or `f(x)` vs `fx`
    const h1 = computeQuestionDedupeHash('计算 $\\frac{1}{23}$ 的值');
    const h2 = computeQuestionDedupeHash('计算 $\\frac{12}{3}$ 的值');
    expect(h1).not.toBe(h2);
    expect(computeQuestionDedupeHash('求 f(x)')).not.toBe(computeQuestionDedupeHash('求 fx'));
    const mathDistinctPaper = generateMockExamPaper({
      courseId: 'crs_math',
      questions: [
        {
          id: 'qm1',
          courseId: 'crs_math',
          chapterId: 'ch_01',
          type: 'fill_blank',
          difficulty: 'easy',
          stem: '计算 $\\frac{1}{23}$ 的值',
          answer: '1/23',
          explanation: 'e',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'colliding_legacy_hash',
        },
        {
          id: 'qm2',
          courseId: 'crs_math',
          chapterId: 'ch_01',
          type: 'fill_blank',
          difficulty: 'easy',
          stem: '计算 $\\frac{12}{3}$ 的值',
          answer: '4',
          explanation: 'e',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'colliding_legacy_hash',
        },
      ],
      count: 2,
      seed: 'no-collide',
    });
    expect(mathDistinctPaper.questionCount).toBe(2);

    // P1: Strict typeMix quotas (0 quota NEVER backfilled; oversized mix proportionally scaled without starving tail types)
    const poolQs = makeTestQuestions().filter((q) => q.id !== 'q1_dup');
    const zeroQuotaPaper = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions: poolQs,
      typeMix: { choice: 5, fill_blank: 0 },
      seed: 'zero-quota',
    });
    expect(zeroQuotaPaper.questions.every((q) => q.type === 'choice')).toBe(true);
    expect(zeroQuotaPaper.shortfallByType?.choice).toBe(2); // 3 choices available < 5 requested

    // P2: Seed determinism independent of input array order, whitespace chapterIds ignored, paperId reflects duration/points
    const fwd = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions: poolQs,
      count: 4,
      chapterIds: ['   '],
      seed: 'order-indep',
      durationMinutes: 30,
    });
    const rev = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions: [...poolQs].reverse(),
      count: 4,
      seed: 'order-indep',
      durationMinutes: 30,
    });
    const diffDur = generateMockExamPaper({
      courseId: 'crs_test',
      chapters,
      questions: poolQs,
      count: 4,
      seed: 'order-indep',
      durationMinutes: 90,
    });
    expect(fwd.questionCount).toBe(4);
    expect(fwd.questions.map((q) => q.questionId)).toEqual(rev.questions.map((q) => q.questionId));
    expect(fwd.id).toBe(rev.id);
    expect(fwd.id).not.toBe(diffDur.id);

    // P2: ExamLogRecordSchema enforces safe examId === record.id
    expect(
      ExamLogRecordSchema.safeParse({
        op: 'add',
        examId: 'exam_other',
        record: unconfirmed.record,
        at: unconfirmed.record.submittedAt,
      }).success,
    ).toBe(false);
  });

  it('7. Dual-model audit P0/P1/P2 regressions: compaction-proof study-activity.jsonl, DST IANA timezone, invalid calendar date rejection, Beta-shrunk weak chapters, search & formula handbook precision', async () => {
    // P1: IANA DST-accurate date key (America/New_York winter 2026-01-15T04:30:00Z is Jan 14 EST, NOT Jan 15 EDT!)
    expect(
      formatLocalDateKey(Date.parse('2026-01-15T04:30:00.000Z'), -240, 'America/New_York'),
    ).toBe('2026-01-14');
    expect(
      formatLocalDateKey(Date.parse('2026-07-15T04:30:00.000Z'), -240, 'America/New_York'),
    ).toBe('2026-07-15');

    // P1/P2: Bare date preserved without UTC shift, Feb 30 rejected, future events ignored, 0-answered exam excluded from check-in & avg score
    const chapters = makeTestChapters();
    const questions = makeTestQuestions().filter((q) => q.id !== 'q1_dup');
    const nowMs = Date.parse('2026-05-10T15:00:00.000Z');
    const anRes = computeStudyAnalytics({
      chapters,
      questions,
      masteryRecords: [
        // Missing `at`, bare date in updatedAt -> kept as 2026-05-10 even under UTC-5 (-300)!
        { op: 'set', questionId: 'q1', chapterId: 'ch_01', entry: { updatedAt: '2026-05-10' } },
        // Invalid calendar date Feb 30 -> rejected!
        { op: 'set', questionId: 'q2', chapterId: 'ch_01', at: '2026-02-30T16:30:00.000Z' },
        // Future timestamp -> filtered out!
        { op: 'set', questionId: 'q3', chapterId: 'ch_02', at: '2027-01-01T10:00:00.000Z' },
      ],
      examRecords: [
        // 0-answered blank exam -> must NOT pull down avg score or count as studied check-in
        {
          id: 'exam_blank',
          courseId: 'crs_test',
          title: '空白卷',
          startedAt: '2026-05-09T10:00:00.000Z',
          submittedAt: '2026-05-09T10:05:00.000Z',
          elapsedSec: 300,
          totalQuestions: 5,
          answeredCount: 0,
          correctCount: 0,
          partialCount: 0,
          wrongCount: 0,
          unansweredCount: 5,
          totalPoints: 25,
          earnedPoints: 0,
          scorePercent: 0,
          accuracy: 0,
          chapterScores: [],
          weakChapterIds: [],
          results: [],
          masterySynced: false,
        },
      ],
      days: 14,
      nowMs,
      tzOffsetMinutes: -300,
    });
    expect(anRes.streak.totalAttempts).toBe(1);
    expect(anRes.streak.studiedToday).toBe(true);
    expect(anRes.streak.activeDays).toBe(1); // May 9 blank exam does NOT count as active day
    expect(anRes.streak.averageExamScorePercent).toBeNull();
    expect(anRes.streak.lastStudiedAt).not.toContain('2027-01-01');

    // P1: Unrelated practice 500ms before a synced 10-question exam MUST NOT zero out the exam!
    const nonOverlapAn = computeStudyAnalytics({
      chapters,
      questions,
      masteryRecords: [
        {
          op: 'set',
          questionId: 'q_unrelated',
          chapterId: 'ch_01',
          at: '2026-05-10T10:00:00.000Z',
        },
      ],
      examRecords: [
        {
          id: 'exam_10q',
          courseId: 'crs_test',
          title: '10题模考',
          startedAt: '2026-05-10T09:30:00.000Z',
          submittedAt: '2026-05-10T10:00:00.500Z',
          elapsedSec: 1800,
          totalQuestions: 10,
          answeredCount: 10,
          correctCount: 8,
          partialCount: 0,
          wrongCount: 2,
          unansweredCount: 0,
          totalPoints: 50,
          earnedPoints: 40,
          scorePercent: 80,
          accuracy: 0.8,
          chapterScores: [],
          weakChapterIds: [],
          results: [],
          masterySynced: true,
        },
      ],
      days: 7,
      nowMs,
      tzOffsetMinutes: 0,
    });
    expect(nonOverlapAn.streak.totalAttempts).toBe(11);

    // P1: Weak chapter Beta shrinkage (10/20 wrong MUST outrank 1/1 wrong; purely unpracticed chapter excluded from weakChapters; suggestedExamCount <= totalQuestions)
    const chA: Chapter = { ...chapters[0]!, id: 'ch_small', index: 1, title: '小样本章(1题错1)' };
    const chB: Chapter = { ...chapters[1]!, id: 'ch_large', index: 2, title: '大样本章(20题错10)' };
    const chC: Chapter = {
      ...chapters[2]!,
      id: 'ch_unpracticed',
      index: 3,
      title: '未练章(1题未练)',
    };
    const qsWeak: Question[] = [
      { ...questions[0]!, id: 'qs_a1', chapterId: 'ch_small', dedupeHash: 'hs_a1' },
      ...Array.from({ length: 20 }, (_, i) => ({
        ...questions[0]!,
        id: `qs_b${i}`,
        chapterId: 'ch_large',
        dedupeHash: `hs_b${i}`,
      })),
      { ...questions[0]!, id: 'qs_c1', chapterId: 'ch_unpracticed', dedupeHash: 'hs_c1' },
    ];
    const mWeak: Record<string, QuestionMasteryEntry> = {
      qs_a1: {
        questionId: 'qs_a1',
        chapterId: 'ch_small',
        dedupeHash: 'hs_a1',
        status: 'wrong',
        attempts: 1,
        updatedAt: '2026-05-10T10:00:00.000Z',
      },
    };
    for (let i = 0; i < 20; i++) {
      mWeak[`qs_b${i}`] = {
        questionId: `qs_b${i}`,
        chapterId: 'ch_large',
        dedupeHash: `hs_b${i}`,
        status: i < 10 ? 'wrong' : 'mastered',
        attempts: 1,
        updatedAt: '2026-05-10T10:00:00.000Z',
      };
    }
    const weakDiag = computeStudyAnalytics({
      chapters: [chA, chB, chC],
      questions: qsWeak,
      masteryRecords: mWeak,
      nowMs,
      tzOffsetMinutes: 0,
    });
    expect(weakDiag.weakChapters.map((c) => c.chapterId)).toEqual(['ch_large', 'ch_small']);
    expect(weakDiag.weakChapters.some((c) => c.chapterId === 'ch_unpracticed')).toBe(false);
    expect(weakDiag.unpracticedChapters.map((c) => c.chapterId)).toEqual(['ch_unpracticed']);
    expect(weakDiag.chapters.find((c) => c.chapterId === 'ch_small')?.suggestedExamCount).toBe(1);

    // P0: study-activity.jsonl survives mastery.jsonl 400+ compaction without losing historical streak days!
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [{ title: '第一章 压测', page: 1, level: 0 }],
      pages: [{ lines: [{ text: '第一章 压测内容：导数与极限。', size: 12 }] }],
    });
    const course = await svc.createCourse({
      title: '压缩历史保留课',
      files: [{ name: 'comp.pdf', kind: 'pdf', buffer: pdfBuf }],
    });
    await svc.ingestCourse(course.id);
    await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });
    const cQs = await svc.getCourseQuestions(course.id);
    const qTarget = cQs[0]!;
    // Record 3 consecutive days of practice
    await svc.setQuestionMastery(course.id, {
      questionId: qTarget.id,
      status: 'wrong',
      nowIso: '2026-05-08T10:00:00.000Z',
    });
    await svc.setQuestionMastery(course.id, {
      questionId: qTarget.id,
      status: 'review',
      nowIso: '2026-05-09T10:00:00.000Z',
    });
    await svc.setQuestionMastery(course.id, {
      questionId: qTarget.id,
      status: 'mastered',
      nowIso: '2026-05-10T10:00:00.000Z',
    });
    // Force mastery.jsonl compaction (replaces mastery.jsonl with 1 single snapshot line!)
    const curMastery = await svc.getCourseMastery(course.id);
    await svc.store.compactCourseMastery(course.id, curMastery.items);
    const afterCompact = await svc.getCourseStudyAnalytics(course.id, {
      nowMs: Date.parse('2026-05-10T12:00:00.000Z'),
      tzOffsetMinutes: 0,
    });
    expect(afterCompact.streak.activeDays).toBe(3);
    expect(afterCompact.streak.currentStreak).toBe(3);
    expect(afterCompact.streak.longestStreak).toBe(3);
    expect(afterCompact.streak.totalAttempts).toBe(3);

    // P1/P2: Formula handbook case-sensitivity (F(x) != f(x), \Gamma != \gamma), conditions preserved, confidence upgraded, chapter membership & citationChapters accurate
    const notesCase = makeTestNotes();
    const ch1Notes = notesCase.get('ch_01')!;
    const ch2Notes = notesCase.get('ch_02')!;
    ch1Notes.formulas.push(
      {
        id: 'f_cap',
        name: '定义式',
        latex: 'F(x) = a x^2',
        variables: '分布函数',
        conditions: 'x >= 0',
        citations: [{ kind: 'pdf', label: 'p.1', sourceId: 'src_1', page: 1, confidence: 'high' }],
        inferred: true,
        confidence: 'low',
      },
      {
        id: 'f_low',
        name: '定义式',
        latex: 'f(x) = a x^2',
        variables: '密度函数',
        conditions: 'x >= 0',
        citations: [{ kind: 'pdf', label: 'p.1', sourceId: 'src_1', page: 1, confidence: 'high' }],
        inferred: false,
        confidence: 'high',
      },
      {
        id: 'f_only_dup',
        name: '共享公式',
        latex: '\\Gamma(z) = \\int_0^\\infty t^{z-1}e^{-t}dt',
        variables: 'Gamma',
        citations: [{ kind: 'pdf', label: 'p.2', sourceId: 'src_1', page: 2, confidence: 'low' }],
        inferred: true,
        confidence: 'low',
      },
    );
    ch2Notes.formulas.push(
      {
        id: 'f_cap_diff_cond',
        name: '定义式',
        latex: 'F(x) = a x^2',
        variables: '分布函数',
        conditions: 'x < 0', // different applicability condition -> MUST stay separate!
        citations: [{ kind: 'pdf', label: 'p.4', sourceId: 'src_1', page: 4, confidence: 'high' }],
        inferred: false,
        confidence: 'high',
      },
      {
        id: 'f_only_dup_official',
        name: '共享公式',
        latex: '\\Gamma(z) = \\int_0^\\infty t^{z-1}e^{-t}dt',
        variables: 'Gamma 函数完整定义',
        citations: [{ kind: 'pdf', label: 'p.5', sourceId: 'src_1', page: 5, confidence: 'high' }],
        inferred: false,
        confidence: 'high',
      },
    );
    const hbCase = collectCourseFormulaHandbook(chapters, notesCase);
    const defEntries = hbCase.formulas.filter((f) => f.name === '定义式');
    expect(defEntries).toHaveLength(3); // F(x) [x>=0], f(x) [x>=0], F(x) [x<0] all preserved!
    const sharedFormula = hbCase.formulas.find((f) => f.name === '共享公式')!;
    expect(sharedFormula.inferred).toBe(false); // upgraded from inferred:true!
    expect(sharedFormula.confidence).toBe('high'); // upgraded from low!
    // Cross-chapter membership retained in BOTH ch_01 and ch_02, with accurate citationChapters
    expect(
      hbCase.chapters
        .find((g) => g.chapterId === 'ch_02')
        ?.formulas.some((f) => f.name === '共享公式'),
    ).toBe(true);
    const p5Cite = sharedFormula.citations.find((c) => c.page === 5)!;
    expect(sharedFormula.citationChapters?.[getFormulaCitationKey(p5Cite)]).toBe('ch_02');

    // P1/P2: Search precision: `$x$` does NOT match `\xi`/`\max`/`\exp`, answer/explanation indexed, multi-term AND rejects missing term, sourceNumber snippet contains sourceNumber!
    const searchIdx = buildCourseGlobalIndex({
      courseId: 'crs_search',
      chapters,
      notesByChapterId: new Map([
        [
          'ch_01',
          {
            ...ch1Notes,
            formulas: [
              {
                id: 'f_xi',
                name: '仅含宏公式',
                latex: '\\max(\\xi, \\exp(a))',
                variables: 'a 为常数',
                citations: [],
                inferred: false,
                confidence: 'high',
              },
              {
                id: 'f_var_x',
                name: '含自变量公式',
                latex: 'y = x^2 + 1',
                variables: 'x 为自变量',
                citations: [],
                inferred: false,
                confidence: 'high',
              },
            ],
          },
        ],
      ]),
      questions,
    });
    const xHits = searchCourseGlobal(searchIdx, '$x$', { kinds: ['formula'] });
    expect(xHits.hits.map((h) => h.targetId)).toEqual(['f_var_x']);
    // Multi-term AND rejects partial nonsense
    expect(searchCourseGlobal(searchIdx, '泰勒 不存在词zzz').totalHits).toBe(0);
    // Question answer/explanation indexed ("充分非必要条件" only in q4.explanation!)
    const expHit = searchCourseGlobal(searchIdx, '充分非必要条件', { kinds: ['question'] });
    expect(expHit.hits[0]?.targetId).toBe('q4');
    // sourceNumber match snippet includes the sourceNumber itself!
    const numHit = searchCourseGlobal(searchIdx, '3-1', { kinds: ['question'] });
    expect(numHit.hits[0]?.matchedField).toBe('sourceNumber');
    expect(numHit.hits[0]?.snippet).toContain('3-1');
  });

  it('8. Dual-model audit P1/P2 regressions: variant bidirectional dedupe, retry on duplicate, type enforcement, blank rejection, inferred provenance, chained-variant block & bundle corrupt exams.jsonl resilience', async () => {
    const baseCalc: Question = {
      id: 'q_cost',
      courseId: 'crs_var',
      chapterId: 'ch_01',
      sourceNumber: '习题4-1',
      type: 'calculation',
      difficulty: 'medium',
      stem: '某工厂生产某产品的总成本函数为 $C(x) = 3x^2 - 12x + 20$，其中 $x$ 为产量，求边际成本函数以及平均成本最小时的产量。',
      answer: "$C'(x) = 6x - 12$",
      explanation: '对总成本函数求导得边际成本。',
      citations: [{ kind: 'pdf', label: 'p.1', sourceId: 'src_1', page: 1, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: computeQuestionDedupeHash(
        '某工厂生产某产品的总成本函数为 $C(x) = 3x^2 - 12x + 20$，其中 $x$ 为产量，求边际成本函数以及平均成本最小时的产量。',
      ),
    };

    // P1: Numeric-changed variant in same Chinese word-problem prose MUST BE ACCEPTED (not falsely killed by 3-gram Jaccard!)
    const numChanged = materializeQuestionVariants({
      courseId: 'crs_var',
      chapterId: 'ch_01',
      sourceQuestion: baseCalc,
      existingQuestions: [baseCalc],
      maxAccept: 2,
      parsed: {
        questions: [
          {
            type: 'calculation',
            difficulty: 'medium',
            stem: '某工厂生产某产品的总成本函数为 $C(x) = 5x^2 - 14x + 20$，其中 $x$ 为产量，求边际成本函数以及平均成本最小时的产量。',
            answer: "$C'(x) = 10x - 14$",
            explanation: '更换成本系数后重新求导。',
            refs: [],
          },
        ],
      },
    });
    expect(numChanged.added).toHaveLength(1);
    // P1: refs: [] MUST NOT inherit sourceQuestion's PDF page or inferred:false!
    expect(numChanged.added[0]!.inferred).toBe(true);
    expect(numChanged.added[0]!.citations[0]?.kind).toBe('inferred');
    expect(numChanged.added[0]!.confidence).toBe('medium');

    // P1: Zero-parameter-change synonym paraphrases MUST BE REJECTED (both math and conceptual!)
    const srcExtremum: Question = {
      ...baseCalc,
      id: 'q_ext',
      stem: '求函数 $f(x)=x^3-3x$ 的单调区间与极值。',
      answer: '极大值 2，极小值 -2',
      dedupeHash: computeQuestionDedupeHash('求函数 $f(x)=x^3-3x$ 的单调区间与极值。'),
    };
    const paraphraseMath = materializeQuestionVariants({
      courseId: 'crs_var',
      chapterId: 'ch_01',
      sourceQuestion: srcExtremum,
      existingQuestions: [srcExtremum],
      maxAccept: 2,
      parsed: {
        questions: [
          {
            type: 'calculation',
            difficulty: 'medium',
            stem: '试确定函数 $f(x)=x^3-3x$ 的增减区间以及它的极大值和极小值。',
            answer: '极大值 2，极小值 -2',
            explanation: '完全一样的题换措辞',
            refs: [],
          },
        ],
      },
    });
    expect(paraphraseMath.added).toHaveLength(0);
    expect(paraphraseMath.droppedDuplicates).toBe(1);

    const srcRolle: Question = {
      ...baseCalc,
      id: 'q_rolle',
      type: 'short_answer',
      stem: '简述罗尔定理的三个基本条件。',
      answer: '闭区间连续、开区间可导、端点值相等',
      dedupeHash: computeQuestionDedupeHash('简述罗尔定理的三个基本条件。'),
    };
    const paraphraseConcept = materializeQuestionVariants({
      courseId: 'crs_var',
      chapterId: 'ch_01',
      sourceQuestion: srcRolle,
      existingQuestions: [srcRolle],
      maxAccept: 2,
      parsed: {
        questions: [
          {
            type: 'short_answer',
            difficulty: 'medium',
            stem: '请说明罗尔定理成立所需要满足的三项基本前提。',
            answer: '闭区间连续、开区间可导、端点值相等',
            explanation: '同义改写',
            refs: [],
          },
          // Mismatched type (choice != short_answer) must be dropped!
          {
            type: 'choice',
            difficulty: 'easy',
            stem: '罗尔定理反例选择？',
            options: ['A. |x|', 'B. x^2'],
            answer: 'A',
            explanation: '题型不符',
            refs: [],
          },
        ],
      },
    });
    expect(paraphraseConcept.added).toHaveLength(0);

    // P1: Retry when attempt 1 returns verbatim duplicate, passing oversampling requestCount in userPrompt & attempt in unitKey!
    let llmCalls = 0;
    const seenUnitKeys: string[] = [];
    const seenPrompts: string[] = [];
    const stubLlm: LLMProvider = {
      name: 'stub-retry',
      modelName: 'stub',
      async completeJson(req) {
        llmCalls++;
        if (req.meta?.unitKey) seenUnitKeys.push(req.meta.unitKey);
        seenPrompts.push(req.userPrompt);
        if (llmCalls === 1) {
          // Return exact duplicate on attempt 1
          return {
            content: JSON.stringify({
              questions: [
                {
                  type: 'calculation',
                  difficulty: 'medium',
                  stem: srcExtremum.stem,
                  answer: srcExtremum.answer,
                  explanation: srcExtremum.explanation,
                  refs: [],
                },
              ],
            }),
            model: 'stub',
            finishReason: 'stop',
            inputTokens: 50,
            outputTokens: 50,
            estimatedCost: 0,
            currency: 'CNY',
          };
        }
        return {
          content: JSON.stringify({
            questions: [
              {
                type: 'calculation',
                difficulty: 'medium',
                stem: '求函数 $g(x)=2x^3-6x+5$ 的单调区间与极值。',
                answer: '极大值 9，极小值 1',
                explanation: '更换系数为 2 和 6 并加常数 5 后求导。',
                refs: [],
              },
            ],
          }),
          model: 'stub',
          finishReason: 'stop',
          inputTokens: 50,
          outputTokens: 50,
          estimatedCost: 0,
          currency: 'CNY',
        };
      },
    };
    const retryRes = await generateQuestionVariantsWithLLM({
      courseId: 'crs_var',
      chapter: makeTestChapters()[0]!,
      sourceQuestion: srcExtremum,
      modality: 'text_only',
      pureTextMode: true,
      sources: [],
      segmentMap: new Map(),
      existingQuestions: [srcExtremum],
      llm: stubLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 2048,
      count: 1,
    });
    expect(llmCalls).toBe(2);
    expect(seenUnitKeys[0]).not.toBe(seenUnitKeys[1]);
    expect(seenPrompts[0]).toContain('请生成 2 道'); // oversampling written into userPrompt!
    expect(retryRes.added).toHaveLength(1);

    // P2: Chained variant-of-variant MUST be rejected with ValidationError & server-side exam idempotency + backdating/future clock checks
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [{ title: '第一章 综合', page: 1, level: 0 }],
      pages: [{ lines: [{ text: '第一章 综合：导数与微积分基本定理。', size: 12 }] }],
    });
    const course = await svc.createCourse({
      title: '安全与幂等回归课',
      files: [{ name: 'sec.pdf', kind: 'pdf', buffer: pdfBuf }],
    });
    await svc.ingestCourse(course.id);
    await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });
    const qs = await svc.getCourseQuestions(course.id);
    const v1 = await svc.generateQuestionVariants(course.id, qs[0]!.id, {
      count: 1,
      useMock: true,
    });
    expect(v1.added).toHaveLength(1);
    // Attempting to generate a variant OF a variant MUST throw ValidationError!
    await expect(
      svc.generateQuestionVariants(course.id, v1.added[0]!.id, { count: 1, useMock: true }),
    ).rejects.toThrow(ValidationError);

    // Server-side exam idempotency + future timestamp rejection + record rejection + bundle corrupt exams.jsonl resilience
    const issued = await svc.generateMockExam(course.id, { count: 2, seed: 'idem-seed' });
    // Reject future submittedAt (> 5 min ahead)
    await expect(
      svc.submitExamSession(course.id, {
        paperId: issued.id,
        responses: issued.questions.map((q) => ({
          questionId: q.questionId,
          userAnswer: 'x',
          manualOutcome: 'wrong',
        })),
        submittedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        syncMastery: true,
      }),
    ).rejects.toThrow(ValidationError);

    // Reject client record without allowTrustedRecord
    await expect(
      svc.submitExamSession(course.id, {
        record: {
          id: 'exam_forged',
          courseId: course.id,
          title: '伪造卷',
          startedAt: new Date().toISOString(),
          submittedAt: new Date().toISOString(),
          elapsedSec: 10,
          totalQuestions: 1,
          answeredCount: 1,
          correctCount: 1,
          partialCount: 0,
          wrongCount: 0,
          unansweredCount: 0,
          totalPoints: 10,
          earnedPoints: 10,
          scorePercent: 100,
          accuracy: 1,
          chapterScores: [],
          weakChapterIds: [],
          results: [],
          masterySynced: true,
        },
        syncMastery: true,
      }),
    ).rejects.toThrow(ValidationError);

    // Submit with submissionId twice -> 2nd call replays idempotently without duplicating exam or mastery attempts!
    const subId = 'sub_idempotent_test_1';
    const firstSub = await svc.submitExamSession(course.id, {
      paperId: issued.id,
      submissionId: subId,
      responses: issued.questions.map((q) => ({
        questionId: q.questionId,
        userAnswer: 'draft',
        manualOutcome: 'wrong',
      })),
      syncMastery: true,
    });
    expect(firstSub.idempotentReplay).toBeUndefined();
    const secondSub = await svc.submitExamSession(course.id, {
      paperId: issued.id,
      submissionId: subId,
      responses: issued.questions.map((q) => ({
        questionId: q.questionId,
        userAnswer: 'draft',
        manualOutcome: 'wrong',
      })),
      syncMastery: true,
    });
    expect(secondSub.idempotentReplay).toBe(true);
    expect(secondSub.record.id).toBe(firstSub.record.id);
    expect(await svc.listExamSessions(course.id)).toHaveLength(1);

    // Verify duplicate explicit record.id under allowTrustedRecord returns 409 Conflict
    await expect(
      svc.submitExamSession(course.id, {
        record: firstSub.record,
        allowTrustedRecord: true,
        syncMastery: false,
      }),
    ).rejects.toThrow(CourseNotesError);

    // P2: Bundle import with 1 corrupted line in exams.jsonl skips bad line with warning instead of failing entire bundle!
    const expBundle = await svc.exportCourseBundle(course.id, { includeMastery: true });
    const patchedZipPath = path.join(dir, 'corrupt-exam-line.tracenote.zip');
    try {
      const zip = await openZipArchive(expBundle.tempZipPath);
      const rebuiltEntries: Array<{ name: string; data: Buffer }> = [];
      try {
        for (const ent of zip.entries) {
          if (ent.isDirectory) continue;
          let data = await zip.readEntryBuffer(ent.name);
          if (ent.name === 'exams.jsonl') {
            data = Buffer.from(`${data.toString('utf8')}{broken_json_line\n`, 'utf8');
          }
          rebuiltEntries.push({ name: ent.name, data });
        }
      } finally {
        await zip.close();
      }
      await writeZipArchiveToFile(patchedZipPath, rebuiltEntries);
      const importedRes = await svc.importCourseBundle(patchedZipPath, {
        titleOverride: '容错坏行导入测试',
      });
      expect(importedRes.stats.importedExamCount).toBe(1);
      expect(importedRes.warnings?.some((w) => w.includes('exams.jsonl'))).toBe(true);
    } finally {
      await expBundle.cleanup();
    }
  });
});

describe('v0.6.1 patch regressions — model list fetch, legacy activity backfill, locked rollback & variant labels', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetchProviderModels parses formats with dedupe/sort, blocks saved-key exfil on baseUrl change, handles 404/405 and body/timeout caps', async () => {
    const savedCfg = AppConfigSchema.parse({
      llm: {
        preset: 'custom',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-saved-models-secret-key-1234',
        model: 'saved-model',
        timeoutMs: 90_000,
      },
      vlm: null,
    });
    const origFetch = globalThis.fetch;
    try {
      let lastUrl = '';
      let lastAuth = '';
      let lastMethod = '';
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        lastUrl = String(url);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        lastAuth = String(headers.Authorization ?? '');
        lastMethod = String(init?.method ?? '');
        return new Response(
          JSON.stringify({
            data: [
              { id: 'z-model', owned_by: 'org-z' },
              { id: 'a-model' },
              { id: 'z-model', owned_by: 'other' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const okOpenAi = await fetchProviderModels({
        target: 'llm',
        draft: { baseUrl: 'https://api.example.com/v1/', apiKey: '****' },
        savedConfig: savedCfg,
      });
      expect(okOpenAi.ok).toBe(true);
      expect(okOpenAi.models).toEqual([{ id: 'a-model' }, { id: 'z-model', ownedBy: 'org-z' }]);
      expect(lastUrl).toBe('https://api.example.com/v1/models');
      expect(lastAuth).toBe('Bearer sk-saved-models-secret-key-1234');
      expect(lastMethod).toBe('GET');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify([{ id: 'm2' }, { id: 'm1' }, { id: 'm1' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;
      const arrRes = await fetchProviderModels({ target: 'llm', savedConfig: savedCfg });
      expect(arrRes.ok).toBe(true);
      expect(arrRes.models.map((m) => m.id)).toEqual(['m1', 'm2']);

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ models: [{ name: 'g-2' }, { id: 'g-1' }, { name: 'g-2' }] }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        )) as typeof fetch;
      const objRes = await fetchProviderModels({ target: 'llm', savedConfig: savedCfg });
      expect(objRes.ok).toBe(true);
      expect(objRes.models.map((m) => m.id)).toEqual(['g-1', 'g-2']);

      let fetchCalls = 0;
      globalThis.fetch = (async () => {
        fetchCalls++;
        return new Response(JSON.stringify({ data: [{ id: 'stolen' }] }), { status: 200 });
      }) as typeof fetch;
      const exfilBlank = await fetchProviderModels({
        target: 'llm',
        draft: { baseUrl: 'https://evil.example.net/v1' },
        savedConfig: savedCfg,
      });
      const exfilMasked = await fetchProviderModels({
        target: 'llm',
        draft: { baseUrl: 'https://evil.example.net/v1', apiKey: '****' },
        savedConfig: savedCfg,
      });
      const badProto = await fetchProviderModels({
        target: 'llm',
        draft: { baseUrl: 'ftp://api.example.com/v1', apiKey: 'plain-key' },
        savedConfig: savedCfg,
      });
      expect(exfilBlank.ok).toBe(false);
      expect(exfilBlank.error).toContain('重新填写');
      expect(exfilMasked.ok).toBe(false);
      expect(exfilMasked.error).toContain('重新填写');
      expect(badProto.ok).toBe(false);
      expect(badProto.error).toContain('无效 Base URL');
      expect(badProto.hint).toContain('http://');
      expect(fetchCalls).toBe(0);

      for (const status of [404, 405]) {
        globalThis.fetch = (async () => new Response('not supported', { status })) as typeof fetch;
        const unsupported = await fetchProviderModels({ target: 'llm', savedConfig: savedCfg });
        expect(unsupported.ok).toBe(false);
        expect(unsupported.hint).toContain('该服务商暂不支持自动拉取模型列表，请手动填写模型标识');
      }

      globalThis.fetch = (async () =>
        new Response('x'.repeat(2 * 1024 * 1024 + 128), { status: 200 })) as typeof fetch;
      const hugeRes = await fetchProviderModels({ target: 'llm', savedConfig: savedCfg });
      expect(hugeRes.ok).toBe(false);
      expect(hugeRes.error).toContain('2 MiB');

      globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new Error('Request timeout aborted')),
            { once: true },
          );
        })) as typeof fetch;
      const timeoutRes = await fetchProviderModels({
        target: 'llm',
        draft: { timeoutMs: 30 },
        savedConfig: savedCfg,
      });
      expect(timeoutRes.ok).toBe(false);
      expect(timeoutRes.hint).toContain('超时');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('legacy mastery.jsonl without sourceExamId + synced exams.jsonl backfill keeps 10-question exam count at 10 (no doubling)', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const cid = 'crs_legacy_backfill_v061';
    await fs.mkdir(svc.store.courseDir(cid), { recursive: true });

    const submittedAt = '2026-05-09T07:30:00.000Z';
    const results = Array.from({ length: 10 }, (_, i) => ({
      questionId: `q_legacy_${i}`,
      chapterId: 'ch_01',
      type: 'choice' as const,
      points: 5,
      earnedPoints: i === 0 ? 0 : 5,
      outcome: (i === 0 ? 'wrong' : 'correct') as 'wrong' | 'correct',
    }));
    const exam: ExamSessionRecord = {
      id: 'exam_legacy_sync_v061',
      courseId: cid,
      title: '旧版已同步模考卷',
      startedAt: '2026-05-09T07:00:00.000Z',
      submittedAt,
      elapsedSec: 1800,
      totalQuestions: 10,
      answeredCount: 10,
      correctCount: 9,
      partialCount: 0,
      wrongCount: 1,
      unansweredCount: 0,
      totalPoints: 50,
      earnedPoints: 45,
      scorePercent: 90,
      accuracy: 0.9,
      chapterScores: [],
      weakChapterIds: [],
      results,
      masterySynced: true,
    };
    await fs.writeFile(
      svc.store.examsPath(cid),
      `${JSON.stringify(ExamLogRecordSchema.parse({ op: 'add', examId: exam.id, record: exam, at: submittedAt }))}\n`,
      'utf8',
    );

    const legacyRows: Array<Record<string, unknown>> = results.map((r) => ({
      op: 'set',
      questionId: r.questionId,
      chapterId: 'ch_01',
      at: submittedAt,
      entry: {
        questionId: r.questionId,
        chapterId: 'ch_01',
        status: r.outcome === 'wrong' ? 'wrong' : 'mastered',
        attempts: 1,
        updatedAt: submittedAt,
      },
    }));
    legacyRows.push(
      {
        op: 'set',
        questionId: 'q_non_strict_at',
        chapterId: 'ch_01',
        at: '2026-05-08 09:00:00+08:00',
        entry: {
          questionId: 'q_non_strict_at',
          chapterId: 'ch_01',
          status: 'mastered',
          attempts: 1,
          updatedAt: '2026-05-08T01:00:00.000Z',
        },
      },
      {
        op: 'set',
        questionId: 'q_bare_date',
        chapterId: 'ch_01',
        at: '2026-05-06',
        entry: {
          questionId: 'q_bare_date',
          chapterId: 'ch_01',
          status: 'mastered',
          attempts: 1,
          updatedAt: '2026-05-06T03:00:00.000Z',
        },
      },
      {
        op: 'set',
        questionId: 'q_impossible_date',
        chapterId: 'ch_01',
        at: '2026-02-30T00:00:00Z',
        entry: {
          questionId: 'q_impossible_date',
          chapterId: 'ch_01',
          status: 'review',
          attempts: 1,
          updatedAt: '2026-05-05T03:00:00.000Z',
        },
      },
    );
    await fs.writeFile(
      svc.store.masteryPath(cid),
      `${legacyRows.map((r) => JSON.stringify(r)).join('\n')}\n`,
      'utf8',
    );

    const examRecords = await svc.store.loadCourseExamRecords(cid);
    expect(examRecords).toHaveLength(1);
    const masteryRecords = await svc.store.loadRawMasteryLogRecordsLenient(cid);
    const baseParams = {
      chapters: makeTestChapters(),
      questions: [],
      masteryRecords: masteryRecords as unknown as MasteryLogRecord[],
      examRecords,
      nowMs: Date.parse('2026-05-10T04:00:00.000Z'),
      tzOffsetMinutes: 480,
      days: 14,
    };
    const before = computeStudyAnalytics(baseParams);
    expect(before.streak.totalExamSessions).toBe(1);
    expect(before.heatmap.find((d) => d.date === '2026-05-09')?.count).toBe(10);

    await svc.store.ensureStudyActivityBackfilledFromMastery(cid);
    const activityEvents = await svc.store.loadStudyActivityEvents(cid);
    const after = computeStudyAnalytics({ ...baseParams, activityEvents });

    expect(after.streak.totalAttempts).toBe(before.streak.totalAttempts);
    expect(after.streak.totalExamSessions).toBe(before.streak.totalExamSessions);
    expect(after.heatmap.map((d) => [d.date, d.count])).toEqual(
      before.heatmap.map((d) => [d.date, d.count]),
    );
    expect(after.heatmap.find((d) => d.date === '2026-05-09')?.count).toBe(10);
    expect(after.streak.currentStreak).toBe(before.streak.currentStreak);
    expect(after.streak.longestStreak).toBe(before.streak.longestStreak);

    expect(activityEvents.filter((ev) => ev.kind === 'exam' && ev.examId === exam.id)).toHaveLength(
      1,
    );
    expect(activityEvents.filter((ev) => ev.sourceExamId === exam.id)).toHaveLength(10);

    const secondRunLen = activityEvents.length;
    await svc.store.ensureStudyActivityBackfilledFromMastery(cid);
    expect(await svc.store.loadStudyActivityEvents(cid)).toHaveLength(secondRunLen);
  });

  it('rolls back failed exam persistence inside mastery write lock without clobbering concurrent unrelated mastery writes', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    try {
      const pdfBuf = buildSyntheticPdf({
        bookmarks: [{ title: '第一章 导数基础', page: 1, level: 0 }],
        pages: [
          {
            lines: [
              { text: '第一章 导数基础', size: 16, bold: true },
              { text: '导数与单调性练习。', size: 11 },
            ],
          },
          {
            lines: [
              { text: '习题1 求函数 y=x^2 的导数。', size: 11 },
              { text: '答：2x', size: 11 },
              { text: '习题2 求函数 y=x^3 的导数。', size: 11 },
              { text: '答：3x^2', size: 11 },
              { text: '习题3 求函数 y=2x+1 的导数。', size: 11 },
              { text: '答：2', size: 11 },
              { text: '习题4 求函数 y=x^4 的导数。', size: 11 },
              { text: '答：4x^3', size: 11 },
            ],
          },
        ],
      });
      const course = await svc.createCourse({
        title: 'v0.6.1 锁内回滚测试课',
        files: [
          {
            name: 'rollback.pdf',
            kind: 'pdf',
            buffer: pdfBuf,
            exercisePageRanges: [{ start: 2, end: 2 }],
          },
        ],
      });
      await svc.ingestCourse(course.id);
      await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });

      const allQuestions = await svc.getCourseQuestions(course.id);
      expect(allQuestions.length).toBeGreaterThanOrEqual(3);
      const paper = await svc.generateMockExam(course.id, { count: 2, seed: 'v061-rollback-seed' });
      expect(paper.questions.length).toBe(2);
      const qA = paper.questions[0]!.questionId;
      const qB = paper.questions[1]!.questionId;
      const concurrentQ = allQuestions.find((q) => q.id !== qA && q.id !== qB)!;

      await svc.setQuestionMastery(course.id, {
        questionId: qA,
        status: 'review',
        lastAnswer: 'pre-exam-review',
      });
      const masteryBefore = await svc.getCourseMastery(course.id);
      const preQa = masteryBefore.items[qA];
      expect(preQa?.status).toBe('review');
      expect(masteryBefore.items[qB]).toBeUndefined();
      expect(masteryBefore.items[concurrentQ.id]).toBeUndefined();

      const mutateSpy = vi.spyOn(svc.store, 'mutateCourseMastery');
      const appendSpy = vi.spyOn(svc.store, 'appendExamRecord').mockImplementationOnce(async () => {
        await svc.setQuestionMastery(course.id, {
          questionId: concurrentQ.id,
          status: 'wrong',
          lastAnswer: 'concurrent-unrelated-update',
        });
        throw new Error('simulated appendExamRecord failure');
      });

      try {
        await expect(
          svc.submitExamSession(course.id, {
            paperId: paper.id,
            responses: [
              { questionId: qA, userAnswer: 'wrong-a', manualOutcome: 'wrong' },
              { questionId: qB, userAnswer: 'right-b', manualOutcome: 'correct' },
            ],
            syncMastery: true,
            submissionId: 'v061-rollback-sub-1',
          }),
        ).rejects.toThrow('simulated appendExamRecord failure');
      } finally {
        appendSpy.mockRestore();
      }

      expect(mutateSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(await svc.listExamSessions(course.id)).toHaveLength(0);

      const masteryAfter = await svc.getCourseMastery(course.id);
      expect(masteryAfter.items[qA]?.status).toBe('review');
      expect(masteryAfter.items[qA]?.nextReviewAt).toBe(preQa!.nextReviewAt);
      expect(masteryAfter.items[qA]?.updatedAt).toBe(preQa!.updatedAt);
      expect(masteryAfter.items[qA]?.attempts).toBe(preQa!.attempts);
      expect(masteryAfter.items[qB]).toBeUndefined();
      expect(masteryAfter.items[concurrentQ.id]?.status).toBe('wrong');
      expect(masteryAfter.items[concurrentQ.id]?.lastAnswer).toBe('concurrent-unrelated-update');
    } finally {
      await svc.saveConfig({ llm: null, vlm: null });
    }
  });

  it('tolerates exam activity append failure without failing submission and heals missing event on submissionId replay', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    try {
      const pdfBuf = buildSyntheticPdf({
        bookmarks: [{ title: '第一章 导数基础', page: 1, level: 0 }],
        pages: [
          {
            lines: [
              { text: '第一章 导数基础', size: 16, bold: true },
              { text: '导数与极值练习。', size: 11 },
            ],
          },
          {
            lines: [
              { text: '习题1 求函数 y=x^2 的导数。', size: 11 },
              { text: '答：2x', size: 11 },
              { text: '习题2 求函数 y=x^3 的导数。', size: 11 },
              { text: '答：3x^2', size: 11 },
            ],
          },
        ],
      });
      const course = await svc.createCourse({
        title: 'v0.6.1 活动补偿测试课',
        files: [
          {
            name: 'activity-heal.pdf',
            kind: 'pdf',
            buffer: pdfBuf,
            exercisePageRanges: [{ start: 2, end: 2 }],
          },
        ],
      });
      await svc.ingestCourse(course.id);
      await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });

      const allQuestions = await svc.getCourseQuestions(course.id);
      const paper = await svc.generateMockExam(course.id, { count: 1, seed: 'v061-heal-seed' });
      const qid = paper.questions[0]!.questionId;

      // Pre-create non-empty activity stream so backfill is a no-op and only explicit exam append writes this exam's event.
      const otherQ = allQuestions.find((q) => q.id !== qid)!;
      await svc.setQuestionMastery(course.id, { questionId: otherQ.id, status: 'review' });

      const origAppend = svc.store.appendStudyActivityEvent.bind(svc.store);
      const appendSpy = vi
        .spyOn(svc.store, 'appendStudyActivityEvent')
        .mockImplementation(async (_cid, ev) => {
          if (ev.kind === 'exam') throw new Error('simulated study-activity write failure');
          return origAppend(_cid, ev);
        });

      const first = await svc.submitExamSession(course.id, {
        paperId: paper.id,
        responses: [
          { questionId: qid, userAnswer: paper.questions[0]!.answer, manualOutcome: 'correct' },
        ],
        syncMastery: true,
        submissionId: 'v061-heal-submission-1',
      });
      expect(first.idempotentReplay).toBeUndefined();
      expect(await svc.listExamSessions(course.id)).toHaveLength(1);
      const eventsBeforeReplay = await svc.store.loadStudyActivityEvents(course.id);
      expect(
        eventsBeforeReplay.some((ev) => ev.kind === 'exam' && ev.examId === first.record.id),
      ).toBe(false);

      const masteryAfterFirst = await svc.getCourseMastery(course.id);
      appendSpy.mockRestore();

      const replay1 = await svc.submitExamSession(course.id, {
        paperId: paper.id,
        responses: [{ questionId: qid, userAnswer: 'different-ignored', manualOutcome: 'wrong' }],
        syncMastery: true,
        submissionId: 'v061-heal-submission-1',
      });
      expect(replay1.idempotentReplay).toBe(true);
      expect(replay1.record.id).toBe(first.record.id);
      expect(await svc.listExamSessions(course.id)).toHaveLength(1);

      const eventsAfterReplay = await svc.store.loadStudyActivityEvents(course.id);
      expect(
        eventsAfterReplay.filter((ev) => ev.kind === 'exam' && ev.examId === first.record.id),
      ).toHaveLength(1);
      const masteryAfterReplay = await svc.getCourseMastery(course.id);
      expect(masteryAfterReplay.items[qid]?.status).toBe('mastered');
      expect(masteryAfterReplay.items[qid]?.attempts).toBe(masteryAfterFirst.items[qid]?.attempts);

      await svc.submitExamSession(course.id, {
        paperId: paper.id,
        submissionId: 'v061-heal-submission-1',
        syncMastery: true,
      });
      const eventsAfterSecondReplay = await svc.store.loadStudyActivityEvents(course.id);
      expect(
        eventsAfterSecondReplay.filter((ev) => ev.kind === 'exam' && ev.examId === first.record.id),
      ).toHaveLength(1);
    } finally {
      await svc.saveConfig({ llm: null, vlm: null });
    }
  });

  it('rejects plain-text year-only and question-label-only variant paraphrases while accepting real parameter changes, and reports type-mismatch counts clearly', async () => {
    const mkQuestion = (id: string, stem: string): Question => ({
      id,
      courseId: 'crs_v061_variant',
      chapterId: 'ch_01',
      type: 'short_answer',
      difficulty: 'medium',
      stem,
      answer: '标准差反映数据离散程度',
      explanation: '标准差定义',
      citations: [{ kind: 'inferred', label: '测试', confidence: 'medium' }],
      inferred: true,
      confidence: 'medium',
      dedupeHash: computeQuestionDedupeHash(stem),
    });

    const srcStem = '2024 年样题：已知样本容量为 100，简述标准差的意义。';
    const src = mkQuestion('qv_src_year', srcStem);
    const yearOnly = materializeQuestionVariants({
      courseId: 'crs_v061_variant',
      chapterId: 'ch_01',
      sourceQuestion: src,
      parsed: {
        questions: [
          {
            type: 'short_answer',
            difficulty: 'medium',
            stem: '2025 年样题：已知样本容量为 100，简述标准差的意义。',
            answer: '衡量波动大小的指标',
            explanation: '标准差用于刻画离散程度',
            refs: [],
          },
        ],
      },
      existingQuestions: [src],
      maxAccept: 1,
    });
    expect(yearOnly.added).toHaveLength(0);
    expect(yearOnly.droppedDuplicates).toBe(1);

    const labelOnly = materializeQuestionVariants({
      courseId: 'crs_v061_variant',
      chapterId: 'ch_01',
      sourceQuestion: mkQuestion('qv_src_label', '第 3 题：已知样本容量为 100，简述标准差的意义。'),
      parsed: {
        questions: [
          {
            type: 'short_answer',
            difficulty: 'medium',
            stem: '第 4 题：已知样本容量为 100，简述标准差的意义。',
            answer: '衡量波动大小的指标',
            explanation: '标准差用于刻画离散程度',
            refs: [],
          },
        ],
      },
      existingQuestions: [
        mkQuestion('qv_src_label', '第 3 题：已知样本容量为 100，简述标准差的意义。'),
      ],
      maxAccept: 1,
    });
    expect(labelOnly.added).toHaveLength(0);

    const realParamChange = materializeQuestionVariants({
      courseId: 'crs_v061_variant',
      chapterId: 'ch_01',
      sourceQuestion: src,
      parsed: {
        questions: [
          {
            type: 'short_answer',
            difficulty: 'medium',
            stem: '2024 年样题：已知样本容量为 250，简述标准差的意义。',
            answer: '衡量波动大小的指标',
            explanation: '标准差用于刻画离散程度',
            refs: [],
          },
        ],
      },
      existingQuestions: [src],
      maxAccept: 1,
    });
    expect(realParamChange.added).toHaveLength(1);

    const wrongTypePayload = JSON.stringify({
      questions: [
        {
          type: 'choice',
          difficulty: 'medium',
          stem: '完全不同形式的选项题甲',
          options: ['A. 甲', 'B. 乙'],
          answer: 'A',
          explanation: '解析甲',
          refs: [],
        },
        {
          type: 'choice',
          difficulty: 'medium',
          stem: '完全不同形式的选项题乙',
          options: ['A. 甲', 'B. 乙'],
          answer: 'B',
          explanation: '解析乙',
          refs: [],
        },
      ],
    });
    const fakeLLM = {
      completeJson: vi.fn(async () => ({
        content: wrongTypePayload,
        model: 'fake-type-mismatch',
        finishReason: 'stop',
        inputTokens: 10,
        outputTokens: 20,
        estimatedCost: 0,
        currency: 'CNY',
      })),
    } as unknown as LLMProvider;

    const failure = await generateQuestionVariantsWithLLM({
      courseId: 'crs_v061_variant',
      chapter: makeTestChapters()[0]!,
      sourceQuestion: src,
      modality: 'pdf',
      pureTextMode: true,
      sources: [],
      segmentMap: new Map(),
      existingQuestions: [src],
      llm: fakeLLM,
      jsonMode: 'json_object',
      maxOutputTokens: 2000,
      count: 2,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(ValidationError);
    const msg = (failure as Error).message;
    expect(msg).toContain('重复或同义复述 0 题');
    expect(msg).toContain('题型/格式不符 4 题');
    expect(msg).not.toContain('共过滤 0 题');
  });
});

describe('v0.6.2 front/back matter chaptering, anti-filler prompts & hidden question management', () => {
  const makePdfSourceForMeta = (outline: Source['outline'], pageCount: number): Source =>
    ({
      id: 'src_meta_pdf',
      courseId: 'crs_meta_ch',
      kind: 'pdf',
      name: 'meta-book.pdf',
      order: 1,
      relativePath: 'raw/meta-book.pdf',
      byteSize: 1000,
      sha256: 'meta-sha',
      mimeType: 'application/pdf',
      pageCount,
      pages: [],
      outline: outline ?? [],
      charCount: pageCount * 100,
      contentMode: 'lecture',
      createdAt: new Date().toISOString(),
      warnings: [],
    }) as unknown as Source;

  const makePageSeg = (page: number, text: string, pageKind?: Segment['pageKind']): Segment => ({
    id: `seg_meta_p${page}`,
    sourceId: 'src_meta_pdf',
    kind: 'pdf_page',
    index: page - 1,
    page,
    text,
    ...(pageKind ? { pageKind } : {}),
  });

  it('isNonContentMetaBookmarkTitle matches exact meta titles only and never 绪论/引言/导论/Introduction; chapterer skips meta bookmarks & front matter cleanly', () => {
    const mustMatch = [
      '封面',
      '封底',
      '书名页',
      '扉页',
      '版权页',
      '版权声明',
      '内容简介',
      '内容提要',
      '编委会',
      '编者的话',
      '前言',
      '再版前言',
      '修订说明',
      '序',
      '序言',
      '自序',
      '译者序',
      '致谢',
      '后记',
      '目录',
      '总目录',
      '参考文献',
      '主要参考文献',
      '参考书目',
      '索引',
      '名词索引',
      'Cover',
      'Title Page',
      'Copyright',
      'Preface',
      'Foreword',
      'Table of Contents',
      'Contents',
      'References',
      'Bibliography',
      'Acknowledgments',
      'Index',
    ];
    for (const t of mustMatch) {
      expect(isNonContentMetaBookmarkTitle(t), `should match meta bookmark: ${t}`).toBe(true);
    }
    expect(isNonContentMetaBookmarkTitle('  序  言  ')).toBe(true);
    expect(isNonContentMetaBookmarkTitle('【目 录】')).toBe(true);

    const mustNotMatch = [
      '绪论',
      '引言',
      '导论',
      '概论',
      '概述',
      '第一章 绪论',
      '第1章 绪论',
      '第 2 章 引言与极限',
      'Chapter 1 Introduction',
      'Chapter 3 Preface to Limits',
      'Introduction',
      'Overview',
      '前言与正文的关系',
    ];
    for (const t of mustNotMatch) {
      expect(isNonContentMetaBookmarkTitle(t), `must NOT match real body chapter: ${t}`).toBe(
        false,
      );
    }

    const frontSegs = [
      makePageSeg(1, '大学高等数学教程 封面'),
      makePageSeg(2, '版权页 ISBN 978-7-04-123456-7 高等教育出版社 编著 版权所有'),
      makePageSeg(3, '内容简介 本书介绍微积分基础，内容提要如下。'),
      makePageSeg(4, '目 录\n第一章 绪论 ........ 5\n第二章 极限与连续 ........ 11'),
    ];
    expect(isLikelyFrontMatterPages(frontSegs)).toBe(true);

    const allSegs = [
      ...frontSegs,
      makePageSeg(5, '第一章 绪论 集合与映射的基本概念，函数的定义域与值域。'),
      makePageSeg(6, '实数集的基本性质与邻域概念。'),
      makePageSeg(7, '映射的复合与反函数存在条件。'),
      makePageSeg(8, 'Bibliography and references metadata only page 8'),
      makePageSeg(9, '参考文献条目列表 page 9'),
      makePageSeg(10, '参考文献条目列表 page 10'),
      makePageSeg(11, '第二章 极限与连续 数列极限的精确定义与性质。'),
      makePageSeg(12, '函数极限的夹逼准则与两个重要极限。'),
    ];
    const outline = [
      { title: '第一章 绪论', page: 5, level: 0 },
      { title: '参考文献', page: 8, level: 0 },
      { title: '第二章 极限与连续', page: 11, level: 0 },
    ] as Source['outline'];

    const chapters = chapterizeCourse({
      courseId: 'crs_meta_ch',
      sources: [makePdfSourceForMeta(outline, 12)],
      segmentsBySource: new Map([['src_meta_pdf', allSegs]]),
      scanWarnings: [],
      allowExerciseSplit: false,
    });

    expect(chapters.map((c) => c.title)).toEqual(['第一章 绪论', '第二章 极限与连续']);
    expect(chapters[0]).toMatchObject({ pageStart: 5, pageEnd: 7 });
    expect(chapters[1]).toMatchObject({ pageStart: 11, pageEnd: 12 });
    expect(chapters.some((c) => c.title.includes('课程导言与目录概览'))).toBe(false);
    expect(chapters.some((c) => c.title.includes('参考文献'))).toBe(false);
    // Skipped meta bookmark pages 8..10 and front pages 1..4 belong to NO chapter (never merged into neighbors or rewound to p.1)
    for (const c of chapters) {
      expect(c.pageEnd < 8 || c.pageStart > 10).toBe(true);
      expect(c.pageStart).toBeGreaterThanOrEqual(5);
    }

    // Substantive math body pages before first bookmark (>=400 chars) must be kept, NOT skipped as front matter
    const mathFrontPages = [
      makePageSeg(
        1,
        Array.from(
          { length: 30 },
          (_, i) =>
            String.raw`定义 ${i + 1}：若函数 $f(x)=\frac{x^2-1}{x-1}$ 在区间上连续，则极限定理与导数公式推导成立。`,
        ).join('\n'),
      ),
    ];
    expect(isLikelyFrontMatterPages(mathFrontPages)).toBe(false);
    const mathFrontChapters = chapterizeCourse({
      courseId: 'crs_meta_ch',
      sources: [
        makePdfSourceForMeta(
          [{ title: '第二章 后续正文', page: 2, level: 0 }] as Source['outline'],
          3,
        ),
      ],
      segmentsBySource: new Map([
        [
          'src_meta_pdf',
          [
            ...mathFrontPages,
            makePageSeg(2, '第二章 正文极限与连续性质，定义定理充分。'.repeat(10)),
            makePageSeg(3, '后续小节内容继续展开。'.repeat(20)),
          ],
        ],
      ]),
      scanWarnings: [],
      allowExerciseSplit: false,
    });
    expect(mathFrontChapters[0]?.title).toBe('课程导言与目录概览');
    expect(mathFrontChapters[0]).toMatchObject({ pageStart: 1, pageEnd: 1 });

    // Meta bookmarks at p.1..p.3 themselves are also skipped and chapter 1 starts at p.5
    const metaBookmarkFirst = chapterizeCourse({
      courseId: 'crs_meta_ch',
      sources: [
        makePdfSourceForMeta(
          [
            { title: '封面', page: 1, level: 0 },
            { title: '目录', page: 2, level: 0 },
            { title: '前言', page: 3, level: 0 },
            { title: '第一章 绪论', page: 5, level: 0 },
          ] as Source['outline'],
          12,
        ),
      ],
      segmentsBySource: new Map([['src_meta_pdf', allSegs]]),
      scanWarnings: [],
      allowExerciseSplit: false,
    });
    expect(metaBookmarkFirst).toHaveLength(1);
    expect(metaBookmarkFirst[0]).toMatchObject({
      title: '第一章 绪论',
      pageStart: 5,
      pageEnd: 12,
    });

    // All-meta bookmarks fallback never yields an empty course
    const allMetaFallback = chapterizeCourse({
      courseId: 'crs_meta_ch',
      sources: [
        makePdfSourceForMeta(
          [
            { title: '封面', page: 1, level: 0 },
            { title: '目录', page: 2, level: 0 },
          ] as Source['outline'],
          3,
        ),
      ],
      segmentsBySource: new Map([['src_meta_pdf', allSegs]]),
      scanWarnings: [],
      allowExerciseSplit: false,
    });
    expect(allMetaFallback.length).toBeGreaterThanOrEqual(1);
  });

  it('prompt bans meta filler questions and allows honest questions: [] in API and bridge while rejecting empty shell notes', async () => {
    expect(LECTURE_CHAPTER_SYSTEM_PROMPT).toContain('严禁围绕图书目录');
    expect(LECTURE_CHAPTER_SYSTEM_PROMPT).toContain('前言/序言');
    expect(LECTURE_CHAPTER_SYSTEM_PROMPT).toContain('questions: []');
    expect(LECTURE_CHAPTER_SYSTEM_PROMPT).toContain('绝不为了凑题量编造水题');

    const seg: Segment = makePageSeg(1, '目录 第一章 极限 1 第二章 导数 20');
    const pdfSrc = makePdfSourceForMeta(
      [{ title: '目录', page: 1, level: 0 }] as Source['outline'],
      1,
    );
    const ch: Chapter = {
      ...makeTestChapters()[0]!,
      id: 'ch_meta_only',
      title: '目录',
      pdfSourceId: pdfSrc.id,
      pdfSegmentIds: [seg.id],
      pageStart: 1,
      pageEnd: 1,
    };
    const ctx = buildChapterRefContext({
      chapter: ch,
      modality: 'pdf',
      pureTextMode: true,
      sources: [pdfSrc],
      segmentMap: new Map([[seg.id, seg]]),
    });
    const userPrompt = buildLectureChapterUserPrompt(ctx, { min: 3, max: 5 }, 500);
    expect(userPrompt).toContain('严禁围绕图书目录');
    expect(userPrompt).toContain('questions: []');
    expect(userPrompt).toContain('绝不为了凑题量编造水题');

    const honestEmptyChapterJson = JSON.stringify({
      summary: {
        overview: '本部分仅为图书目录与章节编排说明，不包含需要命题的实质学科知识点。',
        keyTakeaways: [],
        examFocus: [],
      },
      formulas: [],
      full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
      supplements: [],
      questions: [],
    });
    const completeJsonMock = vi.fn(async () => ({
      content: honestEmptyChapterJson,
      model: 'fake-lecture-empty-q',
      finishReason: 'stop',
      inputTokens: 100,
      outputTokens: 80,
      estimatedCost: 0,
      currency: 'CNY' as const,
    }));
    const fakeLLM = { completeJson: completeJsonMock } as unknown as LLMProvider;
    const apiOut = await generateChapterArtifacts({
      courseId: 'crs_meta_ch',
      chapter: ch,
      modality: 'pdf',
      pureTextMode: true,
      sources: [pdfSrc],
      segmentMap: new Map([[seg.id, seg]]),
      llm: fakeLLM,
      jsonMode: 'json_object',
      maxOutputTokens: 4000,
      inputHash: 'hash_meta_prompt_test',
    });
    expect(completeJsonMock).toHaveBeenCalledTimes(1);
    expect(apiOut.questionsArtifact.questions).toHaveLength(0);
    expect(apiOut.notes.summary.overview).toContain('目录');

    // Bridge strict lecture contract: valid overview + questions: [] accepted; empty shell rejected
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    try {
      const pdfBuf = buildSyntheticPdf({
        bookmarks: [{ title: '第一章 目录式导言页', page: 1, level: 0 }],
        pages: [
          {
            lines: [
              { text: '第一章 目录式导言页', size: 16, bold: true },
              { text: '本页列出教材章节结构说明，具体内容见后续章节。'.repeat(20), size: 11 },
            ],
          },
        ],
      });
      const course = await svc.createCourse({
        title: 'v0.6.2 桥接空题契约测试课',
        files: [{ name: 'meta-bridge.pdf', kind: 'pdf', buffer: pdfBuf }],
      });
      await svc.ingestCourse(course.id);
      await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });

      const tasks = await svc.listBridgeTasks(course.id, {
        kinds: ['lecture_chapter'],
        includeCompleted: true,
      });
      const lectureTask = tasks.tasks.find(
        (t) => t.chapterId === 'ch_01' && !/:p\d+\/\d+$/.test(t.taskId),
      );
      expect(lectureTask).toBeTruthy();
      const exported = await svc.exportBridgeTask(course.id, lectureTask!.taskId);
      const okImport = await svc.importBridgeResult(course.id, exported.taskId, {
        rawText: honestEmptyChapterJson,
        expectedSnapshotHash: exported.snapshotHash,
      });
      expect(okImport.kind).toBe('lecture_chapter');
      expect((await svc.getCourseQuestions(course.id, { chapterId: 'ch_01' })).length).toBe(0);

      const shellPayload = JSON.stringify({
        summary: { overview: '略', keyTakeaways: [], examFocus: [] },
        formulas: [],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [],
      });
      const exported2 = await svc.exportBridgeTask(course.id, exported.taskId);
      const err = await svc
        .importBridgeResult(course.id, exported2.taskId, {
          rawText: shellPayload,
          expectedSnapshotHash: exported2.snapshotHash,
        })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('空壳');
    } finally {
      await svc.saveConfig({ llm: null, vlm: null });
    }
  });

  it('hidden questions are excluded across quiz pool, exam generator, Anki cards, search, weak-chapter stats & mastery and fully restored without data loss', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const uniqueToken = '废题隐藏专属密令XZW0629';
    try {
      const pdfBuf = buildSyntheticPdf({
        bookmarks: [{ title: '第二章 课后习题', page: 1, level: 0 }],
        pages: [
          {
            lines: [
              { text: '第二章 课后习题 导数与极限基础训练', size: 16, bold: true },
              { text: '习题1 计算函数 y=x^2 的导数并说明几何意义。', size: 11 },
              { text: '答：2x', size: 11 },
              { text: '习题2 计算函数 y=x^3 的导数并说明单调区间。', size: 11 },
              { text: '答：3x^2', size: 11 },
              { text: '习题3 计算函数 y=sin(x) 的导数。', size: 11 },
              { text: '答：cos(x)', size: 11 },
              { text: '习题4 计算函数 y=e^x 的导数。', size: 11 },
              { text: '答：e^x', size: 11 },
            ],
          },
        ],
      });
      const course = await svc.createCourse({
        title: 'v0.6.2 隐藏废题全链路测试课',
        files: [{ name: 'hide-test.pdf', kind: 'pdf', buffer: pdfBuf }],
      });
      await svc.ingestCourse(course.id);
      await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });

      const initialQs = await svc.getCourseQuestions(course.id);
      expect(initialQs.length).toBeGreaterThanOrEqual(3);
      const officialCandidate =
        initialQs.find((q) => q.answerStatus === 'official') ?? initialQs[0]!;
      const targetId = officialCandidate.id;

      // Attach userNote, official answer and a mastery state before hiding
      const withNote = await svc.updateQuestionOverride(course.id, targetId, {
        userNote: `${uniqueToken} 我的易错提醒：注意定义域与符号！`,
      });
      expect(withNote.userNote).toContain(uniqueToken);
      const origAnswer = withNote.answer;
      const origExplanation = withNote.explanation;
      const origStatus = withNote.answerStatus;
      const origUserImages = withNote.userImageIds ?? [];
      const origStemImages = withNote.stemImageIds ?? [];

      const masteryBaseline = await svc.getCourseMastery(course.id);
      await svc.setQuestionMastery(course.id, { questionId: targetId, status: 'wrong' });
      const masteryWithWrong = await svc.getCourseMastery(course.id);
      expect(masteryWithWrong.items[targetId]?.status).toBe('wrong');

      const beforeCount = (await svc.getCourseQuestions(course.id)).length;
      const analyticsBefore = await svc.getCourseStudyAnalytics(course.id, {
        nowMs: Date.parse('2026-05-10T04:00:00.000Z'),
        timeZone: 'Asia/Shanghai',
      });
      const cardsBefore = await svc.getCourseAnkiCards(course.id);
      const targetCardsBefore = cardsBefore.filter((c) => c.questionId === targetId);
      expect(targetCardsBefore.length).toBeGreaterThan(0);

      const searchBefore = await svc.searchCourse(course.id, uniqueToken);
      expect(searchBefore.hits.some((h) => h.targetId === targetId)).toBe(true);

      // Hide via override patch ONLY
      const hiddenRes = await svc.updateQuestionOverride(course.id, targetId, { hidden: true });
      expect(hiddenRes.hidden).toBe(true);
      expect(hiddenRes.answer).toBe(origAnswer);
      expect(hiddenRes.explanation).toBe(origExplanation);
      expect(hiddenRes.answerStatus).toBe(origStatus);
      expect(hiddenRes.userNote).toBe(withNote.userNote);
      expect(hiddenRes.userImageIds ?? []).toEqual(origUserImages);
      expect(hiddenRes.stemImageIds ?? []).toEqual(origStemImages);

      const visibleQs = await svc.getCourseQuestions(course.id);
      expect(visibleQs).toHaveLength(beforeCount - 1);
      expect(visibleQs.some((q) => q.id === targetId)).toBe(false);
      const allWithHidden = await svc.getCourseQuestions(course.id, { includeHidden: true });
      expect(allWithHidden).toHaveLength(beforeCount);
      expect(allWithHidden.find((q) => q.id === targetId)?.hidden).toBe(true);

      // Anki runtime + persisted cards.json rebuilt without hidden question cards
      const cardsHidden = await svc.getCourseAnkiCards(course.id);
      expect(cardsHidden.some((c) => c.questionId === targetId)).toBe(false);
      const persistedCardsHidden = await svc.store.loadAnkiCards(course.id);
      expect(persistedCardsHidden.some((c) => c.questionId === targetId)).toBe(false);
      expect(persistedCardsHidden.length).toBeLessThan(cardsBefore.length);

      // Mock exam never samples hidden question across several seeds
      for (const seed of ['hide-seed-1', 'hide-seed-2', 'hide-seed-3', 'hide-seed-4']) {
        const paper = await svc.generateMockExam(course.id, {
          count: Math.min(10, beforeCount),
          seed,
        });
        expect(paper.questions.some((q) => q.questionId === targetId)).toBe(false);
      }

      // Global search and weak-chapter / overall analytics exclude hidden
      const searchHidden = await svc.searchCourse(course.id, uniqueToken);
      expect(searchHidden.hits.some((h) => h.targetId === targetId)).toBe(false);
      expect(searchHidden.totalHits).toBe(0);
      const analyticsHidden = await svc.getCourseStudyAnalytics(course.id, {
        nowMs: Date.parse('2026-05-10T04:00:00.000Z'),
        timeZone: 'Asia/Shanghai',
      });
      expect(analyticsHidden.overall.totalQuestions).toBe(beforeCount - 1);
      const chBeforeDiag = analyticsBefore.chapters.find(
        (c) => c.chapterId === officialCandidate.chapterId,
      );
      const chHiddenDiag = analyticsHidden.chapters.find(
        (c) => c.chapterId === officialCandidate.chapterId,
      );
      expect(chHiddenDiag?.totalQuestions).toBe((chBeforeDiag?.totalQuestions ?? 1) - 1);

      // Mastery summary excludes hidden while underlying mastery.jsonl record is preserved
      const masteryHidden = await svc.getCourseMastery(course.id);
      expect(masteryHidden.items[targetId]).toBeUndefined();
      expect(masteryHidden.summary.total).toBe(masteryWithWrong.summary.total - 1);
      expect(masteryHidden.summary.wrong).toBe(masteryWithWrong.summary.wrong - 1);
      expect(masteryHidden.summary.unmarked).toBe(masteryWithWrong.summary.unmarked);
      expect(masteryBaseline.summary.total).toBe(masteryHidden.summary.total + 1);

      // Restore via { hidden: false } -> all surfaces back, note/official answer untouched
      const restored = await svc.updateQuestionOverride(course.id, targetId, { hidden: false });
      expect(restored.hidden).not.toBe(true);
      expect(restored.answer).toBe(origAnswer);
      expect(restored.explanation).toBe(origExplanation);
      expect(restored.answerStatus).toBe(origStatus);
      expect(restored.userNote).toBe(withNote.userNote);
      expect((await svc.getCourseQuestions(course.id)).length).toBe(beforeCount);
      expect((await svc.getCourseAnkiCards(course.id)).length).toBe(cardsBefore.length);
      expect(
        (await svc.store.loadAnkiCards(course.id)).some((c) => c.questionId === targetId),
      ).toBe(true);
      expect(
        (await svc.searchCourse(course.id, uniqueToken)).hits.some((h) => h.targetId === targetId),
      ).toBe(true);
      expect(
        (
          await svc.getCourseStudyAnalytics(course.id, {
            nowMs: Date.parse('2026-05-10T04:00:00.000Z'),
            timeZone: 'Asia/Shanghai',
          })
        ).overall.totalQuestions,
      ).toBe(beforeCount);
      expect((await svc.getCourseMastery(course.id)).summary).toEqual(masteryWithWrong.summary);

      // DELETE override also resets hidden and refreshes cards/caches
      await svc.updateQuestionOverride(course.id, targetId, { hidden: true });
      expect((await svc.getCourseQuestions(course.id)).length).toBe(beforeCount - 1);
      const afterDeleteReset = await svc.deleteQuestionOverride(course.id, targetId);
      expect(afterDeleteReset.hidden).not.toBe(true);
      expect((await svc.getCourseQuestions(course.id)).length).toBe(beforeCount);
      expect(
        (await svc.store.loadAnkiCards(course.id)).some((c) => c.questionId === targetId),
      ).toBe(true);
      expect(
        (
          await svc.getCourseStudyAnalytics(course.id, {
            nowMs: Date.parse('2026-05-10T04:00:00.000Z'),
            timeZone: 'Asia/Shanghai',
          })
        ).overall.totalQuestions,
      ).toBe(beforeCount);
    } finally {
      await svc.saveConfig({ llm: null, vlm: null });
    }
  });
});
