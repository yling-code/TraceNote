import { describe, expect, it } from 'vitest';
import {
  deduplicateQuestions,
  generateChapterArtifacts,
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
