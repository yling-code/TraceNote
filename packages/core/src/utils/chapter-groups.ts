import type { Chapter } from '../types/schemas.js';

export interface ChapterGroupNode<T extends Chapter = Chapter> {
  key: string;
  isGroup: boolean;
  title: string;
  pageStart?: number;
  pageEnd?: number;
  chapters: T[];
  chapterIds: string[];
  readyCount: number;
  hasWarnings: boolean;
  hasExercise: boolean;
}

/**
 * Collapse contiguous sub-chapters sharing the same non-empty `parentTitle` (>= 2 items) into parent groups.
 * Standalone chapters remain flat single-item nodes in original document order.
 */
export function groupChaptersByParent<T extends Chapter & { notesStatus?: 'ready' | 'pending' }>(
  chapters: T[],
): ChapterGroupNode<T>[] {
  const nodes: ChapterGroupNode<T>[] = [];
  let i = 0;
  while (i < chapters.length) {
    const ch = chapters[i]!;
    const parent = ch.parentTitle?.trim();
    if (parent) {
      let j = i + 1;
      while (j < chapters.length && chapters[j]!.parentTitle?.trim() === parent) {
        j++;
      }
      const slice = chapters.slice(i, j);
      if (slice.length >= 2) {
        const starts = slice.map((c) => c.pageStart).filter((p): p is number => p !== undefined);
        const ends = slice.map((c) => c.pageEnd).filter((p): p is number => p !== undefined);
        nodes.push({
          key: `parent:${parent}:${i}`,
          isGroup: true,
          title: parent,
          pageStart: starts.length ? Math.min(...starts) : undefined,
          pageEnd: ends.length ? Math.max(...ends) : undefined,
          chapters: slice,
          chapterIds: slice.map((c) => c.id),
          readyCount: slice.filter((c) => c.notesStatus === 'ready').length,
          hasWarnings: slice.some((c) => c.warnings.length > 0),
          hasExercise: slice.some((c) => c.kind === 'exercise'),
        });
        i = j;
        continue;
      }
    }
    nodes.push({
      key: ch.id,
      isGroup: false,
      title: ch.title,
      pageStart: ch.pageStart,
      pageEnd: ch.pageEnd,
      chapters: [ch],
      chapterIds: [ch.id],
      readyCount: ch.notesStatus === 'ready' ? 1 : 0,
      hasWarnings: ch.warnings.length > 0,
      hasExercise: ch.kind === 'exercise',
    });
    i++;
  }
  return nodes;
}

/** Resolve matching chapter IDs for an optional single-chapter or parent-chapter filter. */
export function resolveChapterIdsForScope(
  chapters: Chapter[],
  scope?: { chapterId?: string; parentTitle?: string },
): Set<string> | null {
  if (scope?.chapterId) {
    return new Set([scope.chapterId]);
  }
  const parent = scope?.parentTitle?.trim();
  if (parent) {
    return new Set(
      chapters
        .filter((c) => c.parentTitle?.trim() === parent || c.title.trim() === parent)
        .map((c) => c.id),
    );
  }
  return null;
}
