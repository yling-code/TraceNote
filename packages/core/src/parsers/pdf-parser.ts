import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { FORMULA_DENSE_WARNING_TEXT, SCAN_PAGE_WARNING_TEXT } from '../types/constants.js';
import type {
  PageKind,
  PdfOutlineItem,
  PdfPageMeta,
  ScanPageWarning,
  Segment,
} from '../types/schemas.js';

interface PdfjsAssetUrls {
  cMapUrl?: string;
  standardFontDataUrl?: string;
}

let cachedPdfjsAssets: PdfjsAssetUrls | null = null;

export function resolvePdfjsAssetUrls(): PdfjsAssetUrls {
  if (cachedPdfjsAssets) return cachedPdfjsAssets;
  const candidates: string[] = [];
  try {
    if (typeof import.meta?.url === 'string' && import.meta.url) {
      const req = createRequire(import.meta.url);
      candidates.push(path.dirname(req.resolve('pdfjs-dist/package.json')));
    }
  } catch {
    // Fallback to relative node_modules probing in standalone / traced bundles
  }
  const moduleDir = typeof import.meta?.dirname === 'string' ? import.meta.dirname : undefined;
  candidates.push(
    path.resolve(process.cwd(), 'node_modules/pdfjs-dist'),
    path.resolve(process.cwd(), '../../node_modules/pdfjs-dist'),
    path.resolve(process.cwd(), 'packages/web/node_modules/pdfjs-dist'),
    path.resolve(process.cwd(), 'packages/core/node_modules/pdfjs-dist'),
    ...(moduleDir
      ? [
          path.resolve(moduleDir, '../../node_modules/pdfjs-dist'),
          path.resolve(moduleDir, '../../../../node_modules/pdfjs-dist'),
        ]
      : []),
  );

  for (const dir of candidates) {
    const cmapsDir = path.join(dir, 'cmaps');
    const fontsDir = path.join(dir, 'standard_fonts');
    if (fsSync.existsSync(cmapsDir) || fsSync.existsSync(fontsDir)) {
      cachedPdfjsAssets = {
        cMapUrl: fsSync.existsSync(cmapsDir) ? cmapsDir + path.sep : undefined,
        standardFontDataUrl: fsSync.existsSync(fontsDir) ? fontsDir + path.sep : undefined,
      };
      return cachedPdfjsAssets;
    }
  }
  cachedPdfjsAssets = {};
  return cachedPdfjsAssets;
}

interface TextItemLike {
  str: string;
  transform?: number[];
}

const MATH_SYMBOL_RE = /[∑∫∂∇√∞≈≠≤≥±×÷∈∉⊂⊃∪∩∀∃⇒⇔→←λμσφωαβγδεζηθκνξπρτψΩΔΣΠ]/g;
const FORMULA_EXPR_RE =
  /(?:\b(?:sin|cos|tan|lim|det|rank|log|ln|exp)\s*\(|[a-zA-Z]'?\([a-zA-Z0-9,\s+-]+\)\s*=|\^\{?[-+]?[0-9a-zA-Z]+\}?|\\[a-zA-Z]{2,})/g;
const GARBLED_RE = /[\uFFFD\uE000-\uF8FF]/g;
const HEADING_RE =
  /^(?:第[一二三四五六七八九十百0-9]+[章讲节回篇]|Chapter\s+\d+|Lecture\s+\d+|\d+(?:\.\d+)?\s+[\u4e00-\u9fffA-Za-z])/;

export interface ParsedPdfResult {
  pageCount: number;
  pages: PdfPageMeta[];
  outline: PdfOutlineItem[];
  segments: Segment[];
  warnings: ScanPageWarning[];
  charCount: number;
}

function reconstructPageLines(items: TextItemLike[]): {
  text: string;
  headingCandidates: string[];
} {
  const lines: Array<{ y: number; fontSize: number; parts: string[] }> = [];
  for (const item of items) {
    if (!item.str) continue;
    const tr = item.transform;
    const y = tr && tr.length >= 6 ? Math.round(tr[5]! / 2) * 2 : 0;
    const fontSize = tr && tr.length >= 4 ? Math.hypot(tr[0]!, tr[1]!) || Math.abs(tr[3]!) : 12;
    const prev = lines[lines.length - 1];
    if (prev && Math.abs(prev.y - y) <= 3) {
      const tail = prev.parts[prev.parts.length - 1] ?? '';
      const sp = /[a-zA-Z0-9]$/.test(tail) && /^[a-zA-Z0-9]/.test(item.str) ? ' ' : '';
      prev.parts.push(sp + item.str);
      prev.fontSize = Math.max(prev.fontSize, fontSize);
    } else {
      lines.push({ y, fontSize, parts: [item.str] });
    }
  }

  const sizes = lines
    .map((l) => l.fontSize)
    .filter((s) => s > 0)
    .sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)] ?? 12;
  const headingCandidates: string[] = [];
  const textLines: string[] = [];
  for (const line of lines) {
    const joined = line.parts
      .join('')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (!joined) continue;
    textLines.push(joined);
    if (
      (line.fontSize >= median * 1.22 && joined.length <= 60) ||
      (HEADING_RE.test(joined) && joined.length <= 64)
    ) {
      headingCandidates.push(joined);
    }
  }
  return { text: textLines.join('\n'), headingCandidates };
}

function classifyPage(chars: number, imgs: number, math: number, garbled: number): PageKind {
  if ((chars < 30 && imgs >= 1) || chars < 15) return 'scanned';
  if (garbled / Math.max(1, chars) >= 0.04 || math >= 8 || (imgs >= 2 && chars < 600)) {
    return 'formula_dense';
  }
  return 'text';
}

async function resolveDestPage(
  doc: pdfjsLib.PDFDocumentProxy,
  dest: string | unknown[] | null,
): Promise<number | null> {
  if (!dest) return null;
  const arr =
    typeof dest === 'string'
      ? ((await doc.getDestination(dest)) as unknown[] | null)
      : Array.isArray(dest)
        ? dest
        : null;
  const ref = arr?.[0];
  if (typeof ref === 'number') return ref + 1;
  if (ref && typeof ref === 'object') {
    try {
      return (await doc.getPageIndex(ref as Parameters<typeof doc.getPageIndex>[0])) + 1;
    } catch {
      return null;
    }
  }
  return null;
}

async function extractOutline(doc: pdfjsLib.PDFDocumentProxy): Promise<PdfOutlineItem[]> {
  const raw = await doc.getOutline();
  if (!raw?.length) return [];
  const items: PdfOutlineItem[] = [];
  const walk = async (nodes: typeof raw, level: number) => {
    for (const node of nodes) {
      const title = node.title?.replace(/\s+/g, ' ').trim();
      const page = await resolveDestPage(doc, node.dest);
      if (title && page !== null && page >= 1 && page <= doc.numPages) {
        items.push({ title, page, level });
      }
      if (node.items?.length && level < 2) await walk(node.items, level + 1);
    }
  };
  await walk(raw, 0);
  return items;
}

export async function parsePdfFile(
  filePath: string,
  sourceId: string,
  sourceName: string,
  hasVlm: boolean,
): Promise<ParsedPdfResult> {
  const data = new Uint8Array(await fs.readFile(filePath));
  const assets = resolvePdfjsAssetUrls();
  const doc = await pdfjsLib.getDocument({
    data,
    cMapUrl: assets.cMapUrl,
    cMapPacked: true,
    standardFontDataUrl: assets.standardFontDataUrl,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;

  try {
    const outline = await extractOutline(doc);
    const pages: PdfPageMeta[] = [];
    const segments: Segment[] = [];
    const warnings: ScanPageWarning[] = [];
    let totalChars = 0;

    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const tc = await page.getTextContent();
      const textItems: TextItemLike[] = [];
      for (const it of tc.items) {
        if (typeof it === 'object' && it !== null && 'str' in it) {
          textItems.push(it as TextItemLike);
        }
      }
      const { text, headingCandidates } = reconstructPageLines(textItems);
      const charCount = text.replace(/\s+/g, '').length;

      const ops = await page.getOperatorList();
      let imageOpCount = 0;
      for (const fn of ops.fnArray) {
        if (
          fn === pdfjsLib.OPS.paintImageXObject ||
          fn === pdfjsLib.OPS.paintInlineImageXObject ||
          fn === pdfjsLib.OPS.paintImageMaskXObject
        ) {
          imageOpCount++;
        }
      }

      const mathSymbolCount =
        (text.match(MATH_SYMBOL_RE)?.length ?? 0) + (text.match(FORMULA_EXPR_RE)?.length ?? 0);
      const garbledCount = text.match(GARBLED_RE)?.length ?? 0;
      const kind = classifyPage(charCount, imageOpCount, mathSymbolCount, garbledCount);

      let ocrStatus: PdfPageMeta['ocrStatus'] = 'not_needed';
      let warning: string | undefined;
      if (!hasVlm && (kind === 'scanned' || kind === 'formula_dense')) {
        ocrStatus = 'skipped_no_vlm';
        warning = kind === 'scanned' ? SCAN_PAGE_WARNING_TEXT : FORMULA_DENSE_WARNING_TEXT;
        warnings.push({
          sourceId,
          sourceName,
          page: pageNum,
          kind,
          reason: kind === 'scanned' ? 'scanned_no_vlm' : 'formula_no_vlm',
          message: `第 ${pageNum} 页：${warning}`,
        });
      }

      pages.push({
        page: pageNum,
        kind,
        charCount,
        imageOpCount,
        mathSymbolCount,
        garbledCount,
        ocrStatus,
        warning,
      });
      totalChars += charCount;
      segments.push({
        id: `seg_${sourceId}_p${pageNum}`,
        sourceId,
        kind: 'pdf_page',
        index: pageNum - 1,
        text,
        page: pageNum,
        pageKind: kind,
        headingCandidates: headingCandidates.length ? headingCandidates : undefined,
        warning,
      });
      page.cleanup();
    }

    return { pageCount: doc.numPages, pages, outline, segments, warnings, charCount: totalChars };
  } finally {
    await doc.destroy();
  }
}
