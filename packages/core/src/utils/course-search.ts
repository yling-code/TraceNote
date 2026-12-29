/**
 * Pure full-course global instant search index & formula handbook aggregator/exporter.
 * Browser & Node safe — MUST NEVER import Node built-ins so both backend APIs and client-side
 * search/handbook components share one source of truth via `@course-notes/core/shared`.
 */
import type {
  Chapter,
  ChapterNotesJSON,
  Citation,
  ConfidenceLevel,
  DifficultyLevel,
  FormulaItem,
  Question,
  QuestionType,
} from '../types/schemas.js';
import { formatChapterBreadcrumb } from './chapter-groups.js';
import { stripMathDelimiters } from './quiz-utils.js';
import { extractTokens, normalizeForDedupe, normalizeSourceNumber } from './text-utils.js';

export type CourseSearchEntityKind = 'formula' | 'concept' | 'pitfall' | 'question';

export type CourseSearchMatchField =
  'title' | 'latex' | 'sourceNumber' | 'body' | 'answer' | 'userNote' | 'variables' | 'conditions';

export interface CourseSearchIndexEntry {
  id: string;
  kind: CourseSearchEntityKind;
  subKind?: 'concept' | 'derivation';
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  tab: 'reader' | 'quiz';
  targetId: string;
  title: string;
  body: string;
  latex?: string;
  variables?: string;
  conditions?: string;
  sourceNumber?: string;
  answer?: string;
  explanation?: string;
  userNote?: string;
  questionType?: QuestionType;
  difficulty?: DifficultyLevel;
  citations: Citation[];
}

export interface CourseSearchCounts {
  total: number;
  formula: number;
  concept: number;
  pitfall: number;
  question: number;
}

export interface CourseGlobalIndex {
  courseId: string;
  entries: CourseSearchIndexEntry[];
  counts: CourseSearchCounts;
}

export interface CourseSearchHit {
  id: string;
  kind: CourseSearchEntityKind;
  subKind?: 'concept' | 'derivation';
  chapterId: string;
  chapterTitle: string;
  tab: 'reader' | 'quiz';
  targetId: string;
  title: string;
  snippet: string;
  matchedTerms: string[];
  matchedField: CourseSearchMatchField;
  score: number;
  citations: Citation[];
  latex?: string;
  sourceNumber?: string;
}

export interface CourseSearchResult {
  query: string;
  totalHits: number;
  counts: CourseSearchCounts;
  hits: CourseSearchHit[];
  preview?: CourseSearchHit[];
}

export interface BuildCourseGlobalIndexParams {
  courseId: string;
  chapters: Array<Pick<Chapter, 'id' | 'index' | 'title' | 'parentTitle' | 'sourceGroupTitle'>>;
  notesByChapterId: Map<string, ChapterNotesJSON> | Record<string, ChapterNotesJSON>;
  questions: Question[];
}

export interface SearchCourseGlobalOptions {
  kinds?: CourseSearchEntityKind[];
  limit?: number;
}

export interface FormulaHandbookChapterRef {
  chapterId: string;
  chapterTitle: string;
}

export interface FormulaHandbookEntry {
  id: string;
  name: string;
  latex: string;
  cleanLatex: string;
  variables: string;
  conditions?: string;
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  citations: Citation[];
  /** Maps `getFormulaCitationKey(citation)` -> owning `chapterId` so cross-chapter jumps land in the right chapter. */
  citationChapters?: Record<string, string>;
  inferred: boolean;
  confidence: FormulaItem['confidence'];
  alsoInChapters?: FormulaHandbookChapterRef[];
}

export interface FormulaHandbookChapterGroup {
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  pageStart?: number;
  pageEnd?: number;
  formulas: FormulaHandbookEntry[];
}

export interface CourseFormulaHandbook {
  totalRawFormulas: number;
  totalUniqueFormulas: number;
  dedupedCount: number;
  chapterCount: number;
  chapters: FormulaHandbookChapterGroup[];
  formulas: FormulaHandbookEntry[];
}

const KIND_PRIORITY: Record<CourseSearchEntityKind, number> = {
  formula: 0,
  concept: 1,
  pitfall: 2,
  question: 3,
};

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  choice: '选择题',
  fill_blank: '填空题',
  short_answer: '简答题',
  calculation: '计算/证明题',
};

function getFromMapOrRecord<V>(
  src: Map<string, V> | Record<string, V> | undefined,
  key: string,
): V | undefined {
  if (!src) return undefined;
  return src instanceof Map ? src.get(key) : src[key];
}

export function getFormulaCitationKey(c: Citation): string {
  return `${c.kind}:${c.sourceId ?? ''}:${c.page ?? ''}:${c.label}`;
}

/**
 * Case-preserving LaTeX normalization for formula deduplication & search.
 * Strips math delimiters, spacing commands, and sizing modifiers (`\left`/`\right`, including
 * invisible `\left.` / `\right.` placeholders) while strictly preserving letter case & macros
 * so `F(x)` vs `f(x)` and `\Gamma` vs `\gamma` are NEVER collapsed.
 */
export function normalizeLatexForDedupe(rawLatex: string): string {
  return stripMathDelimiters(rawLatex.normalize('NFKC'))
    .replace(/[\u2212\u2013\u2014\uFF0D]/g, '-')
    .replace(/\\(?:dfrac|tfrac|cfrac)\b/g, '\\frac')
    .replace(/\\(?:left|right)\./g, '')
    .replace(/\\(?:left|right)(?=[()[\]{}|\\])/g, '')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle)\b/g, '')
    .replace(/\\(?:quad|qquad)\b/g, '')
    .replace(/\\[,;! ]/g, '')
    .replace(/\s+/g, '');
}

/**
 * Tokenize normalized LaTeX into structural tokens:
 * - macros (`\alpha`, `\frac`, `\xi`, `\max`)
 * - standalone variable letters (`x`, `F`, `f`) — NEVER substrings of a macro!
 * - numbers (`12`, `0.5`)
 * - operators (`+`, `-`, `=`, `^`, `_`, `/`)
 */
function tokenizeLatex(normTex: string): string[] {
  const tokens: string[] = [];
  const re = /\\[a-zA-Z]+|\d+(?:\.\d+)?|[a-zA-Z]|[+\-=^_/<>()[\]{}|]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normTex)) !== null) {
    tokens.push(m[0]!);
  }
  return tokens;
}

function matchesLatexQuery(entryLatex: string, rawQuery: string): boolean {
  const normQuery = normalizeLatexForDedupe(rawQuery);
  if (!normQuery) return false;
  const normEntry = normalizeLatexForDedupe(entryLatex);
  if (!normEntry) return false;

  const entryTokens = tokenizeLatex(normEntry);

  // 1. Single variable letter (e.g. "$x$" -> "x" or "F"): MUST match standalone symbol token,
  //    NEVER substrings inside `\xi`, `\max`, `\exp`, `\approx`, `\boxed`!
  if (/^[a-zA-Z]$/.test(normQuery)) {
    return entryTokens.includes(normQuery);
  }

  // 2. Pure macro query (e.g. "\alpha", "\Gamma"): exact macro token match (case-sensitive)
  if (/^\\[a-zA-Z]+$/.test(normQuery)) {
    return entryTokens.includes(normQuery);
  }

  // 3. Plain ASCII word (e.g. "alpha", "pi", "sin"): match as exact macro `\word` or case-insensitive token boundary
  if (/^[a-zA-Z]{2,}$/.test(normQuery)) {
    const lowerWord = normQuery.toLowerCase();
    for (const tok of entryTokens) {
      if (tok.startsWith('\\') && tok.slice(1).toLowerCase() === lowerWord) {
        return true;
      }
    }
    // Also match explicit word sequence in raw LaTeX (e.g. \text{max}) on word boundaries
    const wordRe = new RegExp(`(?<![a-zA-Z\\\\])${normQuery}(?![a-zA-Z])`, 'i');
    return wordRe.test(stripMathDelimiters(entryLatex));
  }

  // 4. Multi-token expression (length >= 2): check contiguous token sequence or structural substring
  if (normQuery.length < 2) return false;
  const queryTokens = tokenizeLatex(normQuery);
  if (queryTokens.length >= 2 && entryTokens.length >= queryTokens.length) {
    for (let i = 0; i <= entryTokens.length - queryTokens.length; i++) {
      let ok = true;
      for (let j = 0; j < queryTokens.length; j++) {
        if (entryTokens[i + j] !== queryTokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
  }
  return normEntry.includes(normQuery);
}

/**
 * Build a unified cross-chapter search index over 4 entity types:
 * 1. Formulas (`name`, `latex`, `variables`, `conditions`)
 * 2. Core concepts & derivations (`title`, `explanation`, `steps`)
 * 3. Pitfalls (`text`)
 * 4. Questions (`sourceNumber`, `stem`, `options`, `answer`, `explanation`, `userNote`)
 */
export function buildCourseGlobalIndex(params: BuildCourseGlobalIndexParams): CourseGlobalIndex {
  const entries: CourseSearchIndexEntry[] = [];
  const counts: CourseSearchCounts = {
    total: 0,
    formula: 0,
    concept: 0,
    pitfall: 0,
    question: 0,
  };

  const chapterById = new Map<string, { index: number; title: string }>();

  params.chapters.forEach((ch, idx) => {
    const chapterIndex = ch.index ?? idx + 1;
    const chapterTitle = formatChapterBreadcrumb(ch);
    chapterById.set(ch.id, { index: chapterIndex, title: chapterTitle });

    const notes = getFromMapOrRecord(params.notesByChapterId, ch.id);
    if (!notes) return;

    // 1. Formulas
    for (const f of notes.formulas) {
      entries.push({
        id: `formula:${ch.id}:${f.id}`,
        kind: 'formula',
        chapterId: ch.id,
        chapterIndex,
        chapterTitle,
        tab: 'reader',
        targetId: f.id,
        title: f.name.trim(),
        body: [f.latex.trim(), f.variables.trim(), f.conditions?.trim() ?? '']
          .filter(Boolean)
          .join(' · '),
        latex: f.latex.trim(),
        variables: f.variables.trim(),
        ...(f.conditions?.trim() ? { conditions: f.conditions.trim() } : {}),
        citations: f.citations,
      });
      counts.formula++;
      counts.total++;
    }

    // 2a. Concepts
    notes.full.concepts.forEach((c, cIdx) => {
      entries.push({
        id: `concept:${ch.id}:${cIdx}`,
        kind: 'concept',
        subKind: 'concept',
        chapterId: ch.id,
        chapterIndex,
        chapterTitle,
        tab: 'reader',
        targetId: `concept:${ch.id}:${cIdx}`,
        title: c.title.trim(),
        body: c.explanation.trim(),
        citations: c.citations,
      });
      counts.concept++;
      counts.total++;
    });

    // 2b. Derivations
    notes.full.derivations.forEach((d, dIdx) => {
      entries.push({
        id: `derivation:${ch.id}:${dIdx}`,
        kind: 'concept',
        subKind: 'derivation',
        chapterId: ch.id,
        chapterIndex,
        chapterTitle,
        tab: 'reader',
        targetId: `derivation:${ch.id}:${dIdx}`,
        title: d.title.trim(),
        body: d.steps
          .map((s) => s.trim())
          .filter(Boolean)
          .join(' '),
        citations: d.citations,
      });
      counts.concept++;
      counts.total++;
    });

    // 3. Pitfalls
    notes.full.pitfalls.forEach((p, pIdx) => {
      const clean = p.text.trim();
      entries.push({
        id: `pitfall:${ch.id}:${pIdx}`,
        kind: 'pitfall',
        chapterId: ch.id,
        chapterIndex,
        chapterTitle,
        tab: 'reader',
        targetId: `pitfall:${ch.id}:${pIdx}`,
        title: clean.length > 44 ? `${clean.slice(0, 44)}…` : clean,
        body: clean,
        citations: p.citations,
      });
      counts.pitfall++;
      counts.total++;
    });
  });

  // 4. Questions (cross-chapter, including answer & explanation!)
  for (const q of params.questions) {
    const chMeta = chapterById.get(q.chapterId);
    const chapterIndex = chMeta?.index ?? 9999;
    const chapterTitle = chMeta?.title ?? q.chapterId;
    const label = q.sourceNumber?.trim()
      ? `${q.sourceNumber.trim()} · ${QUESTION_TYPE_LABELS[q.type]}`
      : `${QUESTION_TYPE_LABELS[q.type]} · ${q.id}`;
    const bodyParts = [
      q.stem.trim(),
      q.options?.length ? q.options.join(' ') : '',
      q.userNote?.trim() ? `个人笔记：${q.userNote.trim()}` : '',
    ].filter(Boolean);

    entries.push({
      id: `question:${q.id}`,
      kind: 'question',
      chapterId: q.chapterId,
      chapterIndex,
      chapterTitle,
      tab: 'quiz',
      targetId: q.id,
      title: label,
      body: bodyParts.join('\n'),
      ...(q.sourceNumber?.trim() ? { sourceNumber: q.sourceNumber.trim() } : {}),
      ...(q.answer?.trim() ? { answer: q.answer.trim() } : {}),
      ...(q.explanation?.trim() ? { explanation: q.explanation.trim() } : {}),
      ...(q.userNote?.trim() ? { userNote: q.userNote.trim() } : {}),
      questionType: q.type,
      difficulty: q.difficulty,
      citations: q.citations,
    });
    counts.question++;
    counts.total++;
  }

  return {
    courseId: params.courseId,
    entries,
    counts,
  };
}

function buildCenteredSnippet(text: string, terms: string[], maxLen = 150): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  if (compact.length <= maxLen) return compact;

  const lower = compact.toLowerCase();
  let matchPos = -1;
  for (const term of terms) {
    const t = term.toLowerCase();
    if (!t) continue;
    const idx = lower.indexOf(t);
    if (idx >= 0 && (matchPos < 0 || idx < matchPos)) {
      matchPos = idx;
    }
  }
  if (matchPos < 0) {
    return `${compact.slice(0, maxLen - 1)}…`;
  }
  const half = Math.floor(maxLen / 2);
  let start = Math.max(0, matchPos - Math.floor(half * 0.6));
  const end = Math.min(compact.length, start + maxLen);
  if (end - start < maxLen && start > 0) {
    start = Math.max(0, end - maxLen);
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < compact.length ? '…' : '';
  return `${prefix}${compact.slice(start, end).trim()}${suffix}`;
}

function toPreviewHit(entry: CourseSearchIndexEntry): CourseSearchHit {
  return {
    id: entry.id,
    kind: entry.kind,
    ...(entry.subKind ? { subKind: entry.subKind } : {}),
    chapterId: entry.chapterId,
    chapterTitle: entry.chapterTitle,
    tab: entry.tab,
    targetId: entry.targetId,
    title: entry.title,
    snippet: buildCenteredSnippet(entry.body || entry.title, []),
    matchedTerms: [],
    matchedField: 'title',
    score: 0,
    citations: entry.citations,
    ...(entry.latex ? { latex: entry.latex } : {}),
    ...(entry.sourceNumber ? { sourceNumber: entry.sourceNumber } : {}),
  };
}

/** Return quick-preview entries across kinds when query is empty. */
export function getCourseSearchPreview(
  index: CourseGlobalIndex,
  opts?: SearchCourseGlobalOptions,
): CourseSearchHit[] {
  const limit = Math.min(100, Math.max(1, Math.round(opts?.limit ?? 12)));
  const kindSet = opts?.kinds?.length ? new Set(opts.kinds) : null;
  const pool = kindSet ? index.entries.filter((e) => kindSet.has(e.kind)) : index.entries;
  const sorted = [...pool].sort(
    (a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] || a.chapterIndex - b.chapterIndex,
  );
  return sorted.slice(0, limit).map(toPreviewHit);
}

/**
 * Search across all chapters and entity kinds with relevance ranking, matched field attribution,
 * centered snippet, and preserved source citations for 1-click PDF page jumps.
 */
export function searchCourseGlobal(
  index: CourseGlobalIndex,
  rawQuery: string,
  opts: SearchCourseGlobalOptions = {},
): CourseSearchResult {
  const query = rawQuery.trim();
  const limit = Math.min(100, Math.max(1, Math.round(opts.limit ?? 30)));
  const kindSet = opts.kinds?.length ? new Set(opts.kinds) : null;
  const candidates = kindSet ? index.entries.filter((e) => kindSet.has(e.kind)) : index.entries;

  const filteredCounts: CourseSearchCounts = {
    total: candidates.length,
    formula: candidates.filter((e) => e.kind === 'formula').length,
    concept: candidates.filter((e) => e.kind === 'concept').length,
    pitfall: candidates.filter((e) => e.kind === 'pitfall').length,
    question: candidates.filter((e) => e.kind === 'question').length,
  };

  if (!query) {
    return {
      query: '',
      totalHits: 0,
      counts: filteredCounts,
      hits: [],
      preview: getCourseSearchPreview(index, { kinds: opts.kinds, limit: Math.min(limit, 12) }),
    };
  }

  const lowerQuery = query.toLowerCase();
  const terms = [
    ...new Set(
      query
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
  const normProblemQuery = normalizeSourceNumber(query);
  const queryTokens = extractTokens(query);
  const isMathDelimitedQuery = /^\$.*\$$|^\\\(.*\\\)$|^\\\[.*\\\]$|^\\[a-zA-Z]+/.test(query);

  const scored: Array<{ hit: CourseSearchHit; chapterIndex: number; order: number }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i]!;
    const titleLower = entry.title.toLowerCase();
    const bodyLower = entry.body.toLowerCase();
    const answerLower = entry.answer?.toLowerCase() ?? '';
    const explanationLower = entry.explanation?.toLowerCase() ?? '';
    const varsLower = entry.variables?.toLowerCase() ?? '';
    const condsLower = entry.conditions?.toLowerCase() ?? '';
    const noteLower = entry.userNote?.toLowerCase() ?? '';
    const normSrcNum = entry.sourceNumber ? normalizeSourceNumber(entry.sourceNumber) : '';

    let score = 0;
    const bestMatch: { field: CourseSearchMatchField; score: number } = {
      field: 'body',
      score: 0,
    };
    const matchedTerms = new Set<string>();

    const recordField = (field: CourseSearchMatchField, delta: number, term?: string) => {
      score += delta;
      if (delta > bestMatch.score) {
        bestMatch.score = delta;
        bestMatch.field = field;
      }
      if (term) matchedTerms.add(term);
    };

    // 1. Exact / full-query matches
    if (normSrcNum && normProblemQuery && normSrcNum === normProblemQuery) {
      recordField('sourceNumber', 120, entry.sourceNumber ?? query);
    } else if (normSrcNum && normProblemQuery && normSrcNum.includes(normProblemQuery)) {
      recordField('sourceNumber', 80, entry.sourceNumber ?? query);
    }

    if (titleLower === lowerQuery) {
      recordField('title', 120, query);
    } else if (titleLower.startsWith(lowerQuery)) {
      recordField('title', 95, query);
    } else if (titleLower.includes(lowerQuery)) {
      recordField('title', 80, query);
    }

    if (entry.latex && matchesLatexQuery(entry.latex, query)) {
      recordField('latex', 65, query);
    }

    if (noteLower && noteLower.includes(lowerQuery)) {
      recordField('userNote', 52, query);
    }
    if (varsLower && varsLower.includes(lowerQuery)) {
      recordField('variables', 42, query);
    }
    if (condsLower && condsLower.includes(lowerQuery)) {
      recordField('conditions', 42, query);
    }
    if (bodyLower.includes(lowerQuery)) {
      recordField('body', 40, query);
    }
    if (answerLower && answerLower.includes(lowerQuery)) {
      recordField('answer', 24, query);
    } else if (explanationLower && explanationLower.includes(lowerQuery)) {
      recordField('answer', 18, query);
    }

    // 2. Multi-term queries (e.g. "泰勒 余项", "罗尔 连续"): enforce strict AND for <=3 terms, >=75% for 4+ terms
    if (terms.length > 1) {
      let multiScore = 0;
      const multiBest: { field: CourseSearchMatchField; score: number } = {
        field: 'body',
        score: 0,
      };
      const multiTerms: string[] = [];
      let termsMatched = 0;

      const recordMulti = (field: CourseSearchMatchField, delta: number, term: string) => {
        multiScore += delta;
        if (delta > multiBest.score) {
          multiBest.score = delta;
          multiBest.field = field;
        }
        multiTerms.push(term);
      };

      for (const term of terms) {
        const tl = term.toLowerCase();
        const tNum = normalizeSourceNumber(term);
        let termHit = false;
        if (normSrcNum && tNum && normSrcNum.includes(tNum)) {
          recordMulti('sourceNumber', 28, term);
          termHit = true;
        }
        if (titleLower.includes(tl)) {
          recordMulti('title', 24, term);
          termHit = true;
        }
        if (entry.latex && matchesLatexQuery(entry.latex, term)) {
          recordMulti('latex', 22, term);
          termHit = true;
        }
        if (noteLower && noteLower.includes(tl)) {
          recordMulti('userNote', 18, term);
          termHit = true;
        }
        if (varsLower && varsLower.includes(tl)) {
          recordMulti('variables', 15, term);
          termHit = true;
        }
        if (condsLower && condsLower.includes(tl)) {
          recordMulti('conditions', 15, term);
          termHit = true;
        }
        if (bodyLower.includes(tl)) {
          recordMulti('body', 14, term);
          termHit = true;
        }
        if (answerLower && answerLower.includes(tl)) {
          recordMulti('answer', 12, term);
          termHit = true;
        } else if (explanationLower && explanationLower.includes(tl)) {
          recordMulti('answer', 10, term);
          termHit = true;
        }
        if (termHit) termsMatched++;
      }

      const requiredMatches = terms.length <= 3 ? terms.length : Math.ceil(terms.length * 0.75);
      if (termsMatched >= requiredMatches) {
        score += multiScore + (termsMatched === terms.length ? 30 : 0);
        if (multiBest.score > bestMatch.score) {
          bestMatch.score = multiBest.score;
          bestMatch.field = multiBest.field;
        }
        for (const t of multiTerms) matchedTerms.add(t);
      }
    }

    // 3. Token overlap fallback for single-clause reordered Chinese phrases ONLY (never bypasses multi-term AND or math queries)
    if (score === 0 && terms.length === 1 && !isMathDelimitedQuery && queryTokens.length >= 2) {
      const combinedLower = `${titleLower} ${varsLower} ${condsLower} ${noteLower} ${bodyLower} ${answerLower} ${explanationLower}`;
      let tokenHits = 0;
      for (const tok of queryTokens) {
        if (combinedLower.includes(tok)) {
          tokenHits++;
          matchedTerms.add(tok);
        }
      }
      if (tokenHits > 0) {
        const coverage = tokenHits / queryTokens.length;
        if (coverage >= 0.6 || (tokenHits >= 2 && coverage >= 0.5)) {
          recordField('body', Math.round(tokenHits * 8 + coverage * 15));
        }
      }
    }

    if (score <= 0) continue;

    // Pick best source text for the centered snippet matching `bestMatch.field`
    const matchedField = bestMatch.field;
    const snippetSource =
      matchedField === 'sourceNumber' && entry.sourceNumber
        ? `${entry.sourceNumber} · ${entry.body || entry.title}`
        : matchedField === 'title'
          ? `${entry.title}${entry.body ? ` · ${entry.body}` : ''}`
          : matchedField === 'userNote' && entry.userNote
            ? `个人笔记：${entry.userNote}`
            : matchedField === 'answer' && (entry.answer || entry.explanation)
              ? [
                  entry.answer ? `参考答案：${entry.answer}` : '',
                  entry.explanation ? `解析：${entry.explanation}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : matchedField === 'variables' && entry.variables
                ? `变量说明：${entry.variables}${entry.conditions ? ` · 条件：${entry.conditions}` : ''}`
                : matchedField === 'conditions' && entry.conditions
                  ? `适用条件：${entry.conditions}`
                  : matchedField === 'latex' && entry.latex
                    ? `${entry.latex}${entry.variables ? ` · ${entry.variables}` : ''}`
                    : entry.body || entry.title;

    const termsArr = matchedTerms.size > 0 ? [...matchedTerms] : [query];
    scored.push({
      hit: {
        id: entry.id,
        kind: entry.kind,
        ...(entry.subKind ? { subKind: entry.subKind } : {}),
        chapterId: entry.chapterId,
        chapterTitle: entry.chapterTitle,
        tab: entry.tab,
        targetId: entry.targetId,
        title: entry.title,
        snippet: buildCenteredSnippet(snippetSource, termsArr),
        matchedTerms: termsArr,
        matchedField,
        score,
        citations: entry.citations,
        ...(entry.latex ? { latex: entry.latex } : {}),
        ...(entry.sourceNumber ? { sourceNumber: entry.sourceNumber } : {}),
      },
      chapterIndex: entry.chapterIndex,
      order: i,
    });
  }

  scored.sort(
    (a, b) =>
      b.hit.score - a.hit.score ||
      KIND_PRIORITY[a.hit.kind] - KIND_PRIORITY[b.hit.kind] ||
      a.chapterIndex - b.chapterIndex ||
      a.order - b.order,
  );

  const hitCounts: CourseSearchCounts = {
    total: scored.length,
    formula: scored.filter((s) => s.hit.kind === 'formula').length,
    concept: scored.filter((s) => s.hit.kind === 'concept').length,
    pitfall: scored.filter((s) => s.hit.kind === 'pitfall').length,
    question: scored.filter((s) => s.hit.kind === 'question').length,
  };

  return {
    query,
    totalHits: scored.length,
    counts: hitCounts,
    hits: scored.slice(0, limit).map((s) => s.hit),
  };
}

// ---------------------------------------------------------------------------
// Course Formula Handbook Aggregator & Markdown Exporter
// ---------------------------------------------------------------------------

function mergeUniqueCitationsWithChapters(
  base: Citation[],
  baseChapters: Record<string, string>,
  incoming: Citation[],
  incomingChapterId: string,
): { citations: Citation[]; citationChapters: Record<string, string> } {
  const seen = new Set(base.map(getFormulaCitationKey));
  const out = [...base];
  const map: Record<string, string> = { ...baseChapters };
  for (const c of incoming) {
    const key = getFormulaCitationKey(c);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    map[key] = incomingChapterId;
  }
  return { citations: out, citationChapters: map };
}

/**
 * Aggregate all course formulas across chapters:
 * - Case-preserving LaTeX deduplication (`F(x)` != `f(x)`, `\Gamma` != `\gamma`).
 * - Preserves distinct entries when same formula has different non-empty applicability `conditions`.
 * - Upgrades `inferred` / `confidence` to the most authoritative source when merging duplicates.
 * - Retains per-chapter membership in `chapters[]` for EVERY chapter where a formula appears
 *   (so chapter filters, chapter exports, `chapterCount`, and per-citation chapter jumps are always accurate).
 */
export function collectCourseFormulaHandbook(
  chapters: Array<
    Pick<
      Chapter,
      'id' | 'index' | 'title' | 'parentTitle' | 'sourceGroupTitle' | 'pageStart' | 'pageEnd'
    >
  >,
  notesByChapter: Map<string, ChapterNotesJSON> | Record<string, ChapterNotesJSON>,
): CourseFormulaHandbook {
  let totalRawFormulas = 0;
  let dedupedCount = 0;

  // Map from `normName::normTex` -> list of distinct canonical entries (differing by non-empty conditions)
  const dedupBuckets = new Map<string, FormulaHandbookEntry[]>();
  const chapterGroups: FormulaHandbookChapterGroup[] = [];
  const flatFormulas: FormulaHandbookEntry[] = [];

  chapters.forEach((ch, idx) => {
    const notes = getFromMapOrRecord(notesByChapter, ch.id);
    if (!notes || !notes.formulas.length) return;

    const chapterIndex = ch.index ?? idx + 1;
    const chapterTitle = formatChapterBreadcrumb(ch);
    const groupEntries: FormulaHandbookEntry[] = [];
    const seenInThisChapter = new Set<FormulaHandbookEntry>();

    for (const f of notes.formulas) {
      totalRawFormulas++;
      const normName = normalizeForDedupe(f.name);
      const normTex = normalizeLatexForDedupe(f.latex);
      const baseKey = `${normName}::${normTex}`;
      const incomingCond = f.conditions?.trim() ?? '';
      const normIncomingCond = incomingCond ? normalizeForDedupe(incomingCond) : '';

      const bucket = dedupBuckets.get(baseKey) ?? [];
      const existing = bucket.find((cand) => {
        const candCond = cand.conditions?.trim() ?? '';
        const normCandCond = candCond ? normalizeForDedupe(candCond) : '';
        // If both specify conditions and they differ -> keep as separate distinct entries!
        if (normCandCond && normIncomingCond && normCandCond !== normIncomingCond) {
          return false;
        }
        return true;
      });

      if (existing) {
        dedupedCount++;
        if (!existing.conditions && incomingCond) {
          existing.conditions = incomingCond;
        }
        if (f.variables.trim().length > existing.variables.length) {
          existing.variables = f.variables.trim();
        }
        // Upgrade authority/confidence when merging an official or higher-confidence occurrence
        if (existing.inferred && !f.inferred) {
          existing.inferred = false;
          existing.confidence = f.confidence;
        } else if (
          existing.inferred === f.inferred &&
          CONFIDENCE_RANK[f.confidence] > CONFIDENCE_RANK[existing.confidence]
        ) {
          existing.confidence = f.confidence;
        }

        const merged = mergeUniqueCitationsWithChapters(
          existing.citations,
          existing.citationChapters ?? {},
          f.citations,
          ch.id,
        );
        existing.citations = merged.citations;
        existing.citationChapters = merged.citationChapters;

        if (existing.chapterId !== ch.id) {
          const refs = existing.alsoInChapters ?? [];
          if (!refs.some((r) => r.chapterId === ch.id)) {
            refs.push({ chapterId: ch.id, chapterTitle });
            existing.alsoInChapters = refs;
          }
          // Preserve chapter membership so filtering/exporting chapter 2 still shows this formula!
          if (!seenInThisChapter.has(existing)) {
            seenInThisChapter.add(existing);
            groupEntries.push(existing);
          }
        }
        continue;
      }

      const cleanLatex = stripMathDelimiters(f.latex);
      const citationChapters: Record<string, string> = {};
      for (const c of f.citations) {
        citationChapters[getFormulaCitationKey(c)] = ch.id;
      }
      const entry: FormulaHandbookEntry = {
        id: f.id,
        name: f.name.trim(),
        latex: f.latex.trim(),
        cleanLatex,
        variables: f.variables.trim(),
        ...(incomingCond ? { conditions: incomingCond } : {}),
        chapterId: ch.id,
        chapterTitle,
        chapterIndex,
        citations: [...f.citations],
        citationChapters,
        inferred: f.inferred,
        confidence: f.confidence,
      };
      bucket.push(entry);
      dedupBuckets.set(baseKey, bucket);
      seenInThisChapter.add(entry);
      groupEntries.push(entry);
      flatFormulas.push(entry);
    }

    if (groupEntries.length > 0) {
      chapterGroups.push({
        chapterId: ch.id,
        chapterIndex,
        chapterTitle,
        ...(ch.pageStart !== undefined ? { pageStart: ch.pageStart } : {}),
        ...(ch.pageEnd !== undefined ? { pageEnd: ch.pageEnd } : {}),
        formulas: groupEntries,
      });
    }
  });

  return {
    totalRawFormulas,
    totalUniqueFormulas: flatFormulas.length,
    dedupedCount,
    chapterCount: chapterGroups.length,
    chapters: chapterGroups,
    formulas: flatFormulas,
  };
}

/** Export the deduplicated course formula handbook into a printable Markdown cheat-sheet. */
export function exportFormulaHandbookMarkdown(params: {
  courseTitle: string;
  handbook: CourseFormulaHandbook;
  exportedAt?: string;
}): string {
  const { courseTitle, handbook } = params;
  const exportedAt = params.exportedAt ?? new Date().toISOString().slice(0, 10);

  const lines: string[] = [
    `# ${courseTitle} · 全书公式速查手账`,
    '',
    `- **导出日期**：${exportedAt}`,
    `- **收录公式**：${handbook.totalUniqueFormulas} 条（覆盖 ${handbook.chapterCount} 个章节${handbook.dedupedCount > 0 ? `，已去重合并 ${handbook.dedupedCount} 条重复公式` : ''}）`,
    '',
    '---',
    '',
  ];

  if (!handbook.chapters.length) {
    lines.push('*（当前课程尚未生成包含公式的章节笔记）*', '');
    return `${lines.join('\n').trimEnd()}\n`;
  }

  for (const ch of handbook.chapters) {
    const pageSpan =
      ch.pageStart && ch.pageEnd
        ? `（p.${ch.pageStart}${ch.pageEnd !== ch.pageStart ? `–p.${ch.pageEnd}` : ''}）`
        : '';
    lines.push(`## ${ch.chapterTitle}${pageSpan}`, '');

    ch.formulas.forEach((f, idx) => {
      const cites = f.citations
        .map((c) => c.label.trim())
        .filter(Boolean)
        .map((l) => `\`[${l}]\``)
        .join(' ');
      lines.push(`### ${idx + 1}. ${f.name}${cites ? ` ${cites}` : ''}`, '');
      lines.push('$$', f.cleanLatex, '$$', '');
      if (f.variables) {
        lines.push(`- **符号说明**：${f.variables}`);
      }
      if (f.conditions) {
        lines.push(`- **适用条件**：${f.conditions}`);
      }
      if (f.alsoInChapters?.length) {
        lines.push(`- **相关章节**：${f.alsoInChapters.map((c) => c.chapterTitle).join('、')}`);
      }
      lines.push('');
    });
    lines.push('---', '');
  }

  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}
