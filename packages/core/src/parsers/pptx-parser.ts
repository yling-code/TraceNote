/**
 * Native pure-JS `.pptx` (OOXML PresentationML) parser — zero external runtime dependencies.
 * Reuses hardened `openZipArchive` (Zip Slip / Zip Bomb / symlink protection).
 *
 * Capabilities:
 * - Reads `ppt/presentation.xml` + `ppt/_rels/presentation.xml.rels` in strict `<p:sldIdLst>` slide order
 *   (namespace-aware relationship ID resolution; preserves 1..N slot numbering even if a slide part is broken).
 * - Extracts optional PowerPoint sections (`<p14:sectionLst>`) as `outline`.
 * - Extracts slide title, body paragraphs (with list indentation, `buNone` precedence, and `buAutoNum` numbering),
 *   tables (Markdown format respecting `tblGrid`, `gridSpan`, empty rows, and `tblPr firstRow="0"`),
 *   and Office Math (`<m:oMath>` / `<m:oMathPara>`) converted to clean LaTeX; handles XML entities & CDATA.
 * - Extracts speaker notes (`ppt/notesSlides/notesSlide*.xml`, inheriting `notesMaster` placeholders,
 *   filtering `<a:fld type="slidenum">` and formatted page numbers, including `obj`/extra shapes & tables)
 *   into `segment.speakerNotes` and keeps clean `segment.slideBodyText` separate from `[演讲者备注]`.
 * - Extracts ONLY canvas-referenced embedded images (`ppt/media/*`) with PNG/JPEG/WebP/GIF magic & header dimension
 *   validation (<= 8192x8192, <= 40MP), >= 1 KiB icon filter, <= 6/slide, <= 10 MiB/image, <= 150 MiB/deck,
 *   rejecting SVG/external links/traversal, committed atomically via staging directory.
 * - Classifies slides into `text` | `scanned` | `formula_dense` (tracking unextractable SVG/vector/oversized visuals).
 * - Rejects legacy Office 2003 `.ppt` (by `.ppt` suffix or OLE2 magic `D0 CF 11 E0`) with a friendly ValidationError.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ValidationError,
  assertSafeSlideImageId,
  sha256Hex,
  writeFileAtomic,
} from '../storage/fs-store.js';
import {
  FORMULA_DENSE_WARNING_TEXT,
  LEGACY_PPT_ERROR_MESSAGE,
  SCAN_PAGE_WARNING_TEXT,
} from '../types/constants.js';
import type {
  PageKind,
  PdfOutlineItem,
  PdfPageMeta,
  ScanPageWarning,
  Segment,
} from '../types/schemas.js';
import { openZipArchive, type ZipArchiveReader } from '../utils/zip-archive.js';

export const PPTX_MIN_IMAGE_BYTES = 1024; // Filter tiny decorative icons < 1 KiB
export const PPTX_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB per embedded image
export const PPTX_MAX_IMAGES_PER_SLIDE = 6;
export const PPTX_MAX_TOTAL_MEDIA_BYTES = 150 * 1024 * 1024; // 150 MiB total media across deck
export const PPTX_MAX_IMAGE_DIMENSION = 8192; // Max width or height in px
export const PPTX_MAX_IMAGE_PIXELS = 40_000_000; // 40 megapixels ceiling against decompression bombs
export const PPTX_MAX_XML_ENTRY_BYTES = 2 * 1024 * 1024; // 2 MiB per XML entry
export const MAX_XML_DEPTH = 256;
export const MAX_XML_NODES = 200_000;
export const MAX_XML_ATTRS_PER_ELEMENT = 256;

/** Structural XML resource-bomb limit (node/attr/depth/size). Distinct from ZIP CRC/decompress corruption. */
export class PptxXmlLimitError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = 'PptxXmlLimitError';
  }
}

const PPTX_ZIP_MAX_ENTRIES = 10_000;
const PPTX_ZIP_MAX_TOTAL_BYTES = 300 * 1024 * 1024; // 300 MiB total uncompressed archive ceiling
const PPTX_ZIP_MAX_ENTRY_BYTES = 50 * 1024 * 1024;
const PPTX_SCANNED_BODY_CHAR_THRESHOLD = 25;

const REL_NS_URIS = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
]);

const MATH_SYMBOL_RE = /[∑∫∂∇√∞≈≠≤≥±×÷∈∉⊂⊃∪∩∀∃⇒⇔→←λμσφωαβγδεζηθκνξπρτψΩΔΣΠ]/g;
const FORMULA_EXPR_RE =
  /(?:\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\(?:frac|binom|sum|int|lim|sqrt|prod|begin)\b)/g;

const UNEXTRACTABLE_VISUAL_WARNING_TEXT =
  '本页包含矢量图/SVG/不支持格式或超限插图，未能提取可用于自动识图的位图，请核对原课件或手动补录本页文字';

export interface ParsedPptxResult {
  pageCount: number;
  pages: PdfPageMeta[];
  outline: PdfOutlineItem[];
  segments: Segment[];
  warnings: ScanPageWarning[];
  charCount: number;
  mediaCount: number;
}

export interface ParsePptxOptions {
  /** Destination directory for extracted slide images (`data/courses/<cid>/artifacts/slide-media/<sourceId>`). */
  mediaOutputDir?: string;
}

/**
 * Extract clean slide body text without `[演讲者备注]` or `[VLM 识图]` suffixes.
 * Prefers explicit `segment.slideBodyText` when present; otherwise safely strips only exact trailers.
 */
export function getSlideBodyOnlyText(
  seg?: Pick<Segment, 'text' | 'originalText' | 'slideBodyText' | 'speakerNotes'>,
): string {
  if (!seg) return '';
  if (typeof seg.slideBodyText === 'string') return seg.slideBodyText;
  let base = (seg.originalText ?? seg.text ?? '').replace(/\r\n?/g, '\n');
  const notes = seg.speakerNotes?.replace(/\r\n?/g, '\n').trim();
  if (notes) {
    const exactSuffix = `\n\n[演讲者备注]\n${notes}`;
    if (base.endsWith(exactSuffix)) {
      base = base.slice(0, -exactSuffix.length);
    } else if (base === `[演讲者备注]\n${notes}`) {
      base = '';
    }
  }
  return base.trim();
}

export function isOle2CompoundMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

export function assertNotLegacyPptFile(filename: string, headerBytes?: Uint8Array): void {
  if (/\.ppt$/i.test(filename.trim()) || (headerBytes && isOle2CompoundMagic(headerBytes))) {
    throw new ValidationError(LEGACY_PPT_ERROR_MESSAGE);
  }
}

export function sniffSlideImageFormat(
  bytes: Uint8Array,
): { ext: 'png' | 'jpg' | 'webp' | 'gif'; mimeType: string } | null {
  if (bytes.length < 8) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: 'png', mimeType: 'image/png' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg' };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: 'webp', mimeType: 'image/webp' };
  }
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { ext: 'gif', mimeType: 'image/gif' };
  }
  return null;
}

/**
 * Pure-JS image dimension reader from PNG/GIF/JPEG/WebP headers to block extreme pixel bombs.
 */
export function readImageDimensions(
  bytes: Uint8Array,
  ext: 'png' | 'jpg' | 'webp' | 'gif',
): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ext === 'png') {
    if (bytes.length < 24) return null;
    // Verify IHDR chunk header at bytes 12..15
    if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
      return null;
    }
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (ext === 'gif') {
    if (bytes.length < 10) return null;
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (ext === 'jpg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++]!;
      // Standalone markers without length
      if (
        marker === 0xd8 ||
        marker === 0xd9 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        if (marker === 0xd9) break;
        continue;
      }
      if (marker === 0xda) break; // SOS: image entropy data begins
      if (offset + 2 > bytes.length) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > bytes.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7 && offset + 7 <= bytes.length) {
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segLen;
    }
    return null;
  }

  if (ext === 'webp') {
    if (bytes.length < 24) return null;
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      if (bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
        const width = view.getUint16(26, true) & 0x3fff;
        const height = view.getUint16(28, true) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
    }
    return null;
  }

  return null;
}

export function isImageDimensionWithinLimits(
  dims: { width: number; height: number } | null,
): boolean {
  if (!dims) return false;
  if (dims.width <= 0 || dims.height <= 0) return false;
  if (dims.width > PPTX_MAX_IMAGE_DIMENSION || dims.height > PPTX_MAX_IMAGE_DIMENSION) return false;
  if (dims.width * dims.height > PPTX_MAX_IMAGE_PIXELS) return false;
  return true;
}

// ============================================================================
// Pure-JS Lightweight Stack XML Parser (CDATA-safe, Single-Pass Entities, Zero XXE, Bounded)
// ============================================================================

interface XmlElementNode {
  kind: 'element';
  tag: string;
  local: string;
  /** Exact prefixed attribute names as authored in XML (e.g. `r:id`, `rel:id`, `xmlns:rel`). */
  rawAttrs: Record<string, string>;
  /** Exact + local-name convenience lookup. */
  attrs: Record<string, string>;
  children: XmlNode[];
}

interface XmlTextNode {
  kind: 'text';
  value: string;
}

type XmlNode = XmlElementNode | XmlTextNode;

export function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g,
    (full, body: string) => {
      if (body === 'amp') return '&';
      if (body === 'lt') return '<';
      if (body === 'gt') return '>';
      if (body === 'quot') return '"';
      if (body === 'apos') return "'";
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      if (
        !Number.isFinite(code) ||
        code <= 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      ) {
        return '';
      }
      try {
        return String.fromCodePoint(code);
      } catch {
        return full;
      }
    },
  );
}

function localNameOf(tag: string): string {
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function prefixOf(name: string): string | null {
  const idx = name.indexOf(':');
  return idx > 0 ? name.slice(0, idx) : null;
}

function parseXmlAttributes(raw: string): {
  rawAttrs: Record<string, string>;
  attrs: Record<string, string>;
} {
  const rawAttrs: Record<string, string> = {};
  const attrs: Record<string, string> = {};
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let count = 0;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    count++;
    if (count > MAX_XML_ATTRS_PER_ELEMENT) {
      throw new PptxXmlLimitError(
        `PPTX XML 单个元素属性数量超过安全上限（>${MAX_XML_ATTRS_PER_ELEMENT}）`,
      );
    }
    const key = m[1]!;
    const val = decodeXmlEntities(m[2] ?? m[3] ?? '');
    rawAttrs[key] = val;
    attrs[key] = val;
    const local = localNameOf(key);
    if (!(local in attrs)) {
      attrs[local] = val;
    }
  }
  return { rawAttrs, attrs };
}

export function parseXmlTree(xml: string): XmlElementNode {
  const root: XmlElementNode = {
    kind: 'element',
    tag: '#root',
    local: '#root',
    rawAttrs: {},
    attrs: {},
    children: [],
  };
  const stack: XmlElementNode[] = [root];
  const len = xml.length;
  let pos = 0;
  let nodeCount = 0;

  const bumpNodeCount = () => {
    nodeCount++;
    if (nodeCount > MAX_XML_NODES) {
      throw new PptxXmlLimitError(`PPTX XML 节点数超过安全上限（>${MAX_XML_NODES}）`);
    }
  };

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      const tail = xml.slice(pos);
      if (tail) {
        bumpNodeCount();
        stack[stack.length - 1]!.children.push({ kind: 'text', value: decodeXmlEntities(tail) });
      }
      break;
    }

    if (lt > pos) {
      const textChunk = xml.slice(pos, lt);
      if (textChunk) {
        bumpNodeCount();
        stack[stack.length - 1]!.children.push({
          kind: 'text',
          value: decodeXmlEntities(textChunk),
        });
      }
    }

    // CDATA section: preserve raw text verbatim without entity decoding
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      bumpNodeCount();
      if (end < 0) {
        stack[stack.length - 1]!.children.push({ kind: 'text', value: xml.slice(lt + 9) });
        break;
      }
      stack[stack.length - 1]!.children.push({ kind: 'text', value: xml.slice(lt + 9, end) });
      pos = end + 3;
      continue;
    }

    // XML comment
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      pos = end < 0 ? len : end + 3;
      continue;
    }

    // Processing instruction <?...?>
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      pos = end < 0 ? len : end + 2;
      continue;
    }

    // DOCTYPE / declaration (never resolve external entities!)
    if (xml.startsWith('<!', lt)) {
      let depth = 1;
      let cursor = lt + 2;
      while (cursor < len && depth > 0) {
        const ch = xml[cursor]!;
        if (ch === '<') depth++;
        else if (ch === '>') depth--;
        cursor++;
      }
      pos = cursor;
      continue;
    }

    // Find closing '>' respecting quoted attributes
    let gt = lt + 1;
    let quote: '"' | "'" | null = null;
    while (gt < len) {
      const ch = xml[gt]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) break;

    const rawTag = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!rawTag) continue;

    // Closing tag </...>
    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.tag === closeName || stack[i]!.local === localNameOf(closeName)) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = body.search(/\s/);
    const tag = spaceIdx < 0 ? body : body.slice(0, spaceIdx);
    if (!tag) continue;
    const attrRaw = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1);

    bumpNodeCount();
    const parsedAttrs = attrRaw ? parseXmlAttributes(attrRaw) : { rawAttrs: {}, attrs: {} };
    const elem: XmlElementNode = {
      kind: 'element',
      tag,
      local: localNameOf(tag),
      rawAttrs: parsedAttrs.rawAttrs,
      attrs: parsedAttrs.attrs,
      children: [],
    };
    stack[stack.length - 1]!.children.push(elem);

    if (!selfClosing) {
      if (stack.length >= MAX_XML_DEPTH) {
        throw new PptxXmlLimitError(`PPTX XML 嵌套深度超过安全上限（>${MAX_XML_DEPTH}）`);
      }
      stack.push(elem);
    }
  }

  return root;
}

function extendNsMap(parentMap: Map<string, string>, elem: XmlElementNode): Map<string, string> {
  let next: Map<string, string> | null = null;
  for (const [k, v] of Object.entries(elem.rawAttrs)) {
    if (k.startsWith('xmlns:')) {
      const pfx = k.slice(6);
      if (pfx) {
        if (!next) next = new Map(parentMap);
        next.set(pfx, v.trim());
      }
    }
  }
  return next ?? parentMap;
}

/**
 * Resolve an OOXML relationships-namespaced attribute (e.g. `r:id`, `rel:id`, `r:embed`, `rel:embed`)
 * without hardcoding the `r:` prefix, and NEVER confusing unprefixed `id` (slide numeric ID) with rel ID.
 */
function getRelationshipAttr(
  elem: XmlElementNode,
  localAttr: string,
  nsMap: Map<string, string>,
  opts?: { allowUnprefixedFallback?: boolean },
): string {
  const effectiveNs = extendNsMap(nsMap, elem);
  const relPrefixes = new Set<string>();
  for (const [pfx, uri] of effectiveNs.entries()) {
    if (REL_NS_URIS.has(uri)) relPrefixes.add(pfx);
  }
  // 1. Exact match using any prefix bound to OOXML relationships namespace
  for (const [k, v] of Object.entries(elem.rawAttrs)) {
    const pfx = prefixOf(k);
    if (pfx && localNameOf(k) === localAttr && relPrefixes.has(pfx)) {
      const trimmed = v.trim();
      if (trimmed) return trimmed;
    }
  }
  // 2. Conventional `r:<localAttr>` fallback ONLY if `r` is not explicitly rebound to another namespace
  const rUri = effectiveNs.get('r');
  if (!rUri || REL_NS_URIS.has(rUri)) {
    const direct = elem.rawAttrs[`r:${localAttr}`]?.trim();
    if (direct) return direct;
  }
  // 3. Optional unprefixed fallback (safe for `embed`, NEVER for `id` on `<p:sldId>`)
  if (opts?.allowUnprefixedFallback) {
    const unprefixed = elem.rawAttrs[localAttr]?.trim();
    if (unprefixed) return unprefixed;
  }
  return '';
}

function childElements(node: XmlElementNode, localName?: string): XmlElementNode[] {
  const out: XmlElementNode[] = [];
  for (const ch of node.children) {
    if (ch.kind === 'element' && (!localName || ch.local === localName)) {
      out.push(ch);
    }
  }
  return out;
}

function firstChildElement(node: XmlElementNode, localName: string): XmlElementNode | undefined {
  for (const ch of node.children) {
    if (ch.kind === 'element' && ch.local === localName) return ch;
  }
  return undefined;
}

function findDescendants(node: XmlElementNode, localName: string): XmlElementNode[] {
  const out: XmlElementNode[] = [];
  const walk = (cur: XmlElementNode) => {
    for (const ch of cur.children) {
      if (ch.kind !== 'element') continue;
      if (ch.local === localName) out.push(ch);
      walk(ch);
    }
  };
  walk(node);
  return out;
}

function textContentOf(node: XmlElementNode): string {
  const parts: string[] = [];
  const walk = (cur: XmlElementNode) => {
    for (const ch of cur.children) {
      if (ch.kind === 'text') parts.push(ch.value);
      else walk(ch);
    }
  };
  walk(node);
  return parts.join('');
}

// ============================================================================
// Office Math (OMML `<m:oMath>`) -> Clean, Safe Basic LaTeX Converter
// ============================================================================

const NARY_LATEX_MAP: Record<string, string> = {
  '∑': '\\sum',
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
  '∏': '\\prod',
  '⋃': '\\bigcup',
  '⋂': '\\bigcap',
};

const ACCENT_LATEX_MAP: Record<string, string> = {
  '^': '\\hat',
  '\u0302': '\\hat',
  '¯': '\\bar',
  ˉ: '\\bar',
  '\u0304': '\\bar',
  '→': '\\vec',
  '\u20d7': '\\vec',
  '~': '\\tilde',
  '\u0303': '\\tilde',
  '˙': '\\dot',
  '\u0307': '\\dot',
};

const STANDARD_LATEX_OPERATORS = new Set([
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
  'coth',
  'log',
  'ln',
  'exp',
  'lim',
  'limsup',
  'liminf',
  'max',
  'min',
  'sup',
  'inf',
  'det',
  'dim',
  'gcd',
  'arg',
  'deg',
  'hom',
  'ker',
  'Pr',
]);

/**
 * Escape LaTeX metacharacters ONLY in literal OMML `<m:r>/<m:t>` text runs
 * so `%`, `&`, `#`, `_`, `$`, `{`, `}` never corrupt math mode or comment out lines.
 */
function escapeOmmlLiteralText(raw: string): string {
  if (!raw) return '';
  return raw.replace(/([%&#_${}])/g, '\\$1');
}

function escapeLatexDelimiter(ch: string): string {
  if (ch === '{') return '\\{';
  if (ch === '}') return '\\}';
  return ch;
}

function getOmmlVal(node: XmlElementNode | undefined): string | undefined {
  if (!node) return undefined;
  if ('m:val' in node.rawAttrs) return node.rawAttrs['m:val'];
  if ('val' in node.rawAttrs) return node.rawAttrs['val'];
  return node.attrs['val'];
}

function wrapScriptBase(base: string): string {
  const t = base.trim();
  if (!t) return '{}';
  if (t.length === 1 || /^\\[a-zA-Z]+$/.test(t)) return t;
  return `{${t}}`;
}

function getFractionType(fNode: XmlElementNode): string {
  const pr = firstChildElement(fNode, 'fPr');
  const typeNode = pr ? firstChildElement(pr, 'type') : undefined;
  return (getOmmlVal(typeNode) ?? 'bar').trim().toLowerCase();
}

function formatOmmlFuncName(rawName: string): string {
  const t = rawName.trim();
  if (!t) return '';
  if (t.startsWith('\\')) return t;
  if (STANDARD_LATEX_OPERATORS.has(t)) return `\\${t}`;
  if (/^[a-zA-Z]{2,}$/.test(t)) return `\\operatorname{${t}}`;
  return t;
}

function convertOmmlNode(node: XmlElementNode): string {
  switch (node.local) {
    case 'r': {
      const tNodes = childElements(node, 't');
      const raw =
        tNodes.length > 0 ? tNodes.map((t) => textContentOf(t)).join('') : textContentOf(node);
      return escapeOmmlLiteralText(raw);
    }
    case 't':
      return escapeOmmlLiteralText(textContentOf(node));
    case 'f': {
      const num = firstChildElement(node, 'num');
      const den = firstChildElement(node, 'den');
      const numStr = num ? convertOmmlChildren(num).trim() : '';
      const denStr = den ? convertOmmlChildren(den).trim() : '';
      const fType = getFractionType(node);
      if (fType === 'nobar') {
        return `{${numStr} \\atop ${denStr}}`;
      }
      if (fType === 'lin') {
        return `${numStr}/${denStr}`;
      }
      return `\\frac{${numStr}}{${denStr}}`;
    }
    case 'sSup': {
      const e = firstChildElement(node, 'e');
      const sup = firstChildElement(node, 'sup');
      const base = e ? convertOmmlChildren(e).trim() : '';
      const exp = sup ? convertOmmlChildren(sup).trim() : '';
      return `${wrapScriptBase(base)}^{${exp}}`;
    }
    case 'sSub': {
      const e = firstChildElement(node, 'e');
      const sub = firstChildElement(node, 'sub');
      const base = e ? convertOmmlChildren(e).trim() : '';
      const idx = sub ? convertOmmlChildren(sub).trim() : '';
      return `${wrapScriptBase(base)}_{${idx}}`;
    }
    case 'sSubSup': {
      const e = firstChildElement(node, 'e');
      const sub = firstChildElement(node, 'sub');
      const sup = firstChildElement(node, 'sup');
      const base = e ? convertOmmlChildren(e).trim() : '';
      const idx = sub ? convertOmmlChildren(sub).trim() : '';
      const exp = sup ? convertOmmlChildren(sup).trim() : '';
      return `${wrapScriptBase(base)}_{${idx}}^{${exp}}`;
    }
    case 'rad': {
      const deg = firstChildElement(node, 'deg');
      const e = firstChildElement(node, 'e');
      const degStr = deg ? convertOmmlChildren(deg).trim() : '';
      const inner = e ? convertOmmlChildren(e).trim() : '';
      return degStr ? `\\sqrt[${degStr}]{${inner}}` : `\\sqrt{${inner}}`;
    }
    case 'nary': {
      const pr = firstChildElement(node, 'naryPr');
      const chrNode = pr ? firstChildElement(pr, 'chr') : undefined;
      const chrVal = getOmmlVal(chrNode) ?? '∫';
      const op = NARY_LATEX_MAP[chrVal] ?? escapeOmmlLiteralText(chrVal);
      const sub = firstChildElement(node, 'sub');
      const sup = firstChildElement(node, 'sup');
      const e = firstChildElement(node, 'e');
      const subStr = sub ? convertOmmlChildren(sub).trim() : '';
      const supStr = sup ? convertOmmlChildren(sup).trim() : '';
      const bodyStr = e ? convertOmmlChildren(e).trim() : '';
      return `${op}${subStr ? `_{${subStr}}` : ''}${supStr ? `^{${supStr}}` : ''}${bodyStr ? ` ${bodyStr}` : ''}`;
    }
    case 'limLow': {
      const e = firstChildElement(node, 'e');
      const lim = firstChildElement(node, 'lim');
      const baseRaw = e ? convertOmmlChildren(e).trim() : '';
      const base = formatOmmlFuncName(baseRaw);
      const limStr = lim ? convertOmmlChildren(lim).trim() : '';
      return limStr ? `${base}_{${limStr}}` : base;
    }
    case 'limUpp': {
      const e = firstChildElement(node, 'e');
      const lim = firstChildElement(node, 'lim');
      const base = e ? convertOmmlChildren(e).trim() : '';
      const limStr = lim ? convertOmmlChildren(lim).trim() : '';
      return limStr ? `${base}^{${limStr}}` : base;
    }
    case 'd': {
      const pr = firstChildElement(node, 'dPr');
      const begNode = pr ? firstChildElement(pr, 'begChr') : undefined;
      const endNode = pr ? firstChildElement(pr, 'endChr') : undefined;
      const sepNode = pr ? firstChildElement(pr, 'sepChr') : undefined;
      // Preserve explicit empty delimiter `<m:endChr m:val=""/>` (used by piecewise cases!)
      const beg = begNode ? (getOmmlVal(begNode) ?? '(') : '(';
      const end = endNode ? (getOmmlVal(endNode) ?? ')') : ')';
      const sepRaw = sepNode ? (getOmmlVal(sepNode) ?? ',') : ',';
      const eNodes = childElements(node, 'e');

      // Special case 1: `(n atop k)` binomial coefficient -> `\binom{n}{k}`
      if (beg === '(' && end === ')' && eNodes.length === 1) {
        const innerElems = childElements(eNodes[0]!);
        if (
          innerElems.length === 1 &&
          innerElems[0]!.local === 'f' &&
          getFractionType(innerElems[0]!) === 'nobar'
        ) {
          const fNode = innerElems[0]!;
          const num = firstChildElement(fNode, 'num');
          const den = firstChildElement(fNode, 'den');
          const numStr = num ? convertOmmlChildren(num).trim() : '';
          const denStr = den ? convertOmmlChildren(den).trim() : '';
          return `\\binom{${numStr}}{${denStr}}`;
        }
      }

      // Special case 2: Piecewise cases `{` with empty `endChr` and `<m:eqArr>` child
      if (beg === '{' && end === '' && eNodes.length === 1) {
        const innerElems = childElements(eNodes[0]!);
        if (innerElems.length === 1 && innerElems[0]!.local === 'eqArr') {
          const rows = childElements(innerElems[0]!, 'e').map((rowE) =>
            convertOmmlChildren(rowE).trim(),
          );
          return `\\begin{cases}${rows.join(' \\\\ ')}\\end{cases}`;
        }
      }

      const elems = eNodes.map((e) => convertOmmlChildren(e).trim());
      // Special case 3: Piecewise cases `{` with empty `endChr` and multiple `<m:e>` branches
      if (beg === '{' && end === '' && elems.length > 1) {
        return `\\begin{cases}${elems.join(' \\\\ ')}\\end{cases}`;
      }

      const sepJoined =
        sepRaw === '' ? ' ' : sepRaw === ',' ? ', ' : `${escapeOmmlLiteralText(sepRaw)} `;
      return `${escapeLatexDelimiter(beg)}${elems.join(sepJoined)}${escapeLatexDelimiter(end)}`;
    }
    case 'func': {
      const fName = firstChildElement(node, 'fName');
      const e = firstChildElement(node, 'e');
      const nameStr = fName ? formatOmmlFuncName(convertOmmlChildren(fName).trim()) : '';
      const argStr = e ? convertOmmlChildren(e).trim() : '';
      return `${nameStr}${argStr ? ` ${argStr}` : ''}`.trim();
    }
    case 'm': {
      const rows = childElements(node, 'mr').map((mr) =>
        childElements(mr, 'e')
          .map((cell) => convertOmmlChildren(cell).trim())
          .join(' & '),
      );
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    }
    case 'acc': {
      const pr = firstChildElement(node, 'accPr');
      const chrNode = pr ? firstChildElement(pr, 'chr') : undefined;
      const chrVal = getOmmlVal(chrNode) ?? '^';
      const cmd = ACCENT_LATEX_MAP[chrVal] ?? '\\hat';
      const e = firstChildElement(node, 'e');
      const inner = e ? convertOmmlChildren(e).trim() : '';
      return `${cmd}{${inner}}`;
    }
    case 'bar': {
      const pr = firstChildElement(node, 'barPr');
      const posNode = pr ? firstChildElement(pr, 'pos') : undefined;
      const pos = (getOmmlVal(posNode) ?? 'top').trim().toLowerCase();
      const e = firstChildElement(node, 'e');
      const inner = e ? convertOmmlChildren(e).trim() : '';
      return pos === 'bot' ? `\\underline{${inner}}` : `\\overline{${inner}}`;
    }
    case 'eqArr': {
      const rows = childElements(node, 'e').map((e) => convertOmmlChildren(e).trim());
      return `\\begin{aligned}${rows.join(' \\\\ ')}\\end{aligned}`;
    }
    case 'fPr':
    case 'sSupPr':
    case 'sSubPr':
    case 'sSubSupPr':
    case 'radPr':
    case 'naryPr':
    case 'dPr':
    case 'rPr':
    case 'ctrlPr':
    case 'oMathParaPr':
    case 'mPr':
    case 'accPr':
    case 'barPr':
    case 'funcPr':
    case 'limLowPr':
    case 'limUppPr':
      return '';
    default:
      return convertOmmlChildren(node);
  }
}

function convertOmmlChildren(node: XmlElementNode): string {
  const parts: string[] = [];
  for (const ch of node.children) {
    if (ch.kind === 'element') {
      const s = convertOmmlNode(ch);
      if (s) parts.push(s);
    }
  }
  return parts.join('');
}

// ============================================================================
// OOXML Relationship Resolution & ZIP Helper
// ============================================================================

interface OoxmlRel {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
}

function findZipEntryPath(zip: ZipArchiveReader, exactPosix: string): string | null {
  if (zip.getEntry(exactPosix)) return exactPosix;
  const lower = exactPosix.toLowerCase();
  const hit = zip.entries.find((e) => !e.isDirectory && e.name.toLowerCase() === lower);
  return hit ? hit.name : null;
}

async function readZipXmlIfExists(
  zip: ZipArchiveReader,
  entryPosix: string,
): Promise<XmlElementNode | null> {
  const found = findZipEntryPath(zip, entryPosix);
  if (!found) return null;
  // Hard XML size ceiling: declared entry size beyond PPTX_MAX_XML_ENTRY_BYTES is an explicit resource guard.
  const meta = zip.getEntry(found);
  if (meta && meta.uncompressedSize > PPTX_MAX_XML_ENTRY_BYTES) {
    throw new PptxXmlLimitError(
      `PPTX XML 条目体积超过安全上限（>${PPTX_MAX_XML_ENTRY_BYTES} 字节）：${found}`,
    );
  }
  const buf = await zip.readEntryBuffer(found, PPTX_MAX_XML_ENTRY_BYTES);
  return parseXmlTree(buf.toString('utf8'));
}

function parseRelsMap(relsRoot: XmlElementNode | null): Map<string, OoxmlRel> {
  const map = new Map<string, OoxmlRel>();
  if (!relsRoot) return map;
  for (const rel of findDescendants(relsRoot, 'Relationship')) {
    const id = (rel.attrs['Id'] ?? '').trim();
    const type = (rel.attrs['Type'] ?? '').trim();
    const target = (rel.attrs['Target'] ?? '').trim();
    const targetMode = rel.attrs['TargetMode']?.trim();
    if (!id || !target) continue;
    map.set(id, { id, type, target, targetMode });
  }
  return map;
}

export function resolveOoxmlTarget(
  baseDirPosix: string,
  rawTarget: string,
  targetMode?: string,
): string | null {
  if (targetMode && targetMode.trim().toLowerCase() === 'external') return null;
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    throw new ValidationError(`PPTX 关系目标路径为空`);
  }
  // Ignore external URLs (http/https/file/mailto/data) safely BEFORE path checks
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new ValidationError(`PPTX 关系目标路径包含非法控制字符：${rawTarget}`);
  }

  // Normalize Windows backslash separators to POSIX slash, then safely percent-decode
  const slashNorm = trimmed.replace(/\\/g, '/');
  let decoded: string;
  try {
    decoded = decodeURIComponent(slashNorm);
  } catch {
    throw new ValidationError(`PPTX 关系目标路径 percent 编码非法：${rawTarget}`);
  }
  const normalizedDecoded = decoded.replace(/\\/g, '/');
  if (/[\x00-\x1f\x7f]/.test(normalizedDecoded)) {
    throw new ValidationError(`PPTX 关系目标路径解码后包含非法控制字符：${rawTarget}`);
  }

  const combined = normalizedDecoded.startsWith('/')
    ? normalizedDecoded.slice(1)
    : `${baseDirPosix}/${normalizedDecoded}`;
  const stack: string[] = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) {
        throw new ValidationError(`PPTX 关系目标包含非法路径穿越（Zip Slip）：${rawTarget}`);
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.length > 0 ? stack.join('/') : null;
}

// ============================================================================
// Slide Text, Tables, Speaker Notes & Embedded Image Extraction
// ============================================================================

interface ExtractedParagraph {
  text: string;
  level: number;
  listKind: 'none' | 'bullet' | 'numbered';
  startAt?: number;
}

const SKIP_FIELD_TYPES_RE = /^(?:slidenum|datetime\d*|header|footer)$/i;

function appendMathPart(parts: string[], formattedMath: string, isBlock: boolean): void {
  const prev = parts.length > 0 ? parts[parts.length - 1]! : '';
  if (isBlock) {
    if (prev && !/\s$/.test(prev)) parts.push('\n');
    parts.push(formattedMath);
    return;
  }
  // Prevent consecutive inline `$a$` + `$b$` from concatenating into `$a$$b$`
  if (prev.endsWith('$')) {
    parts.push(' ');
  }
  parts.push(formattedMath);
}

function extractParagraphText(
  pNode: XmlElementNode,
  opts?: { skipSlideNumFields?: boolean },
): ExtractedParagraph {
  let level = 0;
  let listKind: ExtractedParagraph['listKind'] = 'none';
  let startAt: number | undefined;
  const pPr = firstChildElement(pNode, 'pPr');
  if (pPr) {
    const lvlRaw = pPr.attrs['lvl'];
    if (lvlRaw !== undefined) {
      const parsedLvl = Number.parseInt(lvlRaw, 10);
      if (Number.isInteger(parsedLvl) && parsedLvl >= 0 && parsedLvl <= 8) {
        level = parsedLvl;
      }
    }
    const hasBuNone = Boolean(firstChildElement(pPr, 'buNone'));
    if (!hasBuNone) {
      const buAutoNum = firstChildElement(pPr, 'buAutoNum');
      const buChar = firstChildElement(pPr, 'buChar');
      if (buAutoNum) {
        listKind = 'numbered';
        const rawStart = buAutoNum.attrs['startAt'];
        if (rawStart !== undefined) {
          const parsedStart = Number.parseInt(rawStart, 10);
          if (Number.isInteger(parsedStart) && parsedStart >= 1) startAt = parsedStart;
        }
      } else if (buChar || level > 0) {
        listKind = 'bullet';
      }
    }
  }

  const parts: string[] = [];
  const collectInline = (node: XmlElementNode) => {
    for (const ch of node.children) {
      if (ch.kind !== 'element') continue;
      if (ch.local === 'r') {
        const tNodes = childElements(ch, 't');
        for (const t of tNodes) {
          const val = textContentOf(t);
          if (!val) continue;
          const prev = parts.length > 0 ? parts[parts.length - 1]! : '';
          if (prev.endsWith('$$') && !/^\s/.test(val)) {
            parts.push('\n');
          }
          parts.push(val);
        }
      } else if (ch.local === 'fld') {
        const fldType = (ch.attrs['type'] ?? '').trim();
        if (opts?.skipSlideNumFields && SKIP_FIELD_TYPES_RE.test(fldType)) {
          continue;
        }
        const tNodes = childElements(ch, 't');
        for (const t of tNodes) parts.push(textContentOf(t));
      } else if (ch.local === 'br') {
        parts.push('\n');
      } else if (ch.local === 'oMathPara') {
        const mathItems = childElements(ch, 'oMath')
          .map((m) => convertOmmlChildren(m).trim())
          .filter(Boolean);
        if (mathItems.length === 1) {
          appendMathPart(parts, `$$${mathItems[0]!}$$`, true);
        } else if (mathItems.length > 1) {
          appendMathPart(
            parts,
            `$$\\begin{aligned}${mathItems.join(' \\\\ ')}\\end{aligned}$$`,
            true,
          );
        }
      } else if (ch.local === 'oMath') {
        const inner = convertOmmlChildren(ch).trim();
        if (inner) appendMathPart(parts, `$${inner}$`, false);
      } else if (ch.local === 'AlternateContent') {
        const choice = firstChildElement(ch, 'Choice');
        const fallback = firstChildElement(ch, 'Fallback');
        const beforeLen = parts.length;
        if (choice) collectInline(choice);
        if (parts.length === beforeLen && fallback) collectInline(fallback);
      } else if (ch.local === 'm' || ch.local === 'Choice' || ch.local === 'Fallback') {
        collectInline(ch);
      }
    }
  };
  collectInline(pNode);

  const text = parts
    .join('')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { text, level, listKind, startAt };
}

function extractTxBodyParagraphs(
  txBody: XmlElementNode,
  asTitle: boolean,
  opts?: { skipSlideNumFields?: boolean },
): { lines: string[]; plain: string } {
  const lines: string[] = [];
  const plainParts: string[] = [];
  const numCounters = new Map<number, number>();

  for (const p of childElements(txBody, 'p')) {
    const { text, level, listKind, startAt } = extractParagraphText(p, opts);
    if (!text) continue;
    plainParts.push(text);
    if (!asTitle && listKind === 'numbered') {
      // Clear deeper level counters whenever a parent level increments
      for (const k of [...numCounters.keys()]) {
        if (k > level) numCounters.delete(k);
      }
      const nextNum = numCounters.has(level) ? numCounters.get(level)! + 1 : (startAt ?? 1);
      numCounters.set(level, nextNum);
      lines.push(`${'  '.repeat(level)}${nextNum}. ${text}`);
    } else if (!asTitle && listKind === 'bullet') {
      numCounters.clear();
      lines.push(`${'  '.repeat(level)}- ${text}`);
    } else {
      numCounters.clear();
      lines.push(text);
    }
  }
  return { lines, plain: plainParts.join(' ').replace(/\s+/g, ' ').trim() };
}

function extractTableMarkdown(tblNode: XmlElementNode): string {
  const tblPr = firstChildElement(tblNode, 'tblPr');
  const firstRowAttr = tblPr?.attrs['firstRow']?.trim().toLowerCase();
  const hasHeaderRow = firstRowAttr !== '0' && firstRowAttr !== 'false';

  const tblGrid = firstChildElement(tblNode, 'tblGrid');
  const gridColCount = tblGrid ? childElements(tblGrid, 'gridCol').length : 0;

  const rows: string[][] = [];
  let anyNonEmptyCell = false;

  for (const tr of childElements(tblNode, 'tr')) {
    const cells: string[] = [];
    const tcNodes = childElements(tr, 'tc');
    for (let i = 0; i < tcNodes.length; i++) {
      const tc = tcNodes[i]!;
      const hMerge = tc.attrs['hMerge']?.trim().toLowerCase();
      if (hMerge === '1' || hMerge === 'true') {
        // Horizontal merge continuation cell already occupies its grid column
        cells.push('');
        continue;
      }

      const txBody = firstChildElement(tc, 'txBody');
      let cellText = '';
      if (txBody) {
        const cellLines: string[] = [];
        for (const p of childElements(txBody, 'p')) {
          const { text } = extractParagraphText(p);
          if (text) cellLines.push(text);
        }
        cellText = cellLines.join(' ').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
      }
      if (cellText.length > 0) anyNonEmptyCell = true;
      cells.push(cellText);

      // If producer used `gridSpan="N"` WITHOUT emitting `N - 1` continuation `<a:tc hMerge="1">` cells, pad them
      const rawSpan = tc.attrs['gridSpan'];
      const gridSpan = rawSpan ? Number.parseInt(rawSpan, 10) : 1;
      if (Number.isInteger(gridSpan) && gridSpan > 1) {
        let followingHMergeCount = 0;
        for (let k = i + 1; k < tcNodes.length && followingHMergeCount < gridSpan - 1; k++) {
          const nextHm = tcNodes[k]!.attrs['hMerge']?.trim().toLowerCase();
          if (nextHm === '1' || nextHm === 'true') followingHMergeCount++;
          else break;
        }
        const missingSpanSlots = Math.max(0, gridSpan - 1 - followingHMergeCount);
        for (let pad = 0; pad < missingSpanSlots; pad++) {
          cells.push('');
        }
      }
    }
    // Preserve EVERY <a:tr> row (including empty rows) so row indices never shift!
    rows.push(cells);
  }

  if (rows.length === 0 || !anyNonEmptyCell) return '';
  const colCount = Math.max(gridColCount, ...rows.map((r) => r.length));
  if (colCount === 0) return '';

  const padRow = (r: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => r[i] ?? '').join(' | ')} |`;
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;

  if (!hasHeaderRow) {
    const emptyHeader = `| ${Array.from({ length: colCount }, () => '').join(' | ')} |`;
    return [emptyHeader, sep, ...rows.map(padRow)].join('\n');
  }
  if (rows.length === 1) {
    return `${padRow(rows[0]!)}\n${sep}`;
  }
  return [padRow(rows[0]!), sep, ...rows.slice(1).map(padRow)].join('\n');
}

const SKIP_PLACEHOLDER_TYPES = new Set(['sldnum', 'dt', 'ftr', 'hdr', 'sldimg']);
const TITLE_PLACEHOLDER_TYPES = new Set(['title', 'ctrtitle']);

function extractSlideContent(slideRoot: XmlElementNode): {
  slideTitle?: string;
  bodyText: string;
  embedRelIds: string[];
  hasGraphicOrVectorVisual: boolean;
} {
  let slideTitle: string | undefined;
  const blocks: string[] = [];
  const embedRelIds: string[] = [];
  const seenEmbedIds = new Set<string>();
  let hasGraphicOrVectorVisual = false;
  let vectorDrawingShapeCount = 0;

  const recordEmbedIds = (node: XmlElementNode, nsMap: Map<string, string>) => {
    const walkBlips = (cur: XmlElementNode, curNs: Map<string, string>) => {
      const nextNs = extendNsMap(curNs, cur);
      if (cur.local === 'blip') {
        const embedId = getRelationshipAttr(cur, 'embed', nextNs, {
          allowUnprefixedFallback: true,
        });
        if (embedId && !seenEmbedIds.has(embedId)) {
          seenEmbedIds.add(embedId);
          embedRelIds.push(embedId);
        }
        // Check svgBlip extension (`<a16:svgBlip r:embed="...">`) -> marks visual content even though SVG is skipped
        for (const svgBlip of findDescendants(cur, 'svgBlip')) {
          const svgId = getRelationshipAttr(svgBlip, 'embed', nextNs, {
            allowUnprefixedFallback: true,
          });
          if (svgId) hasGraphicOrVectorVisual = true;
        }
      } else if (cur.local === 'imagedata') {
        const relId =
          getRelationshipAttr(cur, 'id', nextNs) ||
          (cur.rawAttrs['o:relid'] ?? cur.attrs['relid'] ?? '').trim();
        if (relId && !seenEmbedIds.has(relId)) {
          seenEmbedIds.add(relId);
          embedRelIds.push(relId);
        }
      }
      for (const ch of cur.children) {
        if (ch.kind === 'element') walkBlips(ch, nextNs);
      }
    };
    walkBlips(node, nsMap);
  };

  const walkShapeContainer = (container: XmlElementNode, nsMap: Map<string, string>) => {
    const curNs = extendNsMap(nsMap, container);
    for (const ch of container.children) {
      if (ch.kind !== 'element') continue;
      if (ch.local === 'AlternateContent') {
        const choice = firstChildElement(ch, 'Choice');
        const fallback = firstChildElement(ch, 'Fallback');
        const beforeBlocks = blocks.length;
        const beforeEmbeds = embedRelIds.length;
        if (choice) walkShapeContainer(choice, curNs);
        if (blocks.length === beforeBlocks && embedRelIds.length === beforeEmbeds && fallback) {
          walkShapeContainer(fallback, curNs);
        }
        continue;
      }
      if (ch.local === 'grpSp') {
        walkShapeContainer(ch, curNs);
        continue;
      }
      if (ch.local === 'pic') {
        recordEmbedIds(ch, curNs);
        continue;
      }
      if (ch.local === 'cxnSp') {
        // Connector line / arrow -> vector diagram element
        hasGraphicOrVectorVisual = true;
        continue;
      }
      if (ch.local === 'graphicFrame') {
        const tables = findDescendants(ch, 'tbl');
        for (const tbl of tables) {
          const md = extractTableMarkdown(tbl);
          if (md) blocks.push(md);
        }
        if (tables.length === 0) {
          // Non-table graphicFrame: Chart, SmartArt diagram, OLE object
          hasGraphicOrVectorVisual = true;
        }
        recordEmbedIds(ch, curNs);
        continue;
      }
      if (ch.local === 'sp') {
        recordEmbedIds(ch, curNs);
        const nvSpPr = firstChildElement(ch, 'nvSpPr');
        const nvPr = nvSpPr ? firstChildElement(nvSpPr, 'nvPr') : undefined;
        const ph = nvPr ? firstChildElement(nvPr, 'ph') : undefined;
        const phType = ph?.attrs['type']?.trim().toLowerCase();
        if (phType && SKIP_PLACEHOLDER_TYPES.has(phType)) continue;

        const spPr = firstChildElement(ch, 'spPr');
        if (spPr && firstChildElement(spPr, 'custGeom')) {
          hasGraphicOrVectorVisual = true;
        }

        const txBody = firstChildElement(ch, 'txBody');
        if (!txBody) {
          vectorDrawingShapeCount++;
          continue;
        }
        const isTitlePh = Boolean(phType && TITLE_PLACEHOLDER_TYPES.has(phType));
        const extracted = extractTxBodyParagraphs(txBody, isTitlePh);
        if (!extracted.lines.length) {
          if (!ph) vectorDrawingShapeCount++;
          continue;
        }

        if (isTitlePh && !slideTitle) {
          slideTitle = extracted.plain.slice(0, 120);
          blocks.push(extracted.plain);
        } else {
          blocks.push(extracted.lines.join('\n'));
        }
      }
    }
  };

  const rootNs = extendNsMap(new Map<string, string>(), slideRoot);
  const sldElem = firstChildElement(slideRoot, 'sld');
  const sldNs = sldElem ? extendNsMap(rootNs, sldElem) : rootNs;
  const cSld = findDescendants(slideRoot, 'cSld')[0];

  // Collect explicit slide background image `<p:bg><p:bgPr><a:blipFill>` if present
  if (cSld) {
    const bg = firstChildElement(cSld, 'bg');
    if (bg) recordEmbedIds(bg, extendNsMap(sldNs, cSld));
  }

  const spTree = cSld ? firstChildElement(cSld, 'spTree') : undefined;
  if (spTree) {
    walkShapeContainer(spTree, cSld ? extendNsMap(sldNs, cSld) : sldNs);
  } else {
    walkShapeContainer(slideRoot, sldNs);
  }

  if (vectorDrawingShapeCount >= 4) {
    hasGraphicOrVectorVisual = true;
  }

  return {
    slideTitle,
    bodyText: blocks.join('\n\n').trim(),
    embedRelIds,
    hasGraphicOrVectorVisual,
  };
}

const FORMATTED_PAGE_NUM_RE =
  /^(?:第\s*\d{1,4}\s*页|[-–—·]\s*\d{1,4}\s*[-–—·]|\d{1,4}\s*[/／]\s*\d{1,4}|(?:page|slide|p\.?)\s*\d{1,4})$/i;

function isLikelyPageNumberOnlyText(joined: string, slideNumber: number): boolean {
  const t = joined.trim();
  if (!t) return true;
  if (/^\d{1,4}$/.test(t) && Number(t) === slideNumber) return true;
  if (FORMATTED_PAGE_NUM_RE.test(t)) return true;
  return false;
}

function buildNotesMasterPlaceholderMap(
  notesMasterRoot: XmlElementNode | null,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!notesMasterRoot) return map;
  for (const sp of findDescendants(notesMasterRoot, 'sp')) {
    const nvSpPr = firstChildElement(sp, 'nvSpPr');
    const nvPr = nvSpPr ? firstChildElement(nvSpPr, 'nvPr') : undefined;
    const ph = nvPr ? firstChildElement(nvPr, 'ph') : undefined;
    if (!ph) continue;
    const idx = ph.attrs['idx']?.trim();
    const type = ph.attrs['type']?.trim().toLowerCase();
    if (idx && type) {
      map.set(idx, type);
    }
  }
  return map;
}

function extractSpeakerNotesText(
  notesRoot: XmlElementNode,
  slideNumber: number,
  masterPhByIdx?: Map<string, string>,
): string {
  const cSld = findDescendants(notesRoot, 'cSld')[0];
  const spTree = cSld ? firstChildElement(cSld, 'spTree') : undefined;
  const container = spTree ?? notesRoot;

  const bodyLines: string[] = [];
  const extraLines: string[] = [];

  for (const sp of findDescendants(container, 'sp')) {
    const nvSpPr = firstChildElement(sp, 'nvSpPr');
    const nvPr = nvSpPr ? firstChildElement(nvSpPr, 'nvPr') : undefined;
    const ph = nvPr ? firstChildElement(nvPr, 'ph') : undefined;
    const phIdx = ph?.attrs['idx']?.trim();
    const explicitType = ph?.attrs['type']?.trim().toLowerCase();
    const inheritedType = !explicitType && phIdx ? masterPhByIdx?.get(phIdx) : undefined;
    const phType = explicitType ?? inheritedType;

    if (phType && SKIP_PLACEHOLDER_TYPES.has(phType)) continue;

    const txBody = firstChildElement(sp, 'txBody');
    if (!txBody) continue;
    const { lines } = extractTxBodyParagraphs(txBody, false, { skipSlideNumFields: true });
    if (!lines.length) continue;

    const joined = lines.join(' ').trim();
    if (!joined) continue;

    if (phType === 'body') {
      bodyLines.push(...lines);
    } else {
      // Include `type="obj"`, other non-skip placeholders, and freeform notes textboxes while filtering page-number boxes
      if (isLikelyPageNumberOnlyText(joined, slideNumber)) continue;
      extraLines.push(...lines);
    }
  }

  // Also extract tables embedded inside speaker notes
  for (const tbl of findDescendants(container, 'tbl')) {
    const md = extractTableMarkdown(tbl);
    if (md) extraLines.push(md);
  }

  return [...bodyLines, ...extraLines].join('\n').trim();
}

interface SlideSlot {
  slideNum: number;
  sldId: string;
  slidePath: string | null;
  slotWarning?: string;
}

function extractPresentationSlideOrder(
  presRoot: XmlElementNode,
  presRels: Map<string, OoxmlRel>,
): {
  hasSldIdLst: boolean;
  slots: SlideSlot[];
  outline: PdfOutlineItem[];
} {
  const presElem = firstChildElement(presRoot, 'presentation');
  const rootNs = presElem
    ? extendNsMap(new Map<string, string>(), presElem)
    : new Map<string, string>();
  const sldIdLst = findDescendants(presRoot, 'sldIdLst')[0];
  const slots: SlideSlot[] = [];

  if (sldIdLst) {
    const listNs = extendNsMap(rootNs, sldIdLst);
    const sldIdNodes = childElements(sldIdLst, 'sldId');
    for (let i = 0; i < sldIdNodes.length; i++) {
      const slideNum = i + 1;
      const sldIdNode = sldIdNodes[i]!;
      const sldId = (sldIdNode.rawAttrs['id'] ?? sldIdNode.attrs['id'] ?? '').trim();
      const relId = getRelationshipAttr(sldIdNode, 'id', listNs, {
        allowUnprefixedFallback: false,
      });
      if (!relId) {
        slots.push({
          slideNum,
          sldId,
          slidePath: null,
          slotWarning: `第 ${slideNum} 页缺少关系 ID，已保留空页占位以维持页码对齐`,
        });
        continue;
      }
      const rel = presRels.get(relId);
      if (!rel) {
        slots.push({
          slideNum,
          sldId,
          slidePath: null,
          slotWarning: `第 ${slideNum} 页关系 ${relId} 缺失，已保留空页占位以维持页码对齐`,
        });
        continue;
      }
      if (rel.targetMode && rel.targetMode.toLowerCase() === 'external') {
        slots.push({
          slideNum,
          sldId,
          slidePath: null,
          slotWarning: `第 ${slideNum} 页引用外部链接已被安全忽略，已保留空页占位`,
        });
        continue;
      }
      if (rel.type && !rel.type.toLowerCase().endsWith('/slide')) {
        slots.push({
          slideNum,
          sldId,
          slidePath: null,
          slotWarning: `第 ${slideNum} 页关系类型非法，已保留空页占位`,
        });
        continue;
      }
      // Security: path traversal in presentation.xml.rels MUST still throw ValidationError!
      const resolved = resolveOoxmlTarget('ppt', rel.target, rel.targetMode);
      if (!resolved) {
        slots.push({
          slideNum,
          sldId,
          slidePath: null,
          slotWarning: `第 ${slideNum} 页目标路径无法解析，已保留空页占位`,
        });
        continue;
      }
      slots.push({ slideNum, sldId, slidePath: resolved });
    }
  } else {
    // Fallback ONLY when `<p:sldIdLst>` is genuinely absent: use ONLY rels pointing to `/slide` parts (never orphan zip scan!)
    const relSlides: Array<{ slidePath: string; orderKey: number; seq: number }> = [];
    let seq = 0;
    for (const rel of presRels.values()) {
      if (rel.targetMode && rel.targetMode.toLowerCase() === 'external') continue;
      if (!rel.type.toLowerCase().endsWith('/slide')) continue;
      const resolved = resolveOoxmlTarget('ppt', rel.target, rel.targetMode);
      if (!resolved) continue;
      const numMatch = /slide(\d+)\.xml$/i.exec(resolved);
      relSlides.push({
        slidePath: resolved,
        orderKey: numMatch ? Number(numMatch[1]) : Number.MAX_SAFE_INTEGER,
        seq: seq++,
      });
    }
    relSlides.sort((a, b) => a.orderKey - b.orderKey || a.seq - b.seq);
    relSlides.forEach((item, idx) => {
      slots.push({ slideNum: idx + 1, sldId: '', slidePath: item.slidePath });
    });
  }

  // Extract optional PowerPoint sections (<p14:sectionLst>) using exact original slot slideNum (1..N)
  const slideNumById = new Map<string, number>();
  for (const slot of slots) {
    if (slot.sldId) slideNumById.set(slot.sldId, slot.slideNum);
  }
  const outline: PdfOutlineItem[] = [];
  const sectionLst = findDescendants(presRoot, 'sectionLst')[0];
  if (sectionLst) {
    for (const sec of childElements(sectionLst, 'section')) {
      const name = (sec.attrs['name'] ?? '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const secSldLst = firstChildElement(sec, 'sldIdLst');
      if (!secSldLst) continue;
      let minPage = Number.POSITIVE_INFINITY;
      for (const ref of childElements(secSldLst, 'sldId')) {
        const sid = (ref.rawAttrs['id'] ?? ref.attrs['id'] ?? '').trim();
        const pageNum = slideNumById.get(sid);
        if (pageNum !== undefined && pageNum < minPage) minPage = pageNum;
      }
      if (Number.isFinite(minPage)) {
        outline.push({ title: name, page: minPage, level: 0 });
      }
    }
  }
  outline.sort((a, b) => a.page - b.page);

  return { hasSldIdLst: Boolean(sldIdLst), slots, outline };
}

async function renameWithBackoff(from: string, to: string, attempts = 5): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Two-step atomic directory swap with full rollback to the previous directory on any failure:
 * 1. Move existing targetDir -> sibling backup (`targetDir.bak-<pid>-<nonce>`).
 * 2. Move stagingDir -> targetDir (only after this succeeds is the backup deleted).
 * Any failure in step 2 restores the backup back to targetDir before rethrowing.
 */
export async function replaceDirAtomically(stagingDir: string, targetDir: string): Promise<void> {
  await fs.mkdir(path.dirname(targetDir), { recursive: true });
  const targetExists = await fs
    .stat(targetDir)
    .then((s) => s.isDirectory())
    .catch(() => false);
  const backupDir = `${targetDir}.bak-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  let hasBackup = false;
  if (targetExists) {
    await renameWithBackoff(targetDir, backupDir);
    hasBackup = true;
  }

  try {
    await renameWithBackoff(stagingDir, targetDir);
  } catch (err) {
    try {
      await fs.rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
      if (hasBackup) {
        await renameWithBackoff(backupDir, targetDir);
      }
    } catch (rollbackErr) {
      throw new AggregateError(
        [err, rollbackErr],
        `PPTX slide-media 目录替换与回滚均失败（旧图备份保留于 ${backupDir}）`,
      );
    }
    throw err;
  }

  if (hasBackup) {
    await fs.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Parse a `.pptx` archive cleanly in pure JS with strict security, invariant & resource caps.
 */
export async function parsePptxFile(
  filePath: string,
  sourceId: string,
  sourceName: string,
  hasVlm: boolean,
  options?: ParsePptxOptions,
): Promise<ParsedPptxResult> {
  // 1. Friendly rejection for legacy Office 2003 `.ppt` (by suffix or OLE2 magic D0 CF 11 E0)
  let headerBytes: Uint8Array | undefined;
  const fh = await fs.open(filePath, 'r').catch(() => null);
  if (fh) {
    try {
      const buf = Buffer.allocUnsafe(8);
      const { bytesRead } = await fh.read(buf, 0, 8, 0);
      headerBytes = buf.subarray(0, bytesRead);
    } finally {
      await fh.close().catch(() => undefined);
    }
  }
  assertNotLegacyPptFile(sourceName, headerBytes);

  const zip = await openZipArchive(filePath, {
    maxEntries: PPTX_ZIP_MAX_ENTRIES,
    maxTotalUncompressedBytes: PPTX_ZIP_MAX_TOTAL_BYTES,
    maxEntryUncompressedBytes: PPTX_ZIP_MAX_ENTRY_BYTES,
  });

  // Stage extracted slide media in a sibling temp dir; commit atomically only after full parse succeeds
  let stagingMediaDir: string | null = null;
  let stagingMediaCreated = false;
  if (options?.mediaOutputDir) {
    const parent = path.dirname(options.mediaOutputDir);
    stagingMediaDir = path.join(parent, `.sm_tmp_${crypto.randomBytes(4).toString('hex')}`);
  }

  try {
    const presRoot = await readZipXmlIfExists(zip, 'ppt/presentation.xml');
    if (!presRoot) {
      throw new ValidationError('无效的 .pptx 文件：缺少 ppt/presentation.xml');
    }
    const presRelsRoot = await readZipXmlIfExists(zip, 'ppt/_rels/presentation.xml.rels');
    const presRels = parseRelsMap(presRelsRoot);

    const { slots, outline } = extractPresentationSlideOrder(presRoot, presRels);

    if (slots.length === 0) {
      throw new ValidationError('无效的 .pptx 文件：未解析出任何幻灯片页面。');
    }

    const pages: PdfPageMeta[] = [];
    const segments: Segment[] = [];
    const warnings: ScanPageWarning[] = [];
    let totalChars = 0;
    let loadedSlideCount = 0;

    // Content-addressed cache so repeated theme/logo images across slides are written & budgeted once
    const extractedMediaByZipPath = new Map<string, string | null>();
    const notesMasterCache = new Map<string, Map<string, string>>();
    let totalMediaBytes = 0;
    let uniqueMediaCount = 0;

    for (const slot of slots) {
      const slideNum = slot.slideNum;
      let slideRoot: XmlElementNode | null = null;
      let slideLoadWarning: string | undefined = slot.slotWarning;

      if (slot.slidePath) {
        try {
          slideRoot = await readZipXmlIfExists(zip, slot.slidePath);
          if (!slideRoot) {
            slideLoadWarning = `第 ${slideNum} 页幻灯片文件缺失（${slot.slidePath}），已保留空页占位`;
          }
        } catch (err) {
          // Hard-reject XML resource bombs only; isolate real ZIP CRC/decompress corruption to this slot placeholder.
          if (err instanceof PptxXmlLimitError) throw err;
          slideRoot = null;
          slideLoadWarning = `第 ${slideNum} 页幻灯片 XML 损坏或读取失败，已保留空页占位`;
        }
      }

      if (!slideRoot) {
        pages.push({
          page: slideNum,
          kind: 'text',
          charCount: 0,
          imageOpCount: 0,
          mathSymbolCount: 0,
          garbledCount: 0,
          ocrStatus: 'not_needed',
          warning: slideLoadWarning,
        });
        segments.push({
          id: `seg_${sourceId}_p${slideNum}`,
          sourceId,
          kind: 'pdf_page',
          index: slideNum - 1,
          text: '',
          slideBodyText: '',
          page: slideNum,
          pageKind: 'text',
          ...(slideLoadWarning ? { warning: slideLoadWarning } : {}),
        });
        continue;
      }

      loadedSlideCount++;
      const { slideTitle, bodyText, embedRelIds, hasGraphicOrVectorVisual } =
        extractSlideContent(slideRoot);

      // Parse slide relationships (`ppt/slides/_rels/<slideBase>.rels`) with fault isolation
      const slideDir = path.posix.dirname(slot.slidePath!);
      const slideBase = path.posix.basename(slot.slidePath!);
      const slideRelsPath = `${slideDir}/_rels/${slideBase}.rels`;
      let slideRels = new Map<string, OoxmlRel>();
      const localSlideWarnings: string[] = [];
      try {
        slideRels = parseRelsMap(await readZipXmlIfExists(zip, slideRelsPath));
      } catch (err) {
        if (err instanceof PptxXmlLimitError) throw err;
        localSlideWarnings.push('幻灯片关系文件损坏，已跳过备注与内嵌图片提取');
      }

      // 2a. Extract Speaker Notes (fault-isolated so one bad notes XML never aborts healthy slide)
      let speakerNotes: string | undefined;
      for (const rel of slideRels.values()) {
        const isNotesRel =
          rel.type.toLowerCase().endsWith('/notesslide') ||
          /notesSlides[/\\]notesSlide\d+\.xml$/i.test(rel.target);
        if (!isNotesRel) continue;
        try {
          const notesPath = resolveOoxmlTarget(slideDir, rel.target, rel.targetMode);
          if (!notesPath) continue;
          const notesRoot = await readZipXmlIfExists(zip, notesPath);
          if (!notesRoot) continue;

          // Optional notesMaster placeholder inheritance map
          let masterPhMap: Map<string, string> | undefined;
          try {
            const notesDir = path.posix.dirname(notesPath);
            const notesBase = path.posix.basename(notesPath);
            const notesRels = parseRelsMap(
              await readZipXmlIfExists(zip, `${notesDir}/_rels/${notesBase}.rels`),
            );
            for (const nRel of notesRels.values()) {
              if (!nRel.type.toLowerCase().endsWith('/notesmaster')) continue;
              const masterPath = resolveOoxmlTarget(notesDir, nRel.target, nRel.targetMode);
              if (!masterPath) continue;
              if (!notesMasterCache.has(masterPath)) {
                const masterRoot = await readZipXmlIfExists(zip, masterPath);
                notesMasterCache.set(masterPath, buildNotesMasterPlaceholderMap(masterRoot));
              }
              masterPhMap = notesMasterCache.get(masterPath);
              break;
            }
          } catch {
            /* notesMaster lookup is strictly best-effort */
          }

          const notesText = extractSpeakerNotesText(notesRoot, slideNum, masterPhMap);
          if (notesText) {
            speakerNotes = notesText;
            break;
          }
        } catch (err) {
          if (err instanceof PptxXmlLimitError) throw err;
          speakerNotes = undefined;
          localSlideWarnings.push('演讲者备注读取失败，已保留正文内容');
        }
      }

      // 2b. Extract ONLY canvas-referenced Embedded Images (`ppt/media/*`) with strict magic, dimension & budget guards
      const candidateImageRels: OoxmlRel[] = [];
      const seenRelId = new Set<string>();
      for (const rId of embedRelIds) {
        const rel = slideRels.get(rId);
        if (rel && !seenRelId.has(rel.id)) {
          seenRelId.add(rel.id);
          candidateImageRels.push(rel);
        }
      }

      const slideImageIds: string[] = [];
      const seenSlideImgIds = new Set<string>();
      let droppedVisualCount = 0;

      for (const rel of candidateImageRels) {
        if (slideImageIds.length >= PPTX_MAX_IMAGES_PER_SLIDE) {
          droppedVisualCount++;
          break;
        }
        let resolvedMedia: string | null;
        try {
          resolvedMedia = resolveOoxmlTarget(slideDir, rel.target, rel.targetMode);
        } catch {
          // Single bad/traversal image relationship is safely skipped with warning rather than aborting whole deck
          droppedVisualCount++;
          localSlideWarnings.push(`已跳过非法图片关系路径：${rel.target}`);
          continue;
        }
        if (!resolvedMedia) continue; // External link ignored safely
        const normLower = resolvedMedia.toLowerCase();
        // Only allow images inside ppt/media/ and unconditionally reject SVG
        if (!normLower.startsWith('ppt/media/')) {
          droppedVisualCount++;
          continue;
        }
        if (normLower.endsWith('.svg')) {
          droppedVisualCount++;
          continue;
        }

        const actualZipPath = findZipEntryPath(zip, resolvedMedia);
        if (!actualZipPath) {
          droppedVisualCount++;
          continue;
        }

        if (extractedMediaByZipPath.has(actualZipPath)) {
          const cachedId = extractedMediaByZipPath.get(actualZipPath);
          if (cachedId) {
            if (!seenSlideImgIds.has(cachedId)) {
              seenSlideImgIds.add(cachedId);
              slideImageIds.push(cachedId);
            }
          } else {
            droppedVisualCount++;
          }
          continue;
        }

        const entryMeta = zip.getEntry(actualZipPath);
        if (!entryMeta || entryMeta.isDirectory) {
          extractedMediaByZipPath.set(actualZipPath, null);
          droppedVisualCount++;
          continue;
        }
        if (entryMeta.uncompressedSize < PPTX_MIN_IMAGE_BYTES) {
          // Tiny decorative icon < 1 KiB — intentionally ignored (not treated as missing content visual)
          extractedMediaByZipPath.set(actualZipPath, null);
          continue;
        }
        if (
          entryMeta.uncompressedSize > PPTX_MAX_IMAGE_BYTES ||
          totalMediaBytes + entryMeta.uncompressedSize > PPTX_MAX_TOTAL_MEDIA_BYTES
        ) {
          extractedMediaByZipPath.set(actualZipPath, null);
          droppedVisualCount++;
          continue;
        }

        let imgBytes: Buffer;
        try {
          imgBytes = await zip.readEntryBuffer(actualZipPath, PPTX_MAX_IMAGE_BYTES);
        } catch {
          extractedMediaByZipPath.set(actualZipPath, null);
          droppedVisualCount++;
          localSlideWarnings.push('部分嵌入图片解压失败，已跳过');
          continue;
        }

        if (imgBytes.length < PPTX_MIN_IMAGE_BYTES) {
          extractedMediaByZipPath.set(actualZipPath, null);
          continue;
        }
        if (
          imgBytes.length > PPTX_MAX_IMAGE_BYTES ||
          totalMediaBytes + imgBytes.length > PPTX_MAX_TOTAL_MEDIA_BYTES
        ) {
          extractedMediaByZipPath.set(actualZipPath, null);
          droppedVisualCount++;
          continue;
        }

        const fmt = sniffSlideImageFormat(imgBytes);
        if (!fmt) {
          // Unsupported raster/vector format such as EMF/WMF/TIFF
          extractedMediaByZipPath.set(actualZipPath, null);
          droppedVisualCount++;
          continue;
        }

        const dims = readImageDimensions(imgBytes, fmt.ext);
        if (!isImageDimensionWithinLimits(dims)) {
          extractedMediaByZipPath.set(actualZipPath, null);
          droppedVisualCount++;
          localSlideWarnings.push('已跳过像素尺寸超限的嵌入图片');
          continue;
        }

        const safeImgId = `simg_${sha256Hex(imgBytes, 16)}.${fmt.ext}`;
        assertSafeSlideImageId(safeImgId);
        if (stagingMediaDir) {
          if (!stagingMediaCreated) {
            await fs.mkdir(stagingMediaDir, { recursive: true });
            stagingMediaCreated = true;
          }
          const destPath = path.join(stagingMediaDir, safeImgId);
          await writeFileAtomic(destPath, imgBytes);
        }

        totalMediaBytes += imgBytes.length;
        uniqueMediaCount++;
        extractedMediaByZipPath.set(actualZipPath, safeImgId);
        if (!seenSlideImgIds.has(safeImgId)) {
          seenSlideImgIds.add(safeImgId);
          slideImageIds.push(safeImgId);
        }
      }

      // Assemble LLM-facing text (slide body + explicit `[演讲者备注]` tag when speakerNotes present)
      const fullText = speakerNotes
        ? bodyText
          ? `${bodyText}\n\n[演讲者备注]\n${speakerNotes}`
          : `[演讲者备注]\n${speakerNotes}`
        : bodyText;

      const bodyCompactChars = bodyText.replace(/\s+/g, '').length;
      const charCount = fullText.replace(/\s+/g, '').length;
      const mathSymbolCount =
        (bodyText.match(MATH_SYMBOL_RE)?.length ?? 0) +
        (bodyText.match(FORMULA_EXPR_RE)?.length ?? 0);

      // Track whether slide contains visual content independently of whether bitmaps passed extraction filters
      const hasVisualContent =
        slideImageIds.length > 0 || hasGraphicOrVectorVisual || droppedVisualCount > 0;

      // Classify slide: scanned | formula_dense | text (aligned with pdf-parser classifyPage)
      let kind: PageKind = 'text';
      if (bodyCompactChars < PPTX_SCANNED_BODY_CHAR_THRESHOLD && hasVisualContent) {
        kind = 'scanned';
      } else if (
        mathSymbolCount >= 8 ||
        (slideImageIds.length >= 2 && bodyCompactChars < 600) ||
        (bodyCompactChars < 80 && droppedVisualCount > 0 && slideImageIds.length === 0)
      ) {
        kind = 'formula_dense';
      }

      let ocrStatus: PdfPageMeta['ocrStatus'] = 'not_needed';
      let warning: string | undefined;

      if (kind === 'scanned' || kind === 'formula_dense') {
        if (slideImageIds.length === 0) {
          if (hasVisualContent || droppedVisualCount > 0) {
            // Unextractable SVG/vector/unsupported/oversized visual with 0 bitmaps: warn for manual review,
            // never pre-mark bitmap VLM failure (not queued in JobEngine/Bridge anyway).
            ocrStatus = 'skipped_no_vlm';
            warning =
              localSlideWarnings.length > 0
                ? `${UNEXTRACTABLE_VISUAL_WARNING_TEXT}（${localSlideWarnings.join('；')}）`
                : UNEXTRACTABLE_VISUAL_WARNING_TEXT;
            warnings.push({
              sourceId,
              sourceName,
              page: slideNum,
              kind,
              reason: kind === 'scanned' ? 'scanned_no_vlm' : 'formula_no_vlm',
              message: `第 ${slideNum} 页：${warning}`,
            });
          } else {
            // Native OMML/math text fully extracted, no unextracted visual objects: no OCR needed, no false warning.
            ocrStatus = 'not_needed';
            if (localSlideWarnings.length > 0) warning = localSlideWarnings.join('；');
          }
        } else if (!hasVlm) {
          ocrStatus = 'skipped_no_vlm';
          warning = kind === 'scanned' ? SCAN_PAGE_WARNING_TEXT : FORMULA_DENSE_WARNING_TEXT;
          if (localSlideWarnings.length > 0)
            warning = `${warning}（${localSlideWarnings.join('；')}）`;
          warnings.push({
            sourceId,
            sourceName,
            page: slideNum,
            kind,
            reason: kind === 'scanned' ? 'scanned_no_vlm' : 'formula_no_vlm',
            message: `第 ${slideNum} 页：${warning}`,
          });
        } else if (localSlideWarnings.length > 0) {
          warning = localSlideWarnings.join('；');
        }
      } else if (localSlideWarnings.length > 0) {
        warning = localSlideWarnings.join('；');
      }

      pages.push({
        page: slideNum,
        kind,
        charCount,
        imageOpCount:
          slideImageIds.length + droppedVisualCount + (hasGraphicOrVectorVisual ? 1 : 0),
        mathSymbolCount,
        garbledCount: 0,
        ocrStatus,
        warning,
      });
      totalChars += charCount;

      segments.push({
        id: `seg_${sourceId}_p${slideNum}`,
        sourceId,
        kind: 'pdf_page',
        index: slideNum - 1,
        text: fullText,
        slideBodyText: bodyText,
        page: slideNum,
        pageKind: kind,
        headingCandidates: slideTitle ? [slideTitle] : undefined,
        ...(slideTitle ? { slideTitle } : {}),
        ...(speakerNotes ? { speakerNotes } : {}),
        ...(hasVisualContent ? { hasVisualContent: true } : {}),
        ...(slideImageIds.length > 0 ? { slideImageIds } : {}),
        ...(warning ? { warning } : {}),
      });
    }

    if (loadedSlideCount === 0) {
      throw new ValidationError('无效的 .pptx 文件：所有幻灯片页面均缺失或损坏。');
    }

    // Atomic commit of staged slide-media (and automatic cleanup of stale media from prior ingests!)
    if (options?.mediaOutputDir && stagingMediaDir) {
      if (stagingMediaCreated) {
        await replaceDirAtomically(stagingMediaDir, options.mediaOutputDir);
        stagingMediaDir = null;
      } else {
        await fs
          .rm(options.mediaOutputDir, { recursive: true, force: true })
          .catch(() => undefined);
      }
    }

    return {
      pageCount: segments.length,
      pages,
      outline,
      segments,
      warnings,
      charCount: totalChars,
      mediaCount: uniqueMediaCount,
    };
  } catch (err) {
    if (stagingMediaDir) {
      await fs.rm(stagingMediaDir, { recursive: true, force: true }).catch(() => undefined);
    }
    throw err;
  } finally {
    await zip.close();
  }
}
