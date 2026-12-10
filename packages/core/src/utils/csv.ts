import type { AnkiCard } from '../types/schemas.js';

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toAnkiMathHtml(raw: string): string {
  const parts: string[] = [];
  const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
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

  const rawRows: string[][] = [];
  let row: string[] = [],
    field = '',
    inQ = false;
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
