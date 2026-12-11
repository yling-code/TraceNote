import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  filterAndSortFlashcardsForReview,
  formatAnkiDeckName,
  type AnkiCard,
  type Source,
} from '@course-notes/core/shared';
import { parseCardForDisplay } from '@/components/AnkiPanel';
import { summarizeExerciseDetection } from '@/components/EstimateCard';
import {
  MathFormula,
  MathText,
  normalizeMalformedDisplayBlocks,
  sanitizeTexBlanks,
  upgradeBareMath,
} from '@/components/MathText';
import { detectFigureQuestion } from '@/components/QuizPanel';
import {
  clearLocalMasteryScope,
  getLocalMasteryStorageKey,
  loadLocalMasteryMap,
  updateLocalQuestionMastery,
  updateLocalQuestionMasteryWithStatus,
} from '@/lib/local-mastery';

(globalThis as unknown as { React: typeof React }).React = React;

const stripAnnotations = (html: string) =>
  html.replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, '');

describe('TraceNote UI math & flashcard presentation utilities', () => {
  it('upgrades bare subscripts, derivatives, and full un-delimited LaTeX equations without touching code identifiers', () => {
    const html1 = stripAnnotations(
      renderToStaticMarkup(
        React.createElement(MathText, {
          text: "x_1,x_2 为输入，y_1,y_2 为对应输出；设 g(x)=f'(x)。",
        }),
      ),
    );
    expect(html1).toContain('katex');
    expect(html1).not.toContain('katex-error');
    expect(html1).not.toContain('x_1');
    expect(html1).toContain('<msub><mi>x</mi><mn>1</mn></msub>');

    const html2 = stripAnnotations(
      renderToStaticMarkup(
        React.createElement(MathText, {
          text: '方程：\\frac{d^3 c}{dt^3}+3\\frac{d^2 c}{dt^2}+6\\frac{dc}{dt}+8c=r(t)。原方程：c(t)=3r(t)+6\\frac{dr}{dt}+5\\int_{-}^{t} r(\\tau)d\\tau。',
        }),
      ),
    );
    expect(html2).toContain('katex');
    expect(html2).not.toContain('katex-error');
    expect(html2).not.toContain('\\frac');
    expect(html2).not.toContain('\\int');

    const html3 = stripAnnotations(
      renderToStaticMarkup(
        React.createElement(MathText, {
          text: '含有 r^2(t)、c^2(t) 等高次项（如 t\\frac{dc}{dt}）不破坏线性。',
        }),
      ),
    );
    expect(html3).toContain('katex');
    expect(html3).not.toContain('katex-error');
    expect(html3).not.toContain('\\frac');

    // Identifiers and URLs must never be turned into math
    expect(upgradeBareMath('json_object ch_01 crs_1f0327490d74')).toBe(
      'json_object ch_01 crs_1f0327490d74',
    );
    expect(upgradeBareMath('https://api.deepseek.com/v1/x_1')).toBe(
      'https://api.deepseek.com/v1/x_1',
    );
  });

  it('handles mixed inline math + prose inside MathFormula and malformed $$$...$$ blocks cleanly', () => {
    const mixed = '$a_n y^{(n)}+\\cdots+a_0 y = b_m u^{(m)}+\\cdots+b_0 u$，其中 $a_i,b_j$ 为常数';
    const formulaHtml = renderToStaticMarkup(React.createElement(MathFormula, { latex: mixed }));
    expect(formulaHtml).toContain('katex');
    expect(formulaHtml).not.toContain('katex-error');
    expect(formulaHtml).toContain('其中');

    const doubleWrapped = `$$${mixed}$$`;
    expect(normalizeMalformedDisplayBlocks(doubleWrapped)).toBe(mixed);
    const cardHtml = renderToStaticMarkup(React.createElement(MathText, { text: doubleWrapped }));
    expect(cardHtml).toContain('katex');
    expect(cardHtml).not.toContain('katex-error');

    // v0.2.2: fill-in-the-blank underscores inside TeX must render clean underlines without KaTeX double-subscript errors
    const blankFormula1 =
      '特征式的符号交替形式为 Δ=1-\\sum_i L_i+____-\\sum_{i<j<k}L_iL_jL_k+\\cdots，其中乘积项只取互不接触回路。';
    const blankFormula2 = '习题2-26中共有____条前向通路，其中 P_1=____。';
    const explicitBlank = '$P_1 = ____ + x_{12}$';
    for (const sample of [blankFormula1, blankFormula2, explicitBlank]) {
      const rendered = stripAnnotations(
        renderToStaticMarkup(React.createElement(MathText, { text: sample })),
      );
      expect(rendered).toContain('katex');
      expect(rendered).not.toContain('katex-error');
    }
    expect(sanitizeTexBlanks('P_1=____ + x_{12} + \\_\\_')).toContain('\\underline{\\hspace{');
    expect(sanitizeTexBlanks('P_1=____ + x_{12} + \\_\\_')).toContain('x_{12}');
    expect(sanitizeTexBlanks('P_1=____ + x_{12} + \\_\\_')).toContain('\\_\\_');

    // v0.2.2: detect figure-dependent engineering questions and extract PDF page jump citation
    const figRes = detectFigureQuestion({
      stem: '习题2-26（上海交通大学 2013）由信号流图写出传递函数。',
      citations: [{ kind: 'pdf', label: '02_控制系统的·p57', page: 57, confidence: 'high' }],
    });
    expect(figRes.hasFigure).toBe(true);
    expect(figRes.pdfCitation?.page).toBe(57);
    expect(
      detectFigureQuestion({
        stem: '简述闭环系统负反馈调节的基本原理。',
        citations: [{ kind: 'pdf', label: 'pdf:p2', page: 2, confidence: 'high' }],
      }).hasFigure,
    ).toBe(false);
  });

  it('strips noisy bracket prefixes and parses formula/question/exercise Anki cards for clean tactile rendering', () => {
    const chMap = new Map([['ch_01', '第 1 节（p1-p4）']]);
    const formulaCard: AnkiCard = {
      id: 'card_1',
      courseId: 'crs_1',
      chapterId: 'ch_01',
      kind: 'formula',
      front: '[必背公式 · 第 1 节（p1-p4）]\n请写出「闭环偏差信号」的数学表达式与适用条件。',
      back: '$$u_e = u_r - u_f$$\n符号说明：$u_e$ 为偏差电压\n适用条件：负反馈闭环系统',
      tags: ['course-notes', 'ch_01', 'formula'],
      citations: [],
      dedupeHash: '1234567890abcdef',
    };

    const parsedF = parseCardForDisplay(formulaCard, chMap);
    expect(parsedF.badge).toBe('公式');
    expect(parsedF.chapterLabel).toBe('第 1 节');
    expect(parsedF.prompt).toBe('请写出「闭环偏差信号」的数学表达式与适用条件。');
    expect(parsedF.formulaLatex).toBe('u_e = u_r - u_f');
    expect(parsedF.formulaVars).toBe('$u_e$ 为偏差电压');
    expect(parsedF.formulaConds).toBe('负反馈闭环系统');

    const choiceCard: AnkiCard = {
      id: 'card_2',
      courseId: 'crs_1',
      chapterId: 'ch_01',
      kind: 'question',
      front: '[选择题 · easy]\n闭环控制系统的核心是（）。\nA. 结构简单\nB. 负反馈调节',
      back: '答案：B\n解析：利用偏差信号调节。',
      tags: ['course-notes', 'ch_01', 'question', 'choice'],
      citations: [],
      dedupeHash: 'abcdef1234567890',
    };
    const parsedQ = parseCardForDisplay(choiceCard, chMap);
    expect(parsedQ.badge).toBe('选择题');
    expect(parsedQ.prompt).toBe('闭环控制系统的核心是（）。');
    expect(parsedQ.options).toEqual(['A. 结构简单', 'B. 负反馈调节']);
    expect(parsedQ.answerLine).toBe('B');
    expect(parsedQ.explanationLine).toBe('利用偏差信号调节。');

    const exerciseCard: AnkiCard = {
      id: 'card_3',
      courseId: 'crs_1',
      chapterId: 'ch_01',
      kind: 'question',
      front: '[习题1-24 · 计算题 · hard]\n求极限 $\\lim_{x \\to 0} \\frac{\\sin x}{x}$。',
      back: '答案：1（模型解答）\n解析：由重要极限直接得 1。',
      tags: ['course-notes', 'ch_01', 'question', 'calculation', 'wrong'],
      citations: [],
      dedupeHash: 'fedcba0987654321',
    };
    const parsedEx = parseCardForDisplay(exerciseCard, chMap);
    expect(parsedEx.badge).toBe('习题1-24 · 计算题');
    expect(parsedEx.answerLine).toBe('1（模型解答）');
  });

  it('summarizes detected exercise/answer page ranges and persists readonly localStorage mastery cleanly', () => {
    const fakePdfSource: Source = {
      id: 'src_pdf_1',
      courseId: 'crs_1',
      order: 0,
      kind: 'pdf',
      name: 'workbook.pdf',
      relativePath: 'raw/01_workbook.pdf',
      byteSize: 1024,
      sha256: 'abc',
      charCount: 500,
      createdAt: new Date().toISOString(),
      pages: [
        {
          page: 1,
          charCount: 100,
          imageOpCount: 0,
          mathSymbolCount: 0,
          garbledCount: 0,
          kind: 'text',
          ocrStatus: 'not_needed',
        },
        {
          page: 2,
          charCount: 100,
          imageOpCount: 0,
          mathSymbolCount: 0,
          garbledCount: 0,
          kind: 'text',
          ocrStatus: 'not_needed',
          isExercisePage: true,
        },
        {
          page: 3,
          charCount: 100,
          imageOpCount: 0,
          mathSymbolCount: 0,
          garbledCount: 0,
          kind: 'text',
          ocrStatus: 'not_needed',
          isExercisePage: true,
        },
        {
          page: 4,
          charCount: 80,
          imageOpCount: 0,
          mathSymbolCount: 0,
          garbledCount: 0,
          kind: 'text',
          ocrStatus: 'not_needed',
          isAnswerPage: true,
        },
      ],
    };
    const detection = summarizeExerciseDetection([fakePdfSource]);
    expect(detection.hasDetectedPages).toBe(true);
    expect(detection.items[0]?.exerciseRangeText).toBe('2-3');
    expect(detection.items[0]?.answerRangeText).toBe('4');

    // Mock browser window.localStorage for readonly mastery fallback verification
    const mem = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => {
          mem.set(k, v);
        },
      },
    };
    try {
      const m1 = updateLocalQuestionMastery(
        'crs_demo_calculus',
        { id: 'q_1', chapterId: 'ch_01', dedupeHash: 'h_1' },
        'wrong',
        'B',
      );
      expect(m1['q_1']?.status).toBe('wrong');
      expect(loadLocalMasteryMap('crs_demo_calculus')['q_1']?.lastAnswer).toBe('B');

      updateLocalQuestionMastery(
        'crs_demo_calculus',
        { id: 'q_2', chapterId: 'ch_02', dedupeHash: 'h_2' },
        'mastered',
      );
      const afterScopeClear = clearLocalMasteryScope('crs_demo_calculus', new Set(['ch_01']));
      expect(afterScopeClear['q_1']).toBeUndefined();
      expect(afterScopeClear['q_2']?.status).toBe('mastered');

      // Audit #6: guard against prototype pollution keys in localStorage JSON
      mem.set(
        getLocalMasteryStorageKey('crs_proto'),
        JSON.stringify({
          __proto__: { status: 'wrong', chapterId: 'ch_01' },
          constructor: { status: 'wrong', chapterId: 'ch_01' },
          safe_q1: { status: 'mastered', chapterId: 'ch_01', attempts: 1 },
        }),
      );
      const safeLoaded = loadLocalMasteryMap('crs_proto');
      expect(Object.getPrototypeOf(safeLoaded)).toBeNull();
      expect(safeLoaded['safe_q1']?.status).toBe('mastered');
      expect(({} as Record<string, unknown>)['status']).toBeUndefined();

      // Audit #6: report persisted: false when localStorage throws (private mode / quota exceeded)
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: () => null,
          setItem: () => {
            throw new Error('QuotaExceededError');
          },
        },
      };
      const quotaRes = updateLocalQuestionMasteryWithStatus(
        'crs_demo_calculus',
        { id: 'q_3', chapterId: 'ch_01', dedupeHash: 'h_3' },
        'wrong',
      );
      expect(quotaRes.persisted).toBe(false);
      expect(quotaRes.items['q_3']?.status).toBe('wrong');
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }

    // P3: Shared core helpers for review ordering and human-readable Anki deck naming
    expect(
      formatAnkiDeckName('高等数学', { chapterId: 'ch_01', chapterTitle: '第一章 微分中值定理' }),
    ).toBe('高等数学::第一章 微分中值定理');
    const sampleCards: AnkiCard[] = [
      {
        id: 'c_f',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'formula',
        front: 'F',
        back: 'B',
        tags: [],
        citations: [],
        dedupeHash: 'hf',
      },
      {
        id: 'c_q1',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        questionId: 'q1',
        kind: 'question',
        front: 'Q1',
        back: 'A1',
        tags: [],
        citations: [],
        dedupeHash: 'hq1',
      },
      {
        id: 'c_q2',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        questionId: 'q2',
        kind: 'question',
        front: 'Q2',
        back: 'A2',
        tags: [],
        citations: [],
        dedupeHash: 'hq2',
      },
      {
        id: 'c_q3',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        questionId: 'q3',
        kind: 'question',
        front: 'Q3',
        back: 'A3',
        tags: [],
        citations: [],
        dedupeHash: 'hq3',
      },
    ];
    const sortedReview = filterAndSortFlashcardsForReview(sampleCards, {
      q1: {
        questionId: 'q1',
        chapterId: 'ch_01',
        status: 'mastered',
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      q2: {
        questionId: 'q2',
        chapterId: 'ch_01',
        status: 'review',
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      q3: {
        questionId: 'q3',
        chapterId: 'ch_01',
        status: 'wrong',
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    expect(sortedReview.map((c) => c.questionId)).toEqual(['q3', 'q2']);

    // v0.2.1: needs_review mode strictly excludes unmarked cards (q4) while unmastered includes them
    const withUnmarked: AnkiCard[] = [
      ...sampleCards,
      {
        id: 'c_q4',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        questionId: 'q4',
        kind: 'question',
        front: 'Q4',
        back: 'A4',
        tags: [],
        citations: [],
        dedupeHash: 'hq4',
      },
    ];
    const masteryFixture = {
      q1: {
        questionId: 'q1',
        chapterId: 'ch_01',
        status: 'mastered' as const,
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      q2: {
        questionId: 'q2',
        chapterId: 'ch_01',
        status: 'review' as const,
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      q3: {
        questionId: 'q3',
        chapterId: 'ch_01',
        status: 'wrong' as const,
        attempts: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };
    expect(
      filterAndSortFlashcardsForReview(withUnmarked, masteryFixture, undefined, 'needs_review').map(
        (c) => c.questionId,
      ),
    ).toEqual(['q3', 'q2']);
    expect(
      filterAndSortFlashcardsForReview(withUnmarked, masteryFixture, undefined, 'unmastered').map(
        (c) => c.questionId,
      ),
    ).toEqual(['q3', 'q2', 'q4']);
  });
});
