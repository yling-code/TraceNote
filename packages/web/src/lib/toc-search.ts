import type { AnkiCard, ChapterGroupNode } from '@course-notes/core/shared';
import type { WebChapterSummary } from './view-types';

/**
 * Extract per-chapter formula names from purified Anki formula cards (`kind === 'formula'`)
 * without requiring extra chapter file fetches. Isomorphic (safe for both RSC and Client).
 */
export function extractFormulaIndexFromAnkiCards(
  cards: Pick<AnkiCard, 'kind' | 'chapterId' | 'front'>[],
): Record<string, string[]> {
  const index: Record<string, string[]> = {};
  for (const card of cards) {
    if (card.kind !== 'formula') continue;
    const m = /请写出「([^」]+)」/.exec(card.front);
    const name = (m?.[1] ?? card.front).trim();
    if (!name) continue;
    const list = index[card.chapterId] ?? [];
    if (!list.includes(name)) {
      list.push(name);
      index[card.chapterId] = list;
    }
  }
  return index;
}

export function filterTocGroups<C extends WebChapterSummary>(
  groups: ChapterGroupNode<C>[],
  rawQuery: string,
  formulaIndex: Record<string, string[]> = {},
): {
  groups: ChapterGroupNode<C>[];
  matchedFormulaByChapter: Record<string, string>;
} {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return { groups, matchedFormulaByChapter: {} };

  const matchedFormulaByChapter: Record<string, string> = {};
  const filtered: ChapterGroupNode<C>[] = [];

  for (const g of groups) {
    const groupTitleMatched = g.isGroup && g.title.toLowerCase().includes(q);
    const matchingChapters = g.chapters.filter((ch) => {
      const titleHit =
        ch.title.toLowerCase().includes(q) ||
        (ch.parentTitle?.toLowerCase().includes(q) ?? false) ||
        (ch.sourceGroupTitle?.toLowerCase().includes(q) ?? false);
      const formulas = formulaIndex[ch.id] ?? [];
      const formulaHit = formulas.find((f) => f.toLowerCase().includes(q));
      if (formulaHit) {
        matchedFormulaByChapter[ch.id] = formulaHit;
      }
      return groupTitleMatched || titleHit || Boolean(formulaHit);
    });

    if (matchingChapters.length > 0) {
      filtered.push({
        ...g,
        chapters: matchingChapters,
        chapterIds: matchingChapters.map((c) => c.id),
      });
    }
  }

  return { groups: filtered, matchedFormulaByChapter };
}
