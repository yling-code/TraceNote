import { ALIGNMENT_THRESHOLDS } from '../types/constants.js';
import type { AlignmentEvidence, Chapter, Segment, Source } from '../types/schemas.js';
import { isCoursewareSourceKind } from '../utils/chapter-groups.js';
import { formatTimestamp } from '../utils/citation-format.js';
import { extractTokens, selectDistinctKeywords } from '../utils/text-utils.js';

interface TranscriptWindow {
  sourceId: string;
  segments: Segment[];
  text: string;
  tokens: Set<string>;
}
interface ChapterProfile {
  chapter: Chapter;
  coreTitle: string;
  titleTokens: Set<string>;
  topKeywords: Array<{ token: string; idf: number }>;
  totalTopIdf: number;
}

const ASCII_WORD_RE = /^[a-z0-9_]+$/;
const MAX_CLUSTER_GAP_SEC = 600;

const stripPrefix = (t: string) =>
  t
    .replace(
      /^(?:第[一二三四五六七八九十百0-9]+[章讲节回篇]\s*[:：\-·.]?\s*|Chapter\s+\d+\s*[:：\-·.]?\s*|\d+(?:\.\d+)*\s+)/i,
      '',
    )
    .trim();

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function buildWindows(sources: Source[], segsBySource: Map<string, Segment[]>): TranscriptWindow[] {
  const out: TranscriptWindow[] = [];
  for (const src of [...sources]
    .filter((s) => !isCoursewareSourceKind(s.kind))
    .sort((a, b) => a.order - b.order)) {
    const segs = segsBySource.get(src.id) ?? [];
    let cur: Segment[] = [];
    let chars = 0;
    let start = segs[0]?.startSec ?? 0;
    const flush = () => {
      if (!cur.length) return;
      const text = cur.map((s) => s.text).join(' ');
      out.push({ sourceId: src.id, segments: cur, text, tokens: new Set(extractTokens(text)) });
      cur = [];
      chars = 0;
    };
    for (const seg of segs) {
      const len = seg.text.replace(/\s+/g, '').length;
      if (
        cur.length >= 2 &&
        (chars + len > 480 || (seg.startSec !== undefined && seg.startSec - start >= 75))
      ) {
        flush();
        start = seg.startSec ?? 0;
      }
      if (!cur.length) start = seg.startSec ?? 0;
      cur.push(seg);
      chars += len;
    }
    flush();
  }
  return out;
}

function buildProfiles(chapters: Chapter[], segMap: Map<string, Segment>): ChapterProfile[] {
  const chToks = chapters.map((ch) =>
    extractTokens(
      `${ch.title} ${ch.parentTitle ?? ''} ${ch.pdfSegmentIds.map((id) => segMap.get(id)?.text ?? '').join('\n')}`,
    ),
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
        const idf = N === 1 ? 1 : Math.log((N + 1) / ((df.get(token) ?? 1) + 0.5));
        const lenBoost = token.length >= 3 ? 1.15 : 1;
        return {
          token,
          idf: Math.max(0.05, idf),
          w:
            (1 + Math.log(cnt)) *
            Math.max(0.05, idf) *
            lenBoost *
            (titleTokens.has(token) ? 1.8 : 1),
        };
      })
      .sort((a, b) => b.w - a.w || b.token.length - a.token.length);

    // Keep higher-weight terms while upgrading shorter substrings to longer domain phrases
    // and suppressing shifted CJK 4-gram shingles that share >= 3 consecutive characters.
    const sharesCjkShingle = (a: string, b: string) => {
      if (
        a.length < 3 ||
        b.length < 3 ||
        !/[\u4e00-\u9fff]/.test(a) ||
        !/[\u4e00-\u9fff]/.test(b)
      ) {
        return false;
      }
      for (let k = 0; k <= a.length - 3; k++) {
        if (b.includes(a.slice(k, k + 3))) return true;
      }
      return false;
    };
    const distinct: Array<{ token: string; idf: number; w: number }> = [];
    for (const it of scored) {
      if (distinct.some((p) => p.token.includes(it.token))) continue;
      const subIdx = distinct.findIndex((p) => it.token.includes(p.token));
      if (subIdx !== -1) {
        if (it.w >= distinct[subIdx]!.w * 0.65) distinct[subIdx] = it;
        continue;
      }
      if (distinct.some((p) => sharesCjkShingle(p.token, it.token))) continue;
      distinct.push(it);
      if (distinct.length >= 40) break;
    }
    const topKeywords = distinct
      .sort((a, b) => b.w - a.w)
      .map(({ token, idf }) => ({ token, idf }));

    return {
      chapter: ch,
      coreTitle,
      titleTokens,
      topKeywords,
      totalTopIdf: Math.max(
        1,
        topKeywords.slice(0, 8).reduce((a, k) => a + k.idf, 0),
      ),
    };
  });
}

function matchesTitle(coreTitle: string, lowerText: string): boolean {
  if (coreTitle.length < 2) return false;
  const low = coreTitle.toLowerCase();
  if (/^[a-z0-9_\s-]+$/i.test(low)) {
    return new RegExp(`\\b${escapeRegExp(low)}\\b`, 'i').test(lowerText);
  }
  return lowerText.includes(low);
}

function scorePair(p: ChapterProfile, w: TranscriptWindow) {
  const lower = w.text.toLowerCase();
  let titleHits = 0;
  for (const t of p.titleTokens) if (w.tokens.has(t)) titleHits++;
  const titleMatched =
    matchesTitle(p.coreTitle, lower) ||
    (p.titleTokens.size >= 2 && titleHits / p.titleTokens.size >= 0.65);

  const matched: string[] = [];
  let idfSum = 0;
  for (const kw of p.topKeywords) {
    const hit =
      w.tokens.has(kw.token) ||
      (!ASCII_WORD_RE.test(kw.token) && !kw.token.startsWith('\\') && lower.includes(kw.token));
    if (hit) {
      matched.push(kw.token);
      idfSum += kw.idf;
    }
  }
  const matchedKeywords = selectDistinctKeywords(matched, 8);
  const score = Math.min(
    1,
    Number(((titleMatched ? 0.42 : 0) + Math.min(1, idfSum / p.totalTopIdf) * 0.72).toFixed(3)),
  );
  const eligible =
    score >= ALIGNMENT_THRESHOLDS.minScore &&
    (titleMatched || matchedKeywords.length >= ALIGNMENT_THRESHOLDS.minMatchedKeywords);
  return { score, titleMatched, matchedKeywords, eligible };
}

function selectCoherentCluster(wins: TranscriptWindow[], prof: ChapterProfile): TranscriptWindow[] {
  if (wins.length <= 1) return wins;
  const clusters: TranscriptWindow[][] = [];
  let cur: TranscriptWindow[] = [wins[0]!];
  for (let i = 1; i < wins.length; i++) {
    const prev = cur[cur.length - 1]!;
    const next = wins[i]!;
    const prevEnd = prev.segments[prev.segments.length - 1]?.endSec ?? prev.segments[0]?.startSec;
    const nextStart = next.segments[0]?.startSec;
    const sameSource = prev.sourceId === next.sourceId;
    const badGap =
      prevEnd !== undefined &&
      nextStart !== undefined &&
      (nextStart < prevEnd - 30 || nextStart - prevEnd > MAX_CLUSTER_GAP_SEC);
    if (!sameSource || badGap) {
      clusters.push(cur);
      cur = [next];
    } else {
      cur.push(next);
    }
  }
  clusters.push(cur);
  if (clusters.length === 1) return clusters[0]!;

  let bestCluster = clusters[0]!;
  let bestVal = -1;
  for (const cl of clusters) {
    const val = cl.reduce((sum, w) => sum + scorePair(prof, w).score, 0);
    if (val > bestVal) {
      bestVal = val;
      bestCluster = cl;
    }
  }
  return bestCluster;
}

export function alignChaptersWithTranscripts(params: {
  chapters: Chapter[];
  sources: Source[];
  segmentsBySource: Map<string, Segment[]>;
}): Chapter[] {
  const hasPdf = params.sources.some((s) => isCoursewareSourceKind(s.kind));
  const hasTr = params.sources.some((s) => !isCoursewareSourceKind(s.kind));
  if (!hasPdf || !hasTr || !params.chapters.length) {
    return params.chapters.map((c) => ({ ...c, alignment: null }));
  }

  const segMap = new Map<string, Segment>();
  for (const segs of params.segmentsBySource.values()) {
    for (const s of segs) segMap.set(s.id, s);
  }
  const windows = buildWindows(params.sources, params.segmentsBySource);
  if (!windows.length) return params.chapters.map((c) => ({ ...c, alignment: null }));

  const profiles = buildProfiles(params.chapters, segMap);
  const W = windows.length;
  const C = profiles.length;
  const mat = windows.map((win) => profiles.map((prof) => scorePair(prof, win)));

  const dp = Array.from({ length: W }, () => Array<number>(C).fill(0));
  const back = Array.from({ length: W }, () =>
    Array.from({ length: C }, () => ({ assigned: false, prevC: 0 })),
  );

  for (let w = 0; w < W; w++) {
    for (let c = 0; c < C; c++) {
      let best = w > 0 ? dp[w - 1]![c]! : 0;
      let assigned = false;
      let prevC = c;
      if (c > 0 && dp[w]![c - 1]! > best) {
        best = dp[w]![c - 1]!;
        prevC = c - 1;
      }
      if (mat[w]![c]!.eligible) {
        const cand = (w > 0 ? dp[w - 1]![c]! : 0) + mat[w]![c]!.score;
        if (cand > best) {
          best = cand;
          assigned = true;
          prevC = c;
        }
      }
      dp[w]![c] = best;
      back[w]![c] = { assigned, prevC };
    }
  }

  const byCh: TranscriptWindow[][] = Array.from({ length: C }, () => []);
  for (let w = W - 1, c = C - 1; w >= 0 && c >= 0;) {
    const step = back[w]![c]!;
    if (step.assigned) {
      byCh[c]!.push(windows[w]!);
      w--;
    } else if (step.prevC < c) {
      c = step.prevC;
    } else {
      w--;
    }
  }

  return profiles.map((prof, idx) => {
    const rawWins = byCh[idx]!.reverse();
    if (!rawWins.length) return { ...prof.chapter, transcriptSegmentIds: [], alignment: null };
    const wins = selectCoherentCluster(rawWins, prof);
    const segs = wins.flatMap((w) => w.segments);
    const text = wins.map((w) => w.text).join(' ');
    const finalScore = scorePair(prof, {
      sourceId: wins[0]!.sourceId,
      segments: segs,
      text,
      tokens: new Set(extractTokens(text)),
    });
    if (!finalScore.eligible) return { ...prof.chapter, transcriptSegmentIds: [], alignment: null };

    const first = segs[0]!;
    const last = segs[segs.length - 1]!;
    const timeRange =
      first.startSec !== undefined
        ? {
            startSec: first.startSec,
            endSec: Math.max(first.startSec, last.endSec ?? last.startSec ?? first.startSec),
          }
        : undefined;
    const paragraphRange =
      first.paragraphIndex !== undefined
        ? {
            start: first.paragraphIndex,
            end: Math.max(first.paragraphIndex, last.paragraphIndex ?? first.paragraphIndex),
          }
        : undefined;
    const rangeDesc = timeRange
      ? `覆盖 ${formatTimestamp(timeRange.startSec)}–${formatTimestamp(timeRange.endSec)}`
      : paragraphRange
        ? `覆盖段落 §${paragraphRange.start}–§${paragraphRange.end}`
        : `覆盖 ${segs.length} 条片段`;
    const kws = finalScore.matchedKeywords.slice(0, 5).join('、');
    const alignment: AlignmentEvidence = {
      matchedKeywords: finalScore.matchedKeywords,
      titleMatched: finalScore.titleMatched,
      score: finalScore.score,
      timeRange,
      paragraphRange,
      segmentIds: segs.map((s) => s.id),
      reason: `${finalScore.titleMatched ? '命中章节标题' : '关键词对齐'}${kws ? `（${kws}）` : ''}，${rangeDesc}（综合分 ${finalScore.score.toFixed(2)}）`,
    };
    const alignedChars = segs.reduce((sum, s) => sum + s.text.replace(/\s+/g, '').length, 0);
    return {
      ...prof.chapter,
      transcriptSourceId: wins[0]!.sourceId,
      transcriptSegmentIds: alignment.segmentIds,
      alignment,
      charCount: prof.chapter.charCount + alignedChars,
    };
  });
}
