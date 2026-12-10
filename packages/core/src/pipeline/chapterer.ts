import { CHAPTER_LIMITS } from '../types/constants.js';
import type {
  Chapter,
  PdfOutlineItem,
  ScanPageWarning,
  Segment,
  Source,
} from '../types/schemas.js';
import { extractTokens, jaccardSimilarity, selectDistinctKeywords } from '../utils/text-utils.js';

interface DraftPdfChapter {
  sourceId: string;
  title: string;
  parentTitle?: string;
  level: number;
  origin: Chapter['origin'];
  pageStart: number;
  pageEnd: number;
}

const sumChars = (segs: Segment[]) =>
  segs.reduce((a, s) => a + s.text.replace(/\s+/g, '').length, 0);

function dedupByPage(items: PdfOutlineItem[]): PdfOutlineItem[] {
  const out: PdfOutlineItem[] = [];
  for (const it of [...items].sort((a, b) => a.page - b.page)) {
    if (!out.length || out[out.length - 1]!.page < it.page) out.push(it);
  }
  return out;
}

function splitOversized(
  draft: DraftPdfChapter,
  pageMap: Map<number, Segment>,
  subOutlines: PdfOutlineItem[],
  maxChars: number,
): DraftPdfChapter[] {
  const rangeChars = (s: number, e: number) => {
    let n = 0;
    for (let p = s; p <= e; p++) n += pageMap.get(p)?.text.replace(/\s+/g, '').length ?? 0;
    return n;
  };
  if (rangeChars(draft.pageStart, draft.pageEnd) <= maxChars || draft.pageStart >= draft.pageEnd) {
    return [draft];
  }

  const subs = dedupByPage(
    subOutlines.filter((o) => o.level >= 1 && o.page >= draft.pageStart && o.page <= draft.pageEnd),
  );
  if (subs.length >= 2) {
    const pieces: DraftPdfChapter[] = [];
    if (subs[0]!.page > draft.pageStart) {
      pieces.push({
        ...draft,
        title: `${draft.title}（导引）`,
        parentTitle: draft.title,
        level: 1,
        pageEnd: subs[0]!.page - 1,
      });
    }
    for (let i = 0; i < subs.length; i++) {
      const start = subs[i]!.page;
      const end = i + 1 < subs.length ? subs[i + 1]!.page - 1 : draft.pageEnd;
      if (start <= end) {
        pieces.push({
          ...draft,
          title: subs[i]!.title,
          parentTitle: draft.title,
          level: 1,
          pageStart: start,
          pageEnd: end,
        });
      }
    }
    return pieces.flatMap((p) => splitOversized(p, pageMap, [], maxChars));
  }

  const out: DraftPdfChapter[] = [];
  let start = draft.pageStart;
  let cur = 0;
  let part = 1;
  for (let p = draft.pageStart; p <= draft.pageEnd; p++) {
    const c = pageMap.get(p)?.text.replace(/\s+/g, '').length ?? 0;
    if (cur > 0 && cur + c > maxChars) {
      out.push({
        ...draft,
        title: `${draft.title}（${part++}）`,
        parentTitle: draft.parentTitle ?? draft.title,
        level: 1,
        pageStart: start,
        pageEnd: p - 1,
      });
      start = p;
      cur = c;
    } else {
      cur += c;
    }
  }
  out.push({
    ...draft,
    title: out.length ? `${draft.title}（${part}）` : draft.title,
    parentTitle: out.length ? (draft.parentTitle ?? draft.title) : draft.parentTitle,
    level: out.length ? 1 : draft.level,
    pageStart: start,
    pageEnd: draft.pageEnd,
  });
  return out;
}

function chapterizePdf(source: Source, segments: Segment[], maxChars: number): DraftPdfChapter[] {
  const pageCount = source.pageCount ?? segments.length;
  if (!pageCount) return [];
  const pageMap = new Map(segments.filter((s) => s.page !== undefined).map((s) => [s.page!, s]));
  const outline = source.outline ?? [];
  const rawTops = dedupByPage(
    outline.filter((o) => o.level === 0 && o.page >= 1 && o.page <= pageCount),
  );
  const level1 = dedupByPage(
    outline.filter((o) => o.level === 1 && o.page >= 1 && o.page <= pageCount),
  );

  // If PDF wraps the entire book in a single level:0 root bookmark, fall back to level:1 chapters
  const useLevel1 = rawTops.length === 1 && level1.length >= 2;
  const tops = useLevel1 ? level1 : rawTops;
  const rootParentTitle = useLevel1 ? rawTops[0]!.title : undefined;

  let drafts: DraftPdfChapter[] = [];
  if (tops.length >= 1) {
    if (tops[0]!.page > 1) {
      let chars = 0;
      let hasScan = false;
      for (let p = 1; p < tops[0]!.page; p++) {
        chars += pageMap.get(p)?.text.replace(/\s+/g, '').length ?? 0;
        if (pageMap.get(p)?.pageKind === 'scanned') hasScan = true;
      }
      if (chars >= 400 || hasScan) {
        drafts.push({
          sourceId: source.id,
          title: '课程导言与目录概览',
          parentTitle: rootParentTitle,
          level: useLevel1 ? 1 : 0,
          origin: 'pdf_outline',
          pageStart: 1,
          pageEnd: tops[0]!.page - 1,
        });
      } else {
        tops[0] = { ...tops[0]!, page: 1 };
      }
    }
    for (let i = 0; i < tops.length; i++) {
      const end = i + 1 < tops.length ? tops[i + 1]!.page - 1 : pageCount;
      if (tops[i]!.page <= end) {
        drafts.push({
          sourceId: source.id,
          title: tops[i]!.title,
          parentTitle: rootParentTitle,
          level: useLevel1 ? 1 : 0,
          origin: 'pdf_outline',
          pageStart: tops[i]!.page,
          pageEnd: end,
        });
      }
    }
  } else {
    const starts: Array<{ page: number; title: string }> = [];
    for (const seg of segments) {
      if (!seg.page || !seg.headingCandidates?.length) continue;
      const best =
        seg.headingCandidates.find((h) =>
          /^(?:第[一二三四五六七八九十百0-9]+[章讲回篇]|Chapter\s+\d+|Lecture\s+\d+)/i.test(h),
        ) ?? seg.headingCandidates[0]!;
      if (!starts.length || seg.page > starts[starts.length - 1]!.page) {
        starts.push({ page: seg.page, title: best });
      }
    }
    if (starts.length >= 2) {
      if (starts[0]!.page > 1) starts[0] = { ...starts[0]!, page: 1 };
      for (let i = 0; i < starts.length; i++) {
        const end = i + 1 < starts.length ? starts[i + 1]!.page - 1 : pageCount;
        if (starts[i]!.page <= end) {
          drafts.push({
            sourceId: source.id,
            title: starts[i]!.title,
            level: 0,
            origin: 'pdf_heading',
            pageStart: starts[i]!.page,
            pageEnd: end,
          });
        }
      }
    } else {
      let idx = 1;
      for (let p = 1; p <= pageCount; p += CHAPTER_LIMITS.targetPdfPagesPerChunk) {
        const end = Math.min(pageCount, p + CHAPTER_LIMITS.targetPdfPagesPerChunk - 1);
        const first = pageMap.get(p)?.text.split('\n')[0]?.trim().slice(0, 28);
        drafts.push({
          sourceId: source.id,
          title: first && first.length >= 4 ? first : `第 ${idx} 节（p${p}-p${end}）`,
          level: 0,
          origin: 'semantic_chunk',
          pageStart: p,
          pageEnd: end,
        });
        idx++;
      }
    }
  }

  drafts = drafts.flatMap((d) => splitOversized(d, pageMap, useLevel1 ? [] : outline, maxChars));
  if (drafts.length > 1) {
    const merged: DraftPdfChapter[] = [];
    for (const d of drafts) {
      const segs = Array.from({ length: d.pageEnd - d.pageStart + 1 }, (_, k) =>
        pageMap.get(d.pageStart + k),
      ).filter((s): s is Segment => Boolean(s));
      const tiny =
        d.origin !== 'pdf_outline' &&
        d.pageStart === d.pageEnd &&
        sumChars(segs) < CHAPTER_LIMITS.minChapterChars &&
        !segs.some((s) => s.pageKind === 'scanned');
      if (merged.length && tiny) merged[merged.length - 1]!.pageEnd = d.pageEnd;
      else merged.push(d);
    }
    drafts = merged;
  }
  return drafts;
}

function splitTranscriptGroupByMaxChars(
  group: { title?: string; segs: Segment[] },
  maxChars: number,
): Array<{ title?: string; parentTitle?: string; level?: number; segs: Segment[] }> {
  if (sumChars(group.segs) <= maxChars || group.segs.length <= 1) return [group];
  const parts: Segment[][] = [];
  let cur: Segment[] = [];
  let curChars = 0;
  for (const seg of group.segs) {
    const len = seg.text.replace(/\s+/g, '').length;
    if (cur.length > 0 && curChars + len > maxChars) {
      parts.push(cur);
      cur = [seg];
      curChars = len;
    } else {
      cur.push(seg);
      curChars += len;
    }
  }
  if (cur.length) parts.push(cur);
  if (parts.length <= 1) return [group];
  return parts.map((segs, i) => ({
    title: group.title ? `${group.title}（${i + 1}）` : undefined,
    parentTitle: group.title,
    level: 1,
    segs,
  }));
}

function chapterizeTranscriptOnly(
  courseId: string,
  sources: Source[],
  segsBySource: Map<string, Segment[]>,
  maxChars: number,
): Chapter[] {
  const ordered = sources.flatMap((s) => segsBySource.get(s.id) ?? []);
  if (!ordered.length) return [];
  const headings = ordered
    .map((s, i) => (s.headingCandidates?.length ? i : -1))
    .filter((i) => i >= 0);
  let groups: Array<{ title?: string; parentTitle?: string; level?: number; segs: Segment[] }> = [];

  if (headings.length >= 2) {
    if (headings[0]! > 0) groups.push({ segs: ordered.slice(0, headings[0]!) });
    for (let i = 0; i < headings.length; i++) {
      const end = i + 1 < headings.length ? headings[i + 1]! : ordered.length;
      groups.push({
        title: ordered[headings[i]!]!.headingCandidates?.[0],
        segs: ordered.slice(headings[i]!, end),
      });
    }
    // Enforce minChapterChars merging for tiny heading fragments & maxChapterChars splitting
    const merged: typeof groups = [];
    for (const g of groups) {
      if (
        merged.length &&
        sumChars(g.segs) < CHAPTER_LIMITS.minChapterChars &&
        sumChars(merged[merged.length - 1]!.segs) + sumChars(g.segs) <= maxChars
      ) {
        merged[merged.length - 1]!.segs.push(...g.segs);
      } else {
        merged.push(g);
      }
    }
    groups = merged.flatMap((g) => splitTranscriptGroupByMaxChars(g, maxChars));
  } else {
    const target = Math.min(CHAPTER_LIMITS.targetTranscriptChars, Math.floor(maxChars * 0.4));
    const hard = Math.min(CHAPTER_LIMITS.maxTranscriptChars, maxChars);
    const tokenSets = ordered.map((s) => new Set(extractTokens(s.text)));
    const simAt = (idx: number) => {
      const l = new Set<string>();
      const r = new Set<string>();
      for (let i = Math.max(0, idx - 3); i < idx; i++) for (const t of tokenSets[i]!) l.add(t);
      for (let i = idx; i < Math.min(ordered.length, idx + 3); i++) {
        for (const t of tokenSets[i]!) r.add(t);
      }
      return jaccardSimilarity(l, r);
    };
    let cur: Segment[] = [];
    let curChars = 0;
    let curStart = ordered[0]!.startSec ?? 0;
    for (let i = 0; i < ordered.length; i++) {
      const seg = ordered[i]!;
      const len = seg.text.replace(/\s+/g, '').length;
      const sec = seg.startSec ?? curStart;
      const gap =
        seg.startSec !== undefined && cur.length
          ? seg.startSec - (cur[cur.length - 1]!.endSec ?? sec)
          : 0;
      const overTarget = curChars >= target || sec - curStart >= 330;
      const overHard = curChars + len > hard || sec - curStart >= 480;
      if (cur.length >= 2 && (overHard || (overTarget && (gap >= 20 || simAt(i) <= 0.12)))) {
        groups.push({ segs: cur });
        cur = [seg];
        curChars = len;
        curStart = seg.startSec ?? 0;
      } else {
        if (!cur.length) curStart = seg.startSec ?? 0;
        cur.push(seg);
        curChars += len;
      }
    }
    if (cur.length) {
      if (groups.length && curChars < 300) groups[groups.length - 1]!.segs.push(...cur);
      else groups.push({ segs: cur });
    }
    groups = groups.flatMap((g) => splitTranscriptGroupByMaxChars(g, maxChars));
  }

  return groups.map((g, idx) => {
    const freq = new Map<string, number>();
    for (const s of g.segs) {
      for (const t of extractTokens(s.text)) if (t.length >= 2) freq.set(t, (freq.get(t) ?? 0) + 1);
    }
    const top = selectDistinctKeywords(
      [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k),
      2,
    );
    return {
      id: `ch_${String(idx + 1).padStart(2, '0')}`,
      courseId,
      index: idx + 1,
      title: g.title ?? (top.length ? `第 ${idx + 1} 讲：${top.join(' · ')}` : `第 ${idx + 1} 讲`),
      parentTitle: g.parentTitle,
      level: g.level ?? 0,
      origin: 'semantic_chunk',
      pdfSegmentIds: [],
      transcriptSourceId: g.segs[0]?.sourceId,
      transcriptSegmentIds: g.segs.map((s) => s.id),
      alignment: null,
      charCount: sumChars(g.segs),
      warnings: [],
    };
  });
}

export function chapterizeCourse(params: {
  courseId: string;
  sources: Source[];
  segmentsBySource: Map<string, Segment[]>;
  scanWarnings: ScanPageWarning[];
  maxChapterChars?: number;
}): Chapter[] {
  const maxChars = params.maxChapterChars ?? CHAPTER_LIMITS.maxChapterChars;
  const sorted = [...params.sources].sort((a, b) => a.order - b.order);
  const pdfs = sorted.filter((s) => s.kind === 'pdf');
  if (!pdfs.length) {
    return chapterizeTranscriptOnly(params.courseId, sorted, params.segmentsBySource, maxChars);
  }

  const drafts = pdfs.flatMap((pdf) =>
    chapterizePdf(pdf, params.segmentsBySource.get(pdf.id) ?? [], maxChars),
  );
  return drafts.map((d, idx) => {
    const segs = (params.segmentsBySource.get(d.sourceId) ?? []).filter(
      (s) => s.page !== undefined && s.page >= d.pageStart && s.page <= d.pageEnd,
    );
    return {
      id: `ch_${String(idx + 1).padStart(2, '0')}`,
      courseId: params.courseId,
      index: idx + 1,
      title: d.title,
      parentTitle: d.parentTitle,
      level: d.level,
      origin: d.origin,
      pdfSourceId: d.sourceId,
      pageStart: d.pageStart,
      pageEnd: d.pageEnd,
      pdfSegmentIds: segs.map((s) => s.id),
      transcriptSegmentIds: [],
      alignment: null,
      charCount: sumChars(segs),
      warnings: params.scanWarnings.filter(
        (w) => w.sourceId === d.sourceId && w.page >= d.pageStart && w.page <= d.pageEnd,
      ),
    };
  });
}
