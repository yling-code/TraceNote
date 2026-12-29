import { getSlideBodyOnlyText } from '../parsers/pptx-parser.js';
import { CHAPTER_LIMITS } from '../types/constants.js';
import type {
  Chapter,
  ChapterKind,
  PdfOutlineItem,
  PdfPageMeta,
  ScanPageWarning,
  Segment,
  Source,
} from '../types/schemas.js';
import {
  buildUniquePdfGroupTitles,
  isCoursewareSourceKind,
  stripPdfExtension,
} from '../utils/chapter-groups.js';
import { extractTokens, jaccardSimilarity, selectDistinctKeywords } from '../utils/text-utils.js';
import { classifySourceExercisePages, type PageExerciseSignal } from './exercise-detector.js';

interface DraftPdfChapter {
  sourceId: string;
  title: string;
  parentTitle?: string;
  sourceGroupTitle?: string;
  level: number;
  kind: ChapterKind;
  origin: Chapter['origin'];
  pageStart: number;
  pageEnd: number;
  answerPageNumbers?: number[];
}

const rawSegText = (s?: Segment) => s?.originalText ?? s?.text ?? '';
const sumRawChars = (segs: Segment[]) =>
  segs.reduce((a, s) => a + rawSegText(s).replace(/\s+/g, '').length, 0);
const sumChars = (segs: Segment[]) =>
  segs.reduce((a, s) => a + s.text.replace(/\s+/g, '').length, 0);

const NON_CONTENT_META_BOOKMARK_TITLES = new Set(
  [
    '封面',
    '封底',
    '书名页',
    '扉页',
    '版权页',
    '版权声明',
    '内容简介',
    '内容提要',
    '编委会',
    '编者的话',
    '前言',
    '再版前言',
    '修订说明',
    '序',
    '序言',
    '自序',
    '译者序',
    '致谢',
    '后记',
    '目录',
    '总目录',
    '参考文献',
    '主要参考文献',
    '参考书目',
    '索引',
    '名词索引',
    'Cover',
    'Title Page',
    'Copyright',
    'Preface',
    'Foreword',
    'Table of Contents',
    'Contents',
    'References',
    'Bibliography',
    'Acknowledgments',
    'Index',
  ].map((s) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')),
);

/** High-precision exact meta-bookmark matcher (ignores whitespace/punctuation, never matches 绪论/引言/Introduction). */
export function isNonContentMetaBookmarkTitle(title: string): boolean {
  if (typeof title !== 'string' || !title.trim()) return false;
  const compact = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
  return compact.length > 0 && NON_CONTENT_META_BOOKMARK_TITLES.has(compact);
}

const FRONT_META_KEYWORD_RE =
  /目录|内容简介|内容提要|前言|序言|自序|译者序|版权|isbn|出版社|编著|preface|contents|copyright/gi;
const MATH_DERIVATION_RE =
  /\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\(?:frac|dfrac|tfrac|sum|int|lim|sqrt|prod|begin)\b|(?:定理|公式)\s*\d+|证明\s*[:：]/i;
const BODY_KNOWLEDGE_RE = /定理|定义|引理|推论|性质|证明|公式|推导/g;

/** Determine whether pre-bookmark pages (cover/copyright/abstract/TOC/preface) should be skipped rather than turned into a chapter. */
export function isLikelyFrontMatterPages(pages: Segment[]): boolean {
  if (!pages.length) return false;
  const rawTexts = pages.map((s) => rawSegText(s).trim());
  const joined = rawTexts.join('\n');
  const compactChars = joined.replace(/\s+/g, '').length;
  if (compactChars === 0) return true;

  const metaHits = (joined.match(FRONT_META_KEYWORD_RE) ?? []).length;
  const knowledgeHits = (joined.match(BODY_KNOWLEDGE_RE) ?? []).length;
  const tocLines = rawTexts.reduce(
    (sum, t) =>
      sum +
      t
        .split('\n')
        .filter((l) => /[.．…]{2,}\s*\d+\s*$/.test(l) || /^\s*\S.{0,28}\s{2,}\d{1,4}\s*$/.test(l))
        .length,
    0,
  );
  const hasMathDerivation = MATH_DERIVATION_RE.test(joined);

  // Explicit math derivations or dense theorem/definition exposition -> real body content, never front matter
  if (hasMathDerivation && compactChars >= 150) return false;
  if (knowledgeHits >= 3 && compactChars >= 400 && tocLines < 3) return false;

  // Explicit cover/TOC/copyright/preface/abstract markers or dotted TOC leader lines
  if (metaHits > 0 || tocLines >= 3) return true;

  // Scanned cover pages or very short non-formula text before the first bookmark
  if (pages.every((p) => p.pageKind === 'scanned') && compactChars < 400) return true;
  if (compactChars < 400) return true;

  // Long continuous prose (>= 400 chars) with no meta markers or formulas -> substantive body fragment
  return false;
}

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
    for (let p = s; p <= e; p++) n += rawSegText(pageMap.get(p)).replace(/\s+/g, '').length;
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
    const c = rawSegText(pageMap.get(p)).replace(/\s+/g, '').length;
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

function splitMixedExerciseRuns(
  draft: DraftPdfChapter,
  pageMetaMap: Map<number, PdfPageMeta>,
  signalsByPage: Map<number, PageExerciseSignal>,
  allowExerciseSplit: boolean,
): DraftPdfChapter[] {
  const pages: number[] = [];
  for (let p = draft.pageStart; p <= draft.pageEnd; p++) pages.push(p);

  const nonEmpty = pages.filter((p) => {
    const m = pageMetaMap.get(p);
    return (m?.charCount ?? 0) > 0 || m?.isExercisePage;
  });
  const exPages = nonEmpty.filter((p) => pageMetaMap.get(p)?.isExercisePage);
  const lecPages = nonEmpty.filter((p) => !pageMetaMap.get(p)?.isExercisePage);
  const ansPages = pages.filter((p) => pageMetaMap.get(p)?.isAnswerPage);
  const exRatio = nonEmpty.length ? exPages.length / nonEmpty.length : 0;

  // Legacy freeze mode (P0-1): strictly freeze legacy v0.1 chapters as lecture with zero split
  if (!allowExerciseSplit) {
    return [
      {
        ...draft,
        kind: 'lecture',
        answerPageNumbers: undefined,
      },
    ];
  }

  // No exercise pages -> pure lecture chapter
  if (exPages.length === 0) {
    return [{ ...draft, kind: 'lecture' }];
  }

  // Keep whole as kind='exercise' ONLY if there is no substantial lecture section (e.g. <= 1 non-exercise page)
  if (lecPages.length === 0 || (lecPages.length === 1 && exRatio >= 0.75)) {
    return [
      {
        ...draft,
        kind: 'exercise',
        answerPageNumbers: ansPages.length ? ansPages : undefined,
      },
    ];
  }

  // Partition into contiguous runs of exercise vs lecture pages
  const runs: Array<{ isEx: boolean; start: number; end: number }> = [];
  for (const p of pages) {
    const isEx = Boolean(pageMetaMap.get(p)?.isExercisePage);
    const last = runs[runs.length - 1];
    if (last && last.isEx === isEx) last.end = p;
    else runs.push({ isEx, start: p, end: p });
  }

  const hasSubstantialExRun = runs.some((r) => {
    if (!r.isEx) return false;
    const len = r.end - r.start + 1;
    if (len >= 2) return true;
    const sig = signalsByPage.get(r.start);
    return Boolean(sig?.hasExerciseHeading || sig?.isAnswerPage);
  });

  if (!hasSubstantialExRun || runs.length <= 1) {
    return [{ ...draft, kind: 'lecture' }];
  }

  // Merge single stray exercise page without explicit heading back into neighboring lecture run
  const normalizedRuns: Array<{ isEx: boolean; start: number; end: number }> = [];
  for (const r of runs) {
    const len = r.end - r.start + 1;
    const sig = signalsByPage.get(r.start);
    const keepAsEx = r.isEx && (len >= 2 || Boolean(sig?.hasExerciseHeading || sig?.isAnswerPage));
    const effIsEx = r.isEx ? keepAsEx : false;
    const prev = normalizedRuns[normalizedRuns.length - 1];
    if (prev && prev.isEx === effIsEx) prev.end = r.end;
    else normalizedRuns.push({ isEx: effIsEx, start: r.start, end: r.end });
  }

  if (normalizedRuns.length <= 1) {
    const isEx = normalizedRuns[0]?.isEx ?? false;
    return [
      {
        ...draft,
        kind: isEx ? 'exercise' : 'lecture',
        answerPageNumbers: isEx && ansPages.length ? ansPages : undefined,
      },
    ];
  }

  const parent = draft.parentTitle ?? draft.title;
  let exCounter = 0;
  let lecCounter = 0;
  const lecTotal = normalizedRuns.filter((r) => !r.isEx).length;
  const exTotal = normalizedRuns.filter((r) => r.isEx).length;

  return normalizedRuns.map((r) => {
    if (!r.isEx) {
      lecCounter++;
      return {
        ...draft,
        title: lecTotal > 1 ? `${draft.title}（讲义 ${lecCounter}）` : draft.title,
        parentTitle: parent,
        level: 1,
        kind: 'lecture' as const,
        pageStart: r.start,
        pageEnd: r.end,
      };
    }
    exCounter++;
    const heading = signalsByPage.get(r.start)?.extractedHeading;
    const runAns: number[] = [];
    for (let p = r.start; p <= r.end; p++) {
      if (pageMetaMap.get(p)?.isAnswerPage) runAns.push(p);
    }
    const cleanHeading = heading && heading.length <= 36 ? heading : undefined;
    const title = cleanHeading
      ? `${draft.title} · ${cleanHeading}`
      : exTotal > 1
        ? `${draft.title} · 习题（${exCounter}）`
        : `${draft.title} · 习题`;
    return {
      ...draft,
      title,
      parentTitle: parent,
      level: 1,
      kind: 'exercise' as const,
      pageStart: r.start,
      pageEnd: r.end,
      answerPageNumbers: runAns.length ? runAns : undefined,
    };
  });
}

function chapterizePdf(
  source: Source,
  segments: Segment[],
  maxChars: number,
  allowExerciseSplit: boolean,
): DraftPdfChapter[] {
  const pageCount = source.pageCount ?? segments.length;
  if (!pageCount) return [];
  const pageMap = new Map(segments.filter((s) => s.page !== undefined).map((s) => [s.page!, s]));
  const { pages: classifiedPages, signalsByPage } = allowExerciseSplit
    ? classifySourceExercisePages(source, segments)
    : { pages: source.pages ?? [], signalsByPage: new Map<number, PageExerciseSignal>() };
  const pageMetaMap = new Map(classifiedPages.map((p) => [p.page, p]));
  const totalExPages = classifiedPages.filter((p) => p.isExercisePage).length;
  const isWholeExerciseDoc = allowExerciseSplit
    ? source.contentMode === 'exercise' && !source.exercisePageRanges?.length
      ? true
      : classifiedPages.length > 0 && totalExPages / classifiedPages.length >= 0.7
    : false;

  const outline = source.outline ?? [];
  const rawTops = dedupByPage(
    outline.filter((o) => o.level === 0 && o.page >= 1 && o.page <= pageCount),
  );
  const level1 = dedupByPage(
    outline.filter((o) => o.level === 1 && o.page >= 1 && o.page <= pageCount),
  );

  // If PDF wraps the entire book in a single level:0 root bookmark, fall back to level:1 chapters
  const useLevel1 = rawTops.length === 1 && level1.length >= 2;
  const candidateTops = useLevel1 ? level1 : rawTops;
  const rootParentTitle = useLevel1 ? rawTops[0]!.title : undefined;

  let drafts: DraftPdfChapter[] = [];
  if (candidateTops.length >= 1) {
    // Compute page ranges on ORIGINAL adjacent bookmarks BEFORE dropping meta bookmarks so skipped pages never merge into neighbors.
    const candidateRanges = candidateTops.map((t, i) => ({
      item: t,
      pageStart: t.page,
      pageEnd: i + 1 < candidateTops.length ? candidateTops[i + 1]!.page - 1 : pageCount,
    }));
    const nonMetaRanges = candidateRanges.filter(
      (r) => !isNonContentMetaBookmarkTitle(r.item.title),
    );
    const ranges = nonMetaRanges.length > 0 ? nonMetaRanges : candidateRanges;

    if (ranges[0]!.pageStart > 1) {
      const frontPages = Array.from({ length: ranges[0]!.pageStart - 1 }, (_, k) =>
        pageMap.get(k + 1),
      ).filter((s): s is Segment => Boolean(s));
      let chars = 0;
      for (const s of frontPages) chars += rawSegText(s).replace(/\s+/g, '').length;
      if (!isLikelyFrontMatterPages(frontPages) && chars >= 400) {
        drafts.push({
          sourceId: source.id,
          title: '课程导言与目录概览',
          parentTitle: rootParentTitle,
          level: useLevel1 ? 1 : 0,
          kind: 'lecture',
          origin: 'pdf_outline',
          pageStart: 1,
          pageEnd: ranges[0]!.pageStart - 1,
        });
      }
      // Otherwise skip front matter completely and NEVER rewind first chapter start page to p.1
    }
    for (const r of ranges) {
      if (r.pageStart <= r.pageEnd) {
        drafts.push({
          sourceId: source.id,
          title: r.item.title,
          parentTitle: rootParentTitle,
          level: useLevel1 ? 1 : 0,
          kind: 'lecture',
          origin: 'pdf_outline',
          pageStart: r.pageStart,
          pageEnd: r.pageEnd,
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
            kind: 'lecture',
            origin: 'pdf_heading',
            pageStart: starts[i]!.page,
            pageEnd: end,
          });
        }
      }
    } else {
      const chunkPages = isWholeExerciseDoc
        ? CHAPTER_LIMITS.targetExerciseChapterPages
        : CHAPTER_LIMITS.targetPdfPagesPerChunk;
      let idx = 1;
      for (let p = 1; p <= pageCount; p += chunkPages) {
        const end = Math.min(pageCount, p + chunkPages - 1);
        const first = rawSegText(pageMap.get(p)).split('\n')[0]?.trim().slice(0, 28);
        drafts.push({
          sourceId: source.id,
          title:
            first && first.length >= 4
              ? first
              : isWholeExerciseDoc
                ? `习题组 ${idx}（p${p}-p${end}）`
                : `第 ${idx} 节（p${p}-p${end}）`,
          level: 0,
          kind: isWholeExerciseDoc ? 'exercise' : 'lecture',
          origin: 'semantic_chunk',
          pageStart: p,
          pageEnd: end,
        });
        idx++;
      }
    }
  }

  // Classify & split mixed lecture/exercise sections first (preserving parentTitle)
  drafts = drafts.flatMap((d) =>
    splitMixedExerciseRuns(d, pageMetaMap, signalsByPage, allowExerciseSplit),
  );
  // Split oversized lecture/exercise chapters by maxChapterChars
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
        sumRawChars(segs) < CHAPTER_LIMITS.minChapterChars &&
        !segs.some((s) => s.pageKind === 'scanned');
      const prev = merged[merged.length - 1];
      if (prev && tiny && prev.kind === d.kind) prev.pageEnd = d.pageEnd;
      else merged.push(d);
    }
    drafts = merged;
  }
  return drafts;
}

const PPTX_STRONG_SECTION_RE =
  /^(?:第[一二三四五六七八九十百0-9]+[章讲节回篇部分]|Part\s+\d+|Chapter\s+\d+|Section\s+\d+|Lecture\s+\d+|Unit\s+\d+)/i;
const PPTX_TRAILING_META_RE =
  /^(?:谢谢(?:观看|聆听|大家)?|感谢(?:观看|聆听|大家)?|致谢|结束|完|参考文献|参考资料|主要参考文献|thanks?(?:\s+you)?|q\s*&\s*a|references|bibliography|acknowledgments?)[!！.。?？\s]*$/i;
const PPTX_COVER_TITLE_RE =
  /^(?:目\s*录|提纲|大纲|课程大纲|课程简介|内容提要|教学安排|授课计划|\bcontents\b|\btable\s+of\s+contents\b|\boutline\b|\bagenda\b|\bsyllabus\b)(?:[\s:：·—-].*)?$/i;
const PPTX_COVER_META_LINE_RE =
  /^(?:(?:主讲|授课教师|任课教师|讲师|报告人|汇报人|指导教师|学院|学校|单位|专业|班级)\s*[:：]|(?:目\s*录|提纲|大纲|课程简介|\bcontents\b|\btable\s+of\s+contents\b|\boutline\b|\bagenda\b|\bsyllabus\b)$)/i;
const PPTX_AFFILIATION_LINE_RE =
  /^[\u4e00-\u9fffA-Za-z0-9\s·]{2,22}(?:大学|学院|系|研究所|实验室)$/;

function isPptxLeadingMetaSlide(seg: Segment, slideIndexFromOne: number): boolean {
  const title = seg.slideTitle?.trim() ?? '';
  if (title && (isNonContentMetaBookmarkTitle(title) || PPTX_COVER_TITLE_RE.test(title))) {
    return true;
  }
  if (seg.pageKind === 'scanned') return false;
  // Strictly inspect slide body ONLY (excluding `[演讲者备注]` speaker notes)
  const body = getSlideBodyOnlyText(seg).trim();
  const compactChars = body.replace(/\s+/g, '').length;
  if (compactChars === 0) return true;
  if (MATH_DERIVATION_RE.test(body) && compactChars >= 80) return false;
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (compactChars < 240 && lines.length <= 10) {
    const hasAnchoredCoverMeta = lines.some((ln) => PPTX_COVER_META_LINE_RE.test(ln));
    if (hasAnchoredCoverMeta) return true;
    // Only treat standalone university/school affiliation line as cover metadata on the first slide (slide 1)
    if (
      slideIndexFromOne === 1 &&
      compactChars < 140 &&
      lines.some((ln) => PPTX_AFFILIATION_LINE_RE.test(ln))
    ) {
      return true;
    }
  }
  return false;
}

function isPptxTrailingMetaSlide(seg: Segment): boolean {
  if (seg.pageKind === 'scanned') return false;
  const title = seg.slideTitle?.trim() ?? '';
  if (title && (isNonContentMetaBookmarkTitle(title) || PPTX_TRAILING_META_RE.test(title))) {
    return true;
  }
  const body = getSlideBodyOnlyText(seg).trim();
  const compactChars = body.replace(/\s+/g, '').length;
  if (compactChars > 0 && compactChars < 80 && PPTX_TRAILING_META_RE.test(body)) return true;
  return false;
}

function buildBalancedPptxChunks(
  startPage: number,
  endPage: number,
  targetSize: number,
): Array<{ start: number; end: number }> {
  const total = endPage - startPage + 1;
  if (total <= 0) return [];
  if (total <= targetSize + 1) {
    return [{ start: startPage, end: endPage }];
  }
  const ranges: Array<{ start: number; end: number }> = [];
  let p = startPage;
  while (p <= endPage) {
    const remaining = endPage - p + 1;
    if (remaining <= targetSize + 1) {
      ranges.push({ start: p, end: endPage });
      break;
    }
    if (remaining < targetSize + 3) {
      // Split evenly (e.g. 9 -> 5 + 4) to avoid a tiny 1-2 slide orphan chunk
      const firstLen = Math.ceil(remaining / 2);
      ranges.push({ start: p, end: p + firstLen - 1 });
      p += firstLen;
    } else {
      ranges.push({ start: p, end: p + targetSize - 1 });
      p += targetSize;
    }
  }
  return ranges;
}

function chapterizePptx(
  source: Source,
  segments: Segment[],
  maxChars: number,
  allowExerciseSplit: boolean,
): DraftPdfChapter[] {
  const pageMap = new Map(segments.filter((s) => s.page !== undefined).map((s) => [s.page!, s]));
  const maxMappedPage = pageMap.size > 0 ? Math.max(...pageMap.keys()) : 0;
  const pageCount = Math.max(source.pageCount ?? 0, segments.length, maxMappedPage);
  if (!pageCount) return [];

  // If PowerPoint explicit sections (<p14:sectionLst>) exist in outline, reuse outline chapterizer
  if (source.outline && source.outline.length >= 1) {
    return chapterizePdf(source, segments, maxChars, allowExerciseSplit);
  }

  const { pages: classifiedPages, signalsByPage } = allowExerciseSplit
    ? classifySourceExercisePages(source, segments)
    : { pages: source.pages ?? [], signalsByPage: new Map<number, PageExerciseSignal>() };
  const pageMetaMap = new Map(classifiedPages.map((p) => [p.page, p]));
  const totalExPages = classifiedPages.filter((p) => p.isExercisePage).length;
  const isWholeExerciseDoc = allowExerciseSplit
    ? source.contentMode === 'exercise' && !source.exercisePageRanges?.length
      ? true
      : classifiedPages.length > 0 && totalExPages / classifiedPages.length >= 0.7
    : false;

  // Apply v0.6.2 non-content cover/TOC/trailing-meta filtering (only when substantive slides remain)
  let effectiveStart = 1;
  let effectiveEnd = pageCount;
  if (pageCount >= 3) {
    let leadSkipped = 0;
    while (effectiveStart < effectiveEnd && leadSkipped < 3) {
      const seg = pageMap.get(effectiveStart);
      if (seg && isPptxLeadingMetaSlide(seg, effectiveStart)) {
        effectiveStart++;
        leadSkipped++;
      } else {
        break;
      }
    }
    let trailSkipped = 0;
    while (effectiveEnd > effectiveStart && trailSkipped < 2) {
      const seg = pageMap.get(effectiveEnd);
      if (seg && isPptxTrailingMetaSlide(seg)) {
        effectiveEnd--;
        trailSkipped++;
      } else {
        break;
      }
    }
  }

  // Detect section transition slides / chapter headings within [effectiveStart..effectiveEnd]
  // Strictly use slide body text (excluding speaker notes) so verbose oral notes never mask a divider slide!
  const sectionStarts: Array<{ page: number; title: string; strong: boolean }> = [];
  for (let p = effectiveStart; p <= effectiveEnd; p++) {
    const seg = pageMap.get(p);
    if (!seg) continue;
    const title = seg.slideTitle?.trim() || seg.headingCandidates?.[0]?.trim() || '';
    if (!title || isNonContentMetaBookmarkTitle(title)) continue;
    const titleCompactLen = title.replace(/\s+/g, '').length;
    const bodyChars = getSlideBodyOnlyText(seg).replace(/\s+/g, '').length;
    const isStrongHeading = PPTX_STRONG_SECTION_RE.test(title) && title.length <= 64;
    const isTransitionDivider =
      Boolean(seg.slideTitle?.trim()) &&
      seg.pageKind !== 'scanned' &&
      bodyChars > 0 &&
      bodyChars <= titleCompactLen + 24 &&
      p < effectiveEnd;
    if (isStrongHeading || isTransitionDivider) {
      const prev = sectionStarts[sectionStarts.length - 1];
      if (!prev || p - prev.page >= 2) {
        sectionStarts.push({ page: p, title, strong: isStrongHeading });
      } else if (isStrongHeading && !prev.strong) {
        sectionStarts[sectionStarts.length - 1] = { page: p, title, strong: true };
      }
    }
  }

  const effectiveSpan = effectiveEnd - effectiveStart + 1;
  const strongCount = sectionStarts.filter((s) => s.strong).length;
  const useSectionStarts =
    sectionStarts.length >= 2 && (strongCount >= 2 || effectiveSpan / sectionStarts.length >= 2.2);

  let drafts: DraftPdfChapter[] = [];
  if (useSectionStarts) {
    let firstSectionStart = sectionStarts[0]!.page;
    if (firstSectionStart > effectiveStart) {
      const leadEnd = firstSectionStart - 1;
      const leadSegs = Array.from({ length: leadEnd - effectiveStart + 1 }, (_, k) =>
        pageMap.get(effectiveStart + k),
      ).filter((s): s is Segment => Boolean(s));
      const leadBodyChars = leadSegs.reduce(
        (acc, s) => acc + getSlideBodyOnlyText(s).replace(/\s+/g, '').length,
        0,
      );
      const leadHasScan = leadSegs.some((s) => s.pageKind === 'scanned');
      // NEVER drop substantive pre-first-section slides! Emit an intro chapter or merge tiny 1-page lead into first section.
      if (leadSegs.length === 1 && !leadHasScan && leadBodyChars < 60) {
        firstSectionStart = effectiveStart;
      } else {
        const firstTitle = leadSegs[0]?.slideTitle?.trim();
        drafts.push({
          sourceId: source.id,
          title: firstTitle && firstTitle.length >= 2 ? firstTitle : '导言与预备知识',
          level: 0,
          kind: 'lecture',
          origin: 'pdf_heading',
          pageStart: effectiveStart,
          pageEnd: leadEnd,
        });
      }
    }
    for (let i = 0; i < sectionStarts.length; i++) {
      const start = i === 0 ? firstSectionStart : sectionStarts[i]!.page;
      const end = i + 1 < sectionStarts.length ? sectionStarts[i + 1]!.page - 1 : effectiveEnd;
      if (start <= end) {
        drafts.push({
          sourceId: source.id,
          title: sectionStarts[i]!.title,
          level: 0,
          kind: 'lecture',
          origin: 'pdf_heading',
          pageStart: start,
          pageEnd: end,
        });
      }
    }
  } else {
    const chunkSize = isWholeExerciseDoc
      ? CHAPTER_LIMITS.targetExerciseChapterPages
      : CHAPTER_LIMITS.targetPptxSlidesPerChunk;
    const chunks = buildBalancedPptxChunks(effectiveStart, effectiveEnd, chunkSize);
    chunks.forEach((ch, idx) => {
      const firstSeg = pageMap.get(ch.start);
      const slideTitle = firstSeg?.slideTitle?.trim();
      const firstLine = getSlideBodyOnlyText(firstSeg).split('\n')[0]?.trim().slice(0, 28);
      const fallbackLabel = isWholeExerciseDoc
        ? `习题组 ${idx + 1}（p${ch.start}-p${ch.end}）`
        : `第 ${idx + 1} 节（p${ch.start}-p${ch.end}）`;
      const pickedTitle =
        slideTitle && slideTitle.length >= 2
          ? slideTitle.slice(0, 48)
          : firstLine && firstLine.length >= 4
            ? firstLine
            : fallbackLabel;
      drafts.push({
        sourceId: source.id,
        title: pickedTitle,
        level: 0,
        kind: isWholeExerciseDoc ? 'exercise' : 'lecture',
        origin: 'semantic_chunk',
        pageStart: ch.start,
        pageEnd: ch.end,
      });
    });
  }

  drafts = drafts.flatMap((d) =>
    splitMixedExerciseRuns(d, pageMetaMap, signalsByPage, allowExerciseSplit),
  );
  drafts = drafts.flatMap((d) => splitOversized(d, pageMap, [], maxChars));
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
  startChapterIndex = 1,
  defaultParentTitle?: string,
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
    const seq = startChapterIndex + idx;
    const freq = new Map<string, number>();
    for (const s of g.segs) {
      for (const t of extractTokens(s.text)) if (t.length >= 2) freq.set(t, (freq.get(t) ?? 0) + 1);
    }
    const top = selectDistinctKeywords(
      [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k),
      2,
    );
    const parentTitle = g.parentTitle ?? defaultParentTitle;
    return {
      id: `ch_${String(seq).padStart(2, '0')}`,
      courseId,
      index: seq,
      title: g.title ?? (top.length ? `第 ${seq} 讲：${top.join(' · ')}` : `第 ${seq} 讲`),
      parentTitle,
      level: parentTitle ? Math.max(1, g.level ?? 0) : (g.level ?? 0),
      kind: 'lecture' as const,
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
  allowExerciseSplit?: boolean;
  startChapterIndex?: number;
  forcePdfParentGroup?: boolean;
  pdfGroupTitles?: Map<string, string>;
  defaultTranscriptParentTitle?: string;
}): Chapter[] {
  const maxChars = params.maxChapterChars ?? CHAPTER_LIMITS.maxChapterChars;
  const allowExerciseSplit = params.allowExerciseSplit ?? true;
  const startIdx = Math.max(1, params.startChapterIndex ?? 1);
  const sorted = [...params.sources]
    .filter((s) => s.contentMode !== 'answer_key')
    .sort((a, b) => a.order - b.order);
  const pdfs = sorted.filter((s) => isCoursewareSourceKind(s.kind));
  if (!pdfs.length) {
    if (!sorted.length) return [];
    return chapterizeTranscriptOnly(
      params.courseId,
      sorted,
      params.segmentsBySource,
      maxChars,
      startIdx,
      params.defaultTranscriptParentTitle,
    );
  }

  const pdfTitles = params.pdfGroupTitles ?? buildUniquePdfGroupTitles(sorted);
  const multiPdf = Boolean(params.forcePdfParentGroup) || pdfs.length >= 2;

  const drafts = pdfs.flatMap((pdf) => {
    const segs = params.segmentsBySource.get(pdf.id) ?? [];
    const pdfDrafts =
      pdf.kind === 'pptx'
        ? chapterizePptx(pdf, segs, maxChars, allowExerciseSplit)
        : chapterizePdf(pdf, segs, maxChars, allowExerciseSplit);
    const groupName = pdfTitles.get(pdf.id) ?? stripPdfExtension(pdf.name);
    if (multiPdf) {
      return pdfDrafts.map((d) => ({
        ...d,
        // Preserve existing bookmark/split `parentTitle`; place PDF filename as outer `sourceGroupTitle`
        sourceGroupTitle: groupName,
        level: Math.max(1, d.level),
      }));
    }
    const allSemantic =
      pdfDrafts.length >= 2 && pdfDrafts.every((d) => d.origin === 'semantic_chunk');
    if (allSemantic) {
      return pdfDrafts.map((d) => ({
        ...d,
        sourceGroupTitle: d.sourceGroupTitle ?? groupName,
        level: Math.max(1, d.level),
      }));
    }
    return pdfDrafts;
  });

  return drafts.map((d, idx) => {
    const seq = startIdx + idx;
    const segs = (params.segmentsBySource.get(d.sourceId) ?? []).filter(
      (s) => s.page !== undefined && s.page >= d.pageStart && s.page <= d.pageEnd,
    );
    return {
      id: `ch_${String(seq).padStart(2, '0')}`,
      courseId: params.courseId,
      index: seq,
      title: d.title,
      parentTitle: d.parentTitle,
      sourceGroupTitle: d.sourceGroupTitle,
      level: d.level,
      kind: d.kind,
      origin: d.origin,
      pdfSourceId: d.sourceId,
      pageStart: d.pageStart,
      pageEnd: d.pageEnd,
      answerPageNumbers: d.answerPageNumbers,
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
