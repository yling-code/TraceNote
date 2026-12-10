import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatAnkiCsv,
  formatCitationLabel,
  formatTimestamp,
  parseAnkiCsv,
  parseCitationLabel,
  repairAndParseJson,
  type AnkiCard,
} from '../src/shared.js';

describe('JSON LaTeX backslash repair (P0-1)', () => {
  it('repairs single-backslash LaTeX commands without breaking real newlines or double backslashes', () => {
    const brokenLlmOutput =
      '```json\n' +
      String.raw`{
  "overview": "第一行说明\n第二行说明",
  "latex": "\frac{f(b)-f(a)}{b-a} = \theta + \beta \cdot \nabla f \right) \alpha \sum_{i=1}^n x_i",
  "matrix": "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}"
}` +
      '\n```';

    const parsed1 = repairAndParseJson(brokenLlmOutput) as Record<string, string>;
    expect(parsed1.overview).toBe('第一行说明\n第二行说明');
    expect(parsed1.latex).toContain('\\frac{f(b)-f(a)}{b-a}');
    expect(parsed1.latex).toContain('\\theta');
    expect(parsed1.latex).toContain('\\beta');
    expect(parsed1.latex).toContain('\\nabla');
    expect(parsed1.latex).toContain('\\right)');
    expect(parsed1.latex).toContain('\\alpha');
    expect(parsed1.latex).toContain('\\sum');
    expect(parsed1.matrix).toContain('\\\\');

    // Also test raw control chars (\f, \t, \b, \r) accidentally embedded before LaTeX commands
    const withRawControl = '{"f":"\frac{1}{2}","t":"\theta","b":"\beta","r":"\right]"}';
    const parsed2 = repairAndParseJson(withRawControl) as Record<string, string>;
    expect(parsed2.f).toBe('\\frac{1}{2}');
    expect(parsed2.t).toBe('\\theta');
    expect(parsed2.b).toBe('\\beta');
    expect(parsed2.r).toBe('\\right]');
  });
});

describe('Citation formatting & parsing', () => {
  it('formats and parses single-source and multi-source citations including >1h timestamps', () => {
    expect(formatTimestamp(754)).toBe('12:34');
    expect(formatTimestamp(3912)).toBe('1:05:12');

    expect(formatCitationLabel({ kind: 'pdf', page: 37 })).toBe('pdf:p37');
    expect(formatCitationLabel({ kind: 'pdf', page: 37 }, '习题集.pdf')).toBe('习题集·p37');
    expect(formatCitationLabel({ kind: 'transcript', startSec: 754 })).toBe('transcript:12:34');
    expect(formatCitationLabel({ kind: 'text', paragraphIndex: 8 })).toBe('text:§8');
    expect(formatCitationLabel({ kind: 'inferred' })).toBe('推断');

    expect(parseCitationLabel('pdf:p37')).toEqual({
      kind: 'pdf',
      page: 37,
      sourcePrefix: undefined,
    });
    expect(parseCitationLabel('习题集·p37')).toEqual({
      kind: 'pdf',
      page: 37,
      sourcePrefix: '习题集',
    });
    expect(parseCitationLabel('transcript:1:05:12')).toEqual({
      kind: 'transcript',
      startSec: 3912,
      sourcePrefix: undefined,
    });
    expect(parseCitationLabel('text:§8')).toEqual({
      kind: 'text',
      paragraphIndex: 8,
      sourcePrefix: undefined,
    });
    expect(parseCitationLabel('推断')).toEqual({ kind: 'inferred' });
  });
});

describe('Anki CSV encoding & independent RFC 4180 round-trip parsing', () => {
  it('properly escapes quotes, commas, HTML, newlines, and LaTeX MathJax with Anki 2.1.55+ directives', () => {
    const cards: AnkiCard[] = [
      {
        id: 'c1',
        courseId: 'crs_1',
        chapterId: 'ch_01',
        kind: 'formula',
        front: '写出 "罗尔定理", 包含 <条件> & $f(a)=f(b)$\n第二行提示',
        back: "$$\\frac{f(b)-f(a)}{b-a} = f'(\\xi)$$\n若 $a < b$ 且 $x > 0$，则成立。",
        tags: ['course-notes', 'ch_01', 'formula'],
        citations: [{ kind: 'pdf', label: 'pdf:p3', page: 3, confidence: 'high' }],
        dedupeHash: 'abc123',
      },
      {
        id: 'c2',
        courseId: 'crs_1',
        chapterId: 'ch_02',
        kind: 'question',
        front: '选择题：以下哪项正确？',
        back: '答案：B\n解析：因为 "A, B" 均需满足连续性。',
        tags: ['course-notes', 'ch_02', 'choice'],
        citations: [
          { kind: 'pdf', label: 'pdf:p5', page: 5, confidence: 'high' },
          { kind: 'transcript', label: 'transcript:04:12', startSec: 252, confidence: 'high' },
        ],
        dedupeHash: 'def456',
      },
    ];

    const csv = formatAnkiCsv(cards, '高等数学核心专题');
    // No UTF-8 BOM
    expect(csv.startsWith('\uFEFF')).toBe(false);

    const parsed = parseAnkiCsv(csv);
    expect(parsed.headers['separator']).toBe('Comma');
    expect(parsed.headers['html']).toBe('true');
    expect(parsed.headers['tags column']).toBe('3');
    expect(parsed.headers['notetype']).toBe('Basic');
    expect(parsed.headers['deck']).toBe('高等数学核心专题');
    expect(parsed.rows).toHaveLength(2);

    const r1 = parsed.rows[0]!;
    expect(r1.front).toContain('&quot;罗尔定理&quot;');
    expect(r1.front).toContain('&lt;条件&gt; &amp; \\(f(a)=f(b)\\)');
    expect(r1.front).toContain('<br>第二行提示');
    expect(r1.back).toContain("\\[\\frac{f(b)-f(a)}{b-a} = f'(\\xi)\\]");
    expect(r1.back).toContain('\\(a &lt; b\\)');
    expect(r1.back).toContain('来源：pdf:p3');
    expect(r1.tags).toEqual(['course-notes', 'ch_01', 'formula']);

    const r2 = parsed.rows[1]!;
    expect(r2.back).toContain('来源：pdf:p5 · transcript:04:12');
    expect(r2.tags).toEqual(['course-notes', 'ch_02', 'choice']);
  });
});

describe('@course-notes/core/shared browser-safety isolation (P0-9)', () => {
  it('transitively imports zero Node built-in modules in compiled dist/shared.js', () => {
    const visited = new Set<string>();
    const nodeBuiltins = new Set(['fs', 'path', 'crypto', 'child_process', 'os', 'util', 'module']);
    const walk = (file: string) => {
      const abs = path.resolve(file);
      if (visited.has(abs)) return;
      visited.add(abs);
      const code = fs.readFileSync(abs, 'utf8');
      for (const m of code.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        const spec = m[1]!;
        expect(spec.startsWith('node:') || nodeBuiltins.has(spec)).toBe(false);
        if (spec.startsWith('.')) walk(path.resolve(path.dirname(abs), spec));
      }
    };
    walk(path.resolve(import.meta.dirname, '../dist/shared.js'));
    expect(visited.size).toBeGreaterThanOrEqual(6);
  });
});
