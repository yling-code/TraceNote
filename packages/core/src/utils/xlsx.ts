import type { AnkiCard } from '../types/schemas.js';
import { toPlainCellText } from './csv.js';

export const EXCEL_MAX_CELL_CHARS = 32767;
const XLSX_TRUNCATION_SUFFIX = '\n…[内容超出 Excel 单格上限已截断]';

function truncateXlsxCell(value: string): string {
  if (value.length <= EXCEL_MAX_CELL_CHARS) return value;
  return (
    value.slice(0, EXCEL_MAX_CELL_CHARS - XLSX_TRUNCATION_SUFFIX.length) + XLSX_TRUNCATION_SUFFIX
  );
}

export const EXCEL_XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const;

export const EXCEL_XLSX_HEADERS = [
  '正面（问题与公式）',
  '背面（答案、解析与来源）',
  '标签与章节',
] as const;

export const EXCEL_XLSX_COL_WIDTHS = [42, 68, 24] as const;

export interface FormatExcelXlsxOptions {
  sheetName?: string;
  /** Optional chapterId -> human-readable chapter/section label (e.g. "父章 · 小节" or chapter title). */
  chapterTitleMap?: Map<string, string>;
  /** Optional raw DEFLATE compressor (e.g. Node `zlib.deflateRawSync`). Falls back to ZIP STORE (method 0) in browsers. */
  compress?: (data: Uint8Array) => Uint8Array;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Strip characters forbidden by XML 1.0 (keeps TAB 0x09, LF 0x0A, CR 0x0D) and escape XML entities. */
function escapeXml(raw: string): string {
  const cleaned = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]/g, '');
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(raw?: string): string {
  const cleaned = (raw ?? '溯记闪卡')
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned || '溯记闪卡';
}

function estimateDisplayWidth(line: string): number {
  let w = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0) ?? 0;
    // CJK & full-width punctuation occupy roughly 2 ASCII columns in Excel
    w +=
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef)
        ? 1.9
        : 1;
  }
  return w;
}

function estimateWrappedLines(text: string, colWidth: number): number {
  const usable = Math.max(8, colWidth - 4);
  const rawLines = text.split('\n');
  let total = 0;
  for (const line of rawLines) {
    if (!line.length) {
      total += 1;
    } else {
      total += Math.max(1, Math.ceil(estimateDisplayWidth(line) / usable));
    }
  }
  return Math.max(1, total);
}

function estimateRowHeight(colA: string, colB: string, colC: string): number {
  const lines = Math.max(
    estimateWrappedLines(colA, EXCEL_XLSX_COL_WIDTHS[0]),
    estimateWrappedLines(colB, EXCEL_XLSX_COL_WIDTHS[1]),
    estimateWrappedLines(colC, EXCEL_XLSX_COL_WIDTHS[2]),
  );
  // Excel row height max is 409 pt; generous 17pt per line + 10pt vertical padding avoids clipping in Excel/WPS
  return Math.min(409, Math.max(24, lines * 17 + 10));
}

function formatCardRow(
  card: AnkiCard,
  chapterTitleMap?: Map<string, string>,
): [string, string, string] {
  const cites = card.citations.map((x) => x.label).join(' · ');
  // All worksheet cells use shared strings (`t="s"`), so Excel/WPS never evaluates them as formulas.
  // Avoid prefixing leading apostrophes (which render visibly in .xlsx), and enforce Excel's 32,767-char cell limit.
  const front = truncateXlsxCell(toPlainCellText(card.front));
  const backBody = toPlainCellText(card.back);
  const back = truncateXlsxCell(cites ? `${backBody}\n\n来源：${cites}` : backBody);

  const cleanTags = card.tags
    .map((t) =>
      t
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^\w\u4e00-\u9fff:-]/g, ''),
    )
    .filter((t) => t && t !== 'course-notes')
    .join(' ');
  const chapterLabel = chapterTitleMap?.get(card.chapterId)?.trim();
  const tagCell = chapterLabel
    ? cleanTags
      ? `${chapterLabel}\n${cleanTags}`
      : chapterLabel
    : cleanTags || card.chapterId;

  return [front, back, truncateXlsxCell(tagCell)];
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

/**
 * Pure-JS PKZIP builder (works identically in Node and Browser).
 * Uses DEFLATE (method 8) when `compress` is provided, or STORE (method 0) otherwise.
 */
export function buildZipArchive(
  entries: ZipEntryInput[],
  compress?: (data: Uint8Array) => Uint8Array,
): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  // Deterministic DOS date/time (2026-01-01 00:00:00)
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const nameBytes = utf8Encoder.encode(entry.name);
    const raw = entry.data;
    const crc = crc32(raw);

    let method = 0;
    let payload = raw;
    if (compress && raw.length > 0) {
      const deflated = compress(raw);
      if (deflated.length < raw.length) {
        method = 8;
        payload = deflated;
      }
    }

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature (PK\x03\x04)
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // General purpose flag: UTF-8 filename
    lv.setUint16(8, method, true); // Compression method
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature (PK\x01\x02)
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // Extra length
    cv.setUint16(32, 0, true); // Comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal attrs
    cv.setUint32(38, 0, true); // External attrs
    cv.setUint32(42, offset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, payload);
    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature (PK\x05\x06)
  ev.setUint16(4, 0, true); // Disk number
  ev.setUint16(6, 0, true); // Disk with central directory
  ev.setUint16(8, entries.length, true); // Entries on disk
  ev.setUint16(10, entries.length, true); // Total entries
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true); // Offset of central directory
  ev.setUint16(20, 0, true); // Comment length

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

/**
 * Minimal ZIP reader for unit-testing and verifying `.xlsx` package structure.
 * Pass Node `zlib.inflateRawSync` when reading DEFLATE-compressed entries.
 */
export function readZipArchiveEntries(
  bytes: Uint8Array,
  decompress?: (data: Uint8Array) => Uint8Array,
): Map<string, Uint8Array> {
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('Invalid ZIP archive: missing PK magic bytes');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error('Invalid ZIP archive: missing EOCD record');

  const totalEntries = view.getUint16(eocdPos + 10, true);
  let cdOffset = view.getUint32(eocdPos + 16, true);
  const result = new Map<string, Uint8Array>();

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory entry at index ${i}`);
    }
    const method = view.getUint16(cdOffset + 10, true);
    const expectedCrc = view.getUint32(cdOffset + 16, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const name = utf8Decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));

    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for ${name}`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compData = bytes.subarray(dataStart, dataStart + compSize);

    let rawData: Uint8Array;
    if (method === 0) {
      rawData = compData;
    } else if (method === 8) {
      if (!decompress) {
        throw new Error(`Entry ${name} is DEFLATE compressed; pass a decompress callback`);
      }
      rawData = decompress(compData);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }

    if (crc32(rawData) !== expectedCrc) {
      throw new Error(`ZIP CRC32 mismatch for ${name}`);
    }
    result.set(name, rawData);
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  return result;
}

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

const WORKBOOK_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

// Stylesheet with:
// - fillId 0: none, fillId 1: gray125 (required by Excel spec!), fillId 2: pale pine-teal #E7F2F2
// - xf 1: bold pine-ink header + #E7F2F2 fill + wrapText + top vertical alignment
// - xf 2: body cells (front & back) + wrapText + top vertical alignment + subtle border
// - xf 3: tag/chapter cell + muted ink + wrapText + top vertical alignment + subtle border
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font>
      <sz val="11"/>
      <color rgb="FF141920"/>
      <name val="Microsoft YaHei"/>
    </font>
    <font>
      <b/>
      <sz val="11"/>
      <color rgb="FF104D4E"/>
      <name val="Microsoft YaHei"/>
    </font>
    <font>
      <sz val="10"/>
      <color rgb="FF44505E"/>
      <name val="Microsoft YaHei"/>
    </font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill>
      <patternFill patternType="solid">
        <fgColor rgb="FFE7F2F2"/>
        <bgColor indexed="64"/>
      </patternFill>
    </fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFDFE4EA"/></left>
      <right style="thin"><color rgb="FFDFE4EA"/></right>
      <top style="thin"><color rgb="FFDFE4EA"/></top>
      <bottom style="thin"><color rgb="FFDFE4EA"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FFBCD9D9"/></left>
      <right style="thin"><color rgb="FFBCD9D9"/></right>
      <top style="thin"><color rgb="FFBCD9D9"/></top>
      <bottom style="medium"><color rgb="FF155E5F"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="top" wrapText="1"/>
    </xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="top" wrapText="1"/>
    </xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="top" wrapText="1"/>
    </xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;

const CORE_PROPS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>溯记 · TraceNote 闪卡工作簿</dc:title>
  <dc:creator>TraceNote</dc:creator>
</cp:coreProperties>`;

const APP_PROPS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>TraceNote</Application>
</Properties>`;

/**
 * Format flashcards into a native, styled OOXML `.xlsx` workbook (zero native dependencies, browser & Node safe):
 * - 3 headers: 正面（问题与公式） / 背面（答案、解析与来源） / 标签与章节
 * - Explicit column widths: 42 / 68 / 24
 * - Word wrap (`wrapText="1"`), top vertical alignment (`vertical="top"`), bold pine-teal header (`#E7F2F2`), frozen row 1
 * - Strips HTML tags while preserving math symbols and linebreaks.
 */
export function formatExcelXlsx(cards: AnkiCard[], options?: FormatExcelXlsxOptions): Uint8Array {
  const sheetName = sanitizeSheetName(options?.sheetName);
  const sharedStrings: string[] = [];
  const sharedIndex = new Map<string, number>();
  let totalStringRefs = 0;

  const internString = (text: string): number => {
    totalStringRefs++;
    const existing = sharedIndex.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(text);
    sharedIndex.set(text, idx);
    return idx;
  };

  const rowsXml: string[] = [];
  const h0 = internString(EXCEL_XLSX_HEADERS[0]);
  const h1 = internString(EXCEL_XLSX_HEADERS[1]);
  const h2 = internString(EXCEL_XLSX_HEADERS[2]);
  rowsXml.push(
    `<row r="1" ht="26" customHeight="1">` +
      `<c r="A1" t="s" s="1"><v>${h0}</v></c>` +
      `<c r="B1" t="s" s="1"><v>${h1}</v></c>` +
      `<c r="C1" t="s" s="1"><v>${h2}</v></c>` +
      `</row>`,
  );

  for (let i = 0; i < cards.length; i++) {
    const rowNum = i + 2;
    const [colA, colB, colC] = formatCardRow(cards[i]!, options?.chapterTitleMap);
    const sA = internString(colA);
    const sB = internString(colB);
    const sC = internString(colC);
    const ht = estimateRowHeight(colA, colB, colC);
    rowsXml.push(
      `<row r="${rowNum}" ht="${ht}" customHeight="1">` +
        `<c r="A${rowNum}" t="s" s="2"><v>${sA}</v></c>` +
        `<c r="B${rowNum}" t="s" s="2"><v>${sB}</v></c>` +
        `<c r="C${rowNum}" t="s" s="3"><v>${sC}</v></c>` +
        `</row>`,
    );
  }

  const lastRow = cards.length + 1;
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:C${lastRow}"/>` +
    `<sheetViews>` +
    `<sheetView tabSelected="1" workbookViewId="0">` +
    `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>` +
    `<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>` +
    `</sheetView>` +
    `</sheetViews>` +
    `<sheetFormatPr defaultRowHeight="22"/>` +
    `<cols>` +
    `<col min="1" max="1" width="${EXCEL_XLSX_COL_WIDTHS[0]}" customWidth="1"/>` +
    `<col min="2" max="2" width="${EXCEL_XLSX_COL_WIDTHS[1]}" customWidth="1"/>` +
    `<col min="3" max="3" width="${EXCEL_XLSX_COL_WIDTHS[2]}" customWidth="1"/>` +
    `</cols>` +
    `<sheetData>${rowsXml.join('')}</sheetData>` +
    `<autoFilter ref="A1:C${lastRow}"/>` +
    `</worksheet>`;

  const sharedStringsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${totalStringRefs}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
    `</sst>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
    `</workbook>`;

  const entries: ZipEntryInput[] = [
    { name: '[Content_Types].xml', data: utf8Encoder.encode(CONTENT_TYPES_XML) },
    { name: '_rels/.rels', data: utf8Encoder.encode(ROOT_RELS_XML) },
    { name: 'docProps/core.xml', data: utf8Encoder.encode(CORE_PROPS_XML) },
    { name: 'docProps/app.xml', data: utf8Encoder.encode(APP_PROPS_XML) },
    { name: 'xl/workbook.xml', data: utf8Encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: utf8Encoder.encode(WORKBOOK_RELS_XML) },
    { name: 'xl/styles.xml', data: utf8Encoder.encode(STYLES_XML) },
    { name: 'xl/sharedStrings.xml', data: utf8Encoder.encode(sharedStringsXml) },
    { name: 'xl/worksheets/sheet1.xml', data: utf8Encoder.encode(sheetXml) },
  ];

  return buildZipArchive(entries, options?.compress);
}
