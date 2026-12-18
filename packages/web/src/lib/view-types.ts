import type {
  AnkiCard,
  Chapter,
  ChapterNotesJSON,
  CostEstimate,
  Course,
  ManualPageOverride,
  Question,
  Segment,
  Source,
} from '@course-notes/core/shared';

export type WebChapterSummary = Chapter & { notesStatus: 'ready' | 'pending' };
export type WebCourseOverview = {
  course: Course;
  chapters: WebChapterSummary[];
  questionCount: number;
  ankiCardCount: number;
  dueReviewCount?: number;
};
export type WebMissingScanPageInfo = {
  sourceId: string;
  sourceName: string;
  chapterId?: string;
  chapterTitle?: string;
  page: number;
  kind: 'scanned' | 'formula_dense';
  ocrStatus: NonNullable<Source['pages']>[number]['ocrStatus'];
  hasManualOverride: boolean;
  manualText?: string;
  warning?: string;
};
export type WebChapterDetail = {
  chapter: Chapter;
  notes: ChapterNotesJSON | null;
  questions: Question[];
  ankiCards: AnkiCard[];
  pdfSegments: Segment[];
  transcriptSegments: Segment[];
  missingScanPages: WebMissingScanPageInfo[];
  manualOverrides: ManualPageOverride[];
};
export type WebIngestResponse = { course: Course; chapters: Chapter[]; estimate: CostEstimate };
export type WebAppendSourcesResponse = WebIngestResponse & {
  addedSources: Source[];
  addedChapters: Chapter[];
};
