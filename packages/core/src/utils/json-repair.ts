const CONFUSABLE_LATEX_RE =
  /^(?:frac|forall|flat|frown|theta|tau|times|text|textbf|textit|textrm|tilde|to|top|triangle|tan|tanh|beta|bar|binom|big|bigcap|bigcup|bot|box|bullet|begin|nabla|neq|ne|neg|nu|notin|ni|not|nexists|nleq|ngeq|nless|ngtr|nmid|nparallel|nsubseteq|nsupseteq|nvdash|nrightarrow|nleftarrow|newline|nonumber|natural|norm|right|rightarrow|Rightarrow|rho|rangle|rceil|rfloor|ref|rm|real)(?![a-zA-Z])/;

function extractJsonSlice(raw: string): string {
  let s = raw.trim();
  // Strip ONLY an outer wrapper fence so markdown fences inside JSON string values cannot truncate parsing
  if (/^```(?:json)?\s*\r?\n/i.test(s) && /\r?\n```\s*$/.test(s)) {
    s = s
      .replace(/^```(?:json)?\s*\r?\n/i, '')
      .replace(/\r?\n```\s*$/, '')
      .trim();
  }
  const b1 = s.indexOf('{');
  const b2 = s.indexOf('[');
  const start = b1 !== -1 && (b2 === -1 || b1 < b2) ? b1 : b2;
  if (start === -1) return s;
  const open = s[start]!;
  const close = open === '{' ? '}' : ']';

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return s.slice(start, i + 1);
  }
  return s.slice(start);
}

export function repairJsonLatexEscapes(jsonText: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < jsonText.length;) {
    const ch = jsonText[i]!;
    if (!inStr) {
      if (ch === '"') inStr = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\f' || ch === '\t' || ch === '\b') {
      const lt = ch === '\r' ? 'r' : ch === '\f' ? 'f' : ch === '\t' ? 't' : 'b';
      if (CONFUSABLE_LATEX_RE.test(lt + jsonText.slice(i + 1, i + 20))) out += `\\\\${lt}`;
      else if (ch === '\t') out += '\\t';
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
    if ('ftbnr'.includes(next)) {
      if (CONFUSABLE_LATEX_RE.test(jsonText.slice(i + 1, i + 20))) {
        out += '\\\\';
        i++;
      } else {
        out += '\\' + next;
        i += 2;
      }
      continue;
    }
    out += '\\\\';
    i++;
  }
  return out;
}

const CTRL_TO_LETTER: Record<string, string> = {
  '\x0c': 'f',
  '\x09': 't',
  '\x08': 'b',
  '\x0d': 'r',
};

function restoreConfusableControls(str: string): string {
  return str.replace(
    /[\x0c\x09\x08\x0d]([a-zA-Z]{1,18})/g,
    (match, rest: string, offset: number) => {
      const lt = CTRL_TO_LETTER[match[0]!]!;
      const after = str.slice(offset + 1, offset + 22);
      return CONFUSABLE_LATEX_RE.test(lt + after) ? `\\${lt}${rest}` : match;
    },
  );
}

function restoreDeep(val: unknown): unknown {
  if (typeof val === 'string') return restoreConfusableControls(val);
  if (Array.isArray(val)) return val.map(restoreDeep);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = restoreDeep(v);
    return out;
  }
  return val;
}

export function repairAndParseJson(raw: string): unknown {
  return restoreDeep(JSON.parse(repairJsonLatexEscapes(extractJsonSlice(raw))));
}
