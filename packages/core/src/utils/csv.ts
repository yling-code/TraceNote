import type { AnkiCard } from '../types/schemas.js';

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toAnkiMathHtml(raw: string): string {
  const parts: string[] = [];
  // Display $$...$$ OR inline $...$ (Pandoc/KaTeX currency-safe: no inner edge spaces, closing $ not followed by digit)
  const re = /\$\$([\s\S]+?)\$\$|(?<!\\)\$(?!\s)((?:\\.|[^$\n])+?)(?<!\s)\$(?!\d)/g;
  let last = 0,
    m: RegExpExecArray | null;
  const pushProse = (seg: string) => {
    if (seg) parts.push(escapeHtml(seg).replace(/\r?\n/g, '<br>'));
  };
  while ((m = re.exec(raw)) !== null) {
    pushProse(raw.slice(last, m.index));
    parts.push(
      m[1] !== undefined ? `\\[${escapeHtml(m[1].trim())}\\]` : `\\(${escapeHtml(m[2]!.trim())}\\)`,
    );
    last = m.index + m[0].length;
  }
  pushProse(raw.slice(last));
  return parts.join('');
}

export const encodeCsvField = (v: string): string =>
  /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

export function formatAnkiCsv(cards: AnkiCard[], deckName: string): string {
  const deck = deckName.replace(/[\r\n#]/g, ' ').trim() || 'course-notes';
  const lines = [
    '#separator:Comma',
    '#html:true',
    '#tags column:3',
    '#notetype:Basic',
    `#deck:${deck}`,
  ];
  for (const c of cards) {
    const cites = c.citations.map((x) => x.label).join(' · ');
    const back = `${toAnkiMathHtml(c.back)}${cites ? `<hr><div class="cn-cite">来源：${escapeHtml(cites)}</div>` : ''}`;
    const tags = c.tags
      .map((t) =>
        t
          .trim()
          .replace(/\s+/g, '_')
          .replace(/[^\w\u4e00-\u9fff:-]/g, ''),
      )
      .filter(Boolean)
      .join(' ');
    lines.push(
      [encodeCsvField(toAnkiMathHtml(c.front)), encodeCsvField(back), encodeCsvField(tags)].join(
        ',',
      ),
    );
  }
  return `${lines.join('\n')}\n`;
}

export interface ParsedAnkiCsv {
  headers: Record<string, string>;
  rows: Array<{ front: string; back: string; tags: string[] }>;
}

export const EXCEL_CSV_HEADERS = ['正面（问题与公式）', '背面（答案解析与来源）', '标签'] as const;

const WHITELIST_HTML_TAG_RE = /<\/?(?:br|div|p|hr|li|tr|span|b|i|u|em|strong|sup|sub)\b[^>]*>/gi;

/**
 * Normalize card text for plain Excel/WPS cells:
 * - Converts/strips ONLY whitelisted HTML formatting tags so math inequalities like "当 x<0 时 ... 若 y>1"
 *   are NEVER eaten.
 * - Never decodes HTML entities (&lt;, &amp;, etc.) to keep literal text and LaTeX `&` alignment intact.
 */
export function toPlainCellText(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|li|tr)>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n---\n')
    .replace(WHITELIST_HTML_TAG_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Prevent spreadsheet formula injection while keeping numeric/math expressions
 * like "-1/2", "+1/2", "-\frac{1}{2}" intact.
 */
export function guardExcelFormulaInjection(value: string): string {
  if (/^[=@\t\r]|^[+-](?=[A-Za-z=@(])/.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Format flashcards as Excel/WPS-friendly UTF-8 BOM CSV (CRLF, Chinese 3-column header, zero HTML tags).
 * Never emits `sep=,` so Windows Excel honors UTF-8 BOM without mojibake.
 */
export function formatExcelCsv(cards: AnkiCard[]): string {
  const lines: string[] = [EXCEL_CSV_HEADERS.map((h) => encodeCsvField(h)).join(',')];
  for (const c of cards) {
    const cites = c.citations.map((x) => x.label).join(' · ');
    const front = guardExcelFormulaInjection(toPlainCellText(c.front));
    const backBody = toPlainCellText(c.back);
    const back = guardExcelFormulaInjection(cites ? `${backBody}\n\n来源：${cites}` : backBody);
    const tags = guardExcelFormulaInjection(
      c.tags
        .map((t) =>
          t
            .trim()
            .replace(/\s+/g, '_')
            .replace(/[^\w\u4e00-\u9fff:-]/g, ''),
        )
        .filter(Boolean)
        .join(' '),
    );
    lines.push([encodeCsvField(front), encodeCsvField(back), encodeCsvField(tags)].join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function parseRfc4180Rows(text: string, startIndex = 0): string[][] {
  const rawRows: string[][] = [];
  let idx = startIndex;
  let row: string[] = [];
  let field = '';
  let inQ = false;
  while (idx < text.length) {
    const ch = text[idx]!;
    if (inQ) {
      if (ch === '"') {
        if (text[idx + 1] === '"') {
          field += '"';
          idx += 2;
        } else {
          inQ = false;
          idx++;
        }
      } else {
        field += ch;
        idx++;
      }
    } else if (ch === '"' && !field.length) {
      inQ = true;
      idx++;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      idx++;
    } else if (ch === '\r' || ch === '\n') {
      idx += ch === '\r' && text[idx + 1] === '\n' ? 2 : 1;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rawRows.push(row);
      row = [];
    } else {
      field += ch;
      idx++;
    }
  }
  if (inQ) throw new Error('Malformed CSV: unclosed quote');
  if (field.length || row.length) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rawRows.push(row);
  }
  return rawRows;
}

export function parseAnkiCsv(csv: string): ParsedAnkiCsv {
  const text = csv.replace(/^\uFEFF/, '');
  const headers: Record<string, string> = {};
  let idx = 0;
  while (idx < text.length && text[idx] === '#') {
    const nl = text.indexOf('\n', idx);
    const line = text.slice(idx + 1, nl === -1 ? text.length : nl).replace(/\r$/, '');
    const col = line.indexOf(':');
    if (col !== -1) headers[line.slice(0, col).trim().toLowerCase()] = line.slice(col + 1).trim();
    idx = nl === -1 ? text.length : nl + 1;
  }

  const rawRows = parseRfc4180Rows(text, idx);
  return {
    headers,
    rows: rawRows.map((cols, i) => {
      if (cols.length !== 3)
        throw new Error(
          `Malformed Anki CSV at row ${i + 1}: expected 3 columns, got ${cols.length}`,
        );
      return {
        front: cols[0]!,
        back: cols[1]!,
        tags: cols[2]!.trim() ? cols[2]!.trim().split(/\s+/) : [],
      };
    }),
  };
}

export interface ParsedExcelCsv {
  hasBom: boolean;
  headerRow: string[];
  rows: Array<{ front: string; back: string; tags: string[] }>;
}

export function parseExcelCsv(csv: string): ParsedExcelCsv {
  const hasBom = csv.startsWith('\uFEFF');
  const text = hasBom ? csv.slice(1) : csv;
  const rawRows = parseRfc4180Rows(text, 0);
  if (!rawRows.length) {
    throw new Error('Malformed Excel CSV: missing header row');
  }
  const headerRow = rawRows[0]!;
  if (headerRow.length !== 3) {
    throw new Error(`Malformed Excel CSV header: expected 3 columns, got ${headerRow.length}`);
  }
  return {
    hasBom,
    headerRow,
    rows: rawRows.slice(1).map((cols, i) => {
      if (cols.length !== 3) {
        throw new Error(
          `Malformed Excel CSV at row ${i + 2}: expected 3 columns, got ${cols.length}`,
        );
      }
      return {
        front: cols[0]!,
        back: cols[1]!,
        tags: cols[2]!.trim() ? cols[2]!.trim().split(/\s+/) : [],
      };
    }),
  };
}
