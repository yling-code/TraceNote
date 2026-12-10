import { ALIGNMENT_THRESHOLDS } from '../types/constants.js';
import type { AlignmentEvidence, Chapter, Segment, Source } from '../types/schemas.js';
import { formatTimestamp } from '../utils/citation-format.js';
import { extractTokens, selectDistinctKeywords } from '../utils/text-utils.js';

interface TranscriptWindow {
  sourceId: string; segments: Segment[]; text: string; tokens: Set<string>;
}
interface ChapterProfile {
  chapter: Chapter; coreTitle: string; titleTokens: Set<string>;
  topKeywords: Array<{ token: string; idf: number }>; totalTopIdf: number;
}

const stripPrefix = (t: string) =>
  t.replace(/^(?:第[一二三四五六七八九十百0-9]+[章讲节回篇]\s*[:：\-·.]?\s*|Chapter\s+\d+\s*[:：\-·.]?\s*|\d+(?:\.\d+)*\s+)/i, '').trim();

function buildWindows(sources: Source[], segsBySource: Map<string, Segment[]>): TranscriptWindow[] {
  const out: TranscriptWindow[] = [];
  for (const src of [...sources].filter((s) => s.kind !== 'pdf').sort((a, b) => a.order - b.order)) {
    const segs = segsBySource.get(src.id) ?? [];
    let cur: Segment[] = [], chars = 0, start = segs[0]?.startSec ?? 0;
    const flush = () => {
      if (!cur.length) return;
      const text = cur.map((s) => s.text).join(' ');
      out.push({ sourceId: src.id, segments: cur, text, tokens: new Set(extractTokens(text)) });
      cur = []; chars = 0;
    };
    for (const seg of segs) {
      const len = seg.text.replace(/\s+/g, '').length;
      if (cur.length >= 2 && (chars + len > 480 || (seg.startSec !== undefined && seg.startSec - start >= 75))) {
        flush(); start = seg.startSec ?? 0;
      }
      if (!cur.length) start = seg.startSec ?? 0;
      cur.push(seg); chars += len;
    }
    flush();
  }
  return out;
}

function buildProfiles(chapters: Chapter[], segMap: Map<string, Segment>): ChapterProfile[] {
  const chToks = chapters.map((ch) =>
    extractTokens(`${ch.title} ${ch.parentTitle ?? ''} ${ch.pdfSegmentIds.map((id) => segMap.get(id)?.text ?? '').join('\n')}`),
  );
  const df = new Map<string, number>();
  for (const toks of chToks) for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1);
  const N = Math.max(1, chapters.length);

  return chapters.map((ch, i) => {
    const tf = new Map<string, number>();
    for (const t of chToks[i]!) tf.set(t, (tf.get(t) ?? 0) + 1);
    const coreTitle = stripPrefix(ch.title);
    const titleTokens = new Set(extractTokens(coreTitle || ch.title));
    const scored = [...tf.entries()]
      .map(([token, cnt]) => {
        const idf = Math.log((N + 1.5) / ((df.get(token) ?? 1) + 0.5)) + 0.35;
        return { token, idf, w: (1 + Math.log(cnt)) * idf * (titleTokens.has(token) ? 1.8 : 1) };
      })
      .sort((a, b) => b.w - a.w);

    const topKeywords: Array<{ token: string; idf: number }> = [];
    for (const it of scored) {
      if (topKeywords.some((p) => p.token.includes(it.token) || it.token.includes(p.token))) continue;
      topKeywords.push({ token: it.token, idf: it.idf });
      if (topKeywords.length >= 24) break;
    }
    return {
      chapter: ch, coreTitle, titleTokens, topKeywords,
      totalTopIdf: Math.max(1, topKeywords.slice(0, 8).reduce((a, k) => a + k.idf, 0)),
    };
  });
}

function scorePair(p: ChapterProfile, w: TranscriptWindow) {
  const lower = w.text.toLowerCase();
  let titleHits = 0;
  for (const t of p.titleTokens) if (w.tokens.has(t)) titleHits++;
  const titleMatched =
    (p.coreTitle.length >= 2 && lower.includes(p.coreTitle.toLowerCase())) ||
    (p.titleTokens.size >= 2 && titleHits / p.titleTokens.size >= 0.65);

  const matched: string[] = [];
  let idfSum = 0;
  for (const kw of p.topKeywords) {
    if (w.tokens.has(kw.token) || lower.includes(kw.token)) { matched.push(kw.token); idfSum += kw.idf; }
  }
  const matchedKeywords = selectDistinctKeywords(matched, 8);
  const score = Math.min(1, Number(((titleMatched ? 0.42 : 0) + Math.min(1, idfSum / p.totalTopIdf) * 0.72).toFixed(3)));
  const eligible =
    score >= ALIGNMENT_THRESHOLDS.minScore &&
    (titleMatched || matchedKeywords.length >= ALIGNMENT_THRESHOLDS.minMatchedKeywords);
  return { score, titleMatched, matchedKeywords, eligible };
}

export function alignChaptersWithTranscripts(params: {
  chapters: Chapter[]; sources: Source[]; segmentsBySource: Map<string, Segment[]>;
}): Chapter[] {
  const hasPdf = params.sources.some((s) => s.kind === 'pdf');
  const hasTr = params.sources.some((s) => s.kind !== 'pdf');
  if (!hasPdf || !hasTr || !params.chapters.length) return params.chapters.map((c) => ({ ...c, alignment: null }));

  const segMap = new Map<string, Segment>();
  for (const segs of params.segmentsBySource.values()) for (const s of segs) segMap.set(s.id, s);
  const windows = buildWindows(params.sources, params.segmentsBySource);
  if (!windows.length) return params.chapters.map((c) => ({ ...c, alignment: null }));

  const profiles = buildProfiles(params.chapters, segMap);
  const W = windows.length, C = profiles.length;
  const mat = windows.map((win) => profiles.map((prof) => scorePair(prof, win)));

  const dp = Array.from({ length: W }, () => Array<number>(C).fill(0));
  const back = Array.from({ length: W }, () => Array.from({ length: C }, () => ({ assigned: false, prevC: 0 })));

  for (let w = 0; w < W; w++) {
    for (let c = 0; c < C; c++) {
      let best = w > 0 ? dp[w - 1]![c]! : 0, assigned = false, prevC = c;
      if (c > 0 && dp[w]![c - 1]! > best) { best = dp[w]![c - 1]!; prevC = c - 1; }
      if (mat[w]![c]!.eligible) {
        const cand = (w > 0 ? dp[w - 1]![c]! : 0) + mat[w]![c]!.score;
        if (cand > best) { best = cand; assigned = true; prevC = c; }
      }
      dp[w]![c] = best;
      back[w]![c] = { assigned, prevC };
    }
  }

  const byCh: TranscriptWindow[][] = Array.from({ length: C }, () => []);
  for (let w = W - 1, c = C - 1; w >= 0 && c >= 0; ) {
    const step = back[w]![c]!;
    if (step.assigned) { byCh[c]!.push(windows[w]!); w--; }
    else if (step.prevC < c) c = step.prevC;
    else w--;
  }

  return profiles.map((prof, idx) => {
    const wins = byCh[idx]!.reverse();
    if (!wins.length) return { ...prof.chapter, transcriptSegmentIds: [], alignment: null };
    const segs = wins.flatMap((w) => w.segments);
    const text = wins.map((w) => w.text).join(' ');
    const finalScore = scorePair(prof, { sourceId: wins[0]!.sourceId, segments: segs, text, tokens: new Set(extractTokens(text)) });
    if (!finalScore.eligible) return { ...prof.chapter, transcriptSegmentIds: [], alignment: null };

    const first = segs[0]!, last = segs[segs.length - 1]!;
    const timeRange = first.startSec !== undefined ? { startSec: first.startSec, endSec: last.endSec ?? last.startSec ?? first.startSec } : undefined;
    const paragraphRange = first.paragraphIndex !== undefined ? { start: first.paragraphIndex, end: last.paragraphIndex ?? first.paragraphIndex } : undefined;
    const rangeDesc = timeRange
      ? `覆盖 ${formatTimestamp(timeRange.startSec)}–${formatTimestamp(timeRange.endSec)}`
      : paragraphRange ? `覆盖段落 §${paragraphRange.start}–§${paragraphRange.end}` : `覆盖 ${segs.length} 条片段`;
    const kws = finalScore.matchedKeywords.slice(0, 5).join('、');
    const alignment: AlignmentEvidence = {
      matchedKeywords: finalScore.matchedKeywords, titleMatched: finalScore.titleMatched, score: finalScore.score,
      timeRange, paragraphRange, segmentIds: segs.map((s) => s.id),
      reason: `${finalScore.titleMatched ? '命中章节标题' : '关键词对齐'}${kws ? `（${kws}）` : ''}，${rangeDesc}（综合分 ${finalScore.score.toFixed(2)}）`,
    };
    return { ...prof.chapter, transcriptSourceId: wins[0]!.sourceId, transcriptSegmentIds: alignment.segmentIds, alignment };
  });
}
