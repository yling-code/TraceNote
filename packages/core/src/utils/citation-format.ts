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

export function formatCitationLabel(
  cite: Pick<Citation, 'kind' | 'page' | 'startSec' | 'paragraphIndex'>,
  multiSourceName?: string,
): string {
  if (cite.kind === 'inferred') return '推断';
  if (cite.kind === 'pdf') {
    const p = cite.page ?? 1;
    return multiSourceName ? `${shortSourceLabel(multiSourceName)}·p${p}` : `pdf:p${p}`;
  }
  if (cite.kind === 'transcript') {
    const ts = formatTimestamp(cite.startSec ?? 0);
    return multiSourceName ? `${shortSourceLabel(multiSourceName)}·${ts}` : `transcript:${ts}`;
  }
  const para = cite.paragraphIndex ?? 1;
  return multiSourceName ? `${shortSourceLabel(multiSourceName)}·§${para}` : `text:§${para}`;
}

export interface ParsedCitationLabel {
  kind: 'pdf' | 'transcript' | 'text' | 'inferred';
  page?: number;
  startSec?: number;
  paragraphIndex?: number;
  sourcePrefix?: string;
}

export function parseCitationLabel(label: string): ParsedCitationLabel | null {
  const s = label.trim();
  if (s === '推断') return { kind: 'inferred' };
  const pdfM = /^(?:(.+?)·|pdf:)p(\d+)$/i.exec(s);
  if (pdfM) return { kind: 'pdf', page: Number(pdfM[2]), sourcePrefix: pdfM[1] };
  const trM = /^(?:(.+?)·|transcript:)(\d{1,2}:\d{2}(?::\d{2})?)$/i.exec(s);
  if (trM) {
    const sec = parseTimestamp(trM[2]!);
    if (sec !== null) return { kind: 'transcript', startSec: sec, sourcePrefix: trM[1] };
  }
  const txtM = /^(?:(.+?)·|text:)§(\d+)$/i.exec(s);
  if (txtM) return { kind: 'text', paragraphIndex: Number(txtM[2]), sourcePrefix: txtM[1] };
  return null;
}
