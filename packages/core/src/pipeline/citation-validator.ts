import { ALIGNMENT_THRESHOLDS } from '../types/constants.js';
import type {
  Chapter,
  Citation,
  CitationKind,
  ConfidenceLevel,
  CourseModality,
  Segment,
  Source,
  SupplementItem,
} from '../types/schemas.js';
import { buildUniquePdfGroupTitles, isCoursewareSourceKind } from '../utils/chapter-groups.js';
import { formatCitationLabel, shortSourceLabel } from '../utils/citation-format.js';
import { containmentRatio } from '../utils/text-utils.js';

export interface RefEntry {
  refCode: string;
  segment: Segment;
  source: Source;
  multiSameModality: boolean;
  uniqueSourceLabel?: string;
}

export interface ChapterRefContext {
  chapter: Chapter;
  modality: CourseModality;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  refMap: Map<string, RefEntry>;
  pdfRefs: string[];
  transcriptRefs: string[];
  textRefs: string[];
  alignedSegmentIdSet: Set<string>;
  chapterPdfText: string;
}

export function buildChapterRefContext(params: {
  chapter: Chapter;
  modality: CourseModality;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  sources: Source[];
  segmentMap: Map<string, Segment>;
}): ChapterRefContext {
  const srcMap = new Map(params.sources.map((s) => [s.id, s]));
  // Keep refCode counting across all courseware sources for 100% hash/ref backward compatibility with v0.5 Bridge;
  // use body-only count strictly for human-readable `multiSameModality` label formatting (aligning with chapter-groups).
  const allCoursewareCnt = params.sources.filter((s) => isCoursewareSourceKind(s.kind)).length;
  const bodyCoursewareSources = params.sources.filter(
    (s) => isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key',
  );
  const bodyCoursewareCnt = bodyCoursewareSources.length;
  const uniqueGroupTitles = buildUniquePdfGroupTitles(params.sources);
  // Disambiguate short labels across same-kind courseware sources so two files sharing the first 8 chars never collide
  const uniqueCoursewareCiteLabels = new Map<string, string>();
  const usedShortByKind = new Map<string, Set<string>>();
  for (const s of [...bodyCoursewareSources].sort((a, b) => a.order - b.order)) {
    const kindKey = s.kind === 'pptx' ? 'pptx' : 'pdf';
    const used = usedShortByKind.get(kindKey) ?? new Set<string>();
    usedShortByKind.set(kindKey, used);
    const fullUnique = uniqueGroupTitles.get(s.id) ?? s.name;
    const baseShort = shortSourceLabel(fullUnique);
    let candidate = baseShort;
    let n = 2;
    while (used.has(candidate)) {
      const suffix = `(${n++})`;
      candidate = `${baseShort.slice(0, Math.max(1, 8 - suffix.length))}${suffix}`;
    }
    used.add(candidate);
    uniqueCoursewareCiteLabels.set(s.id, candidate);
  }
  const trCnt = params.sources.filter(
    (s) => !isCoursewareSourceKind(s.kind) && s.hasTimestamps,
  ).length;
  const txtCnt = params.sources.filter(
    (s) => !isCoursewareSourceKind(s.kind) && !s.hasTimestamps,
  ).length;

  const refMap = new Map<string, RefEntry>();
  const pdfRefs: string[] = [];
  const transcriptRefs: string[] = [];
  const textRefs: string[] = [];
  const pdfTexts: string[] = [];

  for (const id of params.chapter.pdfSegmentIds) {
    const seg = params.segmentMap.get(id);
    const src = seg ? srcMap.get(seg.sourceId) : undefined;
    if (!seg || !src) continue;
    const p = seg.page ?? seg.index + 1;
    const code = allCoursewareCnt > 1 ? `P${src.order + 1}-${p}` : `P${p}`;
    refMap.set(code.toUpperCase(), {
      refCode: code,
      segment: seg,
      source: src,
      multiSameModality: bodyCoursewareCnt > 1,
      uniqueSourceLabel: uniqueCoursewareCiteLabels.get(src.id),
    });
    pdfRefs.push(code);
    if (seg.text.trim()) pdfTexts.push(seg.text);
  }

  let trSeq = 0;
  for (const id of params.chapter.transcriptSegmentIds) {
    const seg = params.segmentMap.get(id);
    const src = seg ? srcMap.get(seg.sourceId) : undefined;
    if (!seg || !src) continue;
    if (seg.kind === 'transcript_cue') {
      const seq = String(++trSeq).padStart(3, '0');
      const code = trCnt > 1 ? `T${src.order + 1}-${seq}` : `T${seq}`;
      refMap.set(code.toUpperCase(), {
        refCode: code,
        segment: seg,
        source: src,
        multiSameModality: trCnt > 1,
      });
      transcriptRefs.push(code);
    } else {
      const para = seg.paragraphIndex ?? seg.index + 1;
      const code = txtCnt > 1 ? `S${src.order + 1}-§${para}` : `§${para}`;
      refMap.set(code.toUpperCase(), {
        refCode: code,
        segment: seg,
        source: src,
        multiSameModality: txtCnt > 1,
      });
      textRefs.push(code);
    }
  }

  return {
    chapter: params.chapter,
    modality: params.modality,
    pureTextMode: params.pureTextMode,
    vlmVerifiedPages: params.vlmVerifiedPages,
    refMap,
    pdfRefs,
    transcriptRefs,
    textRefs,
    alignedSegmentIdSet: new Set(params.chapter.alignment?.segmentIds ?? []),
    chapterPdfText: pdfTexts.join('\n'),
  };
}

export const normRef = (raw: string) =>
  raw
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/^(?:pdf|pptx|ppt|transcript|text):/i, '')
    .trim()
    .toUpperCase();

function toCitation(entry: RefEntry, ctx: ChapterRefContext, isFormula: boolean): Citation {
  const seg = entry.segment;
  const multi = entry.multiSameModality
    ? (entry.uniqueSourceLabel ?? entry.source.name)
    : undefined;
  const quote = seg.text.replace(/\s+/g, ' ').trim().slice(0, 60) || undefined;
  if (seg.kind === 'pdf_page') {
    const page = seg.page ?? seg.index + 1;
    const citeKind: CitationKind = entry.source.kind === 'pptx' ? 'pptx' : 'pdf';
    const visualVerified = seg.isManualOverride
      ? true
      : ctx.vlmVerifiedPages
        ? ctx.vlmVerifiedPages.has(`${entry.source.id}:${page}`)
        : !ctx.pureTextMode;
    const bodyCompactLen = (seg.slideBodyText ?? seg.originalText ?? seg.text).replace(
      /\s+/g,
      '',
    ).length;
    const unverifiedSparseVisualText =
      seg.pageKind === 'text' &&
      Boolean(seg.hasVisualContent) &&
      !visualVerified &&
      bodyCompactLen < 60;
    const confidence: ConfidenceLevel =
      seg.pageKind === 'scanned'
        ? visualVerified
          ? 'high'
          : 'low'
        : seg.pageKind === 'formula_dense'
          ? visualVerified
            ? 'high'
            : isFormula
              ? 'low'
              : 'medium'
          : unverifiedSparseVisualText
            ? 'medium'
            : 'high';
    return {
      kind: citeKind,
      label: formatCitationLabel({ kind: citeKind, page }, multi),
      sourceId: entry.source.id,
      segmentId: seg.id,
      page,
      quote,
      confidence,
    };
  }
  if (seg.kind === 'transcript_cue') {
    const startSec = seg.startSec ?? 0;
    return {
      kind: 'transcript',
      label: formatCitationLabel({ kind: 'transcript', startSec }, multi),
      sourceId: entry.source.id,
      segmentId: seg.id,
      startSec,
      endSec: seg.endSec,
      quote,
      confidence: 'high',
    };
  }
  const paragraphIndex = seg.paragraphIndex ?? seg.index + 1;
  return {
    kind: 'text',
    label: formatCitationLabel({ kind: 'text', paragraphIndex }, multi),
    sourceId: entry.source.id,
    segmentId: seg.id,
    paragraphIndex,
    quote,
    confidence: 'high',
  };
}

export function expandAndValidateRefs(
  rawRefs: string[],
  ctx: ChapterRefContext,
  options?: { isFormula?: boolean; transcriptOnly?: boolean },
): { citations: Citation[]; inferred: boolean; confidence: ConfidenceLevel } {
  const seen = new Set<string>();
  const citations: Citation[] = [];
  for (const raw of rawRefs) {
    const entry = ctx.refMap.get(normRef(raw));
    if (!entry || seen.has(entry.segment.id)) continue;
    if (
      options?.transcriptOnly &&
      (entry.segment.kind === 'pdf_page' || !ctx.alignedSegmentIdSet.has(entry.segment.id))
    ) {
      continue;
    }
    seen.add(entry.segment.id);
    citations.push(toCitation(entry, ctx, Boolean(options?.isFormula)));
  }
  if (!citations.length) {
    return {
      citations: [{ kind: 'inferred', label: '推断', confidence: 'low' }],
      inferred: true,
      confidence: 'low',
    };
  }
  const confidence: ConfidenceLevel = citations.some((c) => c.confidence === 'low')
    ? 'low'
    : citations.some((c) => c.confidence === 'medium')
      ? 'medium'
      : 'high';
  return { citations, inferred: false, confidence };
}

export function validateSupplements(
  rawSupplements: Array<{ title: string; content: string; refs: string[] }>,
  ctx: ChapterRefContext,
): SupplementItem[] {
  const alignment = ctx.chapter.alignment;
  if (ctx.modality !== 'mixed' || !alignment || !alignment.segmentIds.length) return [];
  const valid: SupplementItem[] = [];
  for (const sup of rawSupplements) {
    const res = expandAndValidateRefs(sup.refs, ctx, { transcriptOnly: true });
    if (res.inferred || !res.citations.length) continue;
    if (
      ctx.chapterPdfText.length >= 40 &&
      containmentRatio(sup.content, ctx.chapterPdfText) >= ALIGNMENT_THRESHOLDS.noveltyMaxPdfOverlap
    ) {
      continue;
    }
    valid.push({
      title: sup.title,
      content: sup.content,
      citations: res.citations,
      evidence: {
        matchedKeywords: alignment.matchedKeywords,
        timeRange: alignment.timeRange,
        paragraphRange: alignment.paragraphRange,
        transcriptExcerpt: res.citations[0]!.quote ?? '',
      },
      confidence: alignment.score >= 0.4 ? 'high' : 'medium',
    });
  }
  return valid;
}
