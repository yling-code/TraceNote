import type {
  AnkiCard,
  Chapter,
  ChapterNotesJSON,
  CostEstimate,
  Course,
  Question,
  Segment,
} from '@course-notes/core/shared';

export type WebChapterSummary = Chapter & { notesStatus: 'ready' | 'pending' };
export type WebCourseOverview = {
  course: Course;
  chapters: WebChapterSummary[];
  questionCount: number;
  ankiCardCount: number;
};
export type WebChapterDetail = {
  chapter: Chapter;
  notes: ChapterNotesJSON | null;
  questions: Question[];
  ankiCards: AnkiCard[];
  pdfSegments: Segment[];
  transcriptSegments: Segment[];
};
export type WebIngestResponse = { course: Course; chapters: Chapter[]; estimate: CostEstimate };
