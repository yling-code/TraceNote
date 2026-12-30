import type { Citation } from '../types/schemas.js';

export function formatTimestamp(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function parseTimestamp(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!/^\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?$/.test(trimmed)) return null;
  const parts = trimmed.split(':');
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (nums.length === 2) {
    const [m, s] = nums as [number, number];
    if (!Number.isInteger(m) || s >= 60) return null;
    return Math.floor(m * 60 + s);
  }
  const [h, m, s] = nums as [number, number, number];
  if (!Number.isInteger(h) || !Number.isInteger(m) || m >= 60 || s >= 60) return null;
  return Math.floor(h * 3600 + m * 60 + s);
}

export function shortSourceLabel(name: string): string {
  const base = name.replace(/\.[^.]+$/, '').trim();
  return base.length <= 8 ? base : base.slice(0, 8);
}

/**
 * Build deterministic, collision-free short labels (keyed by source id) for multi-source citations.
 * Prefers natural stem extension (e.g. keeps distinguishing trailing A/B) before appending `(2)`/`(3)` suffixes.
 * Returned labels are already final: pass `{ preShortened: true }` to `formatCitationLabel` to avoid re-truncation.
 */
export function buildUniqueShortSourceLabels(
  sources: ReadonlyArray<{ id: string; name: string }>,
): Map<string, string> {
  const items = sources.map((s, index) => {
    const stem = (s.name.replace(/\.[^.]+$/, '').trim() || s.name.trim() || 'source').replace(
      /\s+/g,
      ' ',
    );
    const baseShort = (shortSourceLabel(stem) || '源').replace(/\s+/g, ' ');
    return { id: s.id, index, stem, baseShort };
  });
  const result = new Map<string, string>();
  const used = new Set<string>();
  const assign = (id: string, label: string) => {
    result.set(id, label);
    used.add(label);
  };

  const groups = new Map<string, typeof items>();
  for (const item of items) {
    const list = groups.get(item.baseShort) ?? [];
    list.push(item);
    groups.set(item.baseShort, list);
  }

  const groupList = [...groups.values()].sort((a, b) => (a[0]?.index ?? 0) - (b[0]?.index ?? 0));
  for (const group of groupList) {
    if (group.length === 0) continue;
    if (group.length === 1) {
      const only = group[0]!;
      let candidate = only.baseShort;
      let n = 2;
      while (used.has(candidate)) {
        candidate = `${only.baseShort}(${n++})`;
      }
      assign(only.id, candidate);
      continue;
    }

    let maxTryLen = group[0]!.baseShort.length + 1;
    for (const m of group) maxTryLen = Math.max(maxTryLen, Math.min(32, m.stem.length));
    let extended = false;
    for (let len = group[0]!.baseShort.length + 1; len <= maxTryLen; len++) {
      if (group.some((m) => m.stem.length < len)) break;
      const candidates = group.map((m) => m.stem.slice(0, len));
      if (new Set(candidates).size === candidates.length && candidates.every((c) => !used.has(c))) {
        group.forEach((m, i) => assign(m.id, candidates[i]!));
        extended = true;
        break;
      }
    }
    if (extended) continue;

    for (const m of group) {
      if (result.has(m.id)) continue;
      let candidate = m.baseShort;
      let n = 2;
      while (used.has(candidate)) {
        candidate = `${m.baseShort}(${n++})`;
      }
      assign(m.id, candidate);
    }
  }
  return result;
}

export function formatCitationLabel(
  cite: Pick<Citation, 'kind' | 'page' | 'startSec' | 'paragraphIndex'>,
  multiSourceName?: string,
  opts?: { preShortened?: boolean },
): string {
  if (cite.kind === 'inferred') return '推断';
  const shortPrefix = multiSourceName
    ? opts?.preShortened
      ? multiSourceName
      : shortSourceLabel(multiSourceName)
    : undefined;
  if (cite.kind === 'pdf') {
    const p = cite.page ?? 1;
    return shortPrefix ? `${shortPrefix}·p${p}` : `pdf:p${p}`;
  }
  if (cite.kind === 'pptx') {
    const p = cite.page ?? 1;
    return shortPrefix ? `ppt:${shortPrefix}·p${p}` : `ppt:p${p}`;
  }
  if (cite.kind === 'transcript') {
    const ts = formatTimestamp(cite.startSec ?? 0);
    return shortPrefix ? `${shortPrefix}·${ts}` : `transcript:${ts}`;
  }
  const para = cite.paragraphIndex ?? 1;
  return shortPrefix ? `${shortPrefix}·§${para}` : `text:§${para}`;
}

export interface ParsedCitationLabel {
  kind: 'pdf' | 'pptx' | 'transcript' | 'text' | 'inferred';
  page?: number;
  startSec?: number;
  paragraphIndex?: number;
  sourcePrefix?: string;
}

export function parseCitationLabel(label: string): ParsedCitationLabel | null {
  const s = label.trim();
  if (s === '推断') return { kind: 'inferred' };
  const pptM = /^ppt:(?:(.+?)·)?p(\d+)$/i.exec(s);
  if (pptM) {
    const page = Number(pptM[2]);
    if (!Number.isInteger(page) || page < 1) return null;
    return pptM[1] ? { kind: 'pptx', page, sourcePrefix: pptM[1] } : { kind: 'pptx', page };
  }
  const pdfM = /^(?:(.+?)·|pdf:)p(\d+)$/i.exec(s);
  if (pdfM) {
    const page = Number(pdfM[2]);
    if (!Number.isInteger(page) || page < 1) return null;
    return pdfM[1] ? { kind: 'pdf', page, sourcePrefix: pdfM[1] } : { kind: 'pdf', page };
  }
  const trM = /^(?:(.+?)·|transcript:)(\d{1,2}:\d{2}(?::\d{2})?)$/i.exec(s);
  if (trM) {
    const sec = parseTimestamp(trM[2]!);
    if (sec !== null) return { kind: 'transcript', startSec: sec, sourcePrefix: trM[1] };
  }
  const txtM = /^(?:(.+?)·|text:)§(\d+)$/i.exec(s);
  if (txtM) {
    const paragraphIndex = Number(txtM[2]);
    if (!Number.isInteger(paragraphIndex) || paragraphIndex < 1) return null;
    return { kind: 'text', paragraphIndex, sourcePrefix: txtM[1] };
  }
  return null;
}
