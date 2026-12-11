import { describe, expect, it } from 'vitest';
import {
  deduplicateQuestions,
  generateChapterArtifacts,
  LLMExerciseBatchOutputSchema,
  type Chapter,
  type LLMProvider,
  type Question,
  type Segment,
  type Source,
} from '../src/index.js';

function stubCtx() {
  const source: Source = {
    id: 'src_pdf',
    courseId: 'crs_1',
    order: 0,
    kind: 'pdf',
    name: 'notes.pdf',
    relativePath: 'raw/notes.pdf',
    byteSize: 500,
    sha256: 'abc',
    pageCount: 2,
    charCount: 300,
    createdAt: new Date().toISOString(),
  };
  const seg1: Segment = {
    id: 'seg_src_pdf_p1',
    sourceId: 'src_pdf',
    kind: 'pdf_page',
    index: 0,
    page: 1,
    pageKind: 'text',
    text: '第一章 基本积分定义与换元法介绍。',
  };
  const seg2: Segment = {
    id: 'seg_src_pdf_p2',
    sourceId: 'src_pdf',
    kind: 'pdf_page',
    index: 1,
    page: 2,
    pageKind: 'formula_dense',
    text: 'Formula: int u dv = u*v - int v du',
  };
  const chapter: Chapter = {
    id: 'ch_01',
    courseId: 'crs_1',
    index: 1,
    title: '第一章 积分方法',
    level: 0,
    origin: 'pdf_outline',
    pdfSourceId: 'src_pdf',
    pageStart: 1,
    pageEnd: 2,
    pdfSegmentIds: [seg1.id, seg2.id],
    transcriptSegmentIds: [],
    alignment: null,
    charCount: 200,
    warnings: [],
  };
  return {
    source,
    chapter,
    segmentMap: new Map([
      [seg1.id, seg1],
      [seg2.id, seg2],
    ]),
  };
}

describe('Single-call structured 3-tier generator & citation verification', () => {
  it('generates all 3 tiers + questions in 1 LLM call, drops out-of-range refs, tags inferred, and downgrades formula_dense pages in pure-text mode', async () => {
    const { source, chapter, segmentMap } = stubCtx();
    let calls = 0;
    const fakeLlm: LLMProvider = {
      modelName: 'test-deepseek',
      async completeJson() {
        calls++;
        return {
          model: 'test-deepseek',
          finishReason: 'stop',
          inputTokens: 400,
          outputTokens: 600,
          estimatedCost: 0.005,
          currency: 'CNY',
          content: JSON.stringify({
            summary: {
              overview: '概述积分方法',
              keyTakeaways: [
                { text: '正常引用第 1 页', refs: ['P1'] },
                { text: '编造页码 P999', refs: ['P999'] },
              ],
              examFocus: [{ text: '无引用总结', refs: [] }],
            },
            formulas: [
              {
                name: '分部积分公式',
                latex: '\\int u\\,dv = uv - \\int v\\,du',
                variables: 'u, v 可微',
                refs: ['P2'],
              },
            ],
            full: {
              concepts: [{ title: '换元法', explanation: '变量替换简化积分', refs: ['P1'] }],
              derivations: [{ title: '推导', steps: ['对乘积求导移项'], refs: ['P2'] }],
              examples: [
                { title: '例题', problem: '求积分', solution: '分部积分一次', refs: ['P2'] },
              ],
              pitfalls: [{ text: '勿忘常数 C', refs: ['P1'] }],
            },
            supplements: [{ title: '编造口头补充', content: '乱编内容', refs: ['P1'] }],
            questions: [
              {
                type: 'choice',
                difficulty: 'easy',
                stem: '分部积分公式是？',
                options: ['A. uv - int v du', 'B. uv + int v du'],
                answer: 'A',
                explanation: '乘积求导逆运算',
                refs: ['P2'],
              },
            ],
          }),
        };
      },
    };

    const res = await generateChapterArtifacts({
      courseId: 'crs_1',
      chapter,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [source],
      segmentMap,
      llm: fakeLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: 'h1',
    });

    expect(calls).toBe(1);
    expect(res.notes.summary.keyTakeaways[0]).toMatchObject({
      inferred: false,
      confidence: 'high',
    });
    expect(res.notes.summary.keyTakeaways[0]!.citations[0]!.label).toBe('pdf:p1');
    expect(res.notes.summary.keyTakeaways[1]).toMatchObject({ inferred: true, confidence: 'low' });
    expect(res.notes.summary.keyTakeaways[1]!.citations[0]!.label).toBe('推断');
    expect(res.notes.formulas[0]).toMatchObject({ inferred: false, confidence: 'low' }); // formula_dense downgrade
    expect(res.notes.supplements).toEqual([]); // single-modality stripped
    expect(res.questionsArtifact.questions).toHaveLength(1);
  });

  it('rejects truncated length output and succeeds on retry', async () => {
    const { source, chapter, segmentMap } = stubCtx();
    let calls = 0;
    const flakyLlm: LLMProvider = {
      modelName: 'test-flaky',
      async completeJson() {
        calls++;
        if (calls === 1)
          return {
            model: 'test-flaky',
            finishReason: 'length',
            inputTokens: 100,
            outputTokens: 6144,
            estimatedCost: 0.01,
            currency: 'CNY',
            content: '{"summary":{"overview":"cut...',
          };
        return {
          model: 'test-flaky',
          finishReason: 'stop',
          inputTokens: 100,
          outputTokens: 200,
          estimatedCost: 0.002,
          currency: 'CNY',
          content: JSON.stringify({
            summary: {
              overview: '完整概览',
              keyTakeaways: [{ text: '要点', refs: ['P1'] }],
              examFocus: [],
            },
            formulas: [],
            full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
            supplements: [],
            questions: [],
          }),
        };
      },
    };
    const res = await generateChapterArtifacts({
      courseId: 'crs_1',
      chapter,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [source],
      segmentMap,
      llm: flakyLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: 'h2',
    });
    expect(calls).toBe(2);
    expect(res.notes.summary.overview).toBe('完整概览');
  });

  it('tolerates string steps/options/refs, numeric answers, and null optional fields without wasting retries', async () => {
    const { source, chapter, segmentMap } = stubCtx();
    let calls = 0;
    const quirkyLlm: LLMProvider = {
      modelName: 'test-quirky',
      async completeJson() {
        calls++;
        return {
          model: 'test-quirky',
          finishReason: 'stop',
          inputTokens: 300,
          outputTokens: 500,
          estimatedCost: 0.004,
          currency: 'CNY',
          content: JSON.stringify({
            summary: {
              overview: '系统数学模型概览',
              keyTakeaways: [{ text: '拉氏变换化微分为代数', refs: 'P1, P2' }],
              examFocus: [{ text: '传递函数定义', refs: null }],
            },
            formulas: [
              {
                name: '传递函数',
                latex: 'G(s)=\\frac{C(s)}{R(s)}',
                variables: { C: '输出拉氏变换', R: '输入拉氏变换' },
                conditions: null,
                refs: 'P2',
              },
            ],
            full: {
              concepts: [
                {
                  title: '传递函数',
                  explanation: '零初始条件下输出与输入拉氏变换之比',
                  refs: 'P1',
                },
              ],
              derivations: [
                {
                  title: '二阶系统传递函数推导',
                  steps: '1. 列写微分方程\n2. 零初始条件下取拉氏变换\n3. 整理得到 G(s)',
                  refs: 'P2',
                },
              ],
              examples: [],
              pitfalls: [{ text: '必须满足零初始条件', refs: ['P1'] }],
            },
            supplements: [],
            questions: [
              {
                sourceNumber: 1,
                type: 'choice',
                difficulty: 'easy',
                stem: '传递函数的前提条件是？',
                options: 'A. 零初始条件\nB. 非线性时变',
                answer: 'A',
                explanation: '线性定常系统在零初始条件下定义',
                refs: 'P1',
              },
              {
                sourceNumber: 2,
                type: 'calculation',
                difficulty: 'medium',
                stem: '零输入时系统稳态输出为？',
                options: null,
                answer: 0,
                explanation: ['输入为零', '线性系统零初始响应为零'],
                refs: 'P2',
              },
            ],
          }),
        };
      },
    };

    const res = await generateChapterArtifacts({
      courseId: 'crs_1',
      chapter,
      modality: 'pdf_only',
      pureTextMode: false,
      sources: [source],
      segmentMap,
      llm: quirkyLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: 'h3',
    });

    expect(calls).toBe(1);
    expect(res.notes.full.derivations[0]?.steps).toEqual([
      '1. 列写微分方程',
      '2. 零初始条件下取拉氏变换',
      '3. 整理得到 G(s)',
    ]);
    expect(res.notes.formulas[0]?.variables).toBe('C: 输出拉氏变换；R: 输入拉氏变换');
    expect(res.notes.formulas[0]?.conditions).toBeUndefined();
    expect(res.questionsArtifact.questions[0]?.options).toEqual(['A. 零初始条件', 'B. 非线性时变']);
    expect(res.questionsArtifact.questions[0]?.sourceNumber).toBe('1');
    expect(res.questionsArtifact.questions[1]?.answer).toBe('0');
    expect(res.questionsArtifact.questions[1]?.options).toBeUndefined();

    const batch = LLMExerciseBatchOutputSchema.parse({
      questions: [
        {
          sourceNumber: 1,
          type: 'fill',
          difficulty: '基础',
          stem: '负反馈闭环传递函数分母为 1+G(s)H(s) 的空是？',
          answer: '1+G(s)H(s)',
          explanation: '梅森公式基本结论',
          refs: 'P1',
        },
        {
          sourceNumber: 2,
          type: 'short',
          difficulty: '易',
          stem: '简述闭环系统稳定性定义。',
          answer: '有界输入产生有界输出',
          explanation: 'BIBO 稳定',
          refs: 'P1',
        },
        {
          sourceNumber: 3,
          type: 'calc',
          difficulty: '中等',
          stem: '求二阶系统阻尼比。',
          answer: '0.5',
          explanation: '由特征方程对比系数求得',
          refs: 'P2',
        },
        {
          sourceNumber: 4,
          type: '选择题',
          difficulty: '中',
          stem: '系统稳态误差取决于？',
          options: ['A. 开环增益', 'B. 系统型别与输入'],
          answer: 'B',
          explanation: '终值定理',
          refs: 'P2',
        },
      ],
      answerEntries: [{ sourceNumber: 3, answer: 42, refs: 'P2' }],
      questionTypes: '选择题、计算题',
      pitfalls: [],
      formulas: [],
    });
    expect(batch.questions.map((q) => [q.type, q.difficulty])).toEqual([
      ['fill_blank', 'easy'],
      ['short_answer', 'easy'],
      ['calculation', 'medium'],
      ['choice', 'medium'],
    ]);
    expect(batch.answerEntries[0]).toEqual({ sourceNumber: '3', answer: '42', refs: ['P2'] });
    expect(batch.questionTypes).toEqual(['选择题', '计算题']);

    // Also verify missing `full` object (e.g. short/exercise section) defaults cleanly instead of throwing
    const omittedFullLlm: LLMProvider = {
      modelName: 'test-no-full',
      async completeJson() {
        return {
          model: 'test-no-full',
          finishReason: 'stop',
          inputTokens: 100,
          outputTokens: 150,
          estimatedCost: 0.001,
          currency: 'CNY',
          content: JSON.stringify({
            summary: { overview: '习题小结', keyTakeaways: [{ text: '核心考点', refs: ['P1'] }] },
            questions: [
              {
                type: 'short',
                difficulty: '难',
                stem: '说明劳斯判据特殊情况处理。',
                answer: '辅助多项式求导替代全零行',
                explanation: '劳斯表全零行规则',
                refs: ['P1'],
              },
            ],
          }),
        };
      },
    };
    const noFullRes = await generateChapterArtifacts({
      courseId: 'crs_1',
      chapter,
      modality: 'pdf_only',
      pureTextMode: false,
      sources: [source],
      segmentMap,
      llm: omittedFullLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: 'h4',
    });
    expect(noFullRes.notes.full).toEqual({
      concepts: [],
      derivations: [],
      examples: [],
      pitfalls: [],
    });
    expect(noFullRes.questionsArtifact.questions[0]).toMatchObject({
      type: 'short_answer',
      difficulty: 'hard',
    });
  });
});

describe('Question deduplication', () => {
  it('removes exact normalized duplicates and high-Jaccard near duplicates within the same chapter', () => {
    const base: Omit<Question, 'id' | 'stem' | 'dedupeHash'> = {
      courseId: 'c1',
      chapterId: 'ch_01',
      type: 'short_answer',
      difficulty: 'medium',
      answer: '闭区间连续，开区间可导，端点相等',
      explanation: '罗尔定理三要素',
      citations: [{ kind: 'pdf', label: 'pdf:p1', page: 1, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
    };
    const deduped = deduplicateQuestions([
      { ...base, id: 'q1', stem: '简述罗尔定理成立的三个核心条件。', dedupeHash: '' },
      { ...base, id: 'q2', stem: '简述罗尔定理成立的三个核心条件！', dedupeHash: '' },
      { ...base, id: 'q3', stem: '简述罗尔定理成立的三个核心条件是什么', dedupeHash: '' },
      {
        ...base,
        id: 'q4',
        stem: '拉格朗日中值定理的几何意义是什么？',
        answer: '切线平行于割线',
        dedupeHash: '',
      },
    ]);
    expect(deduped.map((q) => q.id)).toEqual(['q1', 'q4']);
  });
});
