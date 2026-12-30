import type { LLMProvider } from '../providers/types.js';
import {
  LLMAnswerKeyPageOutputSchema,
  type Chapter,
  type Citation,
  type CitationKind,
  type PdfOutlineItem,
  type Question,
  type QuestionAnswerStatus,
  type SourceKind,
} from '../types/schemas.js';
import { buildUniqueShortSourceLabels, formatCitationLabel } from '../utils/citation-format.js';
import { resolveQuestionAnswerStatus } from '../utils/diagram-utils.js';
import { repairAndParseJson } from '../utils/json-repair.js';

export interface ParsedProblemNumber {
  raw: string;
  canonical: string;
  chapterNum: number | null;
  itemNum: string;
  sectionPrefix?: string;
  hasChapterPrefix: boolean;
}

export interface AnswerKeyPageInput {
  sourceId: string;
  sourceName: string;
  sourceKind?: SourceKind;
  page: number;
  segmentId: string;
  text: string;
  outlineChapterNum?: number | null;
}

export interface ExtractedAnswerKeyEntry {
  sourceNumber: string;
  parsedNumber: ParsedProblemNumber;
  contextChapterNum: number | null;
  sectionHint?: string;
  answer: string;
  explanation: string;
  pages: number[];
  citations: Citation[];
  extractedBy: 'regex' | 'llm';
}

export interface BackfillTargetQuestion {
  question: Question;
  chapter: Chapter;
  effectiveStatus?: QuestionAnswerStatus;
}

export interface BackfillMatchResult {
  updatedQuestionsById: Map<string, Question>;
  matchedCount: number;
  preservedUserEditedCount: number;
  preservedOfficialCount: number;
  unmatchedEntryCount: number;
  remainingPendingCount: number;
  extractedCount: number;
}

const ZH_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** Parse Arabic integer ("12") or Chinese numeral ("十二", "二十四") into a positive integer. */
export function parseChineseOrArabicNumber(raw?: string): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{1,4}$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (/^[零〇一二两三四五六七八九十百]+$/.test(s)) {
    let total = 0;
    let current = 0;
    for (const ch of s) {
      if (ch === '百') {
        total += (current || 1) * 100;
        current = 0;
      } else if (ch === '十') {
        total += (current || 1) * 10;
        current = 0;
      } else {
        current = ZH_DIGIT_MAP[ch] ?? 0;
      }
    }
    total += current;
    return total > 0 ? total : null;
  }
  return null;
}

const COMPOUND_PROBLEM_LOOKAHEAD_RE = /^\s*\d{1,2}\s*[-–—－]\s*\d{1,3}(?![0-9a-zA-Z])/;

/**
 * Extract chapter number from a chapter heading, bookmark, or filename
 * (e.g. "第四章 根轨迹", "Chapter 4", "04_根轨迹", "4. 微分方程").
 * Never mistakes Chinese section headers ("一、选择题") or problem numbers ("4-20") for chapters.
 */
export function extractChapterNumberFromHeading(text?: string): number | null {
  if (!text?.trim()) return null;
  const s = text
    .trim()
    .replace(/^[#◆◇■□●○★☆▪▫•·\s*【[]+/, '')
    .trim();
  if (!s) return null;

  const zhChapter =
    /第\s*([零〇一二两三四五六七八九十百0-9]+)\s*[章讲回篇单元](?![0-9a-zA-Z])/.exec(s);
  if (zhChapter) return parseChineseOrArabicNumber(zhChapter[1]);

  const enChapter = /(?:Chapter|Ch\.?|Lecture|Unit|Part)\s*(\d{1,3})(?![0-9a-zA-Z])/i.exec(s);
  if (enChapter) return parseChineseOrArabicNumber(enChapter[1]);

  if (COMPOUND_PROBLEM_LOOKAHEAD_RE.test(s)) return null;

  const leadingNum = /^0*(\d{1,2})\s*(?:[_.\s]|(?:\.(?!\d)))\s*[\u4e00-\u9fffA-Za-z]/.exec(s);
  if (leadingNum) return parseChineseOrArabicNumber(leadingNum[1]);

  return null;
}

/**
 * Universal all-discipline problem number normalizer.
 * Handles: 习题4-20, 4-20, 4.20, 4-2-1, 第12题, 12., (12), T12, Q12, 一、1, 一、(1), A组1.
 * Note: avoids JS `\b` after Chinese characters, using `(?![0-9a-zA-Z])` instead.
 */
export function parseProblemNumber(raw?: string): ParsedProblemNumber | null {
  if (!raw?.trim()) return null;
  let s = raw
    .trim()
    .replace(/^[#*\s【[]+/, '')
    .replace(/[】\]*\s]+$/, '')
    .replace(/[（(]/g, '(')
    .replace(/[）)]/g, ')')
    .replace(/[–—－]/g, '-')
    .replace(/\s+/g, '');

  // Strip trailing punctuation / "题"
  s = s.replace(/(?:题|[.、．:：])+$/g, '');
  if (!s) return null;

  // 1. Section + item format: "一、1", "一.1", "一、(1)", "二-3", "A组1", "A组(1)"
  const zhSecMatch = /^([一二三四五六七八九十]+)[、.．\-:：]?[(]?(\d{1,3})[)]?(?![0-9a-zA-Z])/.exec(
    s,
  );
  if (zhSecMatch) {
    const secNum = parseChineseOrArabicNumber(zhSecMatch[1]);
    const secKey = secNum !== null ? String(secNum) : zhSecMatch[1]!;
    const item = String(Number.parseInt(zhSecMatch[2]!, 10));
    return {
      raw: raw.trim(),
      canonical: `sec${secKey}-${item}`,
      chapterNum: null,
      itemNum: item,
      sectionPrefix: secKey,
      hasChapterPrefix: false,
    };
  }

  const groupSecMatch = /^([A-Za-z])组[(]?(\d{1,3})[)]?(?![0-9a-zA-Z])/.exec(s);
  if (groupSecMatch) {
    const secKey = groupSecMatch[1]!.toUpperCase();
    const item = String(Number.parseInt(groupSecMatch[2]!, 10));
    return {
      raw: raw.trim(),
      canonical: `sec${secKey}-${item}`,
      chapterNum: null,
      itemNum: item,
      sectionPrefix: secKey,
      hasChapterPrefix: false,
    };
  }

  // Strip common Chinese/English problem prefixes
  let core = s.replace(
    /^(?:课后习题|同步练习|总复习题|复习题|练习题?|思考题|自测题|习题|例题?|题|第)/i,
    '',
  );
  core = core.replace(/^\((\d{1,3})\)$/, '$1');
  core = core.replace(/^[TtQq](\d{1,3}(?:[-.]\d{1,3})?)(?![0-9a-zA-Z])$/, '$1');
  core = core.replace(/(?:题|[.、．:：)）])+$/g, '');
  if (!core) return null;

  // 2. Compound chapter-item format: 4-20, 4.20, 4-2-1, 4.2.1
  const compound3 = /^0*(\d{1,2})[-.]0*(\d{1,3})[-.]0*(\d{1,3})(?![0-9a-zA-Z])$/.exec(core);
  if (compound3) {
    const ch = Number.parseInt(compound3[1]!, 10);
    const sub = `${Number.parseInt(compound3[2]!, 10)}-${Number.parseInt(compound3[3]!, 10)}`;
    return {
      raw: raw.trim(),
      canonical: `${ch}-${sub}`,
      chapterNum: ch,
      itemNum: sub,
      hasChapterPrefix: true,
    };
  }

  const compound2 = /^0*(\d{1,2})[-.]0*(\d{1,3})(?![0-9a-zA-Z])$/.exec(core);
  if (compound2) {
    const ch = Number.parseInt(compound2[1]!, 10);
    const item = String(Number.parseInt(compound2[2]!, 10));
    return {
      raw: raw.trim(),
      canonical: `${ch}-${item}`,
      chapterNum: ch,
      itemNum: item,
      hasChapterPrefix: true,
    };
  }

  // 3. Standalone integer item: 12, (12), T12, 第12题
  const simple = /^0*(\d{1,4})(?![0-9a-zA-Z])$/.exec(core);
  if (simple) {
    const item = String(Number.parseInt(simple[1]!, 10));
    return {
      raw: raw.trim(),
      canonical: item,
      chapterNum: null,
      itemNum: item,
      hasChapterPrefix: false,
    };
  }

  return null;
}

/** Fallback: extract leading problem number directly from question stem if `sourceNumber` was omitted. */
export function extractLeadingProblemNumberFromStem(stem: string): ParsedProblemNumber | null {
  const s = stem.trim();
  if (!s) return null;
  const m =
    /^(?:(?:课后习题|练习题?|思考题|自测题|复习题|习题)\s*\d{1,2}(?:[-–—－.]\d{1,3})+|第\s*\d{1,3}\s*题|[TtQq]\s*\d{1,3}|[一二三四五六七八九十]+[、.．]\s*[（(]?\d{1,3}[）)]?|\d{1,2}\s*[-–—－]\s*\d{1,3}|\d{1,3}\s*[.、．)）](?!\d)|[（(]\d{1,3}[）)])(?![0-9a-zA-Z])/.exec(
      s,
    );
  return m ? parseProblemNumber(m[0]) : null;
}

/** Build page -> active chapter number lookup from a PDF's outline bookmarks. */
export function buildOutlineChapterMap(
  outline: PdfOutlineItem[] | undefined,
  pageCount: number,
): Map<number, number> {
  const map = new Map<number, number>();
  if (!outline?.length || pageCount <= 0) return map;
  const markers: Array<{ page: number; chapterNum: number }> = [];
  for (const item of [...outline].sort((a, b) => a.page - b.page)) {
    const chNum = extractChapterNumberFromHeading(item.title);
    if (chNum !== null && item.page >= 1 && item.page <= pageCount) {
      markers.push({ page: item.page, chapterNum: chNum });
    }
  }
  for (let i = 0; i < markers.length; i++) {
    const start = markers[i]!.page;
    const end = i + 1 < markers.length ? markers[i + 1]!.page - 1 : pageCount;
    for (let p = start; p <= end; p++) {
      map.set(p, markers[i]!.chapterNum);
    }
  }
  return map;
}

const PAGE_FOOTER_RE =
  /^\s*(?:[~～\-—–·•]{1,4}\s*\d{1,4}\s*[~～\-—–·•]{1,4}|第\s*\d{1,4}\s*页(?:\s*\/\s*共\s*\d+\s*页)?|[-—–]\s*\d{1,4}\s*[-—–])\s*$/;
const RUNNING_HEADER_RE =
  /^\s*[◆◇■□●○★☆▪▫•·]?\s*(?:参考答案|习题解答|答案与提示|答案解析|部分习题参考答案|Answer\s*Key|Solutions?)\s*$/i;
const CHAPTER_HEADING_LINE_RE =
  /^\s*(?:#{1,4}\s*|\*{1,2})?(?:[◆◇■□●○★☆]?\s*)?(?:第\s*[零〇一二两三四五六七八九十百0-9]+\s*[章讲回篇单元]|(?:Chapter|Ch\.?|Lecture|Unit|Part)\s*\d{1,3}(?![0-9a-zA-Z]))[^\n]{0,60}$/i;
const SECTION_HEADING_LINE_RE =
  /^\s*(?:#{1,4}\s*|\*{1,2})?(?:([一二三四五六七八九十]+)[、.．]\s*(?:选择|单选|多选|填空|判断|简答|计算|证明|综合|应用|分析|解答|名词解释|问答题|思考题|基础题|提高题|强化题)|([A-Za-z])\s*组(?:\s|[:：]|$))/;
const TOC_OR_COVER_RE = /(?:目\s*录|Table\s+of\s+Contents|\.{5,}\s*\d+)/i;

const EXPLICIT_COMPOUND_LINE_RE =
  /^\s*(?:#{1,4}\s*|\*{1,2}|【)?((?:课后习题|练习题?|思考题|自测题|复习题|习题|题)\s*\d{1,2}\s*[-–—－.]\s*\d{1,3}(?:\s*[-–—－.]\s*\d{1,2})?|\d{1,2}\s*[-–—－]\s*\d{1,3}(?:\s*[-–—－]\s*\d{1,2})?)(?![0-9a-zA-Z])(?:\s*[】*]|\s*[（(][^）)\n]{1,36}[）)])*\s*[.、．:：)）]*\s*(.*)$/;
const DOT_COMPOUND_LINE_RE =
  /^\s*(?:#{1,4}\s*|\*{1,2}|【)?(\d{1,2}\.\d{1,3}(?:\.\d{1,2})?)(?![0-9a-zA-Z])(?:\s*[】*]|\s*[（(][^）)\n]{1,36}[）)])*\s*(?:[.、．:：)）]|\s+)(.*)$/;
const EXPLICIT_PREFIXED_LINE_RE =
  /^\s*(?:#{1,4}\s*|\*{1,2}|【)?((?:课后习题|练习题?|思考题|自测题|复习题|习题)\s*\d{1,3}|第\s*\d{1,3}\s*题|[TtQq]\s*\d{1,3})(?![0-9a-zA-Z])(?:\s*[】*]|\s*[（(][^）)\n]{1,36}[）)])*\s*[.、．:：)）]*\s*(.*)$/;
const SECTION_ITEM_LINE_RE =
  /^\s*([一二三四五六七八九十]+[、.．]\s*[（(]?\d{1,3}[）)]?)(?![0-9a-zA-Z])\s*[.、．:：)）]*\s*(.*)$/;
const ARABIC_HEADER_LINE_RE = /^\s*(\d{1,3})\s*([.、．:：)）])(?!\d)\s*(.*)$/;
const PAREN_HEADER_LINE_RE = /^\s*([（(]\d{1,3}[）)])\s*[.、．:：]*\s*(.*)$/;

const INLINE_MULTI_PAIR_RE =
  /(?:^|\s)((?:习题\s*)?\d{1,2}[-–—－.]\d{1,3}|(?:第\s*\d{1,3}\s*题)|[TtQq]\s*\d{1,3}|[（(]\d{1,3}[）)]|\d{1,3})\s*[.、．:：)）]\s*([^\s][^\n]{0,40}?)(?=\s+(?:(?:习题\s*)?\d{1,2}[-–—－.]\d{1,3}|(?:第\s*\d{1,3}\s*题)|[TtQq]\s*\d{1,3}|[（(]\d{1,3}[）)]|\d{1,3})\s*[.、．:：)）]|$)/g;

const ANSWER_CUE_RE =
  /(?:答案|参考答案|解答|解析|解\s*[:：]|答\s*[:：]|证明\s*[:：]|证\s*[:：]|【解】|【答案】|【解析】|^[A-Ha-h](?:[,，、/][A-Ha-h])*$|=|\\frac|\\int|\\sum|因此|故|所以|选\s*[A-Ha-h])/i;

function splitCompactInlineAnswers(line: string): Array<{ numRaw: string; body: string }> | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 260) return null;
  // Require at least 2 distinct entries separated by whitespace on one line (e.g. "1. B  2. A  3. C")
  const matches: Array<{ numRaw: string; body: string }> = [];
  for (const m of trimmed.matchAll(INLINE_MULTI_PAIR_RE)) {
    const numRaw = m[1]!.trim();
    const body = m[2]!.trim();
    if (!body || !parseProblemNumber(numRaw)) continue;
    matches.push({ numRaw, body });
  }
  if (matches.length < 2) return null;
  // Guard against false-splitting prose that happens to contain "(1) ... (2) ..." in a long sentence
  const allShort = matches.every((x) => x.body.length <= 36);
  const hasConsecutiveOrMultiChoice =
    allShort &&
    (matches.every((x) => /^[A-Ha-h√×TF对错\d$+-]/.test(x.body)) || matches.length >= 3);
  return hasConsecutiveOrMultiChoice ? matches : null;
}

/** Separate concise answer from full worked explanation while preserving every derivation step. */
export function splitAnswerAndExplanation(rawBody: string): {
  answer: string;
  explanation: string;
} {
  const body = rawBody.trim();
  if (!body) return { answer: '', explanation: '' };

  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Explicit "答案：..." + "解析/解：..."
  let explicitAns = '';
  const expLines: string[] = [];
  let inExp = false;

  for (const line of lines) {
    const ansM =
      /^(?:【?\s*(?:参考答案|标准答案|答案|答)\s*】?\s*[:：]|Answer\s*[:.])\s*(.+)$/i.exec(line);
    const expM =
      /^(?:【?\s*(?:解析|详解|解答|解|证明|证|提示|分析)\s*】?\s*[:：]|Solution\s*[:.]|Proof\s*[:.])\s*(.*)$/i.exec(
        line,
      );
    if (ansM && !inExp) {
      // Check if same line also has "解析："
      const inlineExp = /(.*?)\s+(?:【?\s*(?:解析|解答|解|证明)\s*】?\s*[:：])\s*(.+)$/.exec(
        ansM[1]!,
      );
      if (inlineExp) {
        explicitAns = inlineExp[1]!.trim();
        expLines.push(inlineExp[2]!.trim());
        inExp = true;
      } else {
        explicitAns = explicitAns ? `${explicitAns} ${ansM[1]!.trim()}` : ansM[1]!.trim();
      }
      continue;
    }
    if (expM) {
      inExp = true;
      if (expM[1]?.trim()) expLines.push(expM[1].trim());
      continue;
    }
    if (inExp) {
      expLines.push(line);
    } else if (explicitAns) {
      expLines.push(line);
    } else {
      expLines.push(line);
    }
  }

  if (explicitAns) {
    const explanation = expLines.length ? expLines.join('\n') : body;
    return { answer: explicitAns, explanation };
  }

  // Single short line (e.g., "B", "$x=2$", "B。因为...")
  if (lines.length === 1 && body.length <= 120) {
    const cleaned = body.replace(/^(?:【?\s*(?:解|解答|答|答案|解析)\s*】?\s*[:：]\s*)/, '').trim();
    const choiceWithReason = /^([A-Ha-h](?:\s*[,，、/]\s*[A-Ha-h])*)\s*[。；;，,（(]\s*(.+)$/.exec(
      cleaned,
    );
    if (choiceWithReason) {
      return {
        answer: choiceWithReason[1]!.replace(/\s+/g, '').toUpperCase(),
        explanation: cleaned,
      };
    }
    return {
      answer: cleaned || body,
      explanation: cleaned.length <= 12 ? `官方参考答案：${cleaned}` : cleaned,
    };
  }

  // Multi-line worked solution: look for final conclusion line ("答：...", "综上...", "故...", "因此...")
  for (let i = lines.length - 1; i >= 0; i--) {
    const ln = lines[i]!;
    const tailAns = /^(?:【?\s*(?:答|答案|结论)\s*】?\s*[:：])\s*(.+)$/.exec(ln);
    if (tailAns) {
      return { answer: tailAns[1]!.trim(), explanation: body };
    }
  }
  const lastLine = lines[lines.length - 1]!;
  if (
    lastLine.length <= 200 &&
    /^(?:综上|故|因此|所以|即|由此可得|最终|答案为|选\s*[A-Ha-h])/.test(lastLine)
  ) {
    return { answer: lastLine, explanation: body };
  }

  // Fallback: concise summary in answer, full text in explanation.
  // Skip leading metadata lines like "难度：★★☆" / "考点：..." so the brief answer shows real math/conclusion.
  const META_HEADER_LINE_RE =
    /^(?:【?\s*(?:难度|考点|知识点|核心考点|考查点|题型|出处|来源|标签|星级|提示标签)\s*】?\s*[:：])/;
  const LEADING_SOLVE_PREFIX_RE = /^(?:【?\s*(?:解|解答|证明|证|解析|分析)\s*】?\s*[:：]\s*)/;
  const contentLine =
    lines.find(
      (ln) =>
        !META_HEADER_LINE_RE.test(ln) && ln.replace(LEADING_SOLVE_PREFIX_RE, '').trim().length > 0,
    ) ?? lines[0]!;
  const firstClean = contentLine.replace(LEADING_SOLVE_PREFIX_RE, '').trim();
  const concise = firstClean.length <= 180 ? firstClean : `${firstClean.slice(0, 177).trimEnd()}…`;
  return {
    answer: concise || body.slice(0, 180),
    explanation: body,
  };
}

function makeAnswerKeyCitation(
  pageRec: {
    sourceId: string;
    sourceName: string;
    sourceKind?: SourceKind;
    page: number;
    segmentId: string;
    quote?: string;
  },
  singleAnswerKeySource: boolean,
  uniqueShortPrefix?: string,
): Citation {
  const citeKind: CitationKind = pageRec.sourceKind === 'pptx' ? 'pptx' : 'pdf';
  const label = singleAnswerKeySource
    ? citeKind === 'pptx'
      ? `ppt:答案册·p${pageRec.page}`
      : `答案册·p${pageRec.page}`
    : formatCitationLabel(
        { kind: citeKind, page: pageRec.page },
        uniqueShortPrefix ?? pageRec.sourceName,
        uniqueShortPrefix ? { preShortened: true } : undefined,
      );
  return {
    kind: citeKind,
    label,
    sourceId: pageRec.sourceId,
    segmentId: pageRec.segmentId,
    page: pageRec.page,
    quote: pageRec.quote,
    confidence: 'high',
  };
}

const ANSWER_KEY_EXTRACT_SYSTEM_PROMPT = [
  '你是严谨的大学课程配套答案册结构化摘录专家（只做原文摘录，严禁自行求解或编造）。',
  '1. 请从给定的答案册页面原文中逐条摘录所有题号（sourceNumber）、答案（answer）与完整解析（explanation）。',
  '2. 保留原题号格式（如 "习题4-20"、"4.20"、"12"、"一、1"）；若页内出现章节标题，请填入 chapterHint（如 "第4章"）。',
  '3. 正文用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写。',
  '4. 严禁补全原页没有的答案或自行推导原页未写的内容；若本页为封面/目录/空白页则返回 {"entries":[]}。',
  '5. JSON 格式：{"entries":[{"sourceNumber":"...","chapterHint":"...","answer":"...","explanation":"..."}]}。',
].join('\n');

interface WorkingEntry {
  sourceNumber: string;
  parsedNumber: ParsedProblemNumber;
  contextChapterNum: number | null;
  sectionHint?: string;
  bodyLines: string[];
  pageRecords: Array<{
    sourceId: string;
    sourceName: string;
    sourceKind?: SourceKind;
    page: number;
    segmentId: string;
    quote?: string;
  }>;
}

/**
 * Extract structured answer entries from ordered pages of one or more answer-key PDFs:
 * - Fast deterministic regex parser with cross-page long-solution stitching (preserving all covered pages).
 * - Style-aware sub-step guard so "(1)/(2)" or "1./2." inside a worked proof never splits a problem.
 * - Automatic LLM structured extraction fallback (strictly no blind solving) for messy/dense pages.
 */
export async function extractAnswerKeyEntriesFromPages(params: {
  courseId?: string;
  pages: AnswerKeyPageInput[];
  singleAnswerKeySource?: boolean;
  llm?: LLMProvider;
  jsonMode?: 'json_object' | 'prompt_only';
  maxOutputTokens?: number;
  signal?: AbortSignal;
}): Promise<ExtractedAnswerKeyEntry[]> {
  const ordered = [...params.pages].sort(
    (a, b) => a.sourceId.localeCompare(b.sourceId) || a.page - b.page,
  );
  if (!ordered.length) return [];

  const singleSource =
    params.singleAnswerKeySource ?? new Set(ordered.map((p) => p.sourceId)).size <= 1;
  const sourceInputs: Array<{ id: string; name: string }> = [];
  const seenSourceIds = new Set<string>();
  for (const p of ordered) {
    if (seenSourceIds.has(p.sourceId)) continue;
    seenSourceIds.add(p.sourceId);
    sourceInputs.push({ id: p.sourceId, name: p.sourceName });
  }
  const uniqueShortLabels = buildUniqueShortSourceLabels(sourceInputs);

  // Pass 1: sniff dominant numbering style per source so sub-steps don't split compound problems
  const styleBySource = new Map<
    string,
    { compoundCount: number; explicitCount: number; arabicCount: number; parenCount: number }
  >();
  for (const p of ordered) {
    const stat = styleBySource.get(p.sourceId) ?? {
      compoundCount: 0,
      explicitCount: 0,
      arabicCount: 0,
      parenCount: 0,
    };
    for (const rawLine of p.text.split(/\r?\n/)) {
      const ln = rawLine.trim();
      if (!ln || CHAPTER_HEADING_LINE_RE.test(ln) || SECTION_HEADING_LINE_RE.test(ln)) continue;
      if (EXPLICIT_COMPOUND_LINE_RE.test(ln)) stat.compoundCount++;
      else if (EXPLICIT_PREFIXED_LINE_RE.test(ln)) stat.explicitCount++;
      else if (ARABIC_HEADER_LINE_RE.test(ln)) stat.arabicCount++;
      else if (PAREN_HEADER_LINE_RE.test(ln)) stat.parenCount++;
    }
    styleBySource.set(p.sourceId, stat);
  }

  const entries: ExtractedAnswerKeyEntry[] = [];
  const fallbackPages: Array<{ page: AnswerKeyPageInput; chapterNum: number | null }> = [];

  let activeSourceId = '';
  let currentChapterNum: number | null = null;
  let currentSectionKey: string | undefined;
  let currentEntry: WorkingEntry | null = null;

  const finalizeCurrent = () => {
    if (!currentEntry) return;
    const rawBody = currentEntry.bodyLines.join('\n').trim();
    if (!rawBody) {
      currentEntry = null;
      return;
    }
    const { answer, explanation } = splitAnswerAndExplanation(rawBody);
    if (!answer.trim()) {
      currentEntry = null;
      return;
    }
    const seenPages = new Set<string>();
    const citations: Citation[] = [];
    const pages: number[] = [];
    for (const pr of currentEntry.pageRecords) {
      const k = `${pr.sourceId}:${pr.page}`;
      if (seenPages.has(k)) continue;
      seenPages.add(k);
      pages.push(pr.page);
      citations.push(makeAnswerKeyCitation(pr, singleSource, uniqueShortLabels.get(pr.sourceId)));
    }
    entries.push({
      sourceNumber: currentEntry.sourceNumber,
      parsedNumber: currentEntry.parsedNumber,
      contextChapterNum: currentEntry.contextChapterNum,
      sectionHint: currentEntry.sectionHint,
      answer,
      explanation,
      pages,
      citations,
      extractedBy: 'regex',
    });
    currentEntry = null;
  };

  for (const page of ordered) {
    if (page.sourceId !== activeSourceId) {
      finalizeCurrent();
      activeSourceId = page.sourceId;
      currentChapterNum = null;
      currentSectionKey = undefined;
    }
    if (page.outlineChapterNum !== undefined && page.outlineChapterNum !== null) {
      if (currentChapterNum !== page.outlineChapterNum) {
        finalizeCurrent();
        currentChapterNum = page.outlineChapterNum;
        currentSectionKey = undefined;
      }
    }

    const trimmedPage = page.text.trim();
    if (!trimmedPage) continue;
    if (TOC_OR_COVER_RE.test(trimmedPage) && trimmedPage.split(/\r?\n/).length <= 40) {
      const dotted = trimmedPage.split(/\r?\n/).filter((l) => /[.·…]{4,}\s*\d+\s*$/.test(l)).length;
      if (dotted >= 3 || /(?:^|\n)\s*目\s*录\s*(?:$|\n)/.test(trimmedPage)) {
        finalizeCurrent();
        continue;
      }
    }

    const pageRec = {
      sourceId: page.sourceId,
      sourceName: page.sourceName,
      sourceKind: page.sourceKind,
      page: page.page,
      segmentId: page.segmentId,
      quote: trimmedPage.replace(/\s+/g, ' ').slice(0, 60) || undefined,
    };
    const srcStyle = styleBySource.get(page.sourceId)!;
    const preferCompoundOrExplicit = srcStyle.compoundCount >= 2 || srcStyle.explicitCount >= 2;

    const rawLines = trimmedPage.split(/\r?\n/);
    const cleanLines = rawLines
      .map((l) => l.trim())
      .filter((l, idx, arr) => {
        if (!l) return false;
        if (PAGE_FOOTER_RE.test(l)) return false;
        if (RUNNING_HEADER_RE.test(l)) return false;
        if ((idx === 0 || idx === arr.length - 1) && /^\d{1,4}$/.test(l)) {
          const n = Number.parseInt(l, 10);
          if (n === page.page || Math.abs(n - page.page) <= 10) return false;
        }
        return true;
      });

    let headersFoundOnPage = 0;
    let continuedOnPage = false;
    let prevNonEmptyLine = '';

    for (let li = 0; li < cleanLines.length; li++) {
      const line = cleanLines[li]!;
      const nextLine = cleanLines[li + 1] ?? '';

      // Chapter heading resets active entry & updates chapter context
      if (CHAPTER_HEADING_LINE_RE.test(line)) {
        const chNum = extractChapterNumberFromHeading(line);
        if (chNum !== null) {
          finalizeCurrent();
          currentChapterNum = chNum;
          currentSectionKey = undefined;
          prevNonEmptyLine = line;
          continue;
        }
      }

      // Section heading (e.g. "一、选择题", "A组")
      const secHeadingMatch = SECTION_HEADING_LINE_RE.exec(line);
      if (secHeadingMatch && line.length <= 36) {
        finalizeCurrent();
        const zhSec = secHeadingMatch[1] ? parseChineseOrArabicNumber(secHeadingMatch[1]) : null;
        currentSectionKey = zhSec !== null ? String(zhSec) : secHeadingMatch[2]?.toUpperCase();
        prevNonEmptyLine = line;
        continue;
      }

      // Inline multi-entry compact answer row (e.g. "1. B  2. A  3. C  4. D")
      const compactItems = splitCompactInlineAnswers(line);
      if (compactItems) {
        finalizeCurrent();
        for (const item of compactItems) {
          const parsed = parseProblemNumber(item.numRaw);
          if (!parsed) continue;
          const effParsed =
            !parsed.hasChapterPrefix && !parsed.sectionPrefix && currentSectionKey
              ? { ...parsed, sectionPrefix: currentSectionKey }
              : parsed;
          const { answer, explanation } = splitAnswerAndExplanation(item.body);
          entries.push({
            sourceNumber: item.numRaw,
            parsedNumber: effParsed,
            contextChapterNum: effParsed.chapterNum ?? currentChapterNum,
            sectionHint: currentSectionKey,
            answer,
            explanation,
            pages: [page.page],
            citations: [makeAnswerKeyCitation(pageRec, singleSource)],
            extractedBy: 'regex',
          });
          headersFoundOnPage++;
        }
        prevNonEmptyLine = line;
        continue;
      }

      // Check top-level problem header patterns in priority order
      let matchedNumRaw: string | null = null;
      let matchedRest = '';

      const mExplicitCompound = EXPLICIT_COMPOUND_LINE_RE.exec(line);
      if (mExplicitCompound) {
        matchedNumRaw = mExplicitCompound[1]!.trim();
        matchedRest = (mExplicitCompound[2] ?? '').trim();
      }

      if (!matchedNumRaw) {
        const mDotCompound = DOT_COMPOUND_LINE_RE.exec(line);
        if (mDotCompound) {
          const rest = (mDotCompound[2] ?? '').trim();
          const looksLikeAnswer =
            ANSWER_CUE_RE.test(rest) ||
            ANSWER_CUE_RE.test(nextLine) ||
            rest.length === 0 ||
            /^[A-Ha-h\d$（(]/.test(rest);
          const looksLikeSectionTitle =
            /^[\u4e00-\u9fff\s]{2,18}(?:概述|简介|小结|性质|定义|原理|概念|方法|法则|应用)$/.test(
              rest,
            );
          if (looksLikeAnswer && !looksLikeSectionTitle) {
            matchedNumRaw = mDotCompound[1]!.trim();
            matchedRest = rest;
          }
        }
      }

      if (!matchedNumRaw) {
        const mExplicitPrefixed = EXPLICIT_PREFIXED_LINE_RE.exec(line);
        if (mExplicitPrefixed) {
          matchedNumRaw = mExplicitPrefixed[1]!.trim();
          matchedRest = (mExplicitPrefixed[2] ?? '').trim();
        }
      }

      if (!matchedNumRaw) {
        const mSecItem = SECTION_ITEM_LINE_RE.exec(line);
        if (mSecItem) {
          matchedNumRaw = mSecItem[1]!.trim();
          matchedRest = (mSecItem[2] ?? '').trim();
        }
      }

      if (!matchedNumRaw) {
        const mArabic = ARABIC_HEADER_LINE_RE.exec(line);
        if (mArabic) {
          const itemNum = Number.parseInt(mArabic[1]!, 10);
          const rest = (mArabic[3] ?? '').trim();
          const prevWasSolutionLead = /(?:解|解答|解析|证明|证|步骤)\s*[:：]$/.test(
            prevNonEmptyLine,
          );
          const curItemNum = currentEntry?.parsedNumber.itemNum
            ? Number.parseInt(currentEntry.parsedNumber.itemNum, 10)
            : NaN;
          // Guard against "1. 第一步" sub-steps inside an open compound problem or higher-numbered solution
          const looksLikeSubstep =
            prevWasSolutionLead ||
            (currentEntry !== null &&
              currentEntry.parsedNumber.hasChapterPrefix &&
              !currentSectionKey) ||
            (currentEntry !== null &&
              Number.isFinite(curItemNum) &&
              curItemNum >= 3 &&
              itemNum === 1 &&
              !ANSWER_CUE_RE.test(rest));
          if (!looksLikeSubstep) {
            matchedNumRaw = `${mArabic[1]!}${mArabic[2]!}`;
            matchedRest = rest;
          }
        }
      }

      if (
        !matchedNumRaw &&
        !preferCompoundOrExplicit &&
        srcStyle.arabicCount < 2 &&
        srcStyle.parenCount >= 2
      ) {
        const mParen = PAREN_HEADER_LINE_RE.exec(line);
        if (mParen) {
          matchedNumRaw = mParen[1]!.trim();
          matchedRest = (mParen[2] ?? '').trim();
        }
      }

      if (matchedNumRaw) {
        const parsed = parseProblemNumber(matchedNumRaw);
        if (parsed) {
          finalizeCurrent();
          const effParsed =
            !parsed.hasChapterPrefix && !parsed.sectionPrefix && currentSectionKey
              ? { ...parsed, sectionPrefix: currentSectionKey }
              : parsed;
          currentEntry = {
            sourceNumber: matchedNumRaw.replace(/[.、．:：)）]+$/, '').trim(),
            parsedNumber: effParsed,
            contextChapterNum: effParsed.chapterNum ?? currentChapterNum,
            sectionHint: currentSectionKey,
            bodyLines: matchedRest ? [matchedRest] : [],
            pageRecords: [pageRec],
          };
          headersFoundOnPage++;
          prevNonEmptyLine = line;
          continue;
        }
      }

      // Continuation line of currently open entry (including cross-page long solution!)
      if (currentEntry) {
        currentEntry.bodyLines.push(line);
        if (
          !currentEntry.pageRecords.some(
            (pr) => pr.sourceId === pageRec.sourceId && pr.page === pageRec.page,
          )
        ) {
          currentEntry.pageRecords.push(pageRec);
        }
        continuedOnPage = true;
      }
      prevNonEmptyLine = line;
    }

    if (headersFoundOnPage === 0 && !continuedOnPage && trimmedPage.length >= 30) {
      fallbackPages.push({ page, chapterNum: currentChapterNum });
    }
  }
  finalizeCurrent();

  // Pass 2: LLM structured extraction fallback ONLY for pages regex couldn't parse
  if (fallbackPages.length > 0 && params.llm) {
    for (const fb of fallbackPages) {
      const p = fb.page;
      const pageRec = {
        sourceId: p.sourceId,
        sourceName: p.sourceName,
        sourceKind: p.sourceKind,
        page: p.page,
        segmentId: p.segmentId,
        quote: p.text.replace(/\s+/g, ' ').trim().slice(0, 60) || undefined,
      };
      try {
        const res = await params.llm.completeJson({
          systemPrompt: ANSWER_KEY_EXTRACT_SYSTEM_PROMPT,
          userPrompt: [
            `# 答案册页面：${p.sourceName} 第 ${p.page} 页${fb.chapterNum ? `（当前章号参考：第 ${fb.chapterNum} 章）` : ''}`,
            '请仅摘录原文中已存在的题号、答案与解析，严禁自行求解或编造：',
            p.text.trim(),
          ].join('\n\n'),
          jsonMode: params.jsonMode ?? 'json_object',
          maxOutputTokens: params.maxOutputTokens ?? 6144,
          signal: params.signal,
          meta: {
            courseId: params.courseId ?? '',
            chapterId: 'answer_key',
            chapterTitle: p.sourceName,
            hasAlignment: false,
            pdfRefs: [`P${p.page}`],
            transcriptRefs: [],
            textRefs: [],
            taskKind: 'answer_key_extract',
            unitKey: `answer_key:${p.sourceId}:p${p.page}`,
            pageRange: { start: p.page, end: p.page },
          },
        });
        if (res.finishReason === 'length') continue;
        const parsed = LLMAnswerKeyPageOutputSchema.parse(repairAndParseJson(res.content));
        for (const item of parsed.entries) {
          const parsedNum = parseProblemNumber(item.sourceNumber);
          if (!parsedNum) continue;
          const hintCh =
            parsedNum.chapterNum ??
            extractChapterNumberFromHeading(item.chapterHint) ??
            fb.chapterNum;
          entries.push({
            sourceNumber: item.sourceNumber.trim(),
            parsedNumber: parsedNum,
            contextChapterNum: hintCh,
            answer: item.answer.trim(),
            explanation: item.explanation.trim() || item.answer.trim(),
            pages: [p.page],
            citations: [makeAnswerKeyCitation(pageRec, singleSource)],
            extractedBy: 'llm',
          });
        }
      } catch {
        /* fallback page parse failed: keep regex entries from other pages intact */
      }
    }
  }

  return entries;
}

const CHOICE_SHAPE_RE = /^[A-Ha-h](?:\s*[,，、/]\s*[A-Ha-h])*$/;

function resolveTargetChapterNum(qParsed: ParsedProblemNumber, chapter: Chapter): number | null {
  if (qParsed.chapterNum !== null) return qParsed.chapterNum;
  return (
    extractChapterNumberFromHeading(chapter.title) ??
    extractChapterNumberFromHeading(chapter.parentTitle) ??
    extractChapterNumberFromHeading(chapter.sourceGroupTitle)
  );
}

/**
 * Non-destructively match extracted answer-key entries onto course questions:
 * - Overwrites `pending` and `inferred` questions -> upgrades to `official`, `answerInferred: false`, `confidence: 'high'`.
 * - NEVER overwrites `user_edited` questions (and preserves already-`official` questions).
 * - Disambiguates short problem numbers ("12.", "(12)", "第12题") using chapter numbers.
 * - Preserves `id` and `dedupeHash` untouched so `mastery.jsonl` stays 100% bound.
 */
export function matchAndBackfillQuestions(params: {
  targets: BackfillTargetQuestion[];
  entries: ExtractedAnswerKeyEntry[];
}): BackfillMatchResult {
  const { targets, entries } = params;
  const usedEntryIndices = new Set<number>();

  // Index entries by itemNum for fast lookup
  const entriesByItem = new Map<string, number[]>();
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i]!.parsedNumber.itemNum;
    const list = entriesByItem.get(item) ?? [];
    list.push(i);
    entriesByItem.set(item, list);
  }

  const updatedQuestionsById = new Map<string, Question>();
  let matchedCount = 0;
  let preservedUserEditedCount = 0;
  let preservedOfficialCount = 0;
  let remainingPendingCount = 0;

  for (const target of targets) {
    const q = target.question;
    const status = target.effectiveStatus ?? resolveQuestionAnswerStatus(q);

    if (status === 'user_edited') {
      preservedUserEditedCount++;
      continue;
    }
    if (status === 'official') {
      preservedOfficialCount++;
      continue;
    }

    const qParsed =
      parseProblemNumber(q.sourceNumber) ?? extractLeadingProblemNumberFromStem(q.stem);
    if (!qParsed) {
      if (status === 'pending') remainingPendingCount++;
      continue;
    }

    const qChapterNum = resolveTargetChapterNum(qParsed, target.chapter);
    const candidateIndices = entriesByItem.get(qParsed.itemNum) ?? [];

    // P1-3: When the target question has NO chapter number and multiple answer-key candidates
    // share the same item number, never guess across chapters — abandon and keep pending
    // (the only safe exception is a chapterless single-paper key uniquely disambiguated by sectionPrefix).
    if (qChapterNum === null && candidateIndices.length > 1) {
      const anyEntryHasChapter = candidateIndices.some((idx) => {
        const e = entries[idx]!;
        return (e.parsedNumber.chapterNum ?? e.contextChapterNum) !== null;
      });
      if (!qParsed.sectionPrefix || anyEntryHasChapter) {
        if (status === 'pending') remainingPendingCount++;
        continue;
      }
      const sameSectionCandidates = candidateIndices.filter(
        (idx) => entries[idx]!.parsedNumber.sectionPrefix === qParsed.sectionPrefix,
      );
      if (sameSectionCandidates.length !== 1) {
        if (status === 'pending') remainingPendingCount++;
        continue;
      }
    }

    const MIN_CONFIDENT_SCORE = 50;
    let bestIdx = -1;
    let bestScore = -1;
    let bestTieCount = 0;

    for (const idx of candidateIndices) {
      const e = entries[idx]!;
      const eChapterNum = e.parsedNumber.chapterNum ?? e.contextChapterNum;

      // Hard chapter disambiguation: never cross-match different known chapters!
      if (qChapterNum !== null && eChapterNum !== null && qChapterNum !== eChapterNum) {
        continue;
      }

      // If both specify section prefixes (e.g. "一、1" vs "二、1"), they must match
      if (
        qParsed.sectionPrefix &&
        e.parsedNumber.sectionPrefix &&
        qParsed.sectionPrefix !== e.parsedNumber.sectionPrefix
      ) {
        continue;
      }

      // If question explicitly has chapter prefix (e.g. 4-20) and entry has NO chapter info at all,
      // only allow if there's literally 1 candidate in the entire answer key for that itemNum
      if (qParsed.hasChapterPrefix && eChapterNum === null && candidateIndices.length > 1) {
        continue;
      }

      // Base confidence score: requires either exact chapter match or unambiguous single candidate
      let baseScore = 0;
      if (qChapterNum !== null && eChapterNum !== null && qChapterNum === eChapterNum) {
        baseScore = 100;
        if (qParsed.hasChapterPrefix && e.parsedNumber.hasChapterPrefix) baseScore += 20;
      } else if (candidateIndices.length === 1) {
        baseScore = qChapterNum === null && eChapterNum === null ? 60 : 55;
      } else if (
        qChapterNum === null &&
        eChapterNum === null &&
        qParsed.sectionPrefix &&
        e.parsedNumber.sectionPrefix === qParsed.sectionPrefix
      ) {
        baseScore = 60;
      }

      // Reject low-confidence ambiguous matches before applying secondary bonuses
      if (baseScore < MIN_CONFIDENT_SCORE) {
        continue;
      }

      let score = baseScore;
      if (
        qParsed.sectionPrefix &&
        e.parsedNumber.sectionPrefix &&
        qParsed.sectionPrefix === e.parsedNumber.sectionPrefix
      ) {
        score += 30;
      } else if (!qParsed.sectionPrefix && !e.parsedNumber.sectionPrefix) {
        // Exact structural parity (e.g., plain "1." prefers plain "1." over "一、1" in same chapter)
        score += 10;
      }

      // Shape alignment bonus (choice answer letter for choice questions)
      const isChoiceQ = q.type === 'choice';
      const isChoiceAns = CHOICE_SHAPE_RE.test(e.answer.trim());
      if (isChoiceQ === isChoiceAns) score += 15;

      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
        bestTieCount = 1;
      } else if (score === bestScore) {
        bestTieCount++;
      }
    }

    // Abandon if no candidate cleared the confidence threshold OR if highest score tied
    if (bestIdx < 0 || bestTieCount > 1) {
      if (status === 'pending') remainingPendingCount++;
      continue;
    }

    const matchedEntry = entries[bestIdx]!;
    usedEntryIndices.add(bestIdx);
    matchedCount++;

    const existingCites = q.citations.filter((c) => c.kind !== 'inferred');
    const seenCiteKey = new Set(
      existingCites.map((c) => `${c.kind}:${c.sourceId ?? ''}:${c.page ?? c.label}`),
    );
    const addedCites: Citation[] = [];
    for (const c of matchedEntry.citations) {
      const k = `${c.kind}:${c.sourceId ?? ''}:${c.page ?? c.label}`;
      if (!seenCiteKey.has(k)) {
        seenCiteKey.add(k);
        addedCites.push(c);
      }
    }

    const updated: Question = {
      ...q,
      answer: matchedEntry.answer,
      explanation: matchedEntry.explanation,
      answerStatus: 'official',
      answerInferred: false,
      confidence: 'high',
      inferred: false,
      citations: [...existingCites, ...addedCites],
    };
    updatedQuestionsById.set(q.id, updated);
  }

  return {
    updatedQuestionsById,
    matchedCount,
    preservedUserEditedCount,
    preservedOfficialCount,
    unmatchedEntryCount: Math.max(0, entries.length - usedEntryIndices.size),
    remainingPendingCount,
    extractedCount: entries.length,
  };
}
