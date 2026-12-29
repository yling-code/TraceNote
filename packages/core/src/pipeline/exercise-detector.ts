import { getSlideBodyOnlyText } from '../parsers/pptx-parser.js';
import type { PdfOutlineItem, PdfPageMeta, Segment, Source } from '../types/schemas.js';
import { isPageInRanges } from '../utils/quiz-utils.js';

export interface PageExerciseSignal {
  isExercisePage: boolean;
  isAnswerPage: boolean;
  score: number;
  anchorCount: number;
  explicitProblemCount: number;
  solutionCueCount: number;
  hasExerciseHeading: boolean;
  hasOptionCluster: boolean;
  extractedHeading?: string;
}

const TOC_HEADING_RE = /(?:^|\n)\s*(?:目\s*录|Contents|Table\s+of\s+Contents)\s*(?:$|\n)/i;
const TOC_DOTTED_LINE_RE = /[.·…]{4,}\s*\d+\s*$/;
const REF_HEADING_RE = /(?:^|\n)\s*(?:参考文献|References|Bibliography)\s*(?:$|\n)/i;

const EXERCISE_HEADING_LINE_RE =
  /^\s*[◆◇■□●○★☆▪▫•·\-#*]?\s*(?:第?[一二三四五六七八九十百0-9]*[章节]?\s*)?(?:基础|强化|提高|综合|冲刺|专题|章节|经典)?(?:课后习题|同步练习|总复习题|复习题|自测题|思考题|练习题?|习题册?|真题|模拟题|Exercises?|Problems?)(?![a-zA-Z])[^\n]{0,36}$/i;
const ANSWER_HEADING_LINE_RE =
  /^\s*[◆◇■□●○★☆▪▫•·\-#*]?\s*(?:第?[一二三四五六七八九十百0-9]*[章节]?\s*)?(?:部分)?(?:习题)?(?:参考答案|答案与提示|习题解答|答案解析|Answer\s*Key|Solutions?)(?![a-zA-Z])[^\n]{0,36}$/i;
const CHAPTER_HEADING_LINE_RE =
  /^\s*(?:第[一二三四五六七八九十百0-9]+[章讲回篇]|Chapter\s+\d+|Lecture\s+\d+)/i;

const EXPLICIT_PROB_LINE_RE =
  /^\s*(?:习题|练习题?|思考题|自测题|题)\s*\d+(?:[-–—.]\d+)?(?:\s*[.、．:：)）(（【[]|\s|$)/i;
const EXAMPLE_PROB_LINE_RE = /^\s*例\s*\d+[-–—.]\d+(?:\s|[.、．:：]|$)/;
const ARABIC_PROB_LINE_RE = /^\s*\d{1,3}\s*[.、．)）](?!\d)/;
const SHORT_SECTION_HEADING_RE = /^\s*\d{1,2}\s*、\s*[^?？()（）=＝$]{1,20}$/;
const PROBLEM_VERB_OR_CUE_RE =
  /(?:[?？]|求|计算|证明|判断|试|已知|设|绘制|画出|写出|简述|说明|讨论|确定|选择|填空|下列|若|当.*时|____|（\s*）|\(\s*\))/;
const COMPOUND_PROB_LINE_RE = /^\s*\d{1,2}[-–—]\d{1,3}\s*[.、．:：)）\s]/;
const SOLUTION_CUE_LINE_RE =
  /^\s*(?:【?\s*(?:解|答|答案|参考答案|解析|证明|证|提示|分析)\s*】?\s*[:：]|Solution\s*[:.]|Answer\s*[:.]|Proof\s*[:.])/i;
const ANSWER_KEY_PAIR_LINE_RE =
  /^\s*(?:(?:习题)?\d+(?:[-–—.]\d+)?|[（(]\d+[）)])\s*[.．:：)）]\s*\S.{0,56}$/;

const OUTLINE_EXERCISE_RE =
  /(?:课后习题|同步练习|总复习题|复习题|自测题|思考题|练习题?|习题|真题|模拟题|题解|参考答案|Exercises?|Problems?|Answer\s*Key)/i;

export function analyzeExercisePage(
  text: string,
  headingCandidates?: string[],
): PageExerciseSignal {
  const trimmed = text.trim();
  if (!trimmed) {
    return {
      isExercisePage: false,
      isAnswerPage: false,
      score: 0,
      anchorCount: 0,
      explicitProblemCount: 0,
      solutionCueCount: 0,
      hasExerciseHeading: false,
      hasOptionCluster: false,
    };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Guard against Table of Contents & Bibliography pages
  const dottedCount = lines.filter((l) => TOC_DOTTED_LINE_RE.test(l)).length;
  if (TOC_HEADING_RE.test(trimmed) || dottedCount >= 3 || REF_HEADING_RE.test(trimmed)) {
    return {
      isExercisePage: false,
      isAnswerPage: false,
      score: 0,
      anchorCount: 0,
      explicitProblemCount: 0,
      solutionCueCount: 0,
      hasExerciseHeading: false,
      hasOptionCluster: false,
    };
  }

  let hasExerciseHeading = false;
  let hasAnswerHeading = false;
  let extractedHeading: string | undefined;
  let anchorCount = 0;
  let explicitProblemCount = 0;
  let exampleCount = 0;
  let solutionCueCount = 0;
  let answerKeyPairCount = 0;
  const optionLetters = new Set<string>();

  for (const h of headingCandidates ?? []) {
    if (ANSWER_HEADING_LINE_RE.test(h)) {
      hasAnswerHeading = true;
      extractedHeading ??= h;
    } else if (EXERCISE_HEADING_LINE_RE.test(h) && !EXPLICIT_PROB_LINE_RE.test(h)) {
      hasExerciseHeading = true;
      extractedHeading ??= h;
    }
  }

  for (const line of lines) {
    if (ANSWER_HEADING_LINE_RE.test(line)) {
      hasAnswerHeading = true;
      extractedHeading ??= line;
      continue;
    }
    if (EXERCISE_HEADING_LINE_RE.test(line) && !EXPLICIT_PROB_LINE_RE.test(line)) {
      hasExerciseHeading = true;
      extractedHeading ??= line;
      continue;
    }

    if (EXPLICIT_PROB_LINE_RE.test(line)) {
      explicitProblemCount++;
      anchorCount++;
    } else if (EXAMPLE_PROB_LINE_RE.test(line)) {
      // Worked examples ("例 2-1") belong to lecture notes, not exercise workbooks
      exampleCount++;
    } else if (COMPOUND_PROB_LINE_RE.test(line)) {
      anchorCount++;
    } else if (ARABIC_PROB_LINE_RE.test(line)) {
      if (!SHORT_SECTION_HEADING_RE.test(line) || PROBLEM_VERB_OR_CUE_RE.test(line)) {
        anchorCount++;
      }
    }
    if (SOLUTION_CUE_LINE_RE.test(line)) {
      solutionCueCount++;
    }
    if (ANSWER_KEY_PAIR_LINE_RE.test(line) && !SHORT_SECTION_HEADING_RE.test(line)) {
      answerKeyPairCount++;
    }
    for (const m of line.matchAll(/(?:^|\s)([A-D])\s*[.、．)）]/g)) {
      optionLetters.add(m[1]!);
    }
  }

  const hasOptionCluster = optionLetters.size >= 3;
  const avgLineLen = lines.reduce((sum, l) => sum + l.length, 0) / Math.max(1, lines.length);

  const isAnswerPage =
    (hasAnswerHeading && (answerKeyPairCount >= 2 || anchorCount >= 2 || solutionCueCount >= 1)) ||
    (!hasExerciseHeading && exampleCount === 0 && answerKeyPairCount >= 4 && avgLineLen <= 46);

  const score = Number(
    (
      (hasExerciseHeading ? 3.0 : 0) +
      explicitProblemCount * 1.5 +
      (anchorCount - explicitProblemCount) * 1.0 +
      (hasOptionCluster ? 2.0 : 0) +
      solutionCueCount * 1.2 +
      (isAnswerPage ? 3.0 : 0)
    ).toFixed(2),
  );

  const isExercisePage =
    isAnswerPage ||
    explicitProblemCount >= 2 ||
    (hasExerciseHeading && (explicitProblemCount >= 1 || anchorCount >= 2)) ||
    (hasOptionCluster && anchorCount >= 2 && exampleCount === 0) ||
    (anchorCount >= 4 && exampleCount === 0 && (solutionCueCount >= 1 || anchorCount >= 5));

  return {
    isExercisePage,
    isAnswerPage,
    score,
    anchorCount,
    explicitProblemCount,
    solutionCueCount,
    hasExerciseHeading,
    hasOptionCluster,
    extractedHeading,
  };
}

function outlineExercisePages(outline: PdfOutlineItem[], pageCount: number): Set<number> {
  const result = new Set<number>();
  if (!outline.length) return result;
  const sorted = [...outline].sort((a, b) => a.page - b.page);
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (!OUTLINE_EXERCISE_RE.test(cur.title)) continue;
    const next = sorted.find((o, j) => j > i && o.level <= cur.level && o.page > cur.page);
    const end = next ? next.page - 1 : pageCount;
    for (let p = cur.page; p <= end; p++) result.add(p);
  }
  return result;
}

/**
 * Classify every PDF page of a Source into exercise/answer/lecture with consecutive-page smoothing
 * and deterministic manual override precedence (lecture > exercise+ranges > auto+ranges).
 */
export function classifySourceExercisePages(
  source: Pick<Source, 'contentMode' | 'exercisePageRanges' | 'outline' | 'pageCount' | 'pages'>,
  segments: Segment[],
  options?: { useHydratedText?: boolean },
): { pages: PdfPageMeta[]; signalsByPage: Map<number, PageExerciseSignal> } {
  const basePages = source.pages ?? [];
  const segByPage = new Map<number, Segment>();
  for (const s of segments) {
    if (s.page !== undefined) segByPage.set(s.page, s);
  }
  const readSegText = (seg?: Segment) => {
    if (!seg) return '';
    // Exclude PPTX speaker notes from structural exercise-page heuristics so oral notes never flip lecture decks to exercise mode!
    if (!options?.useHydratedText) {
      if (seg.slideBodyText !== undefined || seg.speakerNotes) {
        return getSlideBodyOnlyText(seg);
      }
      return seg.originalText ?? seg.text ?? '';
    }
    const baseBody =
      seg.slideBodyText !== undefined || seg.speakerNotes
        ? getSlideBodyOnlyText(seg)
        : (seg.originalText ?? seg.text ?? '');
    if (seg.vlmOcrText?.trim()) {
      return baseBody ? `${baseBody}\n${seg.vlmOcrText}` : seg.vlmOcrText;
    }
    const hydrated = seg.text || seg.originalText || '';
    if (seg.speakerNotes) {
      const notesMarker = `\n\n[演讲者备注]\n${seg.speakerNotes.trim()}`;
      return hydrated.replace(notesMarker, '').trim();
    }
    return hydrated;
  };

  const pageCount = source.pageCount ?? basePages.length;
  const outlineExPages = outlineExercisePages(source.outline ?? [], pageCount);
  const signalsByPage = new Map<number, PageExerciseSignal>();
  const autoFlags = new Map<number, { ex: boolean; ans: boolean; score: number }>();

  for (const meta of basePages) {
    const seg = segByPage.get(meta.page);
    const rawText = readSegText(seg);
    const sig = analyzeExercisePage(rawText, seg?.headingCandidates);
    signalsByPage.set(meta.page, sig);
    // Boost scanned pages under an exercise bookmark even before VLM populates raw text
    const boosted = outlineExPages.has(meta.page);
    autoFlags.set(meta.page, {
      ex: sig.isExercisePage || boosted,
      ans: sig.isAnswerPage,
      score: boosted ? Math.max(sig.score, 4.0) : sig.score,
    });
  }

  // Consecutive-page continuation: if p-1 is exercise and p has >=2 numbered anchors or >=1 problem+solution (no new chapter heading)
  for (let p = 2; p <= pageCount; p++) {
    const cur = autoFlags.get(p);
    const prev = autoFlags.get(p - 1);
    const sig = signalsByPage.get(p);
    if (!cur || cur.ex || !prev?.ex || !sig) continue;
    const seg = segByPage.get(p);
    const rawText = readSegText(seg).trim();
    if (!rawText) continue;
    const firstLine = rawText.split(/\r?\n/)[0]?.trim() ?? '';
    if (CHAPTER_HEADING_LINE_RE.test(firstLine)) continue;
    if (
      sig.explicitProblemCount >= 1 ||
      sig.hasExerciseHeading ||
      sig.anchorCount >= 2 ||
      (sig.anchorCount >= 1 && sig.solutionCueCount >= 1)
    ) {
      cur.ex = true;
      cur.score = Math.max(cur.score, 2.8);
    }
  }

  // Single-page gap smoothing: bridge single continuation page between two exercise pages
  for (let p = 2; p <= pageCount - 1; p++) {
    const cur = autoFlags.get(p);
    const prev = autoFlags.get(p - 1);
    const next = autoFlags.get(p + 1);
    if (!cur || cur.ex || !prev?.ex || !next?.ex) continue;
    const seg = segByPage.get(p);
    const rawText = readSegText(seg).trim();
    if (!rawText) continue;
    const firstLine = rawText.split(/\r?\n/)[0]?.trim() ?? '';
    if (CHAPTER_HEADING_LINE_RE.test(firstLine)) continue;
    cur.ex = true;
    cur.score = Math.max(cur.score, 2.5);
  }

  const mode = source.contentMode ?? 'auto';
  const ranges = source.exercisePageRanges;
  const hasRanges = Boolean(ranges?.length);

  const pages: PdfPageMeta[] = basePages.map((meta) => {
    const auto = autoFlags.get(meta.page) ?? { ex: false, ans: false, score: 0 };
    let isExercisePage = auto.ex;
    let isAnswerPage = auto.ans;

    if (mode === 'answer_key') {
      isExercisePage = false;
      isAnswerPage = true;
    } else if (mode === 'lecture') {
      isExercisePage = false;
      isAnswerPage = false;
    } else if (mode === 'exercise') {
      isExercisePage = hasRanges ? isPageInRanges(meta.page, ranges) : true;
      isAnswerPage = isExercisePage && auto.ans;
    } else if (hasRanges && isPageInRanges(meta.page, ranges)) {
      isExercisePage = true;
    }

    return {
      ...meta,
      isExercisePage,
      isAnswerPage,
      exerciseSignalScore: auto.score,
    };
  });

  return { pages, signalsByPage };
}
