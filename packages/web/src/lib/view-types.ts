import type {
  AnkiCard,
  BridgeQuestionSolveMode,
  BridgeTaskKind,
  Chapter,
  ChapterNotesJSON,
  CostEstimate,
  Course,
  ManualPageOverride,
  PageKind,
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
export type WebRechapterizeResponse = WebIngestResponse & { preservedVlmPages: number };
export type WebAppendSourcesResponse = WebIngestResponse & {
  addedSources: Source[];
  addedChapters: Chapter[];
};

export interface WebBridgeTaskItem {
  taskId: string;
  kind: BridgeTaskKind;
  status: 'pending' | 'completed';
  title: string;
  estimatedChars: number;
  requiresVision: boolean;
  dependsOn: string[];
  sourceId?: string;
  sourceName?: string;
  page?: number;
  pageKind?: PageKind;
  chapterId?: string;
  chapterTitle?: string;
  batchIndex?: number;
  totalBatches?: number;
  partIndex?: number;
  totalParts?: number;
  pageStart?: number;
  pageEnd?: number;
  solveMode?: 'extract_only' | 'solve_all';
  questionId?: string;
  questionMode?: BridgeQuestionSolveMode;
  questionSourceNumber?: string;
}

export interface WebBridgeExportedTask {
  courseId: string;
  taskId: string;
  kind: BridgeTaskKind;
  title: string;
  status: 'pending' | 'completed';
  snapshotHash: string;
  systemPrompt: string;
  userPrompt: string;
  combinedPrompt: string;
  expectedFormatHint: string;
  allowedRefs: string[];
  estimatedChars: number;
  requiresVision: boolean;
  imagePaths: string[];
  warnings: string[];
  budget?: {
    estimatedChars: number;
    estimatedTokens: number;
    maxRecommendedChars: number;
    status: 'ok' | 'dense_concise' | 'too_large';
    splitPlan?: Array<{
      partIndex: number;
      totalParts: number;
      label: string;
      taskId: string;
      estimatedChars: number;
    }>;
  };
  meta: {
    sourceId?: string;
    sourceName?: string;
    page?: number;
    chapterId?: string;
    chapterTitle?: string;
    batchIndex?: number;
    totalBatches?: number;
    partIndex?: number;
    totalParts?: number;
    pageStart?: number;
    pageEnd?: number;
    solveMode?: 'extract_only' | 'solve_all';
    exerciseBatchSize?: number;
    questionId?: string;
    questionMode?: BridgeQuestionSolveMode;
  };
}

export interface WebBridgeImportResult {
  courseId: string;
  taskId: string;
  kind: BridgeTaskKind;
  providerModel: string;
  importedAt: string;
  warnings: string[];
  courseStatus: Course['status'];
  stats: Course['stats'];
  details: {
    sourceId?: string;
    page?: number;
    charCount?: number;
    chapterId?: string;
    formulaCount?: number;
    supplementCount?: number;
    questionCount?: number;
    batchIndex?: number;
    totalBatches?: number;
    completedBatches?: number;
    assembledChapter?: boolean;
    answerEntryCount?: number;
    solveMode?: 'extract_only' | 'solve_all';
    questionId?: string;
    questionMode?: BridgeQuestionSolveMode;
    hasDiagram?: boolean;
  };
}
