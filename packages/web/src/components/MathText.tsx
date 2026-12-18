'use client';

import katex from 'katex';
import { Fragment } from 'react';
import { stripMathDelimiters } from '@course-notes/core/shared';

const EXPLICIT_MATH_RE =
  /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?:\\.|[^$\n])+\$)/g;

const CJK_SPLIT_RE = /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+)/g;

const BARE_CMD_RE =
  /\\(frac|dfrac|tfrac|int|oint|sum|prod|lim|sqrt|mathrm|mathbf|mathcal|text|left|right|cdot|cdots|ldots|dots|times|div|pm|mp|approx|propto|equiv|neq|ne|le|leq|ge|geq|in|notin|subset|subseteq|cup|cap|infty|partial|nabla|forall|exists|to|rightarrow|leftarrow|Rightarrow|Leftarrow|implies|iff|ddot|dot|hat|bar|tilde|vec|xi|theta|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|lambda|mu|nu|rho|sigma|tau|omega|phi|varphi|chi|psi|pi|Delta|Gamma|Lambda|Omega|Phi|Pi|Sigma|Theta)(?:_(?:\{[^{}]+\}|[a-zA-Z0-9])|\^(?:\{[^{}]+\}|[a-zA-Z0-9+-]+))?(?![a-zA-Z])/g;

const BARE_DERIV_RE = /(?<![a-zA-Z0-9_\\])([a-zA-Z])('{1,3})\(([a-zA-Z0-9_+\-,\s]+)\)/g;

const BARE_SUB_RE =
  /(?<![a-zA-Z0-9_\\/:])([a-zA-Z])_(\{[^{}]+\}|[a-zA-Z0-9])(\^(?:\{[^{}]+\}|[a-zA-Z0-9+-]+))?(\([a-zA-Z0-9_,\s]+\))?(?![a-zA-Z0-9_])/g;

const BARE_SUP_RE = /(?<![a-zA-Z0-9_\\/:])([a-zA-Z0-9)])\^(\{[^{}]+\}|[0-9]+)(?![a-zA-Z0-9_])/g;

const MATH_FN_WORDS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'log',
  'ln',
  'exp',
  'lim',
  'max',
  'min',
  'sup',
  'inf',
  'det',
  'dim',
  'ker',
  'rank',
  'sgn',
  'mod',
]);

/**
 * Replace standalone blank-underscore runs (`__`, `___`, `____`) inside TeX math with visual
 * fill-in-the-blank underlines so KaTeX never throws "Double subscript" parse errors, while
 * leaving legitimate subscripts (`x_{12}`, `a_b`) and escaped underscores (`\_`) untouched.
 */
export function sanitizeTexBlanks(tex: string): string {
  return tex.replace(/(?<![\w\\}])_{2,}(?![\w{])/g, (m) => {
    const widthEm = Math.min(4.5, Math.max(1.6, Number((m.length * 0.4).toFixed(2))));
    return `\\underline{\\hspace{${widthEm}em}}`;
  });
}

const renderTex = (s: string, displayMode: boolean) =>
  katex.renderToString(sanitizeTexBlanks(s.trim()), {
    displayMode,
    throwOnError: false,
    strict: 'ignore',
  });

export function normalizeMalformedDisplayBlocks(input: string): string {
  return input.replace(/\$\$([\s\S]+?)\$\$/g, (full, inner: string) => {
    const trimmed = inner.trim();
    if (trimmed.includes('$')) return trimmed;
    return full;
  });
}

function hasMathTrigger(s: string): boolean {
  BARE_CMD_RE.lastIndex = 0;
  BARE_DERIV_RE.lastIndex = 0;
  BARE_SUB_RE.lastIndex = 0;
  BARE_SUP_RE.lastIndex = 0;
  return BARE_CMD_RE.test(s) || BARE_DERIV_RE.test(s) || BARE_SUB_RE.test(s) || BARE_SUP_RE.test(s);
}

function hasNonMathEnglishWords(s: string): boolean {
  const withoutCommands = s.replace(/\\[a-zA-Z]+/g, ' ');
  const words = withoutCommands.match(/[a-zA-Z]{3,}/g);
  if (!words) return false;
  return words.some((w) => !MATH_FN_WORDS.has(w.toLowerCase()));
}

function upgradeTokensFallback(plain: string): string {
  let next = plain.replace(/([,;])\s*\\\s+/g, '$1 ');
  next = next.replace(BARE_CMD_RE, (m) => `$${m}$`);
  next = next.replace(BARE_DERIV_RE, (m) => `$${m}$`);
  next = next.replace(BARE_SUB_RE, (m) => `$${m}$`);
  next = next.replace(BARE_SUP_RE, (m) => `$${m}$`);
  return next;
}

/**
 * Upgrades bare LaTeX equations & math tokens in non-delimited text (e.g. `\frac{d^3 c}{dt^3}+...=r(t)`,
 * `g(x)=f'(x)`, `x_1, x_2`, `r^2(t)`) by isolating non-CJK spans and wrapping whole contiguous equations
 * in `$...$` when free of regular English prose words, while leaving identifiers like `ch_01`,
 * `json_object`, and URLs completely untouched.
 */
export function upgradeBareMath(plain: string): string {
  if (!plain || /https?:\/\//.test(plain) || !hasMathTrigger(plain)) return plain;

  return plain
    .split(CJK_SPLIT_RE)
    .map((chunk) => {
      if (!chunk || /^[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+$/.test(chunk)) return chunk;
      if (!hasMathTrigger(chunk)) return chunk;

      // Process line by line so multi-line text preserves line breaks
      return chunk
        .split('\n')
        .map((line) => {
          if (!hasMathTrigger(line)) return line;
          if (hasNonMathEnglishWords(line)) return upgradeTokensFallback(line);

          const leadMatch = /^(\s*(?:[A-Ha-h][.、)]\s+|\d+[.)]\s+|•\s+)?)/.exec(line);
          let lead = leadMatch?.[1] ?? '';
          const rest = line.slice(lead.length);
          const trailMatch = /(\s*[.;:]?\s*)$/.exec(rest);
          let trail = trailMatch?.[1] ?? '';
          let core = rest.slice(0, rest.length - trail.length).trim();

          // Guard against unmatched outer ASCII parens across CJK split boundaries
          const opens = (core.match(/\(/g) ?? []).length;
          const closes = (core.match(/\)/g) ?? []).length;
          if (closes > opens && core.endsWith(')')) {
            core = core.slice(0, -1).trimEnd();
            trail = `)${trail}`;
          } else if (opens > closes && core.startsWith('(')) {
            core = core.slice(1).trimStart();
            lead = `${lead}(`;
          }

          if (!core || !hasMathTrigger(core)) return line;
          return `${lead}$${core}$${trail}`;
        })
        .join('\n');
    })
    .join('');
}

const INLINE_MD_RE = /(\*\*[^*\n]+?\*\*|`[^`\n]+?`)/g;

function renderBoldAndCode(line: string) {
  if (!line.includes('**') && !line.includes('`')) return line;
  return line.split(INLINE_MD_RE).map((seg, idx) => {
    if (!seg) return null;
    if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
      return <strong key={idx}>{seg.slice(2, -2)}</strong>;
    }
    if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) {
      return (
        <code key={idx} className="mono" style={{ fontSize: '0.92em' }}>
          {seg.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={idx}>{seg}</Fragment>;
  });
}

function renderProseLine(line: string) {
  const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
  if (headingMatch) {
    return <strong>{renderBoldAndCode(headingMatch[2]!)}</strong>;
  }
  return renderBoldAndCode(line);
}

export function MathText({ text, className }: { text: string; className?: string }) {
  const normalized = normalizeMalformedDisplayBlocks(text);

  return (
    <span className={className ? `math-inline ${className}` : 'math-inline'}>
      {normalized.split(EXPLICIT_MATH_RE).map((part, i) => {
        if (!part) return null;
        if (
          (part.startsWith('$$') && part.endsWith('$$')) ||
          (part.startsWith('\\[') && part.endsWith('\\]'))
        ) {
          return (
            <span
              key={i}
              className="math-block"
              dangerouslySetInnerHTML={{ __html: renderTex(part.slice(2, -2), true) }}
            />
          );
        }
        if (part.startsWith('\\(') && part.endsWith('\\)')) {
          return (
            <span
              key={i}
              dangerouslySetInnerHTML={{ __html: renderTex(part.slice(2, -2), false) }}
            />
          );
        }
        if (part.startsWith('$') && part.endsWith('$')) {
          return (
            <span
              key={i}
              dangerouslySetInnerHTML={{ __html: renderTex(part.slice(1, -1), false) }}
            />
          );
        }

        const upgraded = upgradeBareMath(part);
        if (upgraded !== part) {
          return (
            <Fragment key={i}>
              {upgraded.split(EXPLICIT_MATH_RE).map((sub, si) => {
                if (!sub) return null;
                if (sub.startsWith('$') && sub.endsWith('$')) {
                  return (
                    <span
                      key={si}
                      dangerouslySetInnerHTML={{ __html: renderTex(sub.slice(1, -1), false) }}
                    />
                  );
                }
                return (
                  <Fragment key={si}>
                    {sub.split('\n').map((line, li) => (
                      <Fragment key={li}>
                        {li > 0 && <br />}
                        {renderProseLine(line)}
                      </Fragment>
                    ))}
                  </Fragment>
                );
              })}
            </Fragment>
          );
        }

        return (
          <Fragment key={i}>
            {part.split('\n').map((line, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {renderProseLine(line)}
              </Fragment>
            ))}
          </Fragment>
        );
      })}
    </span>
  );
}

export function MathFormula({ latex }: { latex: string }) {
  const raw = latex.trim();
  const isSingleBlock =
    /^\$\$[^$]+\$\$$/.test(raw) || /^\$[^$]+\$$/.test(raw) || !raw.includes('$');

  if (!isSingleBlock) {
    return (
      <div className="math-formula-well" style={{ textAlign: 'center', fontSize: 15.5 }}>
        <MathText text={raw} />
      </div>
    );
  }

  return (
    <div
      className="math-formula-well"
      dangerouslySetInnerHTML={{ __html: renderTex(stripMathDelimiters(raw), true) }}
    />
  );
}
