import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AnkiCard } from '@course-notes/core/shared';
import { parseCardForDisplay } from '@/components/AnkiPanel';
import {
  MathFormula,
  MathText,
  normalizeMalformedDisplayBlocks,
  upgradeBareMath,
} from '@/components/MathText';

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
  });

  it('strips noisy bracket prefixes and parses formula/question Anki cards for clean tactile rendering', () => {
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
  });
});
