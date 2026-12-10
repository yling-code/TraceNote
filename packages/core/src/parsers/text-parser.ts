import type { Segment, SourceKind } from '../types/schemas.js';
import { parseTimestamp } from '../utils/citation-format.js';

export interface ParsedTextResult {
  segments: Segment[];
  hasTimestamps: boolean;
  durationSec?: number;
  paragraphCount: number;
  charCount: number;
}

const SRT_TIME_RE = /^(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)/;
const PASTED_TS_RE = /^(?:(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?)\s+|(?:[\u4e00-\u9fffA-Za-z0-9_·-]{1,16}\s+(\d{1,2}:\d{2}(?::\d{2})?))(?:\s+|$))(.*)$/;
const PURE_TS_RE = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?$/;
const CN_HEADING_RE = /^(?:第[一二三四五六七八九十百0-9]+[章讲节回篇]|Chapter\s+\d+|Lecture\s+\d+)/;

const countChars = (segs: Segment[]) => segs.reduce((a, s) => a + s.text.replace(/\s+/g, '').length, 0);

function parseSrtOrVtt(raw: string, sourceId: string): ParsedTextResult {
  const blocks = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const segments: Segment[] = [];
  let maxEnd = 0;

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length || lines[0]!.startsWith('WEBVTT') || lines[0]!.startsWith('NOTE')) continue;
    const tIdx = lines.findIndex((l) => SRT_TIME_RE.test(l));
    if (tIdx === -1) continue;
    const m = SRT_TIME_RE.exec(lines[tIdx]!);
    const startSec = m ? parseTimestamp(m[1]!) : null;
    const endSec = m ? parseTimestamp(m[2]!) : null;
    if (startSec === null || endSec === null) continue;
    const text = lines.slice(tIdx + 1).join(' ').replace(/<[^>]+>|\{\\[^}]+\}/g, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    maxEnd = Math.max(maxEnd, endSec);
    segments.push({
      id: `seg_${sourceId}_t${String(segments.length + 1).padStart(4, '0')}`,
      sourceId, kind: 'transcript_cue', index: segments.length, text, startSec, endSec,
    });
  }
  return { segments, hasTimestamps: true, durationSec: maxEnd, paragraphCount: segments.length, charCount: countChars(segments) };
}

function tryParseTimestampedPasted(raw: string, sourceId: string): ParsedTextResult | null {
  const cues: Array<{ startSec: number; lines: string[] }> = [];
  let cur: { startSec: number; lines: string[] } | null = null;

  for (const rawLine of raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const pure = PURE_TS_RE.exec(line);
    const inl = pure ? null : PASTED_TS_RE.exec(line);
    const tsStr = pure?.[1] ?? inl?.[1] ?? inl?.[2];
    const sec = tsStr ? parseTimestamp(tsStr) : null;
    if (sec !== null) {
      if (cur && cur.lines.length) cues.push(cur);
      const body = (inl?.[3] ?? '').trim();
      cur = { startSec: sec, lines: body ? [body] : [] };
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  if (cur && cur.lines.length) cues.push(cur);
  if (cues.length < 2) return null;

  const segments: Segment[] = cues.map((c, idx) => {
    const next = cues[idx + 1]?.startSec;
    return {
      id: `seg_${sourceId}_t${String(idx + 1).padStart(4, '0')}`,
      sourceId, kind: 'transcript_cue', index: idx,
      text: c.lines.join(' ').replace(/\s+/g, ' ').trim(),
      startSec: c.startSec, endSec: next !== undefined && next > c.startSec ? next : c.startSec + 15,
    };
  });
  return {
    segments, hasTimestamps: true, durationSec: segments[segments.length - 1]?.endSec ?? 0,
    paragraphCount: segments.length, charCount: countChars(segments),
  };
}

function parsePlainOrMarkdown(raw: string, sourceId: string): ParsedTextResult {
  const blocks: string[] = [];
  let buf: string[] = [];
  const flush = () => { if (buf.length) { blocks.push(buf.join('\n').trim()); buf = []; } };

  for (const rawLine of raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line) { flush(); continue; }
    if (/^#{1,3}\s+/.test(line)) { flush(); blocks.push(line); continue; }
    buf.push(line);
  }
  flush();

  const segments: Segment[] = blocks.map((block, idx) => {
    const md = /^#{1,3}\s+(.+)$/.exec(block);
    const headingCandidates = md ? [md[1]!.trim()] : CN_HEADING_RE.test(block) && block.length <= 64 ? [block] : undefined;
    return {
      id: `seg_${sourceId}_p${idx + 1}`, sourceId, kind: 'text_paragraph', index: idx,
      text: md ? md[1]!.trim() : block, paragraphIndex: idx + 1, headingCandidates,
    };
  });
  return { segments, hasTimestamps: false, paragraphCount: segments.length, charCount: countChars(segments) };
}

export function parseTextContent(raw: string, kind: Exclude<SourceKind, 'pdf'>, sourceId: string): ParsedTextResult {
  if (kind === 'srt' || kind === 'vtt') {
    const parsed = parseSrtOrVtt(raw, sourceId);
    if (parsed.segments.length > 0) return parsed;
  }
  if (kind === 'pasted_text' || kind === 'txt') {
    if (raw.includes('-->')) {
      const srt = parseSrtOrVtt(raw, sourceId);
      if (srt.segments.length > 0) return srt;
    }
    const pasted = tryParseTimestampedPasted(raw, sourceId);
    if (pasted) return pasted;
  }
  return parsePlainOrMarkdown(raw, sourceId);
}
