import type { Citation, Question, QuestionAnswerStatus } from '../types/schemas.js';

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'line',
  'rect',
  'circle',
  'ellipse',
  'polygon',
  'polyline',
  'text',
  'tspan',
  'defs',
  'marker',
]);

const VISIBLE_DRAWING_TAGS = new Set([
  'path',
  'line',
  'rect',
  'circle',
  'ellipse',
  'polygon',
  'polyline',
  'text',
  'tspan',
]);

const CANONICAL_SVG_ATTRS: Record<string, string> = {
  xmlns: 'xmlns',
  viewbox: 'viewBox',
  width: 'width',
  height: 'height',
  preserveaspectratio: 'preserveAspectRatio',
  id: 'id',
  class: 'class',
  role: 'role',
  'aria-label': 'aria-label',
  transform: 'transform',
  x: 'x',
  y: 'y',
  x1: 'x1',
  y1: 'y1',
  x2: 'x2',
  y2: 'y2',
  dx: 'dx',
  dy: 'dy',
  cx: 'cx',
  cy: 'cy',
  r: 'r',
  rx: 'rx',
  ry: 'ry',
  d: 'd',
  points: 'points',
  fill: 'fill',
  'fill-opacity': 'fill-opacity',
  'fill-rule': 'fill-rule',
  stroke: 'stroke',
  'stroke-width': 'stroke-width',
  'stroke-opacity': 'stroke-opacity',
  'stroke-dasharray': 'stroke-dasharray',
  'stroke-dashoffset': 'stroke-dashoffset',
  'stroke-linecap': 'stroke-linecap',
  'stroke-linejoin': 'stroke-linejoin',
  'stroke-miterlimit': 'stroke-miterlimit',
  opacity: 'opacity',
  'font-size': 'font-size',
  'font-family': 'font-family',
  'font-weight': 'font-weight',
  'font-style': 'font-style',
  'text-anchor': 'text-anchor',
  'dominant-baseline': 'dominant-baseline',
  'alignment-baseline': 'alignment-baseline',
  'letter-spacing': 'letter-spacing',
  'text-decoration': 'text-decoration',
  textlength: 'textLength',
  'marker-start': 'marker-start',
  'marker-mid': 'marker-mid',
  'marker-end': 'marker-end',
  markerwidth: 'markerWidth',
  markerheight: 'markerHeight',
  refx: 'refX',
  refy: 'refY',
  orient: 'orient',
  markerunits: 'markerUnits',
  overflow: 'overflow',
  style: 'style',
};

const ALLOWED_STYLE_PROPS = new Set([
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'letter-spacing',
  'text-decoration',
  'marker-start',
  'marker-mid',
  'marker-end',
  'color',
]);

const MAX_SVG_BYTES = 100_000;
const LOCAL_URL_REF_RE = /^url\(\s*#([a-zA-Z_][a-zA-Z0-9_-]{0,63})\s*\)$/i;
const DANGEROUS_VALUE_RE =
  /(?:javascript\s*:|vbscript\s*:|data\s*:|expression\s*\(|@import|behavior\s*:|-moz-binding|https?\s*:|file\s*:|ftp\s*:|\/\/)/i;

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function escapeXmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeStyleValue(raw: string): string | null {
  const decoded = decodeXmlEntities(raw).replace(/\/\*[\s\S]*?\*\//g, '');
  if (DANGEROUS_VALUE_RE.test(decoded)) return null;
  const parts: string[] = [];
  for (const decl of decoded.split(';')) {
    const idx = decl.indexOf(':');
    if (idx <= 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!ALLOWED_STYLE_PROPS.has(prop) || !val) continue;
    if (/url\s*\(/i.test(val) && !LOCAL_URL_REF_RE.test(val)) continue;
    if (DANGEROUS_VALUE_RE.test(val)) continue;
    parts.push(`${prop}:${val}`);
  }
  return parts.length ? parts.join(';') : null;
}

function sanitizeAttribute(
  tagName: string,
  rawName: string,
  rawValue: string,
): [string, string] | null {
  const lowerName = rawName.trim().toLowerCase();
  if (!lowerName || lowerName.startsWith('on')) return null;
  if (lowerName === 'href' || lowerName.endsWith(':href') || lowerName === 'src') return null;

  const canonical = CANONICAL_SVG_ATTRS[lowerName];
  if (!canonical) return null;

  const decoded = decodeXmlEntities(rawValue).trim();
  if (!decoded) return null;

  if (canonical === 'xmlns') {
    if (tagName !== 'svg') return null;
    return decoded === 'http://www.w3.org/2000/svg'
      ? ['xmlns', 'http://www.w3.org/2000/svg']
      : null;
  }

  if (canonical === 'style') {
    const cleanStyle = sanitizeStyleValue(decoded);
    return cleanStyle ? ['style', cleanStyle] : null;
  }

  if (canonical === 'id') {
    return /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(decoded) ? ['id', decoded] : null;
  }

  if (canonical === 'marker-start' || canonical === 'marker-mid' || canonical === 'marker-end') {
    const m = LOCAL_URL_REF_RE.exec(decoded);
    return m ? [canonical, `url(#${m[1]})`] : null;
  }

  // Allow local fragment url(#id) on fill/stroke, block all external url(...)
  if (/url\s*\(/i.test(decoded)) {
    const m = LOCAL_URL_REF_RE.exec(decoded);
    if (!m) return null;
    if (canonical === 'fill' || canonical === 'stroke') {
      return [canonical, `url(#${m[1]})`];
    }
    return null;
  }

  // Strip embedded control chars/whitespace tricks before protocol inspection
  const compactForCheck = decoded.replace(/[\s\x00-\x1f]+/g, '');
  if (DANGEROUS_VALUE_RE.test(decoded) || DANGEROUS_VALUE_RE.test(compactForCheck)) {
    return null;
  }

  return [canonical, decoded];
}

interface SvgElementNode {
  type: 'element';
  tag: string;
  attrs: Array<[string, string]>;
  children: SvgNode[];
}

interface SvgTextNode {
  type: 'text';
  value: string;
}

type SvgNode = SvgElementNode | SvgTextNode;

function parseAttributes(attrSource: string, tagName: string): Array<[string, string]> | null {
  const attrs: Array<[string, string]> = [];
  const seen = new Set<string>();
  let i = 0;
  const len = attrSource.length;

  while (i < len) {
    while (i < len && /\s/.test(attrSource[i]!)) i++;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrSource[i]!)) i++;
    const rawName = attrSource.slice(nameStart, i);
    if (!rawName) return null;

    while (i < len && /\s/.test(attrSource[i]!)) i++;
    if (i >= len || attrSource[i] !== '=') {
      // Skip valueless attributes safely
      continue;
    }
    i++; // consume '='
    while (i < len && /\s/.test(attrSource[i]!)) i++;
    if (i >= len) return null;

    let rawValue = '';
    const quote = attrSource[i]!;
    if (quote === '"' || quote === "'") {
      i++;
      const valStart = i;
      while (i < len && attrSource[i] !== quote) i++;
      if (i >= len) return null;
      rawValue = attrSource.slice(valStart, i);
      i++; // consume closing quote
    } else {
      const valStart = i;
      while (i < len && !/[\s/>]/.test(attrSource[i]!)) i++;
      rawValue = attrSource.slice(valStart, i);
    }

    const sanitized = sanitizeAttribute(tagName, rawName, rawValue);
    if (sanitized && !seen.has(sanitized[0])) {
      seen.add(sanitized[0]);
      attrs.push(sanitized);
    }
  }
  return attrs;
}

function serializeSvgNode(node: SvgNode): string {
  if (node.type === 'text') return escapeXmlText(node.value);
  const attrStr = node.attrs.map(([k, v]) => ` ${k}="${escapeXmlAttr(v)}"`).join('');
  if (node.children.length === 0 && node.tag !== 'svg') {
    return `<${node.tag}${attrStr}/>`;
  }
  const inner = node.children.map(serializeSvgNode).join('');
  return `<${node.tag}${attrStr}>${inner}</${node.tag}>`;
}

function hasVisibleDrawingNode(node: SvgNode): boolean {
  if (node.type === 'text') return false;
  if (node.tag === 'defs' || node.tag === 'marker') return false;
  if (VISIBLE_DRAWING_TAGS.has(node.tag)) {
    if (node.tag === 'text' || node.tag === 'tspan') {
      return node.children.some(
        (c) => (c.type === 'text' && c.value.trim().length > 0) || hasVisibleDrawingNode(c),
      );
    }
    return true;
  }
  return node.children.some(hasVisibleDrawingNode);
}

/**
 * Pure, browser-safe SVG diagram sanitizer shared by core & web.
 * Whitelists only safe geometry/text SVG tags and safe geometric/style attributes;
 * completely strips `<script>`, `<foreignObject>`, `<iframe>`, `on*` handlers,
 * `javascript:` / `data:` protocols, and all external URL references (only local `url(#id)` allowed).
 * Returns `null` if the input is empty, invalid, or contains no safe drawing elements.
 */
export function sanitizeDiagramSvg(rawSvg: string): string | null {
  if (typeof rawSvg !== 'string') return null;
  let src = rawSvg.trim();
  if (!src || src.length > MAX_SVG_BYTES) return null;

  // Strip optional markdown ```svg ... ``` wrapper
  if (/^```(?:svg|xml|html)?\s*\r?\n/i.test(src) && /\r?\n```\s*$/.test(src)) {
    src = src
      .replace(/^```(?:svg|xml|html)?\s*\r?\n/i, '')
      .replace(/\r?\n```\s*$/, '')
      .trim();
  }

  // Strip XML declarations, DOCTYPE, comments, CDATA, and raw dangerous blocks cleanly before parsing
  src = src
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .trim();

  // Iteratively strip executable/foreign subtrees so raw JS comparisons (e.g. "a < b") cannot confuse XML parsing
  const STRIP_DANGEROUS_BLOCKS_RE =
    /<(script|foreignObject|iframe|style|object|embed|applet)\b[^>]*>[\s\S]*?<\/\1\s*>|<(script|foreignObject|iframe|style|object|embed|applet)\b[^>]*\/\s*>/gi;
  for (let pass = 0; pass < 5; pass++) {
    const next = src.replace(STRIP_DANGEROUS_BLOCKS_RE, '');
    if (next === src) break;
    src = next;
  }

  const startIdx = src.search(/<svg(?:\s|>|\/)/i);
  const endMatch = /<\/svg\s*>/gi;
  let lastEndIdx = -1;
  let m: RegExpExecArray | null;
  while ((m = endMatch.exec(src)) !== null) {
    lastEndIdx = m.index + m[0].length;
  }
  if (startIdx < 0 || lastEndIdx <= startIdx) return null;
  src = src.slice(startIdx, lastEndIdx);

  interface StackFrame {
    tag: string;
    allowed: boolean;
    node?: SvgElementNode;
  }

  const stack: StackFrame[] = [];
  let root: SvgElementNode | null = null;
  let pos = 0;

  while (pos < src.length) {
    const lt = src.indexOf('<', pos);
    if (lt < 0) break;

    if (lt > pos) {
      const textChunk = src.slice(pos, lt);
      const top = stack[stack.length - 1];
      if (top?.allowed && top.node && (top.tag === 'text' || top.tag === 'tspan')) {
        const decodedText = decodeXmlEntities(textChunk);
        if (decodedText.length > 0) {
          top.node.children.push({ type: 'text', value: decodedText });
        }
      }
    }

    // Find matching '>' outside quotes
    let gt = -1;
    let inQuote: '"' | "'" | null = null;
    for (let i = lt + 1; i < src.length; i++) {
      const ch = src[i]!;
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        gt = i;
        break;
      }
    }
    if (gt < 0) return null;

    const tagContent = src.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!tagContent) return null;

    if (tagContent.startsWith('/')) {
      const closeTag = tagContent.slice(1).trim().toLowerCase();
      if (!/^[a-z][a-z0-9:-]*$/.test(closeTag)) return null;
      // Pop matching frame
      let found = -1;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.tag === closeTag) {
          found = i;
          break;
        }
      }
      if (found < 0) return null;
      stack.length = found;
      continue;
    }

    const selfClosing = tagContent.endsWith('/');
    const innerTag = selfClosing ? tagContent.slice(0, -1).trim() : tagContent;
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/.exec(innerTag);
    if (!tagMatch) return null;

    const tagName = tagMatch[1]!.toLowerCase();
    const attrPart = tagMatch[2] ?? '';
    const parentFrame = stack[stack.length - 1];
    const parentAllowed = parentFrame ? parentFrame.allowed : true;
    const isAllowedTag = parentAllowed && ALLOWED_SVG_TAGS.has(tagName);

    // Reject nested <svg> or non-svg root
    if (!root && tagName !== 'svg') return null;
    if (root && tagName === 'svg') {
      if (!selfClosing) stack.push({ tag: tagName, allowed: false });
      continue;
    }

    if (!isAllowedTag) {
      if (!selfClosing) stack.push({ tag: tagName, allowed: false });
      continue;
    }

    const attrs = parseAttributes(attrPart, tagName);
    if (!attrs) return null;

    if (tagName === 'svg' && !attrs.some(([k]) => k === 'xmlns')) {
      attrs.unshift(['xmlns', 'http://www.w3.org/2000/svg']);
    }

    const node: SvgElementNode = { type: 'element', tag: tagName, attrs, children: [] };
    if (!root) {
      root = node;
    } else if (parentFrame?.node) {
      parentFrame.node.children.push(node);
    }

    if (!selfClosing) {
      stack.push({ tag: tagName, allowed: true, node });
    }
  }

  if (!root || stack.length !== 0) return null;
  if (!hasVisibleDrawingNode(root)) return null;

  const output = serializeSvgNode(root);
  if (
    /<(?:script|foreignobject|iframe|object|embed)\b/i.test(output) ||
    /\bon[a-z]+\s*=/i.test(output) ||
    /javascript\s*:/i.test(output)
  ) {
    return null;
  }
  return output;
}

const MAX_MERMAID_BYTES = 50_000;

const FLOWCHART_HEADER_RE = /^(?:flowchart|graph)\s+(?:TD|TB|BT|RL|LR)\s*;?$/i;
const OTHER_MERMAID_HEADER_RE =
  /^(?:sequenceDiagram|stateDiagram(?:-v2)?|classDiagram(?:-v2)?|erDiagram|gantt|mindmap|timeline|journey|quadrantChart|requirementDiagram|xychart-beta|sankey-beta|block-beta|architecture-beta|packet-beta|kanban|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|pie(?:\s+showData)?(?:\s+title\s+.+)?|gitGraph(?:\s+\S.*)?)\s*;?$/;

const FLOWCHART_EDGE_RE = /(?:<-->|o--o|x--x|-\.->|-\.-|==>|===|~~~|-->|---|--[^>]*-->|--[^>]*---)/;
const FLOWCHART_NODE_DECL_RE = /(?:^|[\s;])[A-Za-z0-9_.-]+\s*(?:\[|\(|\{|>(?=[^>\n]+\]))/;

function checkLineBalancedDelimiters(line: string, isFlowchart: boolean): string | null {
  const stack: string[] = [];
  let inDoubleQuote = false;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inDoubleQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      continue;
    }

    // Flowchart asymmetric flag node: `id>label]`
    if (
      isFlowchart &&
      ch === '>' &&
      i > 0 &&
      /[A-Za-z0-9_]/.test(line[i - 1]!) &&
      line[i - 1] !== '-' &&
      line[i - 1] !== '=' &&
      line.indexOf(']', i + 1) !== -1
    ) {
      stack.push('[');
      continue;
    }

    if (ch === '[' || ch === '(' || ch === '{') {
      stack.push(ch);
    } else if (ch === ']' || ch === ')' || ch === '}') {
      const expected = ch === ']' ? '[' : ch === ')' ? '(' : '{';
      if (stack.length === 0 || stack[stack.length - 1] !== expected) {
        return `括号不匹配（意外的 "${ch}"）`;
      }
      stack.pop();
    }
  }

  if (inDoubleQuote) return '存在未闭合的双引号 "';
  if (stack.length > 0) {
    return `存在未闭合的括号 "${stack[stack.length - 1]}"`;
  }
  return null;
}

/**
 * Validate Mermaid diagram syntax without requiring browser DOM / external runtime dependencies.
 * Rejects empty/malformed/non-Mermaid gibberish, unsafe HTML/script tags, invalid headers,
 * unbalanced blocks/brackets/quotes, and empty diagram bodies.
 */
export function validateMermaidSyntax(
  rawCode: string,
): { ok: true; code: string } | { ok: false; error: string } {
  if (typeof rawCode !== 'string') {
    return { ok: false, error: 'Mermaid 代码必须为字符串' };
  }
  let code = rawCode.trim();
  if (/^```(?:mermaid)?\s*\r?\n/i.test(code) && /\r?\n```\s*$/.test(code)) {
    code = code
      .replace(/^```(?:mermaid)?\s*\r?\n/i, '')
      .replace(/\r?\n```\s*$/, '')
      .trim();
  }
  if (!code) {
    return { ok: false, error: 'Mermaid 示意图代码不能为空' };
  }
  if (code.length > MAX_MERMAID_BYTES) {
    return { ok: false, error: `Mermaid 代码超出长度上限（${MAX_MERMAID_BYTES} 字符）` };
  }
  if (
    /<(?:script|iframe|object|embed|foreignobject)\b/i.test(code) ||
    /\bon[a-z]+\s*=/i.test(code) ||
    /javascript\s*:/i.test(code)
  ) {
    return { ok: false, error: 'Mermaid 代码包含不安全脚本或事件属性' };
  }

  const rawLines = code.replace(/\r\n?/g, '\n').split('\n');
  let cursor = 0;

  // Optional YAML frontmatter (`--- ... ---`)
  if (rawLines[cursor]?.trim() === '---') {
    let endIdx = -1;
    for (let i = cursor + 1; i < rawLines.length; i++) {
      if (rawLines[i]!.trim() === '---') {
        endIdx = i;
        break;
      }
    }
    if (endIdx === -1) {
      return { ok: false, error: 'Mermaid YAML Frontmatter 缺少闭合 ---' };
    }
    cursor = endIdx + 1;
  }

  // Skip leading blank lines and %% comments / %%{init:...}%% directives
  while (cursor < rawLines.length) {
    const trimmed = rawLines[cursor]!.trim();
    if (!trimmed || trimmed.startsWith('%%')) {
      cursor++;
      continue;
    }
    break;
  }

  const headerLine = rawLines[cursor]?.trim() ?? '';
  if (!headerLine) {
    return { ok: false, error: 'Mermaid 代码缺少有效的图表声明与内容' };
  }

  const isFlowchart = FLOWCHART_HEADER_RE.test(headerLine);
  const isOtherValid = !isFlowchart && OTHER_MERMAID_HEADER_RE.test(headerLine);
  if (!isFlowchart && !isOtherValid) {
    return {
      ok: false,
      error: `Mermaid 首行图表类型非法（"${headerLine.slice(0, 40)}"），请使用 flowchart TD/LR、stateDiagram-v2、sequenceDiagram、classDiagram 等标准声明`,
    };
  }

  const bodyLines = rawLines
    .slice(cursor + 1)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('%%'));

  if (bodyLines.length === 0) {
    return { ok: false, error: 'Mermaid 图表主体为空，至少需要包含节点或关系语句' };
  }

  const isSequence = headerLine.startsWith('sequenceDiagram');
  const isState = headerLine.startsWith('stateDiagram');

  let blockDepth = 0;
  let braceDepth = 0;
  let hasSubstantiveFlowStatement = false;
  let hasSubstantiveSequenceStatement = false;
  let hasSubstantiveStateStatement = false;

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i]!;
    if (isFlowchart) {
      if (/^subgraph\b/i.test(line)) {
        blockDepth++;
        continue;
      }
      if (/^end\s*;?$/i.test(line)) {
        blockDepth--;
        if (blockDepth < 0) {
          return { ok: false, error: `Mermaid 第 ${i + 2} 行出现多余的 end` };
        }
        continue;
      }
      const delimErr = checkLineBalancedDelimiters(line, true);
      if (delimErr) {
        return { ok: false, error: `Mermaid 第 ${i + 2} 行语法错误：${delimErr}` };
      }
      if (
        FLOWCHART_EDGE_RE.test(line) ||
        FLOWCHART_NODE_DECL_RE.test(line) ||
        /^(?:direction|class|style|classDef|linkStyle|click)\b/i.test(line)
      ) {
        if (FLOWCHART_EDGE_RE.test(line) || FLOWCHART_NODE_DECL_RE.test(line)) {
          hasSubstantiveFlowStatement = true;
        }
      } else {
        return {
          ok: false,
          error: `Mermaid 第 ${i + 2} 行不是合法的流程图语句（"${line.slice(0, 40)}"）`,
        };
      }
    } else if (isSequence) {
      if (/^(?:loop|alt|opt|par|critical|break|rect|box)\b/i.test(line)) {
        blockDepth++;
      } else if (/^end\s*;?$/i.test(line)) {
        blockDepth--;
        if (blockDepth < 0) {
          return { ok: false, error: `Mermaid 时序图第 ${i + 2} 行出现多余的 end` };
        }
      }
      if (
        /(?:->>|-->>|->|-->|-x|--x|-\)|--\))/.test(line) ||
        /^(?:participant|actor|Note|activate|deactivate|autonumber|title)\b/i.test(line)
      ) {
        hasSubstantiveSequenceStatement = true;
      }
    } else if (isState) {
      for (const ch of line) {
        if (ch === '{') braceDepth++;
        else if (ch === '}') {
          braceDepth--;
          if (braceDepth < 0) {
            return { ok: false, error: `Mermaid 状态图第 ${i + 2} 行出现多余的 "}"` };
          }
        }
      }
      if (/-->/.test(line) || /^(?:state|note|direction)\b/i.test(line) || /:/.test(line)) {
        hasSubstantiveStateStatement = true;
      }
    }
  }

  if (blockDepth !== 0) {
    return { ok: false, error: 'Mermaid 代码存在未闭合的 subgraph / 块语句（缺少 end）' };
  }
  if (braceDepth !== 0) {
    return { ok: false, error: 'Mermaid 状态图存在未闭合的大括号 "{"' };
  }
  if (isFlowchart && !hasSubstantiveFlowStatement) {
    return { ok: false, error: 'Mermaid 流程图缺少合法节点或连线语句（如 A[起点] --> B[终点]）' };
  }
  if (isSequence && !hasSubstantiveSequenceStatement) {
    return { ok: false, error: 'Mermaid 时序图缺少参与者或消息语句（如 A->>B: 请求）' };
  }
  if (isState && !hasSubstantiveStateStatement) {
    return { ok: false, error: 'Mermaid 状态图缺少状态转移或定义语句（如 [*] --> S1）' };
  }

  return { ok: true, code };
}

/**
 * Derive normalized answerStatus for backward compatibility with v0.1/v0.2 questions
 * that did not explicitly store `answerStatus`.
 */
export function resolveQuestionAnswerStatus(
  q: Pick<Question, 'answerStatus' | 'answerInferred' | 'answer'>,
): QuestionAnswerStatus {
  if (q.answerStatus) return q.answerStatus;
  if (q.answerInferred) return 'inferred';
  return q.answer?.trim() ? 'official' : 'pending';
}

const ALL_DISCIPLINE_FIGURE_RE =
  /(?:如图|下图|上图|左图|右图|图中|图示|所示|见图|附图|图\s*\d+(?:[-–—.]\d+)?|示意图|结构图|流程图|状态图|状态转移图|时序图|类图|架构图|拓扑图|网络图|方框图|框图|电路图|原理图|接线图|信号流图|波形图|曲线图|折线图|柱状图|直方图|散点图|饼图|雷达图|坐标图|函数图像|函数图形|图像|几何图形|几何图|受力图|受力分析图|光路图|相平面图|根轨迹图|伯德图|奈奎斯特图|供需曲线|无差异曲线|预算线|等产量线|画出.{0,8}树|(?:二叉|哈夫曼|霍夫曼|红黑|AVL|B\+?|平衡|搜索|排序|查找|决策|博弈|语法|最小生成|生成)树结构|状态机图|插图|\[插图|Figure\s*\d|Fig\.\s*\d)/i;

/**
 * All-discipline figure-dependent question detector shared by core & web
 * (covers Math, CS/408, Physics, EE/Control, Economics/Management diagrams & figures).
 */
export type QuestionOriginKind = 'book' | 'ai_generated';

/**
 * Distinguishes original textbook/workbook exercises from AI-generated lecture review questions.
 * Variant questions (`variantOfQuestionId`) always belong to `'ai_generated'`, even inside exercise chapters.
 * Book exercises come from `kind === 'exercise'` chapters or carry an explicit `sourceNumber`.
 */
export function resolveQuestionOrigin(
  q: Pick<Question, 'sourceNumber' | 'variantOfQuestionId'>,
  chapterKind?: 'lecture' | 'exercise',
): QuestionOriginKind {
  if (q.variantOfQuestionId?.trim()) {
    return 'ai_generated';
  }
  if (chapterKind === 'exercise' || Boolean(q.sourceNumber?.trim())) {
    return 'book';
  }
  return 'ai_generated';
}

export function detectFigureQuestion(q: Pick<Question, 'stem' | 'citations'>): {
  hasFigure: boolean;
  pdfCitation: Citation | null;
} {
  const hasFigure = ALL_DISCIPLINE_FIGURE_RE.test(q.stem);
  const pdfCitation =
    q.citations.find(
      (c) => (c.kind === 'pdf' || c.kind === 'pptx') && typeof c.page === 'number',
    ) ?? null;
  return { hasFigure, pdfCitation };
}
