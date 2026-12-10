'use client';

import katex from 'katex';
import { Fragment } from 'react';
import { stripMathDelimiters } from '@course-notes/core/shared';

const MATH_RE = /(\$\$[\s\S]+?\$\$|\$(?:\\.|[^$\n])+\$)/g;
const BARE_RE =
  /\\(xi|theta|alpha|beta|gamma|delta|lambda|sigma|omega|phi|varphi|pi|neq|le|ge|in|infty|cdot|times|pm|approx|to)\b/g;

const renderTex = (s: string, displayMode: boolean) =>
  katex.renderToString(s.trim(), { displayMode, throwOnError: false, strict: 'ignore' });

export function MathText({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className}>
      {text.split(MATH_RE).map((part, i) => {
        if (!part) return null;
        if (part.startsWith('$$') && part.endsWith('$$')) {
          return (
            <span
              key={i}
              className="math-block"
              dangerouslySetInnerHTML={{ __html: renderTex(part.slice(2, -2), true) }}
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
        const norm = part.replace(BARE_RE, (_, m: string) => `$\\${m}$`);
        if (norm !== part) return <MathText key={i} text={norm} />;
        return (
          <Fragment key={i}>
            {part.split('\n').map((line, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {line}
              </Fragment>
            ))}
          </Fragment>
        );
      })}
    </span>
  );
}

export function MathFormula({ latex }: { latex: string }) {
  return (
    <div
      className="math-formula-box"
      dangerouslySetInnerHTML={{ __html: renderTex(stripMathDelimiters(latex), true) }}
    />
  );
}
