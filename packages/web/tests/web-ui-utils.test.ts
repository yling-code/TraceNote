import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MS_PER_DAY,
  aggregateGlobalStudyAnalytics,
  computeDueReviewSummary,
  computeStudyAnalytics,
  filterAndSortFlashcardsForReview,
  filterQuestionsByMistakeTag,
  formatAnkiDeckName,
  generateMockExamPaper,
  gradeExamSubmission,
  summarizeMistakeTags,
  type AnkiCard,
  type Question,
  type Source,
} from '@course-notes/core/shared';
import { parseCardForDisplay } from '@/components/AnkiPanel';
import { ZeroApiSubscriptionPanel, buildAgentBridgeCommand } from '@/components/BridgeModals';
import { adaptSanitizedSvgForTheme, normalizeMermaidCode } from '@/components/DiagramBlock';
import {
  resolveDefaultExerciseSolveMode,
  summarizeExerciseDetection,
} from '@/components/EstimateCard';
import { sanitizeTruncatedMathSnippet } from '@/components/GlobalSearchModal';
import {
  MathFormula,
  MathText,
  normalizeMalformedDisplayBlocks,
  sanitizeTexBlanks,
  upgradeBareMath,
} from '@/components/MathText';
import { HomeStudyHeatmapCard } from '@/components/StudyAnalyticsCard';
import {
  appendLocalExamSession,
  deleteLocalExamRecord,
  loadLocalExamRecords,
} from '@/lib/local-exams';
import { computeCanvasCropSelection } from '@/components/PdfPageInlinePreview';
import {
  QUIZ_MISTAKE_TAG_LABELS,
  answerMentionsFigure,
  buildTutorHistoryPayload,
  detectFigureQuestion,
  filterQuestionsForQuizView,
  formatQuestionReviewHint,
  formatTutorReplyForUserNote,
  formatTutorReplyNoteBlock,
  parseInitialMasteryFilter,
  resolveQuestionPdfTargets,
} from '@/components/QuizPanel';
import { clampPageNumber, isKeyboardShortcutBlocked } from '@/components/ReaderNavControls';
import { parseSlideSegmentForView } from '@/components/SlidePane';
import { extractFormulaIndexFromAnkiCards, filterTocGroups } from '@/lib/toc-search';
import {
  clearLocalMasteryScope,
  getLocalMasteryStorageKey,
  loadLocalMasteryMap,
  loadLocalStudyActivity,
  updateLocalQuestionMastery,
  updateLocalQuestionMasteryWithStatus,
  updateLocalQuestionMistakeTag,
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

  it('v0.3.0: sanitizes & dark-theme-adapts SVG diagrams, separates textbook vs answer-key PDF previews, and filters quiz & TOC by problem number / formula', () => {
    expect(normalizeMermaidCode('```mermaid\nflowchart LR\n  A-->B\n```')).toBe(
      'flowchart LR\n  A-->B',
    );

    const rawSvg =
      '<svg viewBox="0 0 120 60"><script>alert(1)</script><rect x="2" y="2" width="116" height="56" fill="#ffffff" stroke="#155e5f"/><text x="20" y="35" fill="#111111">f(x)</text></svg>';
    const lightSvg = adaptSanitizedSvgForTheme(rawSvg, 'light');
    const darkSvg = adaptSanitizedSvgForTheme(rawSvg, 'dark');
    expect(lightSvg).not.toContain('script');
    expect(lightSvg).toContain('stroke="#155e5f"');
    expect(darkSvg).not.toContain('script');
    expect(darkSvg).toContain('fill="#1f252d"');
    expect(darkSvg).toContain('stroke="#46b5b3"');
    expect(darkSvg).toContain('fill="#e8edf3"');
    expect(adaptSanitizedSvgForTheme('<div>not svg</div>', 'dark')).toBeNull();

    // Separate textbook source PDF citation from companion answer-key PDF citation
    const sources: Source[] = [
      {
        id: 'src_book',
        courseId: 'crs_1',
        order: 0,
        kind: 'pdf',
        name: '自控习题集.pdf',
        relativePath: 'raw/01_book.pdf',
        byteSize: 100,
        sha256: 'h1',
        contentMode: 'exercise',
        charCount: 100,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'src_ans',
        courseId: 'crs_1',
        order: 1,
        kind: 'pdf',
        name: '配套答案详解.pdf',
        relativePath: 'raw/02_ans.pdf',
        byteSize: 100,
        sha256: 'h2',
        contentMode: 'answer_key',
        charCount: 100,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    expect(resolveDefaultExerciseSolveMode(sources)).toBe('extract_only');
    expect(resolveDefaultExerciseSolveMode([sources[0]!])).toBe('solve_all');

    const chapters = [
      {
        id: 'ch_01',
        courseId: 'crs_1',
        index: 1,
        title: '第二章 信号流图习题',
        level: 0,
        kind: 'exercise' as const,
        origin: 'pdf_outline' as const,
        pdfSourceId: 'src_book',
        pageStart: 56,
        pageEnd: 58,
        pdfSegmentIds: [],
        transcriptSegmentIds: [],
        alignment: null,
        charCount: 500,
        warnings: [],
        notesStatus: 'ready' as const,
      },
    ];

    const pdfTargets = resolveQuestionPdfTargets(
      {
        chapterId: 'ch_01',
        citations: [
          { kind: 'pdf', label: 'pdf:p57', page: 57, confidence: 'high' },
          {
            kind: 'pdf',
            label: '答案册·p14',
            sourceId: 'src_ans',
            page: 14,
            confidence: 'high',
          },
        ],
      },
      chapters,
      sources,
    );
    expect(pdfTargets.questionPdf?.sourceId).toBe('src_book');
    expect(pdfTargets.questionPdf?.page).toBe(57);
    expect(pdfTargets.answerKeyPdfs).toHaveLength(1);
    expect(pdfTargets.answerKeyPdfs[0]?.sourceId).toBe('src_ans');
    expect(pdfTargets.answerKeyPdfs[0]?.page).toBe(14);
    expect(
      answerMentionsFigure({ answer: '见根轨迹草图', explanation: '如图所示渐近线交点为 -2' }),
    ).toBe(true);
    expect(answerMentionsFigure({ answer: 'B', explanation: '直接代入求导公式即可' })).toBe(false);

    // Multi-dimensional quiz filtering + normalized problem number search ("2.26" matches "习题2-26")
    const sampleQuestions = [
      {
        id: 'q_pending_fig',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        sourceNumber: '习题2-26',
        answerStatus: 'pending' as const,
        type: 'calculation' as const,
        difficulty: 'hard' as const,
        stem: '由如图所示信号流图求闭环传递函数。',
        answer: '',
        explanation: '',
        citations: [
          { kind: 'pdf' as const, label: 'pdf:p57', page: 57, confidence: 'high' as const },
        ],
        inferred: false,
        confidence: 'high' as const,
        dedupeHash: 'dq1',
      },
      {
        id: 'q_edited',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        sourceNumber: '习题2-27',
        answerStatus: 'user_edited' as const,
        type: 'short_answer' as const,
        difficulty: 'medium' as const,
        stem: '简述劳斯判据稳定充要条件。',
        answer: '第一列全大于零',
        explanation: '劳斯表首列元素符号不变',
        userNote: '注意全零行特例',
        citations: [],
        inferred: false,
        confidence: 'high' as const,
        dedupeHash: 'dq2',
      },
    ];

    expect(
      filterQuestionsForQuizView({
        questions: sampleQuestions,
        masteryMap: {},
        masteryFilter: 'all',
        sourceFilter: 'pending',
        searchQuery: '2.26',
      }).map((q) => q.id),
    ).toEqual(['q_pending_fig']);

    expect(
      filterQuestionsForQuizView({
        questions: sampleQuestions,
        masteryMap: {},
        masteryFilter: 'all',
        sourceFilter: 'figure',
        searchQuery: '',
      }).map((q) => q.id),
    ).toEqual(['q_pending_fig']);

    expect(
      filterQuestionsForQuizView({
        questions: sampleQuestions,
        masteryMap: {},
        masteryFilter: 'all',
        sourceFilter: 'user_edited',
        searchQuery: '全零行',
      }).map((q) => q.id),
    ).toEqual(['q_edited']);

    // Origin filter separates book exercises from AI-generated lecture questions and keeps official filter pure
    const aiLectureQ: Question = {
      ...sampleQuestions[0]!,
      id: 'q_ai_lec',
      chapterId: 'ch_lec',
      sourceNumber: undefined,
      answerStatus: 'official',
      answerInferred: false,
      stem: '简述闭环系统稳定性的充要条件。',
      answer: '闭环极点全部位于 s 左半平面。',
    };
    const kindMap = new Map<string, 'lecture' | 'exercise'>([
      ['ch_01', 'exercise'],
      ['ch_lec', 'lecture'],
    ]);
    expect(
      filterQuestionsForQuizView({
        questions: [...sampleQuestions, aiLectureQ],
        masteryMap: {},
        masteryFilter: 'all',
        sourceFilter: 'all',
        searchQuery: '',
        originFilter: 'book',
        chapterKindById: kindMap,
      }).map((q) => q.id),
    ).toEqual(['q_pending_fig', 'q_edited']);
    expect(
      filterQuestionsForQuizView({
        questions: [...sampleQuestions, aiLectureQ],
        masteryMap: {},
        masteryFilter: 'all',
        sourceFilter: 'all',
        searchQuery: '',
        originFilter: 'ai_generated',
        chapterKindById: kindMap,
      }).map((q) => q.id),
    ).toEqual(['q_ai_lec']);
    expect(
      filterQuestionsForQuizView({
        questions: [...sampleQuestions, aiLectureQ],
        masteryMap: {},
        masteryFilter: 'all',
        sourceFilter: 'official',
        searchQuery: '',
        chapterKindById: kindMap,
      }).map((q) => q.id),
    ).toEqual([]);

    // TOC formula search extraction & filtering
    const formulaIdx = extractFormulaIndexFromAnkiCards([
      {
        kind: 'formula',
        chapterId: 'ch_01',
        front: '[必背公式 · 第二章]\n请写出「梅森增益公式」的数学表达式与适用条件。',
      },
    ]);
    expect(formulaIdx['ch_01']).toEqual(['梅森增益公式']);
    const tocFiltered = filterTocGroups(
      [
        {
          key: 'single:ch_01',
          title: '第二章 信号流图习题',
          isGroup: false,
          chapters,
          chapterIds: ['ch_01'],
          readyCount: 1,
          hasExercise: true,
          hasWarnings: false,
        },
      ],
      '梅森',
      formulaIdx,
    );
    expect(tocFiltered.groups).toHaveLength(1);
    expect(tocFiltered.matchedFormulaByChapter['ch_01']).toBe('梅森增益公式');

    // Guard against RSC importing helper functions from 'use client' component modules
    const coursePageSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/app/courses/[id]/page.tsx'),
      'utf8',
    );
    expect(coursePageSrc).toContain("from '@/lib/toc-search'");
    expect(coursePageSrc).not.toMatch(
      /import\s*\{[^}]*extractFormulaIndexFromAnkiCards[^}]*\}\s*from\s*['"]@\/components\//,
    );
  });

  it('v0.4.0: syncs SM-2 spaced repetition in localStorage, filters due_today with review hints, computes canvas crop rects, and appends tutor notes idempotently', () => {
    const baseNowIso = '2026-12-19T00:00:00.000Z';
    const baseNowMs = Date.parse(baseNowIso);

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
      // 1. Readonly localStorage mastery records SM-2 fields via computeNextReviewState
      updateLocalQuestionMastery(
        'crs_demo_calculus',
        { id: 'q_wrong', chapterId: 'ch_01', dedupeHash: 'hw' },
        'wrong',
        'A',
        baseNowIso,
      );
      updateLocalQuestionMastery(
        'crs_demo_calculus',
        { id: 'q_m1', chapterId: 'ch_01', dedupeHash: 'hm1' },
        'mastered',
        'B',
        baseNowIso,
      );
      // 2nd consecutive mastered while NOT due MUST NOT inflate repetitions/interval/attempts!
      updateLocalQuestionMastery(
        'crs_demo_calculus',
        { id: 'q_m1', chapterId: 'ch_01', dedupeHash: 'hm1' },
        'mastered',
        'B',
        baseNowIso,
      );
      const afterEarlyClick = loadLocalMasteryMap('crs_demo_calculus');
      expect(afterEarlyClick['q_m1']?.intervalDays).toBe(1);
      expect(afterEarlyClick['q_m1']?.repetitions).toBe(1);
      expect(afterEarlyClick['q_m1']?.attempts).toBe(1);

      // 2nd consecutive mastered AFTER due date advances intervalDays from 1 -> 3
      updateLocalQuestionMastery(
        'crs_demo_calculus',
        { id: 'q_m1', chapterId: 'ch_01', dedupeHash: 'hm1' },
        'mastered',
        'B',
        new Date(baseNowMs + MS_PER_DAY).toISOString(),
      );

      // Out-of-range easeFactor stored in localStorage is clamped into [1.3, 3.0] on load
      mem.set(
        getLocalMasteryStorageKey('crs_ef_clamp'),
        JSON.stringify({
          q_low: {
            questionId: 'q_low',
            chapterId: 'ch_01',
            status: 'wrong',
            attempts: 1,
            updatedAt: baseNowIso,
            easeFactor: 1.0,
          },
          q_high: {
            questionId: 'q_high',
            chapterId: 'ch_01',
            status: 'mastered',
            attempts: 1,
            updatedAt: baseNowIso,
            easeFactor: 5.0,
          },
        }),
      );
      const clampedMap = loadLocalMasteryMap('crs_ef_clamp');
      expect(clampedMap['q_low']?.easeFactor).toBe(1.3);
      expect(clampedMap['q_high']?.easeFactor).toBe(3.0);

      const loaded = loadLocalMasteryMap('crs_demo_calculus');
      expect(loaded['q_wrong']?.intervalDays).toBe(0);
      expect(loaded['q_wrong']?.repetitions).toBe(0);
      expect(loaded['q_wrong']?.nextReviewAt).toBe(baseNowIso);

      expect(loaded['q_m1']?.intervalDays).toBe(3);
      expect(loaded['q_m1']?.repetitions).toBe(2);
      expect(loaded['q_m1']?.easeFactor).toBeGreaterThan(2.5);

      const checkAtDay1 = baseNowMs + MS_PER_DAY;
      expect(formatQuestionReviewHint(undefined, checkAtDay1)).toBeNull();
      expect(formatQuestionReviewHint(loaded['q_wrong'], checkAtDay1)).toEqual({
        label: '已到期',
        isDue: true,
      });
      expect(formatQuestionReviewHint(loaded['q_m1'], checkAtDay1)).toEqual({
        label: '3 天后复习',
        isDue: false,
      });
      expect(
        formatQuestionReviewHint(
          {
            status: 'review',
            updatedAt: baseNowIso,
            nextReviewAt: new Date(checkAtDay1 + 6 * 60 * 60 * 1000).toISOString(),
          },
          checkAtDay1,
        ),
      ).toEqual({
        label: '6 小时后复习',
        isDue: false,
      });

      const qs: Question[] = [
        {
          id: 'q_m1',
          courseId: 'crs_demo_calculus',
          chapterId: 'ch_01',
          type: 'choice',
          difficulty: 'easy',
          stem: '求导题 1',
          options: ['A. 1', 'B. 2'],
          answer: 'B',
          explanation: '解析 1',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'hm1',
        },
        {
          id: 'q_wrong',
          courseId: 'crs_demo_calculus',
          chapterId: 'ch_01',
          type: 'choice',
          difficulty: 'medium',
          stem: '求导题 2',
          options: ['A. 1', 'B. 2'],
          answer: 'B',
          explanation: '解析 2',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'hw',
        },
      ];

      expect(computeDueReviewSummary(qs, loaded, checkAtDay1).totalDue).toBe(1);
      expect(
        filterQuestionsForQuizView({
          questions: qs,
          masteryMap: loaded,
          masteryFilter: parseInitialMasteryFilter('due_today'),
          sourceFilter: 'all',
          searchQuery: '',
          nowMs: checkAtDay1,
        }).map((q) => q.id),
      ).toEqual(['q_wrong']);

      // After 3 more days, q_m1 becomes due for consolidation (ordered after urgent wrong item)
      const checkAtDay5 = baseNowMs + 5 * MS_PER_DAY;
      expect(
        filterQuestionsForQuizView({
          questions: qs,
          masteryMap: loaded,
          masteryFilter: 'due_today',
          sourceFilter: 'all',
          searchQuery: '',
          nowMs: checkAtDay5,
        }).map((q) => q.id),
      ).toEqual(['q_wrong', 'q_m1']);
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }

    expect(parseInitialMasteryFilter('due_today')).toBe('due_today');
    expect(parseInitialMasteryFilter('unknown_mode')).toBe('all');

    // 2. Reverse-drag & out-of-bounds clamping for PDF canvas crop selection
    const crop = computeCanvasCropSelection({ x: 0.8, y: 0.75 }, { x: 0.2, y: 0.25 }, 1200, 1600);
    expect(crop.sx).toBe(240);
    expect(crop.sy).toBe(400);
    expect(crop.sw).toBe(720);
    expect(crop.sh).toBe(800);

    const clamped = computeCanvasCropSelection({ x: -0.2, y: 1.4 }, { x: 0.5, y: 0.5 }, 1000, 1000);
    expect(clamped.sx).toBe(0);
    expect(clamped.sy).toBe(500);
    expect(clamped.sw).toBe(500);
    expect(clamped.sh).toBe(500);

    // 3. Tutor reply note appending preserves prior note & guards duplicate clicks
    const note1 = formatTutorReplyForUserNote(
      '易错点：注意分母不为零',
      '为什么 x=0 可去？',
      '因为 $\\lim_{x\\to 0}\\frac{\\sin x}{x}=1$ 极限存在。',
    );
    expect(note1).toContain('易错点：注意分母不为零');
    expect(note1).toContain('【追问】为什么 x=0 可去？');
    expect(note1).toContain('【助教】因为 $\\lim_{x\\to 0}\\frac{\\sin x}{x}=1$ 极限存在。');
    expect(
      formatTutorReplyForUserNote(
        note1,
        '为什么 x=0 可去？',
        '因为 $\\lim_{x\\to 0}\\frac{\\sin x}{x}=1$ 极限存在。',
      ),
    ).toBe(note1);

    // 3b. Tutor history payload builder keeps ONLY complete (user, assistant) pairs with turnToken signatures (max 6)
    const builtHistory = buildTutorHistoryPayload([
      { role: 'user', content: '孤儿提问（上次请求失败）' },
      { role: 'user', content: '正常提问 1' },
      { role: 'assistant', content: '正常回答 1', turnToken: 'tok_1' },
      { role: 'user', content: '正常提问 2' },
      { role: 'assistant', content: '正常回答 2', turnToken: 'tok_2' },
      { role: 'user', content: '末尾孤儿提问' },
    ]);
    expect(builtHistory).toEqual([
      { role: 'user', content: '正常提问 1' },
      { role: 'assistant', content: '正常回答 1', signature: 'tok_1' },
      { role: 'user', content: '正常提问 2' },
      { role: 'assistant', content: '正常回答 2', signature: 'tok_2' },
    ]);
    expect(formatTutorReplyNoteBlock('问', '答')).toBe('【追问】问\n【助教】答');

    // 4. MathText renders inline Markdown **bold** and `code` cleanly alongside KaTeX in tutor replies
    const tutorHtml = stripAnnotations(
      renderToStaticMarkup(
        React.createElement(MathText, {
          text: "1. **核对已知前提**：确认 `f(x)` 连续，且满足 $\\frac{d}{dx}f(x)=f'(x)$。",
        }),
      ),
    );
    expect(tutorHtml).toContain('<strong>核对已知前提</strong>');
    expect(tutorHtml).not.toContain('**核对已知前提**');
    expect(tutorHtml).toContain('<code');
    expect(tutorHtml).toContain('katex');
    expect(tutorHtml).not.toContain('katex-error');
  });

  it('renders ZeroApiSubscriptionPanel expanded by default when unconfigured, collapsed when configured, and hidden in readOnlyDemo/isDemo', () => {
    const sampleChapters = [
      {
        id: 'ch_01',
        courseId: 'crs_bridge_01',
        index: 0,
        title: '第一章 绪论',
        kind: 'lecture' as const,
        origin: 'pdf_outline' as const,
        pdfSegmentIds: ['seg_1'],
        transcriptSegmentIds: [],
        warnings: [],
        notesStatus: 'pending' as const,
      },
    ];

    const cmd = buildAgentBridgeCommand('crs_bridge_01');
    expect(cmd).toContain('docs/AGENT_SKILL.md');
    expect(cmd).toContain('pnpm cli bridge');
    expect(cmd).toContain('crs_bridge_01');
    expect(cmd).toContain('finalize');

    const unconfiguredHtml = renderToStaticMarkup(
      React.createElement(ZeroApiSubscriptionPanel, {
        courseId: 'crs_bridge_01',
        chapters: sampleChapters,
        capabilitiesMode: 'unconfigured',
        onOpenChapterBridge: () => undefined,
      }),
    );
    expect(unconfiguredHtml).toContain('没有 API Key？用你的 AI 订阅免费解析');
    expect(unconfiguredHtml).toContain('aria-expanded="true"');
    expect(unconfiguredHtml).toContain('crs_bridge_01');
    expect(unconfiguredHtml).toContain('复制给 Agent');
    expect(unconfiguredHtml).toContain('手动桥接');

    const configuredHtml = renderToStaticMarkup(
      React.createElement(ZeroApiSubscriptionPanel, {
        courseId: 'crs_bridge_01',
        chapters: sampleChapters,
        capabilitiesMode: 'text_only',
        onOpenChapterBridge: () => undefined,
      }),
    );
    expect(configuredHtml).toContain('aria-expanded="false"');
    expect(configuredHtml).not.toContain('zero-api-panel-body');

    const demoHtml = renderToStaticMarkup(
      React.createElement(ZeroApiSubscriptionPanel, {
        courseId: 'crs_bridge_01',
        chapters: sampleChapters,
        capabilitiesMode: 'unconfigured',
        readOnlyDemo: true,
        onOpenChapterBridge: () => undefined,
      }),
    );
    expect(demoHtml).toBe('');

    const builtinDemoHtml = renderToStaticMarkup(
      React.createElement(ZeroApiSubscriptionPanel, {
        courseId: 'crs_demo_calculus',
        chapters: sampleChapters,
        capabilitiesMode: 'unconfigured',
        isDemo: true,
        onOpenChapterBridge: () => undefined,
      }),
    );
    expect(builtinDemoHtml).toBe('');
  });

  it('v0.6.0: sanitizes truncated math search snippets, renders 12-week heatmap SSR markup, and persists readonly localStorage exam sessions with SM-2 mastery sync', () => {
    const truncated = '定理说明：当函数连续时，$f(b)-f(a) = f^{\\prime}(\\xi)(b-a…';
    const safeSnippet = sanitizeTruncatedMathSnippet(truncated);
    const snippetHtml = renderToStaticMarkup(React.createElement(MathText, { text: safeSnippet }));
    expect(snippetHtml).not.toContain('katex-error');

    const globalAnalytics = aggregateGlobalStudyAnalytics({
      courses: [
        {
          courseId: 'crs_demo_calculus',
          courseTitle: '高等数学',
          events: [
            {
              timestampMs: Date.now(),
              practiceDelta: 4,
              examCountDelta: 1,
              examQuestionDelta: 5,
              effectiveDelta: 4,
            },
          ],
          examScores: [85],
          dueReviewCount: 2,
        },
      ],
      days: 84,
    });
    const heatmapHtml = renderToStaticMarkup(
      React.createElement(HomeStudyHeatmapCard, {
        analytics: globalAnalytics,
        totalDueCount: 2,
        topDueCourseId: 'crs_demo_calculus',
      }),
    );
    expect(heatmapHtml).toContain('近 12 周学习打卡');
    expect(heatmapHtml).toContain('1 天');
    expect(heatmapHtml).toContain('立即复习');

    // Verify localStorage exam persistence & SM-2 mastery sync for COURSE_NOTES_READONLY_DEMO=1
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
      const sampleQs: Question[] = [
        {
          id: 'q_ro_1',
          courseId: 'crs_demo_calculus',
          chapterId: 'ch_01',
          type: 'choice',
          difficulty: 'easy',
          stem: '求 $x^2$ 导数',
          options: ['A. $x$', 'B. $2x$'],
          answer: 'B',
          explanation: '幂函数求导',
          citations: [],
          inferred: false,
          confidence: 'high',
          dedupeHash: 'h_ro_1',
        },
      ];
      const paper = generateMockExamPaper({
        courseId: 'crs_demo_calculus',
        questions: sampleQs,
        count: 1,
        seed: 'ro-seed',
      });
      const graded = gradeExamSubmission(paper, [
        { questionId: 'q_ro_1', userAnswer: 'A. $x$', manualOutcome: 'wrong' },
      ]);
      const saved = appendLocalExamSession({
        courseId: 'crs_demo_calculus',
        record: graded.record,
        syncMastery: true,
        questions: sampleQs,
      });
      expect(saved.persisted).toBe(true);
      expect(saved.syncedMasteryCount).toBe(1);
      expect(saved.masteryMap['q_ro_1']?.status).toBe('wrong');
      expect(loadLocalExamRecords('crs_demo_calculus')).toHaveLength(1);

      // Idempotent local exam replay MUST NOT duplicate exam or inflate attempts!
      const replay = appendLocalExamSession({
        courseId: 'crs_demo_calculus',
        record: graded.record,
        syncMastery: true,
        questions: sampleQs,
      });
      expect(replay.idempotentReplay).toBe(true);
      expect(loadLocalExamRecords('crs_demo_calculus')).toHaveLength(1);
      expect(deleteLocalExamRecord('crs_demo_calculus', graded.record.id)).toHaveLength(0);

      // Multi-day append-only local activity log: reviewing the SAME question on Wednesday MUST preserve Monday's active check-in day!
      const cidAct = 'crs_demo_multi_day';
      const qMulti = sampleQs[0]!;
      updateLocalQuestionMasteryWithStatus(
        cidAct,
        qMulti,
        'wrong',
        'A',
        undefined,
        '2026-05-04T08:00:00.000Z',
      );
      updateLocalQuestionMasteryWithStatus(
        cidAct,
        qMulti,
        'mastered',
        'B',
        undefined,
        '2026-05-06T08:00:00.000Z',
      );
      const localActs = loadLocalStudyActivity(cidAct);
      expect(localActs).toHaveLength(2);
      const localAn = computeStudyAnalytics({
        chapters: [{ id: 'ch_01', index: 1, title: '第一章', kind: 'lecture' }],
        questions: sampleQs,
        masteryRecords: loadLocalMasteryMap(cidAct),
        activityEvents: localActs,
        nowMs: Date.parse('2026-05-06T12:00:00.000Z'),
        tzOffsetMinutes: 0,
      });
      expect(localAn.streak.activeDays).toBe(2);
      expect(localAn.heatmap.find((d) => d.date === '2026-05-04')?.count).toBe(1);
      expect(localAn.heatmap.find((d) => d.date === '2026-05-06')?.count).toBe(1);

      // Readonly localStorage mistakeTag persistence without inflating SM-2 or local activity log
      const cidTag = 'crs_demo_mistake_tags';
      const qT1 = sampleQs[0]!;
      const qT2: Question = {
        ...qT1,
        id: 'q_ro_2',
        stem: '求 $\\sin x$ 导数',
        dedupeHash: 'h_ro_2',
      };
      const tagQs: Question[] = [qT1, qT2];
      updateLocalQuestionMasteryWithStatus(
        cidTag,
        qT1,
        'wrong',
        undefined,
        undefined,
        '2026-05-04T08:00:00.000Z',
        { mistakeTag: 'concept' },
      );
      const beforeLocalTag = loadLocalMasteryMap(cidTag)[qT1.id]!;
      expect(beforeLocalTag.mistakeTag).toBe('concept');
      expect(loadLocalStudyActivity(cidTag)).toHaveLength(1);

      updateLocalQuestionMasteryWithStatus(
        cidTag,
        qT1,
        'wrong',
        undefined,
        undefined,
        '2026-05-06T08:00:00.000Z',
        { mistakeTag: 'formula' },
      );
      const afterLocalTag = loadLocalMasteryMap(cidTag)[qT1.id]!;
      expect(afterLocalTag.mistakeTag).toBe('formula');
      expect(afterLocalTag.attempts).toBe(beforeLocalTag.attempts);
      expect(afterLocalTag.easeFactor).toBe(beforeLocalTag.easeFactor);
      expect(loadLocalStudyActivity(cidTag)).toHaveLength(1);

      updateLocalQuestionMasteryWithStatus(
        cidTag,
        qT2,
        'review',
        undefined,
        undefined,
        '2026-05-06T08:00:00.000Z',
      );
      const localMap = loadLocalMasteryMap(cidTag);
      const localSummary = summarizeMistakeTags(tagQs, localMap);
      expect(localSummary.totalTagged).toBe(1);
      expect(localSummary.untagged).toBe(1);
      expect(localSummary.byTag.formula).toBe(1);
      expect(filterQuestionsByMistakeTag(tagQs, localMap, 'formula').map((q) => q.id)).toEqual([
        qT1.id,
      ]);
      expect(filterQuestionsByMistakeTag(tagQs, localMap, 'untagged').map((q) => q.id)).toEqual([
        qT2.id,
      ]);
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('v0.7.0: parses PPTX SlidePane segments cleanly, enforces keyboard shortcut input/modal guards, clamps page jump numbers, and filters quiz by 5 mistake tags', () => {
    // 1. SlidePane segment parsing: strips duplicate leading title & trailing [演讲者备注], parses Markdown tables & indented bullets
    const slideView = parseSlideSegmentForView(
      {
        id: 'seg_ppt_p2',
        sourceId: 'src_ppt',
        kind: 'pdf_page',
        index: 1,
        page: 2,
        slideTitle: '第一章 傅里叶变换性质',
        speakerNotes: '口头强调：注意频移方向的正负号。',
        slideImageIds: ['simg_1234567890abcdef.png'],
        text: [
          '第一章 傅里叶变换性质',
          '',
          '- 线性性质：$af_1(t)+bf_2(t)$',
          '  - 频移性质：$e^{j\\omega_0 t}f(t) \\leftrightarrow F(\\omega-\\omega_0)$',
          '',
          '| 时域信号 | 频域变换 |',
          '| --- | --- |',
          '| $\\delta(t)$ | $1$ |',
          '',
          '[演讲者备注]',
          '口头强调：注意频移方向的正负号。',
        ].join('\n'),
      },
      2,
    );
    expect(slideView.title).toBe('第一章 傅里叶变换性质');
    expect(slideView.speakerNotes).toBe('口头强调：注意频移方向的正负号。');
    expect(slideView.imageIds).toEqual(['simg_1234567890abcdef.png']);
    expect(slideView.blocks).toHaveLength(2);
    expect(slideView.blocks[0]).toEqual({
      kind: 'list',
      items: [
        { level: 0, text: '线性性质：$af_1(t)+bf_2(t)$' },
        {
          level: 1,
          text: '频移性质：$e^{j\\omega_0 t}f(t) \\leftrightarrow F(\\omega-\\omega_0)$',
        },
      ],
    });
    expect(slideView.blocks[1]).toEqual({
      kind: 'table',
      headers: ['时域信号', '频域变换'],
      rows: [['$\\delta(t)$', '$1$']],
    });

    // 2. Page jump clamping & strict keyboard shortcut input/modal guards
    expect(clampPageNumber(4, 10)).toBe(4);
    expect(clampPageNumber(0, 10)).toBe(1);
    expect(clampPageNumber(-3, 10)).toBe(1);
    expect(clampPageNumber(999, 10)).toBe(10);

    expect(isKeyboardShortcutBlocked({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isKeyboardShortcutBlocked({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isKeyboardShortcutBlocked({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true);
    expect(
      isKeyboardShortcutBlocked({
        tagName: 'DIV',
        isContentEditable: true,
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isKeyboardShortcutBlocked({ tagName: 'DIV' } as unknown as EventTarget, {
        hasLocalModalOpen: true,
      }),
    ).toBe(true);
    expect(isKeyboardShortcutBlocked({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);

    // 3. Five mistake reason capsule labels & quiz view filtering + standalone local mistakeTag helper
    expect(QUIZ_MISTAKE_TAG_LABELS).toEqual({
      concept: '概念不清',
      formula: '公式记错',
      calculation: '计算粗心',
      diagram: '不会画图',
      approach: '思路卡壳',
    });

    const q1: Question = {
      id: 'q_tag_1',
      courseId: 'crs_1',
      chapterId: 'ch_01',
      type: 'choice',
      difficulty: 'easy',
      stem: '题目 1',
      options: ['A. 1', 'B. 2'],
      answer: 'B',
      explanation: '解析 1',
      citations: [],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'ht_1',
    };
    const q2: Question = {
      ...q1,
      id: 'q_tag_2',
      stem: '题目 2',
      dedupeHash: 'ht_2',
    };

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
      updateLocalQuestionMastery('crs_v07_tags', q1, 'wrong', 'A', '2026-06-01T08:00:00.000Z');
      updateLocalQuestionMastery(
        'crs_v07_tags',
        q2,
        'review',
        undefined,
        '2026-06-01T08:00:00.000Z',
      );
      const tagged = updateLocalQuestionMistakeTag('crs_v07_tags', q1, 'formula');
      expect(tagged.items[q1.id]?.mistakeTag).toBe('formula');
      expect(tagged.items[q1.id]?.attempts).toBe(1);
      expect(loadLocalStudyActivity('crs_v07_tags')).toHaveLength(2);

      expect(
        filterQuestionsForQuizView({
          questions: [q1, q2],
          masteryMap: tagged.items,
          masteryFilter: 'all',
          mistakeTagFilter: 'formula',
          sourceFilter: 'all',
          searchQuery: '',
        }).map((q) => q.id),
      ).toEqual(['q_tag_1']);

      expect(
        filterQuestionsForQuizView({
          questions: [q1, q2],
          masteryMap: tagged.items,
          masteryFilter: 'all',
          mistakeTagFilter: 'untagged',
          sourceFilter: 'all',
          searchQuery: '',
        }).map((q) => q.id),
      ).toEqual(['q_tag_2']);

      // Toggling same tag to null clears mistakeTag without inflating attempts
      const cleared = updateLocalQuestionMistakeTag('crs_v07_tags', q1, null);
      expect(cleared.items[q1.id]?.mistakeTag).toBeUndefined();
      expect(cleared.items[q1.id]?.attempts).toBe(1);

      // Cross-tab concurrency (Model B P2-11): Tab A tags q1 in localStorage; Tab B with stale snapshot tags q2 -> MUST NOT clobber Tab A's q1 tag!
      const staleSnapshot = { ...cleared.items };
      updateLocalQuestionMistakeTag('crs_v07_tags', q1, 'concept'); // Tab A writes to localStorage
      const tabBRes = updateLocalQuestionMistakeTag('crs_v07_tags', q2, 'diagram', staleSnapshot); // Tab B passes stale snapshot
      expect(tabBRes.items[q1.id]?.mistakeTag).toBe('concept');
      expect(tabBRes.items[q2.id]?.mistakeTag).toBe('diagram');
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }

    // 4. Dual-model audit regressions (P1-4 / P3-14 / P2-9 / P1-3 / P1-4B):
    // isKeyboardShortcutBlocked: blocks isComposing, repeat, tutor drawer / data-shortcut-block, Space on BUTTON/A/SUMMARY,
    // while allowing non-Space keys on BUTTON (e.g. clicking a tag chip then pressing ArrowRight)
    expect(
      isKeyboardShortcutBlocked({ tagName: 'DIV' } as unknown as EventTarget, {
        isComposing: true,
      }),
    ).toBe(true);
    expect(
      isKeyboardShortcutBlocked({ tagName: 'DIV' } as unknown as EventTarget, {
        repeat: true,
      }),
    ).toBe(true);
    expect(
      isKeyboardShortcutBlocked({
        tagName: 'DIV',
        closest: (sel: string) => (sel.includes('data-shortcut-block') ? {} : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isKeyboardShortcutBlocked({ tagName: 'BUTTON' } as unknown as EventTarget, {
        isSpaceKey: true,
      }),
    ).toBe(true);
    expect(
      isKeyboardShortcutBlocked({ tagName: 'BUTTON' } as unknown as EventTarget, {
        isSpaceKey: false,
      }),
    ).toBe(false);

    // parseSlideSegmentForView preserves literal `[演讲者备注]` inside `slideBodyText` and extracts `vlmOcrText` cleanly
    const hydratedSlide = parseSlideSegmentForView(
      {
        id: 'seg_ppt_vlm',
        sourceId: 'src_ppt',
        kind: 'pdf_page',
        index: 0,
        page: 1,
        slideTitle: '识图幻灯片',
        slideBodyText: '识图幻灯片\n\n正文中提及字面 [演讲者备注] 不会被误截断。',
        speakerNotes: '真实老师备注内容',
        vlmOcrText: '黑板公式：$x^2+y^2=1$',
        text: '识图幻灯片\n\n正文中提及字面 [演讲者备注] 不会被误截断。\n\n[演讲者备注]\n真实老师备注内容\n\n[VLM 识图]\n黑板公式：$x^2+y^2=1$',
      },
      1,
    );
    expect(hydratedSlide.blocks).toEqual([
      { kind: 'paragraph', text: '正文中提及字面 [演讲者备注] 不会被误截断。' },
    ]);
    expect(hydratedSlide.speakerNotes).toBe('真实老师备注内容');
    expect(hydratedSlide.vlmOcrText).toBe('黑板公式：$x^2+y^2=1$');

    // resolveQuestionPdfTargets supports BOTH PPTX stem and PPTX answer_key sources cleanly
    const pptTargets = resolveQuestionPdfTargets(
      {
        chapterId: 'ch_ppt',
        citations: [
          { kind: 'pptx', label: 'ppt:p4', sourceId: 'src_ppt_body', page: 4, confidence: 'high' },
          {
            kind: 'pptx',
            label: 'ppt:答案册·p2',
            sourceId: 'src_ppt_ak',
            page: 2,
            confidence: 'high',
          },
        ],
      },
      [
        {
          id: 'ch_ppt',
          courseId: 'crs_1',
          index: 1,
          title: '第一章',
          level: 0,
          kind: 'lecture',
          origin: 'pdf_heading',
          pdfSourceId: 'src_ppt_body',
          pdfSegmentIds: [],
          transcriptSegmentIds: [],
          charCount: 100,
          warnings: [],
        },
      ],
      [
        {
          id: 'src_ppt_body',
          courseId: 'crs_1',
          order: 0,
          kind: 'pptx',
          name: 'lecture.pptx',
          relativePath: 'raw/01_lecture.pptx',
          byteSize: 100,
          sha256: 'a'.repeat(64),
          charCount: 100,
          createdAt: '2026-06-01T00:00:00.000Z',
        },
        {
          id: 'src_ppt_ak',
          courseId: 'crs_1',
          order: 1,
          kind: 'pptx',
          name: 'solutions.pptx',
          relativePath: 'raw/02_solutions.pptx',
          byteSize: 100,
          sha256: 'b'.repeat(64),
          contentMode: 'answer_key',
          charCount: 100,
          createdAt: '2026-06-01T00:00:00.000Z',
        },
      ],
    );
    expect(pptTargets.questionPdf?.sourceKind).toBe('pptx');
    expect(pptTargets.questionPdf?.sourceId).toBe('src_ppt_body');
    expect(pptTargets.questionPdf?.page).toBe(4);
    expect(pptTargets.answerKeyPdfs).toHaveLength(1);
    expect(pptTargets.answerKeyPdfs[0]!.sourceKind).toBe('pptx');
    expect(pptTargets.answerKeyPdfs[0]!.sourceId).toBe('src_ppt_ak');
    expect(pptTargets.answerKeyPdfs[0]!.page).toBe(2);
  });
});
