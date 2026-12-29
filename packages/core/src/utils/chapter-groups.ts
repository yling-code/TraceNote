import type { Chapter, Course, Source } from '../types/schemas.js';

export type SourceRef = Pick<Source, 'id' | 'kind' | 'name' | 'order'> & {
  contentMode?: Source['contentMode'];
};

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

export interface CourseUnitProgressText {
  pdfCount: number;
  sourceCount: number;
  unitLabel: '章' | '节';
  completedCount: number;
  totalCount: number;
  progressShort: string;
  cardSummary: string;
}

/** Strip trailing `.pdf` / `.pptx` suffix from a courseware filename for clean parent handout group titles. */
export function stripPdfExtension(name: string): string {
  const trimmed = name.trim();
  return trimmed.replace(/\.(?:pdf|pptx)$/i, '').trim() || trimmed;
}

export function isCoursewareSourceKind(kind: Source['kind']): boolean {
  return kind === 'pdf' || kind === 'pptx';
}

/**
 * Build deterministic, collision-free outer group titles for PDF/PPTX courseware sources (ordered by `source.order`).
 * Uses an occupied-title Set so duplicate filenames (e.g. `a.pdf` + `a (2).pdf` + `a.pdf`) NEVER collide.
 */
export function buildUniquePdfGroupTitles(sources: SourceRef[]): Map<string, string> {
  const pdfs = [...sources]
    .filter((s) => isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key')
    .sort((a, b) => a.order - b.order);
  const used = new Set<string>();
  const titles = new Map<string, string>();
  for (const pdf of pdfs) {
    const base = stripPdfExtension(pdf.name);
    let candidate = base;
    let n = 2;
    while (used.has(candidate)) {
      candidate = `${base} (${n++})`;
    }
    used.add(candidate);
    titles.set(pdf.id, candidate);
  }
  return titles;
}

/** Return the outer collapsible group label for a chapter (`sourceGroupTitle` takes priority over `parentTitle`). */
export function getChapterGroupTitle(
  ch: Pick<Chapter, 'sourceGroupTitle' | 'parentTitle'>,
): string | undefined {
  return ch.sourceGroupTitle?.trim() || ch.parentTitle?.trim() || undefined;
}

/** Return all non-empty parent labels belonging to a chapter (both outer `sourceGroupTitle` and original `parentTitle`). */
export function getChapterParentLabels(
  ch: Pick<Chapter, 'sourceGroupTitle' | 'parentTitle'>,
): Set<string> {
  const labels = new Set<string>();
  const outer = ch.sourceGroupTitle?.trim();
  const inner = ch.parentTitle?.trim();
  if (outer) labels.add(outer);
  if (inner) labels.add(inner);
  return labels;
}

/** Build a human-readable chapter label combining outer PDF group, original bookmark parent, and chapter title without duplicates. */
export function formatChapterBreadcrumb(
  ch: Pick<Chapter, 'sourceGroupTitle' | 'parentTitle' | 'title'>,
): string {
  const parts: string[] = [];
  for (const seg of [ch.sourceGroupTitle?.trim(), ch.parentTitle?.trim(), ch.title.trim()]) {
    if (!seg) continue;
    if (parts.some((p) => p === seg || p.includes(seg))) continue;
    if (seg === ch.title.trim() && parts.length > 0 && seg.includes(parts[parts.length - 1]!)) {
      parts[parts.length - 1] = seg;
      continue;
    }
    parts.push(seg);
  }
  return parts.join(' · ') || ch.title;
}

/**
 * Assign outer PDF filename `sourceGroupTitle` grouping when:
 * 1) A course has multiple PDF sources (keeps each PDF's chapters cleanly under its own handout group), OR
 * 2) A single bookmark-less PDF was auto-chunked into multiple `semantic_chunk` sections without a parentTitle.
 *
 * Strictly preserves any existing `parentTitle` (e.g. bookmark parent "第三章") without overwriting it,
 * so legacy `reset_scope{ parentTitle }` records and saved `parent:` scopes keep matching accurately.
 * Never alters `id`, `title`, `pageStart`, `pageEnd`, or `inputHash`.
 */
export function applyPdfParentGroups<T extends Chapter>(chapters: T[], sources?: SourceRef[]): T[] {
  if (!chapters.length || !sources?.length) return chapters;
  const pdfSources = sources.filter(
    (s) => isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key',
  );
  if (!pdfSources.length) return chapters;

  const pdfTitles = buildUniquePdfGroupTitles(sources);

  if (pdfSources.length >= 2) {
    return chapters.map((ch) => {
      if (!ch.pdfSourceId) return ch;
      const groupTitle = pdfTitles.get(ch.pdfSourceId);
      if (!groupTitle) return ch;
      if (ch.sourceGroupTitle === groupTitle && ch.level >= 1) return ch;
      return { ...ch, sourceGroupTitle: groupTitle, level: Math.max(1, ch.level) };
    });
  }

  // Single PDF: auto-group when a bookmark-less PDF was split into >= 2 semantic_chunk sections
  const singlePdf = pdfSources[0]!;
  const singleTitle = pdfTitles.get(singlePdf.id);
  if (!singleTitle) return chapters;

  const owned = chapters.filter((ch) => ch.pdfSourceId === singlePdf.id);
  const shouldGroupSingleSemantic =
    owned.length >= 2 &&
    owned.every((ch) => ch.origin === 'semantic_chunk' && !ch.parentTitle?.trim());
  if (!shouldGroupSingleSemantic) return chapters;

  return chapters.map((ch) =>
    ch.pdfSourceId === singlePdf.id
      ? { ...ch, sourceGroupTitle: singleTitle, level: Math.max(1, ch.level) }
      : ch,
  );
}

/**
 * Collapse contiguous sub-chapters sharing the same non-empty `parentTitle` into collapsible parent groups.
 * - Any contiguous run with >= 2 chapters collapses into a group.
 * - When a course spans multiple distinct parent groups / multiple PDFs, even a 1-section handout with
 *   a `parentTitle` stays inside its named group so multi-PDF handouts stay visually balanced.
 */
export function groupChaptersByParent<T extends Chapter & { notesStatus?: 'ready' | 'pending' }>(
  chapters: T[],
  sources?: SourceRef[],
): ChapterGroupNode<T>[] {
  const normalized = sources ? applyPdfParentGroups(chapters, sources) : chapters;
  const distinctParents = new Set(
    normalized.map((c) => getChapterGroupTitle(c)).filter((p): p is string => Boolean(p)),
  );
  const distinctPdfSources = new Set(
    normalized.map((c) => c.pdfSourceId).filter((id): id is string => Boolean(id)),
  );
  const multiGroupContext = distinctParents.size >= 2 || distinctPdfSources.size >= 2;

  const nodes: ChapterGroupNode<T>[] = [];
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    const parent = getChapterGroupTitle(ch);
    if (parent) {
      let j = i + 1;
      while (j < normalized.length && getChapterGroupTitle(normalized[j]!) === parent) {
        j++;
      }
      const slice = normalized.slice(i, j);
      if (slice.length >= 2 || (slice.length === 1 && multiGroupContext)) {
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
  sources?: SourceRef[],
): Set<string> | null {
  if (scope?.chapterId) {
    return new Set([scope.chapterId]);
  }
  const parent = scope?.parentTitle?.trim();
  if (parent) {
    const normalized = sources ? applyPdfParentGroups(chapters, sources) : chapters;
    return new Set(
      normalized
        .filter((c) => getChapterParentLabels(c).has(parent) || c.title.trim() === parent)
        .map((c) => c.id),
    );
  }
  return null;
}

/**
 * Format human-accurate progress wording so page-chunked sections or multi-PDF courses
 * say "X/Y 节" or "N 份讲义 · X/Y 节" instead of misleadingly calling 17 page chunks "17 章".
 */
export function formatCourseUnitSummary(
  course: Pick<Course, 'sources' | 'stats' | 'isDemo'>,
  chapters?: Array<Pick<Chapter, 'origin' | 'parentTitle' | 'sourceGroupTitle' | 'pdfSourceId'>>,
): CourseUnitProgressText {
  const pdfSources = course.sources.filter(
    (s) => isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key',
  );
  const pdfCount = pdfSources.length;
  const sourceCount = course.sources.length;
  const totalCount = Math.max(chapters ? chapters.length : course.stats.chapterCount, 0);
  const completedCount = Math.min(course.stats.completedChapterCount, totalCount);

  let unitLabel: '章' | '节' = '节';
  if (pdfCount === 1) {
    if (chapters && chapters.length > 0) {
      const hasSemantic = chapters.some((c) => c.origin === 'semantic_chunk');
      const hasParentGroups = chapters.some((c) => Boolean(getChapterGroupTitle(c)));
      unitLabel = !hasSemantic && !hasParentGroups ? '章' : '节';
    } else {
      const outlineCount = pdfSources[0]?.outline?.length ?? 0;
      const hasOutlineChapters = outlineCount >= 2;
      unitLabel = hasOutlineChapters && totalCount <= outlineCount + 1 ? '章' : '节';
    }
  }

  const progressShort = `${completedCount}/${totalCount} ${unitLabel}`;
  const cardSummary =
    pdfCount >= 2 ? `${pdfCount} 份讲义 · ${completedCount}/${totalCount} 节` : progressShort;

  return {
    pdfCount,
    sourceCount,
    unitLabel,
    completedCount,
    totalCount,
    progressShort,
    cardSummary,
  };
}
