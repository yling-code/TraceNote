import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  DEMO_COURSE_ID,
  ReadOnlyCourseError,
  buildSyntheticPdf,
  filterNewUniqueQuestions,
  getRecommendedQuestionRange,
  type Question,
} from '../src/index.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-more-q-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Floating Lecture Question Count & Per-Chapter "Generate More Questions" (再来一组)', () => {
  it('recommends 4-6 questions for short chapters (<8000 chars) and 8-10 questions for long chapters (>=8000 chars)', async () => {
    expect(getRecommendedQuestionRange(1200)).toEqual({ min: 4, max: 6 });
    expect(getRecommendedQuestionRange(7999)).toEqual({ min: 4, max: 6 });
    expect(getRecommendedQuestionRange(8000)).toEqual({ min: 8, max: 10 });
    expect(getRecommendedQuestionRange(15000)).toEqual({ min: 8, max: 10 });

    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    // Create a PDF with Chapter 1 short (<8000 chars) and Chapter 2 long (>=8000 chars)
    const longLine = '泰勒公式展开与拉格朗日余项误差界估计以及高阶导数连续性条件深入分析。';
    const longLines = Array.from({ length: 26 }, (_, i) => ({
      text: `${i + 1}节讨论：${longLine.repeat(4)}`,
      size: 10,
    }));
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 短讲义专题', page: 1, level: 0 },
        { title: '第二章 超长深度专题', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 短讲义专题', size: 15, bold: true },
            { text: '简短介绍费马引理与罗尔定理的核心条件与几何直观。', size: 11 },
          ],
        },
        { lines: [{ text: '第二章 超长深度专题', size: 15, bold: true }, ...longLines] },
        { lines: longLines },
        { lines: longLines },
        { lines: longLines },
        { lines: longLines },
        { lines: longLines },
      ],
    });

    const course = await svc.createCourse({
      title: '讲义浮动题量测试',
      files: [{ name: 'float.pdf', buffer: pdfBuf, contentMode: 'lecture' }],
    });
    const ing = await svc.ingestCourse(course.id);
    expect(ing.chapters[0]!.charCount).toBeLessThan(8000);
    expect(ing.chapters[1]!.charCount).toBeGreaterThanOrEqual(8000);

    const job = await svc.startBuildJob(course.id, {
      mode: 'full',
      useMock: true,
      awaitCompletion: true,
    });
    expect(job.status).toBe('completed');

    const ch1 = (await svc.getChapterDetail(course.id, ing.chapters[0]!.id))!;
    const ch2 = (await svc.getChapterDetail(course.id, ing.chapters[1]!.id))!;
    expect(ch1.questions.length).toBeGreaterThanOrEqual(4);
    expect(ch1.questions.length).toBeLessThanOrEqual(6);
    expect(ch2.questions.length).toBeGreaterThanOrEqual(8);
    expect(ch2.questions.length).toBeLessThanOrEqual(10);
  });

  it('appends non-duplicate questions to questions-extra/, preserves notesStatus ready & survives chapter regeneration', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    await svc.ensureDemoCourse();
    await expect(
      svc.generateMoreQuestions(DEMO_COURSE_ID, 'ch_01', { useMock: true }),
    ).rejects.toBeInstanceOf(ReadOnlyCourseError);

    const course = await svc.createCourse({
      title: '再来一组补题测试',
      pastedText:
        '# 第一章 微分中值定理\n\n费马引理指出可导极值点必为驻点，罗尔定理要求闭区间连续、开区间可导且端点相等，拉格朗日中值定理刻画平均变化率与瞬时变化率的关系。',
    });
    const ing = await svc.ingestCourse(course.id);
    const chId = ing.chapters[0]!.id;

    await svc.startBuildJob(course.id, { mode: 'full', useMock: true, awaitCompletion: true });
    const before = (await svc.getChapterDetail(course.id, chId))!;
    const baseCount = before.questions.length;
    expect(baseCount).toBe(4);

    // First "再来一组" appends 5 distinct questions
    const res1 = await svc.generateMoreQuestions(course.id, chId, { count: 5, useMock: true });
    expect(res1.added).toHaveLength(5);
    expect(res1.totalInChapter).toBe(baseCount + 5);

    // Second "再来一组" appends another 3 distinct questions (0 overlap with earlier 9!)
    const res2 = await svc.generateMoreQuestions(course.id, chId, { count: 3, useMock: true });
    expect(res2.added).toHaveLength(3);
    expect(res2.totalInChapter).toBe(baseCount + 8);

    // notesStatus remains 'ready' after extra questions
    const ov = (await svc.getCourseOverview(course.id))!;
    expect(ov.chapters[0]!.notesStatus).toBe('ready');
    expect(ov.questionCount).toBe(baseCount + 8);

    // Even if base chapter questions are overwritten/regenerated, questions-extra/ persists!
    await svc.regenerateChapter(course.id, chId, { useMock: true, awaitCompletion: true });
    const afterRegen = (await svc.getChapterDetail(course.id, chId))!;
    expect(afterRegen.questions.length).toBe(baseCount + 8);
  });

  it('filters exact & near-duplicate paraphrases while keeping distinct math-operator siblings', () => {
    const base: Omit<Question, 'id' | 'stem' | 'answer' | 'dedupeHash'> = {
      courseId: 'c1',
      chapterId: 'ch_01',
      type: 'calculation',
      difficulty: 'medium',
      explanation: '解析',
      citations: [{ kind: 'pdf', label: 'pdf:p1', page: 1, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
    };
    const existing: Question[] = [
      { ...base, id: 'q1', stem: '求方程 x + 1 = 0 的实数解', answer: '-1', dedupeHash: '' },
      {
        ...base,
        id: 'q2',
        stem: '简述罗尔定理成立的三个核心条件。',
        answer: '闭连续开可导端点相等',
        dedupeHash: '',
      },
    ];
    const candidates: Question[] = [
      // Exact duplicate
      {
        ...base,
        id: 'c1',
        stem: '简述罗尔定理成立的三个核心条件！',
        answer: '闭连续开可导端点相等',
        dedupeHash: '',
      },
      // Paraphrase near-duplicate
      {
        ...base,
        id: 'c2',
        stem: '请简述罗尔定理成立的三个核心条件是什么？',
        answer: '连续可导相等',
        dedupeHash: '',
      },
      // Distinct math operator sibling (x - 1 = 0 vs x + 1 = 0)
      { ...base, id: 'c3', stem: '求方程 x - 1 = 0 的实数解', answer: '1', dedupeHash: '' },
      // Completely fresh question
      {
        ...base,
        id: 'c4',
        stem: '利用柯西中值定理推导洛必达法则。',
        answer: '构造参数比值',
        dedupeHash: '',
      },
    ];

    const filtered = filterNewUniqueQuestions(existing, candidates, 5);
    expect(filtered.droppedDuplicates).toBe(2);
    expect(filtered.accepted.map((q) => q.id)).toEqual(['c3', 'c4']);
  });
});
