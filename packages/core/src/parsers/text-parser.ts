import type { Segment, SourceKind } from '../types/schemas.js';
import { parseTimestamp } from '../utils/citation-format.js';

export interface ParsedTextResult {
  segments: Segment[];
  hasTimestamps: boolean;
  durationSec?: number;
  paragraphCount: number;
  charCount: number;
}

const SRT_TIME_RE =
  /^(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)/;
const PASTED_TS_RE =
  /^(?:(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?)\s+|(?:[\u4e00-\u9fffA-Za-z0-9_·-]{1,16}\s+(\d{1,2}:\d{2}(?::\d{2})?))(?:\s+|$))(.*)$/;
const PURE_TS_RE = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?$/;
const CN_HEADING_RE = /^(?:第[一二三四五六七八九十百0-9]+[章讲节回篇]|Chapter\s+\d+|Lecture\s+\d+)/;

const countChars = (segs: Segment[]) =>
  segs.reduce((a, s) => a + s.text.replace(/\s+/g, '').length, 0);

function parseSrtOrVtt(raw: string, sourceId: string): ParsedTextResult {
  const rawLines = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const segments: Segment[] = [];
  let maxEnd = 0;
  let cur: { startSec: number; endSec: number; lines: string[] } | null = null;

  const flush = () => {
    if (!cur) return;
    const text = cur.lines
      .join(' ')
      .replace(/<[^>]+>|\{\\[^}]+\}/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) {
      maxEnd = Math.max(maxEnd, cur.endSec);
      segments.push({
        id: `seg_${sourceId}_t${String(segments.length + 1).padStart(4, '0')}`,
        sourceId,
        kind: 'transcript_cue',
        index: segments.length,
        text,
        startSec: cur.startSec,
        endSec: cur.endSec,
      });
    }
    cur = null;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!.trim();
    if (!line) {
      flush();
      continue;
    }
    if (!cur && (line.startsWith('WEBVTT') || line.startsWith('NOTE'))) continue;
    const m = SRT_TIME_RE.exec(line);
    if (m) {
      flush();
      const startSec = parseTimestamp(m[1]!);
      const endSec = parseTimestamp(m[2]!);
      if (startSec !== null && endSec !== null) cur = { startSec, endSec, lines: [] };
      continue;
    }
    // Skip standalone numeric SRT cue index directly preceding a timestamp line
    if (/^\d+$/.test(line) && SRT_TIME_RE.test((rawLines[i + 1] ?? '').trim())) {
      flush();
      continue;
    }
    if (cur) cur.lines.push(line);
  }
  flush();

  return {
    segments,
    hasTimestamps: true,
    durationSec: maxEnd,
    paragraphCount: segments.length,
    charCount: countChars(segments),
  };
}

function tryParseTimestampedPasted(raw: string, sourceId: string): ParsedTextResult | null {
  const cues: Array<{ startSec: number; lines: string[] }> = [];
  const leading: string[] = [];
  let cur: { startSec: number; lines: string[] } | null = null;

  for (const rawLine of raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const pure = PURE_TS_RE.exec(line);
    const inl = pure ? null : PASTED_TS_RE.exec(line);
    const tsStr = pure?.[1] ?? inl?.[1] ?? inl?.[2];
    const sec = tsStr ? parseTimestamp(tsStr) : null;
    if (sec !== null) {
      if (!cur && leading.length) {
        cues.push({ startSec: 0, lines: [...leading] });
        leading.length = 0;
      }
      if (cur && cur.lines.length) cues.push(cur);
      const body = (inl?.[3] ?? '').trim();
      cur = { startSec: sec, lines: body ? [body] : [] };
    } else if (cur) {
      cur.lines.push(line);
    } else {
      leading.push(line);
    }
  }
  if (cur && cur.lines.length) cues.push(cur);
  const tsCount = cues.filter((c, i) => i > 0 || c.startSec > 0 || leading.length === 0).length;
  if (cues.length < 2 || tsCount < 2) return null;

  const segments: Segment[] = cues.map((c, idx) => {
    const next = cues[idx + 1]?.startSec;
    return {
      id: `seg_${sourceId}_t${String(idx + 1).padStart(4, '0')}`,
      sourceId,
      kind: 'transcript_cue',
      index: idx,
      text: c.lines.join(' ').replace(/\s+/g, ' ').trim(),
      startSec: c.startSec,
      endSec: next !== undefined && next > c.startSec ? next : c.startSec + 15,
    };
  });
  return {
    segments,
    hasTimestamps: true,
    durationSec: segments[segments.length - 1]?.endSec ?? 0,
    paragraphCount: segments.length,
    charCount: countChars(segments),
  };
}

function parsePlainOrMarkdown(raw: string, sourceId: string): ParsedTextResult {
  const blocks: Array<{ text: string; mdHeading?: string }> = [];
  let buf: string[] = [];
  let inFence = false;
  const flush = () => {
    if (buf.length) {
      blocks.push({ text: buf.join('\n').trim() });
      buf = [];
    }
  };

  for (const rawLine of raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')) {
    const line = rawLine.trim();
    if (/^(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      buf.push(rawLine);
      continue;
    }
    if (inFence) {
      buf.push(rawLine);
      continue;
    }
    if (!line) {
      flush();
      continue;
    }
    const h = /^(#{1,2})\s+(.+)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ text: h[2]!.trim(), mdHeading: h[2]!.trim() });
      continue;
    }
    buf.push(line);
  }
  flush();

  const segments: Segment[] = blocks.map((b, idx) => {
    const headingCandidates = b.mdHeading
      ? [b.mdHeading]
      : CN_HEADING_RE.test(b.text) && b.text.length <= 64
        ? [b.text]
        : undefined;
    return {
      id: `seg_${sourceId}_p${idx + 1}`,
      sourceId,
      kind: 'text_paragraph',
      index: idx,
      text: b.text,
      paragraphIndex: idx + 1,
      headingCandidates,
    };
  });
  return {
    segments,
    hasTimestamps: false,
    paragraphCount: segments.length,
    charCount: countChars(segments),
  };
}

export function parseTextContent(
  raw: string,
  kind: Exclude<SourceKind, 'pdf' | 'pptx'>,
  sourceId: string,
): ParsedTextResult {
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
