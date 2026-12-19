const UNAMBIGUOUS_B_LATEX = new Set([
  'beta',
  'bar',
  'binom',
  'big',
  'bigl',
  'bigr',
  'bigm',
  'Big',
  'Bigl',
  'Bigr',
  'Bigm',
  'bigg',
  'biggl',
  'biggr',
  'biggm',
  'Bigg',
  'Biggl',
  'Biggr',
  'Biggm',
  'bigcap',
  'bigcup',
  'bigodot',
  'bigoplus',
  'bigotimes',
  'bigsqcup',
  'biguplus',
  'bigvee',
  'bigwedge',
  'bigcirc',
  'bigtriangledown',
  'bigtriangleup',
  'bot',
  'box',
  'boxed',
  'bullet',
  'begin',
  'boldsymbol',
  'bm',
  'bmatrix',
  'Bmatrix',
  'bmod',
  'bowtie',
  'because',
  'backslash',
  'backepsilon',
  'backprime',
  'backsim',
  'backsimeq',
  'beth',
  'between',
  'bf',
  'bfseries',
  'blacklozenge',
  'blacksquare',
  'blacktriangle',
  'blacktriangledown',
  'blacktriangleleft',
  'blacktriangleright',
  'brace',
  'brack',
  'breve',
  'bumpeq',
  'Bumpeq',
]);

const UNAMBIGUOUS_F_LATEX = new Set([
  'frac',
  'forall',
  'flat',
  'frown',
  'fbox',
  'fint',
  'mathfrak',
  'footnotesize',
  'fallingdotseq',
  'Finv',
]);

const UNAMBIGUOUS_R_LATEX = new Set([
  'right',
  'rightarrow',
  'Rightarrow',
  'rightleftharpoons',
  'rightleftarrows',
  'rightrightarrows',
  'rightharpoondown',
  'rightharpoonup',
  'rightsquigarrow',
  'rightarrowtail',
  'rightthreetimes',
  'risingdotseq',
  'rho',
  'rangle',
  'rbrace',
  'rbrack',
  'rceil',
  'rfloor',
  'rVert',
  'rvert',
  'ref',
  'rm',
  'real',
  'Re',
  'rtimes',
  'restriction',
  'rmfamily',
  'rangle',
  'rfloor',
  'rgroup',
]);

const UNAMBIGUOUS_T_LATEX = new Set([
  'theta',
  'Theta',
  'tau',
  'times',
  'text',
  'textbf',
  'textit',
  'textrm',
  'textsf',
  'texttt',
  'textup',
  'textmd',
  'textnormal',
  'textsc',
  'textsl',
  'textcolor',
  'tfrac',
  'tbinom',
  'textstyle',
  'therefore',
  'tilde',
  'widetilde',
  'triangle',
  'triangledown',
  'triangleleft',
  'triangleright',
  'triangleq',
  'trianglelefteq',
  'trianglerighteq',
  'tanh',
  'tiny',
  'thickapprox',
  'thicksim',
  'thinspace',
  'twoheadleftarrow',
  'twoheadrightarrow',
  'tt',
  'ttfamily',
  'top',
]);

const AMBIGUOUS_T_LATEX = new Set(['to', 'tan', 'tag']);

const UNAMBIGUOUS_N_LATEX = new Set([
  'nabla',
  'neq',
  'nexists',
  'nleq',
  'ngeq',
  'nleqslant',
  'ngeqslant',
  'nless',
  'ngtr',
  'nmid',
  'nparallel',
  'nshortmid',
  'nshortparallel',
  'nsubseteq',
  'nsupseteq',
  'nsubseteqq',
  'nsupseteqq',
  'nvdash',
  'nVdash',
  'nvDash',
  'nVDash',
  'nrightarrow',
  'nleftarrow',
  'nleftrightarrow',
  'nRightarrow',
  'nLeftarrow',
  'nLeftrightarrow',
  'notin',
  'nprec',
  'nsucc',
  'npreceq',
  'nsucceq',
  'nsim',
  'ncong',
  'ntriangleleft',
  'ntriangleright',
  'ntrianglelefteq',
  'ntrianglerighteq',
  'nwarrow',
  'nearrow',
  'nobreakspace',
]);

const AMBIGUOUS_N_LATEX = new Set([
  'ne',
  'neg',
  'nu',
  'ni',
  'not',
  'natural',
  'norm',
  'newline',
  'nonumber',
]);

function readAlphaWord(src: string, start: number): string {
  let end = start;
  while (end < src.length && /[a-zA-Z]/.test(src[end]!)) {
    end++;
  }
  return src.slice(start, end);
}

function isInsideDollarMath(prefix: string): boolean {
  let unescapedDollars = 0;
  let i = 0;
  while (i < prefix.length) {
    const ch = prefix[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '$') {
      if (prefix[i + 1] === '$') {
        unescapedDollars++;
        i += 2;
      } else {
        unescapedDollars++;
        i += 1;
      }
      continue;
    }
    i++;
  }
  return unescapedDollars % 2 === 1;
}

function hasStrongMathContext(
  strPrefix: string,
  afterCmd: string,
  enclosingKey: string | null,
): boolean {
  if (enclosingKey === 'latex' || enclosingKey === 'formula') return true;
  if (isInsideDollarMath(strPrefix)) return true;
  const nextCh = afterCmd[0] ?? '';
  if (nextCh === '{' || nextCh === '[' || nextCh === '^' || nextCh === '_' || nextCh === '\\') {
    return true;
  }
  if (nextCh === '*' && afterCmd[1] === '{') return true;
  // Immediate math operators or preceding LaTeX command in the same string
  if (/(?:\\[a-zA-Z]+|[{}^_]|\\[([])/.test(strPrefix)) return true;
  // String begins directly with the command (e.g. "\theta", "\not\in")
  if (strPrefix.trim().length === 0 && (nextCh === '' || /[\s\\{^_=(]/.test(nextCh))) return true;
  return false;
}

function shouldRepairConfusableCommand(
  letter: 'b' | 'f' | 'n' | 'r' | 't',
  fullWord: string,
  strPrefix: string,
  afterCmd: string,
  enclosingKey: string | null,
): boolean {
  if (!fullWord) return false;
  if (letter === 'b') {
    if (UNAMBIGUOUS_B_LATEX.has(fullWord)) return true;
    return fullWord.length >= 2 && hasStrongMathContext(strPrefix, afterCmd, enclosingKey);
  }
  if (letter === 'f') {
    if (UNAMBIGUOUS_F_LATEX.has(fullWord)) return true;
    return fullWord.length >= 2 && hasStrongMathContext(strPrefix, afterCmd, enclosingKey);
  }
  if (letter === 'r') {
    if (UNAMBIGUOUS_R_LATEX.has(fullWord)) return true;
    return fullWord.length >= 2 && hasStrongMathContext(strPrefix, afterCmd, enclosingKey);
  }
  if (letter === 't') {
    if (UNAMBIGUOUS_T_LATEX.has(fullWord)) return true;
    if (AMBIGUOUS_T_LATEX.has(fullWord)) {
      return hasStrongMathContext(strPrefix, afterCmd, enclosingKey);
    }
    return false;
  }
  // letter === 'n'
  if (UNAMBIGUOUS_N_LATEX.has(fullWord)) return true;
  if (AMBIGUOUS_N_LATEX.has(fullWord)) {
    return hasStrongMathContext(strPrefix, afterCmd, enclosingKey);
  }
  return false;
}

/**
 * Strip reasoning/thinking wrapper tags (`<think>...</think>`, `<thinking>...</thinking>`,
 * stray leading `... </think>`, or unclosed `<think>` before a fenced code block)
 * without touching legitimate content outside thinking wrappers.
 */
export function stripThinkingBlocks(raw: string): string {
  let text = String(raw ?? '');
  // 1. Remove paired <think>...</think> / <thinking>...</thinking> / <reasoning>...</reasoning>
  text = text.replace(
    /<(?:think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|reasoning)>/gi,
    '',
  );

  // 2. Stray closing tag without matching opening tag: drop prefix before closing tag
  const strayClose = /<\/(?:think|thinking|reasoning)>/i.exec(text);
  if (strayClose) {
    text = text.slice(strayClose.index + strayClose[0].length);
  }

  // 3. Unclosed opening <think> tag
  const unclosedOpen = /<(?:think|thinking|reasoning)\b[^>]*>/i.exec(text);
  if (unclosedOpen) {
    const before = text.slice(0, unclosedOpen.index).trim();
    const after = text.slice(unclosedOpen.index + unclosedOpen[0].length);
    const fenceIdx = after.search(/```[a-zA-Z0-9_-]*\s*\r?\n/);
    if (fenceIdx >= 0) {
      text = `${before}\n${after.slice(fenceIdx)}`.trim();
    } else if (before) {
      text = before;
    } else {
      text = after;
    }
  }

  return text.trim();
}

export interface JsonCandidate {
  source: 'fence' | 'balanced_slice' | 'truncated_slice' | 'whole';
  text: string;
  lang?: string;
}

function scanBalancedJsonSlices(text: string): { balanced: string[]; truncated: string | null } {
  const balanced: string[] = [];
  let truncated: string | null = null;
  let pos = 0;

  while (pos < text.length) {
    const b1 = text.indexOf('{', pos);
    const b2 = text.indexOf('[', pos);
    const start = b1 !== -1 && (b2 === -1 || b1 < b2) ? b1 : b2;
    if (start === -1) break;

    const open = text[start]!;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let esc = false;
    let closedAt = -1;

    for (let i = start; i < text.length; i++) {
      const ch = text[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        closedAt = i;
        break;
      }
    }

    if (closedAt !== -1) {
      balanced.push(text.slice(start, closedAt + 1));
      pos = closedAt + 1;
    } else {
      truncated = text.slice(start);
      break;
    }
  }

  return { balanced, truncated };
}

/**
 * Enumerate all candidate JSON blocks from an LLM/Agent reply:
 * - Complete fenced code blocks (any language tag or untagged)
 * - Balanced top-level `{...}` / `[...]` slices outside fences
 * - Trailing unclosed `{...` / `[...` slice (for truncation diagnostics)
 */
export function extractJsonCandidates(raw: string): JsonCandidate[] {
  const cleaned = stripThinkingBlocks(raw);
  if (!cleaned) return [];

  const candidates: JsonCandidate[] = [];
  const seen = new Set<string>();
  const push = (c: JsonCandidate) => {
    const t = c.text.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    candidates.push({ ...c, text: t });
  };

  // If the entire reply is a single outer wrapper fence, extract it first so interior fences inside JSON strings are never split
  const outerFenceMatch = /^```([a-zA-Z0-9_-]*)\s*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(cleaned);
  if (outerFenceMatch) {
    const inner = outerFenceMatch[2]!.trim();
    // Ensure there isn't a second separate fence closing earlier inside non-JSON prose
    const firstCloseIdx = inner.indexOf('\n```');
    if (firstCloseIdx === -1 || inner.startsWith('{') || inner.startsWith('[')) {
      push({ source: 'fence', lang: outerFenceMatch[1]?.toLowerCase() || '', text: inner });
    }
  }

  // Extract all fenced code blocks (any language tag or none) while skipping fenced strings inside already-valid JSON
  const fenceRe = /```([a-zA-Z0-9_-]*)\s*\r?\n([\s\S]*?)\r?\n```/g;
  const fenceRanges: Array<[number, number]> = [];
  for (const m of cleaned.matchAll(fenceRe)) {
    const full = m[0];
    const lang = (m[1] ?? '').toLowerCase();
    const inner = (m[2] ?? '').trim();
    const startIdx = m.index ?? 0;
    fenceRanges.push([startIdx, startIdx + full.length]);
    if (inner) {
      push({ source: 'fence', lang, text: inner });
      const nested = scanBalancedJsonSlices(inner);
      for (const sl of nested.balanced) push({ source: 'balanced_slice', text: sl });
      if (nested.truncated) push({ source: 'truncated_slice', text: nested.truncated });
    }
  }

  // Scan text outside fenced blocks for balanced JSON objects/arrays
  let outside = cleaned;
  if (fenceRanges.length > 0) {
    let buf = '';
    let cursor = 0;
    for (const [s, e] of fenceRanges) {
      if (s > cursor) buf += cleaned.slice(cursor, s) + '\n';
      cursor = Math.max(cursor, e);
    }
    if (cursor < cleaned.length) buf += cleaned.slice(cursor);
    outside = buf;
  }

  const outsideSlices = scanBalancedJsonSlices(outside);
  for (const sl of outsideSlices.balanced) {
    push({ source: 'balanced_slice', text: sl });
  }
  if (outsideSlices.truncated) {
    push({ source: 'truncated_slice', text: outsideSlices.truncated });
  }

  if (candidates.length === 0) {
    push({ source: 'whole', text: cleaned });
  }

  return candidates;
}

function extractJsonSlice(raw: string): string {
  let s = stripThinkingBlocks(raw);
  // Strip ONLY an outer wrapper fence so markdown fences inside JSON string values cannot truncate parsing
  if (/^```(?:[a-zA-Z0-9_-]*)\s*\r?\n/i.test(s) && /\r?\n```\s*$/.test(s)) {
    s = s
      .replace(/^```(?:[a-zA-Z0-9_-]*)\s*\r?\n/i, '')
      .replace(/\r?\n```\s*$/, '')
      .trim();
  }
  const { balanced, truncated } = scanBalancedJsonSlices(s);
  if (balanced.length > 0) return balanced[0]!;
  if (truncated) return truncated;
  return s;
}

export interface RepairJsonEscapesResult {
  repaired: string;
  repairedEscapes: string[];
}

export function repairJsonLatexEscapesWithMeta(jsonText: string): RepairJsonEscapesResult {
  let out = '';
  let inStr = false;
  let currentStrStart = -1;
  let lastObjectKey: string | null = null;
  let activeValueKey: string | null = null;
  const repairedSet = new Set<string>();

  for (let i = 0; i < jsonText.length;) {
    const ch = jsonText[i]!;
    if (!inStr) {
      if (ch === '"') {
        inStr = true;
        currentStrStart = i + 1;
      } else if (ch === ':') {
        activeValueKey = lastObjectKey;
      } else if (ch === ',' || ch === '}' || ch === ']' || ch === '{' || ch === '[') {
        if (ch !== '[') {
          activeValueKey = null;
        }
        if (ch === ',' || ch === '{' || ch === '}') {
          lastObjectKey = null;
        }
      }
      out += ch;
      i++;
      continue;
    }

    if (ch === '"') {
      inStr = false;
      const rawContent = jsonText.slice(currentStrStart, i);
      // Peek ahead past whitespace to see if this string is an object key (`"key":`)
      let peek = i + 1;
      while (peek < jsonText.length && /\s/.test(jsonText[peek]!)) peek++;
      if (jsonText[peek] === ':') {
        lastObjectKey = rawContent;
      }
      out += ch;
      i++;
      continue;
    }

    const strPrefix = jsonText.slice(currentStrStart, i);

    if (ch === '\n') {
      out += '\\n';
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\f' || ch === '\t' || ch === '\b') {
      const lt = (ch === '\r' ? 'r' : ch === '\f' ? 'f' : ch === '\t' ? 't' : 'b') as
        'r' | 'f' | 't' | 'b';
      const restWord = readAlphaWord(jsonText, i + 1);
      const fullWord = lt + restWord;
      const afterCmd = jsonText.slice(i + 1 + restWord.length, i + 1 + restWord.length + 6);
      if (
        restWord.length > 0 &&
        shouldRepairConfusableCommand(lt, fullWord, strPrefix, afterCmd, activeValueKey)
      ) {
        out += `\\\\${lt}`;
        repairedSet.add(`\\${fullWord}`);
      } else if (ch === '\t') {
        out += '\\t';
      }
      i++;
      continue;
    }
    if (ch !== '\\') {
      out += ch;
      i++;
      continue;
    }
    const next = jsonText[i + 1];
    if (!next) {
      out += '\\\\';
      i++;
      continue;
    }
    if (next === '\\' || next === '"' || next === '/') {
      out += '\\' + next;
      i += 2;
      continue;
    }
    if (next === 'u' && /^[0-9a-fA-F]{4}/.test(jsonText.slice(i + 2, i + 6))) {
      out += jsonText.slice(i, i + 6);
      i += 6;
      continue;
    }
    if (next === 'f' || next === 't' || next === 'b' || next === 'n' || next === 'r') {
      const fullWord = readAlphaWord(jsonText, i + 1);
      const afterCmd = jsonText.slice(i + 1 + fullWord.length, i + 1 + fullWord.length + 6);
      if (
        fullWord.length >= 2 &&
        shouldRepairConfusableCommand(next, fullWord, strPrefix, afterCmd, activeValueKey)
      ) {
        out += '\\\\';
        repairedSet.add(`\\${fullWord}`);
        i++;
      } else {
        out += '\\' + next;
        i += 2;
      }
      continue;
    }
    const invalidWord = readAlphaWord(jsonText, i + 1);
    if (invalidWord) repairedSet.add(`\\${invalidWord}`);
    out += '\\\\';
    i++;
  }
  return { repaired: out, repairedEscapes: [...repairedSet] };
}

export function repairJsonLatexEscapes(jsonText: string): string {
  return repairJsonLatexEscapesWithMeta(jsonText).repaired;
}

const CTRL_TO_LETTER: Record<string, 'f' | 't' | 'b' | 'r'> = {
  '\x0c': 'f',
  '\x09': 't',
  '\x08': 'b',
  '\x0d': 'r',
};

function restoreConfusableControls(
  str: string,
  enclosingKey: string | null,
  repairedSet: Set<string>,
): string {
  return str.replace(/[\x0c\x09\x08\x0d]([a-zA-Z]+)/g, (match, rest: string, offset: number) => {
    const lt = CTRL_TO_LETTER[match[0]!]!;
    const fullWord = lt + rest;
    const prefix = str.slice(0, offset);
    const afterCmd = str.slice(offset + 1 + rest.length, offset + 1 + rest.length + 6);
    if (shouldRepairConfusableCommand(lt, fullWord, prefix, afterCmd, enclosingKey)) {
      repairedSet.add(`\\${fullWord}`);
      return `\\${fullWord}`;
    }
    return match;
  });
}

function restoreDeep(val: unknown, enclosingKey: string | null, repairedSet: Set<string>): unknown {
  if (typeof val === 'string') return restoreConfusableControls(val, enclosingKey, repairedSet);
  if (Array.isArray(val)) return val.map((item) => restoreDeep(item, enclosingKey, repairedSet));
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = restoreDeep(v, k, repairedSet);
    }
    return out;
  }
  return val;
}

export interface JsonTruncationDiagnosis {
  truncated: boolean;
  fieldPath: string | null;
  reason: string;
}

/**
 * Inspect malformed JSON text to determine if it was cut off mid-output (EOF / unclosed string / unclosed containers),
 * and report the exact innermost unfinished JSON field path (e.g. `questions[12].explanation`).
 */
export function diagnoseJsonTruncation(rawText: string): JsonTruncationDiagnosis {
  const s = extractJsonSlice(rawText).trim();
  if (!s || (s[0] !== '{' && s[0] !== '[')) {
    return { truncated: false, fieldPath: null, reason: '' };
  }

  type Frame =
    | { kind: 'object'; key?: string; expecting: 'key_or_end' | 'colon' | 'value' | 'comma_or_end' }
    | { kind: 'array'; index: number; expecting: 'value_or_end' | 'comma_or_end' };

  const stack: Frame[] = [];
  let inStr = false;
  let esc = false;
  let strBuf = '';

  const buildPath = (): string => {
    let out = '';
    for (const f of stack) {
      if (f.kind === 'array') {
        out += `[${f.index}]`;
      } else if (f.key !== undefined) {
        out += out ? `.${f.key}` : f.key;
      }
    }
    return out || '(root)';
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (esc) {
        strBuf += ch;
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
        const top = stack[stack.length - 1];
        if (top?.kind === 'object') {
          if (top.expecting === 'key_or_end') {
            top.key = strBuf;
            top.expecting = 'colon';
          } else if (top.expecting === 'value') {
            top.expecting = 'comma_or_end';
          }
        } else if (top?.kind === 'array' && top.expecting === 'value_or_end') {
          top.expecting = 'comma_or_end';
        }
      } else {
        strBuf += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) continue;

    if (ch === '"') {
      inStr = true;
      esc = false;
      strBuf = '';
      continue;
    }

    if (ch === '{') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'object' && top.expecting === 'value') {
        top.expecting = 'comma_or_end';
      } else if (top?.kind === 'array' && top.expecting === 'value_or_end') {
        top.expecting = 'comma_or_end';
      }
      stack.push({ kind: 'object', expecting: 'key_or_end' });
      continue;
    }

    if (ch === '[') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'object' && top.expecting === 'value') {
        top.expecting = 'comma_or_end';
      } else if (top?.kind === 'array' && top.expecting === 'value_or_end') {
        top.expecting = 'comma_or_end';
      }
      stack.push({ kind: 'array', index: 0, expecting: 'value_or_end' });
      continue;
    }

    if (ch === ':') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'object') {
        top.expecting = 'value';
      }
      continue;
    }

    if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'object') {
        top.key = undefined;
        top.expecting = 'key_or_end';
      } else if (top?.kind === 'array') {
        top.index++;
        top.expecting = 'value_or_end';
      }
      continue;
    }

    if (ch === '}' || ch === ']') {
      const expectedKind = ch === '}' ? 'object' : 'array';
      const top = stack[stack.length - 1];
      if (top && top.kind === expectedKind) {
        stack.pop();
      } else {
        // Structural mismatch mid-stream -> syntax error rather than clean EOF truncation
        return { truncated: false, fieldPath: buildPath(), reason: `意外的闭合符号 "${ch}"` };
      }
      continue;
    }

    // Primitive literal (number / true / false / null)
    const top = stack[stack.length - 1];
    if (top?.kind === 'object' && top.expecting === 'value') {
      top.expecting = 'comma_or_end';
    } else if (top?.kind === 'array' && top.expecting === 'value_or_end') {
      top.expecting = 'comma_or_end';
    }
  }

  if (inStr) {
    return {
      truncated: true,
      fieldPath: buildPath(),
      reason: '字符串字面量在输出末尾未闭合（疑似触发模型输出长度上限）',
    };
  }
  if (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const detail =
      top.kind === 'object'
        ? top.expecting === 'value'
          ? '字段值缺失且对象未闭合'
          : 'JSON 对象未闭合（缺少 }）'
        : 'JSON 数组未闭合（缺少 ]）';
    return {
      truncated: true,
      fieldPath: buildPath(),
      reason: `${detail}（疑似触发模型输出长度上限）`,
    };
  }
  return { truncated: false, fieldPath: null, reason: '' };
}

export interface ParsedJsonWithMeta {
  value: unknown;
  repairedEscapes: string[];
}

export function repairAndParseJsonWithMeta(raw: string): ParsedJsonWithMeta {
  const slice = extractJsonSlice(raw);
  const { repaired, repairedEscapes } = repairJsonLatexEscapesWithMeta(slice);
  const repairedSet = new Set<string>(repairedEscapes);
  const parsed = JSON.parse(repaired);
  const value = restoreDeep(parsed, null, repairedSet);
  return { value, repairedEscapes: [...repairedSet] };
}

export function repairAndParseJson(raw: string): unknown {
  return repairAndParseJsonWithMeta(raw).value;
}
