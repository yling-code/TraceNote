import { deflateRawSync } from 'node:zlib';
import { sha256Hex } from '../storage/fs-store.js';
import type {
  AnkiCard,
  ChapterNotesJSON,
  Question,
  QuestionMasteryEntry,
} from '../types/schemas.js';
import { formatAnkiCsv, formatExcelCsv } from '../utils/csv.js';
import {
  buildMasteryHashIndex,
  filterAndSortQuestionsForReview,
  resolveQuestionMastery,
  stripMathDelimiters,
  type FlashcardReviewMode,
} from '../utils/quiz-utils.js';
import { resolveQuestionAnswerStatus } from '../utils/diagram-utils.js';
import { normalizeForDedupe } from '../utils/text-utils.js';
import { formatExcelXlsx, type FormatExcelXlsxOptions } from '../utils/xlsx.js';

const TYPE_LABELS: Record<Question['type'], string> = {
  choice: '选择题',
  fill_blank: '填空题',
  short_answer: '简答题',
  calculation: '计算题',
};

export interface BuildAnkiCardsParams {
  courseId: string;
  notesList: ChapterNotesJSON[];
  questions: Question[];
  /** Include core concept cards (`full.concepts`). Default: false (high-signal cards only). */
  includeConcepts?: boolean;
  /**
   * Explicit flashcard review mode:
   * - `'all'` (default): full high-signal cards (formula, pitfall, supplement, question, optional concept)
   * - `'needs_review'`: STRICTLY `wrong` + `review` question cards only (never mixes in unmarked new questions)
   * - `'unmastered'`: all non-mastered question cards (`wrong` -> `review` -> `unmarked`)
   */
  reviewMode?: FlashcardReviewMode;
  /** Backward-compatible shorthand for `reviewMode: 'unmastered'`. Default: false. */
  onlyUnmastered?: boolean;
  masteryMap?: Record<string, QuestionMasteryEntry>;
  /** Optional explicit mastered question IDs (used when client-side localStorage mastery filters in readonly demo). */
  excludeQuestionIds?: Set<string>;
}

/**
 * Deterministically derive purified high-signal flashcards:
 * - Removes low-value filler summary cards ("本章第 N 条核心结论是什么" / "考前必须确认的关键考点是什么").
 * - Default: formula + pitfall + question + supplement.
 * - Optional toggles: `includeConcepts` (default false), `reviewMode` / `onlyUnmastered`.
 */
export function buildAnkiCards(params: BuildAnkiCardsParams): AnkiCard[] {
  const includeConcepts = Boolean(params.includeConcepts);
  const effectiveReviewMode: FlashcardReviewMode =
    params.reviewMode ?? (params.onlyUnmastered ? 'unmastered' : 'all');
  const masteryMap = params.masteryMap ?? {};
  const hashIndex = buildMasteryHashIndex(masteryMap);
  const excludeIds = params.excludeQuestionIds;

  const seen = new Set<string>();
  const cards: AnkiCard[] = [];
  const add = (c: Omit<AnkiCard, 'id' | 'dedupeHash'>) => {
    const hash = sha256Hex(`${normalizeForDedupe(c.front)}|${normalizeForDedupe(c.back)}`, 16);
    if (seen.has(hash)) return;
    seen.add(hash);
    cards.push({ ...c, id: `card_${hash.slice(0, 10)}`, dedupeHash: hash });
  };

  if (effectiveReviewMode === 'all') {
    for (const n of params.notesList) {
      const tag = n.chapterId;
      for (const f of n.formulas) {
        const cleanLatex = stripMathDelimiters(f.latex);
        add({
          courseId: params.courseId,
          chapterId: tag,
          kind: 'formula',
          front: `[必背公式 · ${n.chapterTitle}]\n请写出「${f.name}」的数学表达式与适用条件。`,
          back: `$$${cleanLatex}$$\n符号说明：${f.variables}${f.conditions ? `\n适用条件：${f.conditions}` : ''}`,
          tags: ['course-notes', tag, 'formula'],
          citations: f.citations,
        });
      }
      if (includeConcepts) {
        for (const c of n.full.concepts) {
          add({
            courseId: params.courseId,
            chapterId: tag,
            kind: 'concept',
            front: `[核心概念 · ${n.chapterTitle}]\n请解释「${c.title}」。`,
            back: c.explanation,
            tags: ['course-notes', tag, 'concept'],
            citations: c.citations,
          });
        }
      }
      n.full.pitfalls.forEach((pf, i) =>
        add({
          courseId: params.courseId,
          chapterId: tag,
          kind: 'pitfall',
          front: `[易错点 ${i + 1} · ${n.chapterTitle}]\n做题时容易忽略什么陷阱？`,
          back: pf.text,
          tags: ['course-notes', tag, 'pitfall'],
          citations: pf.citations,
        }),
      );
      for (const sup of n.supplements) {
        add({
          courseId: params.courseId,
          chapterId: tag,
          kind: 'supplement',
          front: `[课堂口头补充 · ${n.chapterTitle}]\n${sup.title}`,
          back: sup.content,
          tags: ['course-notes', tag, 'supplement'],
          citations: sup.citations,
        });
      }
    }
  }

  const targetQuestions =
    effectiveReviewMode !== 'all'
      ? filterAndSortQuestionsForReview(
          params.questions,
          masteryMap,
          excludeIds,
          effectiveReviewMode,
        )
      : params.questions;

  for (const q of targetQuestions) {
    const ansStatus = resolveQuestionAnswerStatus(q);
    if (ansStatus === 'pending' || !q.answer.trim()) continue;
    const st = resolveQuestionMastery(q, masteryMap, hashIndex)?.status;
    const prefixNum = q.sourceNumber ? `${q.sourceNumber} · ` : '';
    const extraTags = st === 'wrong' || st === 'review' ? [st] : [];
    const inferredSuffix =
      ansStatus === 'inferred' ? '（模型解答）' : ansStatus === 'user_edited' ? '（自订答案）' : '';
    const noteSuffix = q.userNote?.trim() ? `\n个人笔记：${q.userNote.trim()}` : '';
    const stemImgSuffix = q.stemImageIds?.length
      ? `\n[含原书题图：${q.stemImageIds.length} 张]`
      : '';
    add({
      courseId: params.courseId,
      chapterId: q.chapterId,
      questionId: q.id,
      questionDedupeHash: q.dedupeHash,
      kind: 'question',
      front: `[${prefixNum}${TYPE_LABELS[q.type]} · ${q.difficulty}]\n${q.stem}${stemImgSuffix}${q.options?.length ? `\n${q.options.join('\n')}` : ''}`,
      back: `答案：${q.answer}${inferredSuffix}\n解析：${q.explanation}${noteSuffix}`,
      tags: ['course-notes', q.chapterId, 'question', q.type, ...extraTags],
      citations: q.citations,
    });
  }

  return cards;
}

export const exportCardsToAnkiCsv = (cards: AnkiCard[], deckName: string): string =>
  formatAnkiCsv(cards, deckName);

export const exportCardsToExcelCsv = (cards: AnkiCard[]): string => formatExcelCsv(cards);

export function exportCardsToExcelXlsx(
  cards: AnkiCard[],
  options?: Omit<FormatExcelXlsxOptions, 'compress'>,
): Buffer {
  const bytes = formatExcelXlsx(cards, {
    ...options,
    compress: (raw) => deflateRawSync(raw),
  });
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
