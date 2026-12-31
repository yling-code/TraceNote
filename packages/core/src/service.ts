import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { seedDemoCourseIfNeeded } from './demo/seed-demo.js';
import {
  JobEngine,
  type ResumeBuildOptions,
  type StartBackfillOptions,
  type StartBuildOptions,
} from './engine/job-engine.js';
import { parsePdfFile } from './parsers/pdf-parser.js';
import { checkPdftoppmAvailable } from './parsers/pdf-vlm.js';
import {
  assertNotLegacyPptFile,
  parsePptxFile,
  sniffSlideImageFormat,
} from './parsers/pptx-parser.js';
import { parseTextContent } from './parsers/text-parser.js';
import {
  exportBridgeTask as runExportBridgeTask,
  finalizeBridgeCourse as runFinalizeBridgeCourse,
  importBridgeResult as runImportBridgeResult,
  listBridgeTasks as runListBridgeTasks,
  type BridgeExportedTask,
  type BridgeFinalizeResult,
  type BridgeImportResult,
  type BridgeTaskListResult,
  type ExportBridgeTaskOptions,
  type FinalizeBridgeCourseOptions,
  type ImportBridgeResultInput,
  type ListBridgeTasksOptions,
} from './pipeline/agent-bridge.js';
import { alignChaptersWithTranscripts } from './pipeline/aligner.js';
import {
  buildAnkiCards,
  exportCardsToAnkiCsv,
  exportCardsToExcelCsv,
  exportCardsToExcelXlsx,
} from './pipeline/anki-builder.js';
import {
  evaluateExerciseChapterCache,
  isLectureChapterCacheValid,
  isVlmPageArtifactValid,
  resolveEffectiveExerciseBatchSize,
} from './pipeline/cache-validity.js';
import { chapterizeCourse } from './pipeline/chapterer.js';
import { estimateCourseCost, type EstimateOptions } from './pipeline/estimator.js';
import { classifySourceExercisePages } from './pipeline/exercise-detector.js';
import { splitExercisePagesIntoBatches } from './pipeline/exercise-extractor.js';
import { deduplicateQuestions } from './pipeline/question-deduper.js';
import {
  generateMoreChapterQuestions,
  type MoreQuestionsFocus,
} from './pipeline/question-generator.js';
import {
  solveSingleQuestion,
  type PdfPageRenderTarget,
  type QuestionSolveMode,
} from './pipeline/question-solver.js';
import {
  askSingleQuestionTutor,
  type AskSingleQuestionTutorResult,
  type TutorPageContextChunk,
} from './pipeline/question-tutor.js';
import {
  generateQuestionVariantsWithLLM,
  type QuestionVariantCount,
} from './pipeline/question-variant.js';
import { hydrateSegmentText } from './pipeline/segment-hydrator.js';
import {
  MINIMAL_1X1_PNG_BASE64,
  fetchProviderModels,
  testModelConnection,
  type FetchProviderModelsResult,
  type ModelConnectionTestResult,
} from './providers/connection-test.js';
import { createProviders } from './providers/factory.js';
import { MockProvider, type MockProviderOptions } from './providers/mock-provider.js';
import { OpenAICompatProvider } from './providers/openai-compat.js';
import type { LLMProvider, VLMProvider } from './providers/types.js';
import { ConfigStore, resolveEffectiveLlm, resolveEffectiveVlm } from './storage/config-store.js';
import {
  exportCourseBundle,
  importCourseBundle,
  type ExportCourseBundleOptions,
  type ExportCourseBundleResult,
  type ImportCourseBundleOptions,
  type ImportCourseBundleResult,
} from './storage/course-bundle.js';
import { resolveDefaultDataDir } from './storage/env.js';
import {
  CourseLockedError,
  CourseNotesError,
  FSStore,
  NotFoundError,
  ReadOnlyCourseError,
  ReadOnlyDemoError,
  ValidationError,
  applyQuestionOverrides,
  assertSafeQuestionImageId,
  buildExamStudyActivityEvent,
  newId,
  sha256Hex,
} from './storage/fs-store.js';
import {
  CURRENT_CHAPTERIZER_VERSION,
  DEMO_COURSE_ID,
  FORMULA_DENSE_WARNING_TEXT,
  MANUAL_OVERRIDE_MAX_CHARS,
  PDFTOPPM_MISSING_HINT,
  SCAN_PAGE_WARNING_TEXT,
  SCHEMA_VERSION,
} from './types/constants.js';
import {
  DiagramSchema,
  ExamOriginFilterSchema,
  ExamPaperSchema,
  ExamPointsByTypeSchema,
  ExamPoolFilterSchema,
  ExamSessionRecordSchema,
  ExamTypeMixSchema,
  MasteryStatusSchema,
  MistakeTagSchema,
  PageRangeSchema,
  SourceContentModeSchema,
  type AnkiCard,
  type AppConfig,
  type Capabilities,
  type Chapter,
  type ChapterKind,
  type ChapterNotesJSON,
  type CostEstimate,
  type Course,
  type CourseModality,
  type Diagram,
  type ExamOriginFilter,
  type ExamPaper,
  type ExamPointsByType,
  type ExamPoolFilter,
  type ExamSessionRecord,
  type ExamTypeMix,
  type ExportFormat,
  type Job,
  type JobLogEntry,
  type ManualPageOverride,
  type MasteryLogRecord,
  type MasteryStatus,
  type MistakeTag,
  type PageRange,
  type ProviderConfig,
  type Question,
  type QuestionMasteryEntry,
  type QuestionSolvedBy,
  type QuestionTutorHistoryItem,
  type ScanPageWarning,
  type Segment,
  type Source,
  type SourceContentMode,
  type SourceKind,
  type StudyActivityEvent,
  type UsageStats,
} from './types/schemas.js';
import {
  applyPdfParentGroups,
  buildUniquePdfGroupTitles,
  formatChapterBreadcrumb,
  getChapterParentLabels,
  isCoursewareSourceKind,
  resolveChapterIdsForScope,
} from './utils/chapter-groups.js';
import {
  buildCourseGlobalIndex,
  collectCourseFormulaHandbook,
  exportFormulaHandbookMarkdown,
  searchCourseGlobal,
  type CourseFormulaHandbook,
  type CourseGlobalIndex,
  type CourseSearchEntityKind,
  type CourseSearchResult,
} from './utils/course-search.js';
import { sanitizeDiagramSvg } from './utils/diagram-utils.js';
import {
  DEFAULT_EXAM_POINTS_BY_TYPE,
  EXAM_MAX_COUNT,
  EXAM_MIN_COUNT,
  generateMockExamPaper,
  gradeExamSubmission,
  mapExamOutcomeToMastery,
  type ExamQuestionResponseInput,
} from './utils/exam-engine.js';
import {
  exportCourseNotesToMarkdown,
  exportMistakeBookToMarkdown,
} from './utils/markdown-export.js';
import {
  buildMasteryHashIndex,
  formatAnkiDeckName,
  resolveQuestionMastery,
  summarizeMastery,
  type FlashcardReviewMode,
  type MasterySummary,
} from './utils/quiz-utils.js';
import {
  computeDueReviewSummary,
  computeNextReviewState,
  isQuestionDueForReview,
  parseStrictIsoTimestampMs,
  type DueReviewSummary,
} from './utils/spaced-repetition.js';
import {
  aggregateGlobalStudyAnalytics,
  computeStudyAnalytics,
  extractCourseActivityEvents,
  isValidIanaTimeZone,
  type CourseActivitySummaryInput,
  type CourseStudyAnalytics,
  type DailyActivityEvent,
  type GlobalStudyAnalytics,
} from './utils/study-analytics.js';
import { EXCEL_XLSX_MIME } from './utils/xlsx.js';

export interface CourseNotesServiceOptions {
  dataDir?: string;
  /** Defense-in-depth read-only mode: blocks all mutating service calls with ReadOnlyDemoError (403). */
  readOnly?: boolean;
}
export interface UpdateCourseMetaInput {
  title?: string;
  description?: string | null;
  pinned?: boolean;
  archived?: boolean;
  category?: string | null;
}
export interface CreateSourceFileInput {
  name: string;
  kind?: SourceKind;
  buffer?: Buffer;
  content?: string;
  filePath?: string;
  /** Streamed temporary file path (moved into raw/ and removed; avoids buffering 200MB+ PDFs in RAM). */
  tempFilePath?: string;
  byteSize?: number;
  sha256?: string;
  contentMode?: SourceContentMode;
  exercisePageRanges?: PageRange[];
}
export interface CreateCourseInput {
  title: string;
  description?: string;
  files?: CreateSourceFileInput[];
  pastedText?: string;
  pastedTextName?: string;
}
export interface AppendSourcesInput {
  files?: CreateSourceFileInput[];
  pastedText?: string;
  pastedTextName?: string;
  estimateOptions?: EstimateOptions;
}
export interface AppendSourcesResult extends IngestResult {
  addedSources: Source[];
  addedChapters: Chapter[];
}
export interface SourceModeUpdateInput {
  sourceId: string;
  contentMode?: SourceContentMode;
  exercisePageRanges?: PageRange[];
}
export interface ChapterSummary extends Chapter {
  notesStatus: 'ready' | 'pending';
}
export interface CourseOverview {
  course: Course;
  chapters: ChapterSummary[];
  questionCount: number;
  ankiCardCount: number;
  dueReviewCount: number;
}
export interface ChapterDetail {
  chapter: Chapter;
  notes: ChapterNotesJSON | null;
  questions: Question[];
  ankiCards: AnkiCard[];
  pdfSegments: Segment[];
  transcriptSegments: Segment[];
  missingScanPages: MissingScanPageInfo[];
  manualOverrides: ManualPageOverride[];
}
export interface IngestResult {
  course: Course;
  chapters: Chapter[];
  estimate: CostEstimate;
}
export interface RechapterizeResult extends IngestResult {
  preservedVlmPages: number;
}
export interface QuestionFilterOptions {
  chapterId?: string;
  parentTitle?: string;
}
export interface AnkiFilterOptions {
  chapterId?: string;
  parentTitle?: string;
  includeConcepts?: boolean;
  reviewMode?: FlashcardReviewMode;
  onlyUnmastered?: boolean;
  excludeQuestionIds?: string[];
}
export interface ExportCsvOptions extends AnkiFilterOptions {
  format?: ExportFormat;
  writeFile?: boolean;
}
export interface AnkiExportResult {
  filename: string;
  format: ExportFormat;
  csv: string;
  buffer?: Buffer;
  contentType: string;
  cardCount: number;
  outputPath?: string;
}
export interface GenerateMoreQuestionsOptions {
  count?: number;
  focus?: MoreQuestionsFocus;
  useMock?: boolean;
  mockOptions?: MockProviderOptions;
}
export interface GenerateMoreQuestionsServiceResult {
  added: Question[];
  totalInChapter: number;
  droppedDuplicates: number;
  usage: UsageStats;
}
export interface MissingScanPageInfo {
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
}
export interface SaveManualPageTextResult {
  affectedChapterIds: string[];
  remainingMissingPages: MissingScanPageInfo[];
  course: Course;
  chapters: Chapter[];
}
export interface SolveQuestionOptions {
  mode?: QuestionSolveMode;
  includeDiagram?: boolean;
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  renderPdfPage?: (pdfPath: string, page: number) => Promise<Buffer>;
}
export interface SolveQuestionServiceResult {
  question: Question;
  solvedBy: QuestionSolvedBy;
  model: string;
  usage: UsageStats;
}
export interface AskQuestionTutorInput {
  message: string;
  history?: QuestionTutorHistoryItem[];
  includeImage?: boolean;
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  verifyHistorySignatures?: boolean;
  renderPdfPage?: (pdfPath: string, page: number) => Promise<Buffer>;
  signal?: AbortSignal;
}
export type AskQuestionTutorResult = AskSingleQuestionTutorResult;
export type QuestionImageTarget = 'user' | 'stem';

export const MAX_STEM_IMAGES_PER_QUESTION = 4 as const;
const MAX_OVERRIDE_ANSWER_CHARS = 8_000;

export interface UpdateQuestionOverrideInput {
  answer?: string;
  explanation?: string;
  diagram?: Diagram | null;
  userNote?: string;
  /** Atomically append a text block to the latest persisted `userNote` inside the course override lock. */
  appendUserNote?: string;
  userImageIds?: string[];
  stemImageIds?: string[];
  hidden?: boolean;
}
export interface SaveQuestionImageResult {
  imageId: string;
  mimeType: string;
  byteSize: number;
  target: QuestionImageTarget;
  question: Question;
}
export interface MarkdownExportResult {
  filename: string;
  format: 'notes_md' | 'mistakes_md';
  markdown: string;
  contentType: string;
  itemCount: number;
}
export interface ImportCourseBundleServiceResult extends ImportCourseBundleResult {
  overview: CourseOverview;
}
export interface GenerateMockExamOptions {
  title?: string;
  chapterIds?: string[];
  origin?: ExamOriginFilter;
  pool?: ExamPoolFilter;
  count?: number;
  typeMix?: ExamTypeMix;
  pointsByType?: ExamPointsByType;
  durationMinutes?: number;
  seed?: string | number;
  nowMs?: number;
}
export interface SubmitExamSessionInput {
  /** Authoritative server-issued paper ID (preferred for Web API). */
  paperId?: string;
  /** Optional client-passed paper snapshot (server ALWAYS re-hydrates answers & points from course store). */
  paper?: ExamPaper;
  /** Client-generated idempotency token preventing duplicate submissions & SM-2 replay on retry. */
  submissionId?: string;
  responses?:
    ExamQuestionResponseInput[] | Record<string, ExamQuestionResponseInput | string | undefined>;
  /** Trusted pre-graded record (CLI / import only — NEVER accepted from Web API). */
  record?: ExamSessionRecord;
  /** When true, requires `paperId` to match a server-issued paper in `exam-papers.json`. */
  requireIssuedPaper?: boolean;
  /** Explicit opt-in for trusted CLI/import `record` submission (defaults to false). */
  allowTrustedRecord?: boolean;
  startedAt?: string;
  submittedAt?: string;
  elapsedSec?: number;
  syncMastery?: boolean;
}
export interface SubmitExamSessionResult {
  record: ExamSessionRecord;
  syncedMasteryCount: number;
  idempotentReplay?: boolean;
  masterySummary?: MasterySummary;
  dueSummary?: DueReviewSummary;
}
export interface StudyAnalyticsQueryOptions {
  days?: number;
  nowMs?: number;
  timeZone?: string;
  tzOffsetMinutes?: number;
}
export interface CourseFormulaHandbookResult {
  courseId: string;
  courseTitle: string;
  handbook: CourseFormulaHandbook;
}
export interface FormulaHandbookMarkdownResult {
  filename: string;
  markdown: string;
  contentType: string;
  formulaCount: number;
}
export interface GenerateQuestionVariantsOptions {
  count?: QuestionVariantCount;
  useMock?: boolean;
  mockOptions?: MockProviderOptions;
}
export interface GenerateQuestionVariantsServiceResult {
  sourceQuestionId: string;
  chapterId: string;
  added: Question[];
  totalInChapter: number;
  droppedDuplicates: number;
  usage: UsageStats;
}

const MAX_QUESTION_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function sniffAllowedImageFormat(
  bytes: Buffer,
  declaredMime?: string,
): { ext: 'png' | 'jpg' | 'webp' | 'gif'; mimeType: string } | null {
  if (bytes.length < 8) return null;
  let detected: { ext: 'png' | 'jpg' | 'webp' | 'gif'; mimeType: string } | null = null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    detected = { ext: 'png', mimeType: 'image/png' };
  } else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    detected = { ext: 'jpg', mimeType: 'image/jpeg' };
  } else if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    detected = { ext: 'webp', mimeType: 'image/webp' };
  } else if (
    bytes.subarray(0, 6).toString('ascii') === 'GIF87a' ||
    bytes.subarray(0, 6).toString('ascii') === 'GIF89a'
  ) {
    detected = { ext: 'gif', mimeType: 'image/gif' };
  }
  if (!detected) return null;
  const normMime = declaredMime?.trim().toLowerCase().split(';')[0]?.trim();
  if (normMime && normMime !== 'application/octet-stream' && !ALLOWED_IMAGE_MIMES.has(normMime)) {
    return null;
  }
  return detected;
}

function mimeFromImageId(imageId: string): string {
  const ext = path.extname(imageId).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/gif';
}

function inferKind(name: string, explicit?: SourceKind): SourceKind {
  assertNotLegacyPptFile(name);
  if (explicit) return explicit;
  const ext = path.extname(name).toLowerCase();
  return ext === '.pdf'
    ? 'pdf'
    : ext === '.pptx'
      ? 'pptx'
      : ext === '.srt'
        ? 'srt'
        : ext === '.vtt'
          ? 'vtt'
          : ext === '.md' || ext === '.markdown'
            ? 'md'
            : 'txt';
}

async function readSourceHeaderBytes(f: CreateSourceFileInput): Promise<Uint8Array | undefined> {
  if (f.buffer && f.buffer.length > 0) {
    return f.buffer.subarray(0, Math.min(8, f.buffer.length));
  }
  const diskPath = f.tempFilePath ?? f.filePath;
  if (!diskPath) return undefined;
  const fh = await fs.open(diskPath, 'r').catch(() => null);
  if (!fh) return undefined;
  try {
    const buf = Buffer.allocUnsafe(8);
    const { bytesRead } = await fh.read(buf, 0, 8, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close().catch(() => undefined);
  }
}

function modalityOf(sources: Source[]): CourseModality {
  const hasSlides = sources.some((s) => isCoursewareSourceKind(s.kind));
  const hasTxt = sources.some((s) => !isCoursewareSourceKind(s.kind));
  return hasSlides && hasTxt ? 'mixed' : hasSlides ? 'pdf_only' : 'transcript_only';
}

function sanitizeManualText(raw: string): string {
  // Remove NUL & non-tab/LF control characters, unify CRLF/CR -> LF
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim();
}

const FILE_IO_CONCURRENCY_LIMIT = 8;
const MAX_GLOBAL_ANALYTICS_CACHE_COURSES = 50;
const MAX_SEARCH_INDEX_CACHE_COURSES = 30;
const GLOBAL_ANALYTICS_OVERALL_TTL_MS = 5_000;
const MAX_EXAM_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Zero-dependency bounded-concurrency async mapper (avoids Windows EMFILE & serial N+1 reads). */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx]!, idx);
    }
  };
  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}

export class CourseNotesService {
  readonly store: FSStore;
  readonly configStore: ConfigStore;
  readonly jobEngine: JobEngine;
  readonly readOnly: boolean;
  private readonly tutorTurnSecret = crypto.randomBytes(32);
  private readonly dueCountCache = new Map<
    string,
    {
      masteryMtimeMs: number;
      masterySize: number;
      chaptersMtimeMs: number;
      totalDue: number;
      nextUpcomingMs: number | null;
    }
  >();
  private readonly masteryIdempotencyCache = new Map<
    string,
    {
      entry: QuestionMasteryEntry | null;
      summary: MasterySummary;
      dueSummary: DueReviewSummary;
    }
  >();
  private readonly globalAnalyticsCache = new Map<
    string,
    {
      fingerprint: string;
      events: DailyActivityEvent[];
      examScores: number[];
    }
  >();
  private readonly globalAnalyticsOverallCache = new Map<
    string,
    {
      expiresAtMs: number;
      result: GlobalStudyAnalytics;
    }
  >();
  private readonly courseSearchIndexCache = new Map<
    string,
    {
      fingerprint: string;
      index: CourseGlobalIndex;
    }
  >();

  private invalidateAnalyticsCaches(courseId?: string): void {
    if (courseId) {
      this.dueCountCache.delete(courseId);
      this.globalAnalyticsCache.delete(courseId);
    } else {
      this.dueCountCache.clear();
      this.globalAnalyticsCache.clear();
    }
    this.globalAnalyticsOverallCache.clear();
  }

  private invalidateSearchIndexCache(courseId?: string): void {
    if (courseId) this.courseSearchIndexCache.delete(courseId);
    else this.courseSearchIndexCache.clear();
  }

  private setGlobalAnalyticsCourseCache(
    courseId: string,
    entry: { fingerprint: string; events: DailyActivityEvent[]; examScores: number[] },
  ): void {
    this.globalAnalyticsCache.delete(courseId);
    if (this.globalAnalyticsCache.size >= MAX_GLOBAL_ANALYTICS_CACHE_COURSES) {
      const oldest = this.globalAnalyticsCache.keys().next().value;
      if (oldest) this.globalAnalyticsCache.delete(oldest);
    }
    this.globalAnalyticsCache.set(courseId, entry);
  }

  private setSearchIndexCache(
    courseId: string,
    entry: { fingerprint: string; index: CourseGlobalIndex },
  ): void {
    this.courseSearchIndexCache.delete(courseId);
    if (this.courseSearchIndexCache.size >= MAX_SEARCH_INDEX_CACHE_COURSES) {
      const oldest = this.courseSearchIndexCache.keys().next().value;
      if (oldest) this.courseSearchIndexCache.delete(oldest);
    }
    this.courseSearchIndexCache.set(courseId, entry);
  }

  private async computeSearchIndexFingerprint(courseId: string): Promise<string> {
    const cDir = this.store.courseDir(courseId);
    const statTag = async (p: string): Promise<string> => {
      const st = await fs.stat(p).catch(() => null);
      if (!st) return '0';
      return `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
    };
    const dirTag = async (dirPath: string): Promise<string> => {
      const entries = await fs.readdir(dirPath).catch(() => [] as string[]);
      if (entries.length === 0) return 'empty';
      entries.sort();
      const parts = await mapLimit(entries, FILE_IO_CONCURRENCY_LIMIT, async (name) => {
        const st = await fs.stat(path.join(dirPath, name)).catch(() => null);
        return st ? `${name}@${st.mtimeMs}:${st.size}` : name;
      });
      return parts.join(',');
    };
    const [chTag, ovTag, notesTag, qTag, exQTag] = await Promise.all([
      statTag(path.join(cDir, 'artifacts', 'chapters.json')),
      statTag(path.join(cDir, 'artifacts', 'question-overrides.json')),
      dirTag(path.join(cDir, 'artifacts', 'notes')),
      dirTag(path.join(cDir, 'artifacts', 'questions')),
      dirTag(path.join(cDir, 'artifacts', 'questions-extra')),
    ]);
    return `${chTag}|${ovTag}|${notesTag}|${qTag}|${exQTag}`;
  }

  constructor(options: CourseNotesServiceOptions = {}) {
    this.store = new FSStore(resolveDefaultDataDir(options.dataDir));
    this.configStore = new ConfigStore(this.store);
    this.readOnly = Boolean(options.readOnly);
    this.jobEngine = new JobEngine(
      this.store,
      this.configStore,
      async (cid) => (await this.ingestCourse(cid)).course,
    );
  }

  private assertWritable(): void {
    if (this.readOnly) throw new ReadOnlyDemoError();
  }

  getConfig = (): Promise<AppConfig> => this.configStore.load();
  getMaskedConfig = async (): Promise<AppConfig> =>
    this.configStore.mask(await this.configStore.load());
  saveConfig = async (patch: Partial<AppConfig>): Promise<AppConfig> => {
    this.assertWritable();
    return this.configStore.mask(await this.configStore.save(patch));
  };

  async testConnection(input: {
    target: 'llm' | 'vlm';
    draft?: Partial<ProviderConfig>;
    profileId?: string;
    timeoutMs?: number;
  }): Promise<ModelConnectionTestResult> {
    this.assertWritable();
    if (input.target !== 'llm' && input.target !== 'vlm') {
      throw new ValidationError(`无效测试目标：${String(input.target)}（允许值：llm | vlm）`);
    }
    const savedConfig = await this.configStore.load();
    return testModelConnection({
      target: input.target,
      draft: input.draft,
      profileId: input.profileId,
      timeoutMs: input.timeoutMs,
      savedConfig,
    });
  }

  async listProviderModels(input: {
    target: 'llm' | 'vlm';
    draft?: Partial<ProviderConfig>;
    profileId?: string;
    timeoutMs?: number;
  }): Promise<FetchProviderModelsResult> {
    this.assertWritable();
    if (input.target !== 'llm' && input.target !== 'vlm') {
      throw new ValidationError(`无效模型列表目标：${String(input.target)}（允许值：llm | vlm）`);
    }
    const savedConfig = await this.configStore.load();
    return fetchProviderModels({
      target: input.target,
      draft: input.draft,
      profileId: input.profileId,
      timeoutMs: input.timeoutMs,
      savedConfig,
    });
  }

  async checkCapabilities(): Promise<Capabilities> {
    const cfg = await this.configStore.load();
    const llm = resolveEffectiveLlm(cfg);
    const vlm = resolveEffectiveVlm(cfg);
    const hasPdftoppm = await checkPdftoppmAvailable(cfg.pdftoppmPath || 'pdftoppm');
    return {
      hasTextLLM: llm !== null,
      hasVLM: vlm !== null,
      hasPdftoppm,
      mode: !llm ? 'unconfigured' : vlm ? 'multimodal' : 'text_only',
      llmModel: llm?.model,
      vlmModel: vlm?.model,
      pdftoppmHint: hasPdftoppm ? undefined : PDFTOPPM_MISSING_HINT,
    };
  }

  async ensureDemoCourse(): Promise<Course | null> {
    if (!this.readOnly) {
      const cfg = await this.configStore.load();
      if (cfg.demoDismissed === true) {
        return null;
      }
    }
    return seedDemoCourseIfNeeded(this.store);
  }

  async dismissDemoCourse(): Promise<{ dismissed: true; deleted: boolean }> {
    this.assertWritable();
    return this.store.withConfigLock(async () => {
      const activeLock = await this.store.getActiveCourseLock(DEMO_COURSE_ID);
      if (activeLock) throw new CourseLockedError(DEMO_COURSE_ID, activeLock);
      // Delete course directory FIRST; only persist `demoDismissed: true` after deletion succeeds
      const deleted = await this.store.deleteCourse(DEMO_COURSE_ID);
      await this.configStore.saveUnlocked({ demoDismissed: true });
      if (deleted) {
        this.invalidateAnalyticsCaches(DEMO_COURSE_ID);
        this.invalidateSearchIndexCache(DEMO_COURSE_ID);
      }
      return { dismissed: true, deleted };
    });
  }

  async restoreDemoCourse(): Promise<Course> {
    this.assertWritable();
    return this.store.withConfigLock(async () => {
      // Seed demo course FIRST; only clear `demoDismissed: false` after seeding succeeds
      const course = await seedDemoCourseIfNeeded(this.store);
      await this.configStore.saveUnlocked({ demoDismissed: false });
      this.invalidateAnalyticsCaches(DEMO_COURSE_ID);
      this.invalidateSearchIndexCache(DEMO_COURSE_ID);
      return course;
    });
  }

  listCourses = (): Promise<Course[]> => this.store.listCourses();
  getCourse = (courseId: string): Promise<Course | null> => this.store.loadCourse(courseId);
  deleteCourse = async (courseId: string): Promise<boolean> => {
    this.assertWritable();
    const existing = await this.store.loadCourse(courseId);
    if (existing?.isDemo || courseId === DEMO_COURSE_ID) {
      throw new ReadOnlyCourseError(
        '内置示例课不可直接删除，请使用专用移除示例课接口（dismissDemoCourse）。',
      );
    }
    const deleted = await this.store.deleteCourse(courseId);
    if (deleted) {
      this.invalidateAnalyticsCaches(courseId);
      this.invalidateSearchIndexCache(courseId);
    }
    return deleted;
  };

  async updateCourseMeta(courseId: string, input: UpdateCourseMetaInput): Promise<Course> {
    this.assertWritable();
    const hasTitle = input.title !== undefined;
    const hasDesc = input.description !== undefined;
    const hasPinned = input.pinned !== undefined;
    const hasArchived = input.archived !== undefined;
    const hasCategory = input.category !== undefined;
    if (!hasTitle && !hasDesc && !hasPinned && !hasArchived && !hasCategory) {
      throw new ValidationError(
        '请至少提供一项待更新的课程信息（title / pinned / archived / category）',
      );
    }

    let nextTitle: string | undefined;
    if (hasTitle) {
      if (typeof input.title !== 'string') throw new ValidationError('课程标题必须为字符串');
      nextTitle = input.title.trim();
      if (!nextTitle) throw new ValidationError('课程标题不能为空');
      if (nextTitle.length > 120) throw new ValidationError('课程标题不能超过 120 字');
    }

    if (hasPinned && typeof input.pinned !== 'boolean') {
      throw new ValidationError('pinned 必须为布尔值');
    }
    if (hasArchived && typeof input.archived !== 'boolean') {
      throw new ValidationError('archived 必须为布尔值');
    }

    let nextCategory: string | undefined;
    if (hasCategory) {
      if (input.category === null) {
        nextCategory = undefined;
      } else if (typeof input.category === 'string') {
        const trimmedCat = input.category.trim();
        if (trimmedCat.length > 24) {
          throw new ValidationError('课程分类标签不能超过 24 字');
        }
        nextCategory = trimmedCat || undefined;
      } else {
        throw new ValidationError('category 必须为字符串或 null');
      }
    }

    return this.store.withCourseLock(courseId, 'update_course_meta', async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      if (course.isDemo && (hasTitle || hasDesc)) {
        throw new ReadOnlyCourseError('内置示例课为只读课程，不可重命名。');
      }
      const nextDesc = !hasDesc
        ? course.description
        : input.description === null
          ? undefined
          : String(input.description).trim() || undefined;
      const updated: Course = {
        ...course,
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
        description: nextDesc,
        ...(hasPinned ? { pinned: input.pinned } : {}),
        ...(hasArchived ? { archived: input.archived } : {}),
        ...(hasCategory ? { category: nextCategory } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.store.saveCourse(updated);
      return updated;
    });
  }

  async renameCourse(
    courseId: string,
    input: { title: string; description?: string },
  ): Promise<Course> {
    return this.updateCourseMeta(courseId, {
      title: String(input.title ?? ''),
      description: input.description,
    });
  }

  private async persistRawSourceInput(
    courseId: string,
    rawName: string,
    f: CreateSourceFileInput,
  ): Promise<{ relativePath: string; byteSize: number; sha256: string }> {
    if (f.tempFilePath) {
      return this.store.importRawFileFromPath(courseId, rawName, f.tempFilePath, {
        move: true,
        byteSize: f.byteSize,
        sha256: f.sha256,
      });
    }
    if (f.filePath) {
      return this.store.importRawFileFromPath(courseId, rawName, f.filePath, {
        move: false,
        byteSize: f.byteSize,
        sha256: f.sha256,
      });
    }
    const buf = f.buffer ?? (f.content !== undefined ? Buffer.from(f.content, 'utf8') : null);
    if (!buf) throw new ValidationError(`输入文件 ${f.name} 缺少内容`);
    const relativePath = await this.store.writeRawFile(courseId, rawName, buf);
    return {
      relativePath,
      byteSize: f.byteSize ?? buf.length,
      sha256: f.sha256 ?? sha256Hex(buf),
    };
  }

  async createCourse(input: CreateCourseInput): Promise<Course> {
    this.assertWritable();
    const title = input.title.trim();
    if (!title) throw new ValidationError('课程标题不能为空');
    const files = [...(input.files ?? [])];
    if (input.pastedText?.trim()) {
      files.push({
        name: input.pastedTextName?.trim() || '粘贴逐字稿.txt',
        kind: 'pasted_text',
        content: input.pastedText,
      });
    }
    if (!files.length) {
      throw new ValidationError('请至少上传 1 份 PDF、PPTX、字幕/文本文件，或粘贴逐字稿文本');
    }

    // Pre-validate all source filenames & magic headers before creating course directory
    for (const f of files) {
      const header = await readSourceHeaderBytes(f);
      assertNotLegacyPptFile(f.name, header);
    }

    await this.store.ensureBaseDirs();
    const courseId = newId('crs');
    const now = new Date().toISOString();
    const sources: Source[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const kind = inferKind(f.name, f.kind);
      const isSlide = isCoursewareSourceKind(kind);
      const contentMode =
        isSlide && f.contentMode ? SourceContentModeSchema.parse(f.contentMode) : undefined;
      const exercisePageRanges =
        isSlide && f.exercisePageRanges?.length
          ? f.exercisePageRanges.map((r) => PageRangeSchema.parse(r))
          : undefined;
      const stored = await this.persistRawSourceInput(
        courseId,
        `${String(i + 1).padStart(2, '0')}_${f.name}`,
        f,
      );
      sources.push({
        id: newId(kind === 'pdf' ? 'src_pdf' : kind === 'pptx' ? 'src_pptx' : 'src_txt'),
        courseId,
        order: i,
        kind,
        name: f.name,
        relativePath: stored.relativePath,
        byteSize: stored.byteSize,
        sha256: stored.sha256,
        contentMode,
        exercisePageRanges,
        charCount: 0,
        createdAt: now,
      });
    }

    const course: Course = {
      id: courseId,
      title,
      description: input.description?.trim() || undefined,
      isDemo: false,
      chapterizerVersion: CURRENT_CHAPTERIZER_VERSION,
      modality: modalityOf(sources),
      status: 'draft',
      sources,
      scanWarnings: [],
      stats: { chapterCount: 0, completedChapterCount: 0, questionCount: 0, ankiCardCount: 0 },
      createdAt: now,
      updatedAt: now,
    };
    await this.store.saveCourse(course);
    return course;
  }

  /**
   * Append new PDF / subtitle / text sources to an existing non-demo course without re-parsing
   * or invalidating previously generated chapters, VLM caches, notes, questions, or mastery.jsonl.
   * Newly appended PDFs always enjoy v0.2 exercise detection & chunking, even on legacy v0.1 courses.
   */
  async appendSourcesToCourse(
    courseId: string,
    input: AppendSourcesInput,
  ): Promise<AppendSourcesResult> {
    this.assertWritable();
    const files = [...(input.files ?? [])];
    if (input.pastedText?.trim()) {
      files.push({
        name: input.pastedTextName?.trim() || '粘贴逐字稿.txt',
        kind: 'pasted_text',
        content: input.pastedText,
      });
    }
    if (!files.length) {
      throw new ValidationError('请至少上传 1 份 PDF、PPTX、字幕/文本文件，或粘贴逐字稿文本');
    }

    for (const f of files) {
      const header = await readSourceHeaderBytes(f);
      assertNotLegacyPptFile(f.name, header);
    }

    return this.store.withCourseLock(courseId, 'append_sources', async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      if (course.isDemo) {
        throw new ReadOnlyCourseError('内置示例课为只读课程，不可追加新资料。');
      }

      const [existingChapters, config] = await Promise.all([
        this.store.loadChapters(courseId),
        this.configStore.load(),
      ]);
      const hasVlm = resolveEffectiveVlm(config) !== null;
      const now = new Date().toISOString();
      const baseOrder = course.sources.reduce((max, s) => Math.max(max, s.order), -1) + 1;

      const draftNewSources: Source[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i]!;
        const kind = inferKind(f.name, f.kind);
        const isSlide = isCoursewareSourceKind(kind);
        const contentMode =
          isSlide && f.contentMode ? SourceContentModeSchema.parse(f.contentMode) : undefined;
        const exercisePageRanges =
          isSlide && f.exercisePageRanges?.length
            ? f.exercisePageRanges.map((r) => PageRangeSchema.parse(r))
            : undefined;
        const stored = await this.persistRawSourceInput(
          courseId,
          `${String(baseOrder + i + 1).padStart(2, '0')}_${f.name}`,
          f,
        );
        draftNewSources.push({
          id: newId(kind === 'pdf' ? 'src_pdf' : kind === 'pptx' ? 'src_pptx' : 'src_txt'),
          courseId,
          order: baseOrder + i,
          kind,
          name: f.name,
          relativePath: stored.relativePath,
          byteSize: stored.byteSize,
          sha256: stored.sha256,
          contentMode,
          exercisePageRanges,
          charCount: 0,
          createdAt: now,
        });
      }

      // If course was still an un-ingested draft, append sources and run standard ingest once
      if (existingChapters.length === 0) {
        const merged = [...course.sources, ...draftNewSources];
        await this.store.saveCourse({
          ...course,
          modality: modalityOf(merged),
          sources: merged,
          updatedAt: now,
        });
        const ing = await this.ingestCourse(courseId, input.estimateOptions);
        const addedIds = new Set(draftNewSources.map((s) => s.id));
        return {
          ...ing,
          addedSources: ing.course.sources.filter((s) => addedIds.has(s.id)),
          addedChapters: ing.chapters,
        };
      }

      // Parse ONLY newly appended sources; keep all existing sources/VLM caches/notes/questions untouched
      const parsedNewSources: Source[] = [];
      const newWarnings: ScanPageWarning[] = [];
      const newSegsBySource = new Map<string, Segment[]>();
      const createdMediaDirs: string[] = [];
      const createdParsedSourceIds: string[] = [];
      try {
        for (const src of draftNewSources) {
          const fullPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
          if (src.kind === 'pdf' || src.kind === 'pptx') {
            const mediaDir =
              src.kind === 'pptx' ? this.store.slideMediaDir(courseId, src.id) : undefined;
            const p =
              src.kind === 'pptx'
                ? await parsePptxFile(fullPath, src.id, src.name, hasVlm, {
                    mediaOutputDir: mediaDir,
                  })
                : await parsePdfFile(fullPath, src.id, src.name, hasVlm);
            if (mediaDir) createdMediaDirs.push(mediaDir);
            // Newly appended PDF/PPTX sources ALWAYS enjoy v0.2 exercise classification, even on legacy v0.1 courses
            const pages = classifySourceExercisePages(
              {
                contentMode: src.contentMode,
                exercisePageRanges: src.exercisePageRanges,
                outline: p.outline,
                pageCount: p.pageCount,
                pages: p.pages,
              },
              p.segments,
            ).pages;
            await this.store.saveParsedSegments(courseId, src.id, p.segments);
            createdParsedSourceIds.push(src.id);
            newSegsBySource.set(src.id, p.segments);
            newWarnings.push(...p.warnings);
            parsedNewSources.push({
              ...src,
              pageCount: p.pageCount,
              pages,
              outline: p.outline,
              charCount: p.charCount,
            });
          } else {
            const p = parseTextContent(await fs.readFile(fullPath, 'utf8'), src.kind, src.id);
            await this.store.saveParsedSegments(courseId, src.id, p.segments);
            createdParsedSourceIds.push(src.id);
            newSegsBySource.set(src.id, p.segments);
            parsedNewSources.push({
              ...src,
              hasTimestamps: p.hasTimestamps,
              durationSec: p.durationSec,
              paragraphCount: p.paragraphCount,
              charCount: p.charCount,
            });
          }
        }
      } catch (err) {
        // Clean up any partial slide-media & parsed segments written by earlier appended sources on batch failure
        for (const dir of createdMediaDirs) {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
        for (const sid of createdParsedSourceIds) {
          await fs
            .rm(path.join(this.store.courseDir(courseId), 'artifacts', 'parsed', `${sid}.json`), {
              force: true,
            })
            .catch(() => undefined);
        }
        throw err;
      }

      const combinedSources = [...course.sources, ...parsedNewSources];
      const pdfGroupTitles = buildUniquePdfGroupTitles(combinedSources);
      const totalPdfCount = combinedSources.filter(
        (s) => isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key',
      ).length;

      const maxExistingNum = existingChapters.reduce((max, c) => {
        const m = /^ch_(\d+)$/.exec(c.id);
        const idNum = m ? Number(m[1]) : 0;
        return Math.max(max, Number.isFinite(idNum) ? idNum : 0, c.index);
      }, 0);
      let cursor = maxExistingNum + 1;

      const addedPdfs = parsedNewSources.filter(
        (s) => isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key',
      );
      const addedTexts = parsedNewSources.filter((s) => !isCoursewareSourceKind(s.kind));

      let addedChapters: Chapter[] = [];
      if (addedPdfs.length > 0) {
        const rawPdfChapters = chapterizeCourse({
          courseId,
          sources: addedPdfs,
          segmentsBySource: newSegsBySource,
          scanWarnings: newWarnings,
          allowExerciseSplit: true,
          startChapterIndex: cursor,
          forcePdfParentGroup: totalPdfCount >= 2,
          pdfGroupTitles,
        });
        addedChapters =
          addedTexts.length > 0
            ? alignChaptersWithTranscripts({
                chapters: rawPdfChapters,
                sources: [...addedPdfs, ...addedTexts],
                segmentsBySource: newSegsBySource,
              })
            : rawPdfChapters;
        cursor += addedChapters.length;
      } else if (addedTexts.length > 0) {
        for (const txtSrc of addedTexts) {
          const cleanName =
            txtSrc.name.replace(/\.(?:srt|vtt|md|markdown|txt)$/i, '').trim() || txtSrc.name;
          const txtChs = chapterizeCourse({
            courseId,
            sources: [txtSrc],
            segmentsBySource: newSegsBySource,
            scanWarnings: [],
            startChapterIndex: cursor,
            defaultTranscriptParentTitle: cleanName,
          });
          addedChapters.push(...txtChs);
          cursor += txtChs.length;
        }
      }

      // Preserve existing chapters' IDs, titles, segment IDs, alignments & inputHash;
      // only attach outer PDF filename parentTitle when course now spans multiple PDFs.
      const updatedExistingChapters = applyPdfParentGroups(existingChapters, combinedSources);
      const combinedChapters = [...updatedExistingChapters, ...addedChapters];
      await this.store.saveChapters(courseId, combinedChapters);

      let completedChapterCount = 0;
      for (const ch of combinedChapters) {
        if (await this.store.loadChapterNotes(courseId, ch.id)) {
          completedChapterCount++;
        }
      }

      const nextStatus: Course['status'] =
        completedChapterCount > 0 && completedChapterCount < combinedChapters.length
          ? 'partial'
          : completedChapterCount >= combinedChapters.length && combinedChapters.length > 0
            ? 'ready'
            : 'estimated';

      const persistedBatchSize =
        input.estimateOptions?.exerciseBatchSize !== undefined
          ? resolveEffectiveExerciseBatchSize(input.estimateOptions.exerciseBatchSize, course)
          : course.exerciseBatchSize;
      const preCourse: Course = {
        ...course,
        ...(persistedBatchSize !== undefined ? { exerciseBatchSize: persistedBatchSize } : {}),
        modality: modalityOf(combinedSources),
        status: nextStatus,
        sources: combinedSources,
        scanWarnings: [...course.scanWarnings, ...newWarnings],
        stats: {
          ...course.stats,
          chapterCount: combinedChapters.length,
          completedChapterCount,
        },
        updatedAt: now,
      };
      const estimate = await this.estimateCourseWithVlmCache(
        preCourse,
        combinedChapters,
        config,
        input.estimateOptions,
      );
      const finalCourse: Course = { ...preCourse, estimate };
      await this.store.saveCourse(finalCourse);

      return {
        course: finalCourse,
        chapters: combinedChapters,
        estimate,
        addedSources: parsedNewSources,
        addedChapters,
      };
    });
  }

  /**
   * Idempotently apply persisted `artifacts/manual-pages/*.json` overrides onto parsed segments,
   * source page metas, scan warnings, and chapter charCounts WITHOUT ever altering chapter boundaries/IDs.
   */
  async reconcileManualOverrides(
    courseId: string,
  ): Promise<{ course: Course; chapters: Chapter[] }> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const [chapters, overrides, config] = await Promise.all([
      this.store.loadChapters(courseId),
      this.store.listManualPageOverrides(courseId),
      this.configStore.load(),
    ]);
    const hasVlm = resolveEffectiveVlm(config) !== null;
    const overrideByKey = new Map<string, ManualPageOverride>();
    for (const o of overrides) {
      if (o.text.trim().length > 0) overrideByKey.set(`${o.sourceId}:${o.page}`, o);
    }

    const updatedSources: Source[] = [];
    const segById = new Map<string, Segment>();
    const allWarnings: ScanPageWarning[] = [];

    for (const src of course.sources) {
      const segs = await this.store.loadParsedSegments(courseId, src.id);
      if (!isCoursewareSourceKind(src.kind)) {
        for (const s of segs) segById.set(s.id, s);
        updatedSources.push(src);
        continue;
      }

      let sourceChanged = false;
      const updatedSegs: Segment[] = segs.map((seg) => {
        if (seg.kind !== 'pdf_page' || seg.page === undefined) return seg;
        const ov = overrideByKey.get(`${src.id}:${seg.page}`);
        const baseText = seg.originalText ?? seg.text;
        if (ov) {
          sourceChanged = true;
          return {
            ...seg,
            text: ov.text,
            originalText: baseText,
            isManualOverride: true,
            manualOverrideAt: ov.updatedAt,
            warning: undefined,
          };
        }
        if (seg.isManualOverride) {
          sourceChanged = true;
          const restoredWarning =
            !hasVlm && seg.pageKind === 'scanned'
              ? SCAN_PAGE_WARNING_TEXT
              : !hasVlm && seg.pageKind === 'formula_dense'
                ? FORMULA_DENSE_WARNING_TEXT
                : undefined;
          return {
            ...seg,
            text: baseText,
            isManualOverride: false,
            manualOverrideAt: undefined,
            warning: restoredWarning,
          };
        }
        return seg;
      });

      if (sourceChanged) {
        await this.store.saveParsedSegments(courseId, src.id, updatedSegs);
      }
      for (const s of updatedSegs) segById.set(s.id, s);

      const segByPage = new Map<number, Segment>(
        updatedSegs.filter((s) => s.page !== undefined).map((s) => [s.page!, s]),
      );
      const effectiveVlmModel = resolveEffectiveVlm(config)?.model ?? null;
      const updatedPages = await Promise.all(
        (src.pages ?? []).map(async (p) => {
          const ov = overrideByKey.get(`${src.id}:${p.page}`);
          const seg = segByPage.get(p.page);
          if (ov) {
            return {
              ...p,
              charCount: ov.text.replace(/\s+/g, '').length,
              ocrStatus: 'manual_override' as const,
              manualOverride: true,
              warning: undefined,
            };
          }
          if (p.ocrStatus === 'manual_override' || p.manualOverride) {
            // Reclaim any valid persisted VLM cache (bridge or API) when clearing manual override (D-P2-3)
            const cachedVlm = await this.store.loadVlmPage(courseId, src.id, p.page);
            if (
              cachedVlm &&
              isVlmPageArtifactValid({
                artifact: cachedVlm,
                source: src,
                page: p.page,
                isExercisePage: p.isExercisePage,
                targetModel: effectiveVlmModel,
                slideImageIds: seg?.slideImageIds,
              })
            ) {
              return {
                ...p,
                charCount: cachedVlm.text.replace(/\s+/g, '').length,
                ocrStatus: 'vlm_done' as const,
                manualOverride: undefined,
                warning: undefined,
              };
            }
            const baseChars = (seg?.originalText ?? seg?.text ?? '').replace(/\s+/g, '').length;
            const restoredStatus =
              !hasVlm && (p.kind === 'scanned' || p.kind === 'formula_dense')
                ? ('skipped_no_vlm' as const)
                : ('not_needed' as const);
            const restoredWarn =
              !hasVlm && p.kind === 'scanned'
                ? SCAN_PAGE_WARNING_TEXT
                : !hasVlm && p.kind === 'formula_dense'
                  ? FORMULA_DENSE_WARNING_TEXT
                  : undefined;
            return {
              ...p,
              charCount: baseChars,
              ocrStatus: restoredStatus,
              manualOverride: undefined,
              warning: restoredWarn,
            };
          }
          return p;
        }),
      );

      for (const p of updatedPages) {
        if (p.ocrStatus === 'manual_override' || p.manualOverride || p.ocrStatus === 'vlm_done') {
          continue;
        }
        if (!hasVlm && (p.kind === 'scanned' || p.kind === 'formula_dense')) {
          const msg = p.kind === 'scanned' ? SCAN_PAGE_WARNING_TEXT : FORMULA_DENSE_WARNING_TEXT;
          allWarnings.push({
            sourceId: src.id,
            sourceName: src.name,
            page: p.page,
            kind: p.kind,
            reason: p.kind === 'scanned' ? 'scanned_no_vlm' : 'formula_no_vlm',
            message: `第 ${p.page} 页：${msg}`,
          });
        } else if (p.ocrStatus === 'vlm_failed') {
          allWarnings.push({
            sourceId: src.id,
            sourceName: src.name,
            page: p.page,
            kind: p.kind === 'scanned' ? 'scanned' : 'formula_dense',
            reason: 'vlm_failed',
            message: `第 ${p.page} 页：${p.warning || SCAN_PAGE_WARNING_TEXT}`,
          });
        }
      }

      const charCount = updatedPages.reduce((sum, p) => sum + p.charCount, 0);
      updatedSources.push({ ...src, pages: updatedPages, charCount });
    }

    const updatedChapters = chapters.map((ch) => {
      const segs = [...ch.pdfSegmentIds, ...ch.transcriptSegmentIds]
        .map((id) => segById.get(id))
        .filter((s): s is Segment => Boolean(s));
      const charCount = segs.reduce((sum, s) => sum + s.text.replace(/\s+/g, '').length, 0);
      const warnings =
        ch.pdfSourceId && ch.pageStart && ch.pageEnd
          ? allWarnings.filter(
              (w) =>
                w.sourceId === ch.pdfSourceId && w.page >= ch.pageStart! && w.page <= ch.pageEnd!,
            )
          : [];
      return { ...ch, charCount, warnings };
    });

    await this.store.saveChapters(courseId, updatedChapters);
    const preCourse: Course = {
      ...course,
      sources: updatedSources,
      scanWarnings: allWarnings,
      updatedAt: new Date().toISOString(),
    };
    const estimate = await this.estimateCourseWithVlmCache(preCourse, updatedChapters, config);
    const finalCourse: Course = { ...preCourse, estimate };
    await this.store.saveCourse(finalCourse);
    return { course: finalCourse, chapters: updatedChapters };
  }

  async ingestCourse(courseId: string, options?: EstimateOptions): Promise<IngestResult> {
    this.assertWritable();
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const config = await this.configStore.load();
    const hasVlm = resolveEffectiveVlm(config) !== null;
    const allowExerciseSplit = (course.chapterizerVersion ?? 1) >= CURRENT_CHAPTERIZER_VERSION;

    const updatedSources: Source[] = [];
    const allWarnings: ScanPageWarning[] = [];
    const segsBySource = new Map<string, Segment[]>();
    for (const src of [...course.sources].sort((a, b) => a.order - b.order)) {
      const fullPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
      if (src.kind === 'pdf' || src.kind === 'pptx') {
        const p =
          src.kind === 'pptx'
            ? await parsePptxFile(fullPath, src.id, src.name, hasVlm, {
                mediaOutputDir: this.store.slideMediaDir(courseId, src.id),
              })
            : await parsePdfFile(fullPath, src.id, src.name, hasVlm);
        const pages = allowExerciseSplit
          ? classifySourceExercisePages(
              {
                contentMode: src.contentMode,
                exercisePageRanges: src.exercisePageRanges,
                outline: p.outline,
                pageCount: p.pageCount,
                pages: p.pages,
              },
              p.segments,
            ).pages
          : p.pages;
        await this.store.saveParsedSegments(courseId, src.id, p.segments);
        segsBySource.set(src.id, p.segments);
        allWarnings.push(...p.warnings);
        updatedSources.push({
          ...src,
          pageCount: p.pageCount,
          pages,
          outline: p.outline,
          charCount: p.charCount,
        });
      } else {
        const p = parseTextContent(await fs.readFile(fullPath, 'utf8'), src.kind, src.id);
        await this.store.saveParsedSegments(courseId, src.id, p.segments);
        segsBySource.set(src.id, p.segments);
        updatedSources.push({
          ...src,
          hasTimestamps: p.hasTimestamps,
          durationSec: p.durationSec,
          paragraphCount: p.paragraphCount,
          charCount: p.charCount,
        });
      }
    }

    // Chapterize strictly on raw parsed text BEFORE applying manual overrides (P0-1)
    let chapters = alignChaptersWithTranscripts({
      chapters: chapterizeCourse({
        courseId,
        sources: updatedSources,
        segmentsBySource: segsBySource,
        scanWarnings: allWarnings,
        allowExerciseSplit,
      }),
      sources: updatedSources,
      segmentsBySource: segsBySource,
    });

    const cachedVlmPageKeys =
      options?.cachedVlmPageKeys ??
      (await this.collectValidCachedVlmPageKeys(
        { ...course, sources: updatedSources },
        config,
        segsBySource,
      ));

    const effectiveSources =
      cachedVlmPageKeys.size > 0
        ? updatedSources.map((src) =>
            !isCoursewareSourceKind(src.kind) || !src.pages
              ? src
              : {
                  ...src,
                  pages: src.pages.map((p) =>
                    cachedVlmPageKeys.has(`${src.id}:${p.page}`)
                      ? { ...p, ocrStatus: 'vlm_done' as const, warning: undefined }
                      : p,
                  ),
                },
          )
        : updatedSources;

    const effectiveWarnings =
      cachedVlmPageKeys.size > 0
        ? allWarnings.filter((w) => !cachedVlmPageKeys.has(`${w.sourceId}:${w.page}`))
        : allWarnings;

    if (cachedVlmPageKeys.size > 0) {
      chapters = chapters.map((ch) =>
        ch.warnings.length > 0
          ? {
              ...ch,
              warnings: ch.warnings.filter(
                (w) => !cachedVlmPageKeys.has(`${w.sourceId}:${w.page}`),
              ),
            }
          : ch,
      );
    }

    await this.store.saveChapters(courseId, chapters);

    const preservedStatus: Course['status'] =
      course.status === 'ready' || course.status === 'partial' || course.status === 'failed'
        ? course.status
        : 'estimated';

    const persistedBatchSize =
      options?.exerciseBatchSize !== undefined
        ? resolveEffectiveExerciseBatchSize(options.exerciseBatchSize, course)
        : course.exerciseBatchSize;
    const pre: Course = {
      ...course,
      ...(persistedBatchSize !== undefined ? { exerciseBatchSize: persistedBatchSize } : {}),
      modality: modalityOf(effectiveSources),
      status: preservedStatus,
      sources: effectiveSources,
      scanWarnings: effectiveWarnings,
      stats: { ...course.stats, chapterCount: chapters.length },
      updatedAt: new Date().toISOString(),
    };
    const estimate = estimateCourseCost(pre, chapters, config, {
      ...options,
      cachedVlmPageKeys,
    });
    const finalCourse: Course = { ...pre, estimate };
    await this.store.saveCourse(finalCourse);

    // Re-apply any persisted manual page overrides AFTER chapterization without shifting chapter IDs
    const existingOverrides = await this.store.listManualPageOverrides(courseId);
    if (existingOverrides.length > 0) {
      const reconciled = await this.reconcileManualOverrides(courseId);
      const reEst = await this.estimateCourseWithVlmCache(
        reconciled.course,
        reconciled.chapters,
        config,
        options,
      );
      const saved: Course = { ...reconciled.course, estimate: reEst };
      await this.store.saveCourse(saved);
      return { course: saved, chapters: reconciled.chapters, estimate: reEst };
    }

    return { course: finalCourse, chapters, estimate };
  }

  /**
   * Re-chapterize an existing course with the latest chapterizer rules (e.g. skipping cover/TOC/references
   * and updated PPTX heuristics) while preserving 100% of disk VLM OCR caches, manual page overrides,
   * mastery history, question overrides/images, study activity, and slide media.
   */
  async rechapterizeCourseKeepingVlm(courseId: string): Promise<RechapterizeResult> {
    this.assertWritable();
    return this.store.withCourseLock(courseId, 'rechapterize', async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      if (course.isDemo) {
        throw new ReadOnlyCourseError('内置示例课不可重切章。');
      }

      await this.store.clearDerivedCourseArtifacts(courseId);

      const patchedCourse: Course = {
        ...course,
        chapterizerVersion: CURRENT_CHAPTERIZER_VERSION,
        status: 'estimated',
        stats: { chapterCount: 0, completedChapterCount: 0, questionCount: 0, ankiCardCount: 0 },
        updatedAt: new Date().toISOString(),
      };
      await this.store.saveCourse(patchedCourse);

      const ingested = await this.ingestCourse(courseId);
      return {
        ...ingested,
        preservedVlmPages: ingested.estimate.cachedVlmPages ?? 0,
      };
    });
  }

  /**
   * Update PDF source `contentMode` / `exercisePageRanges` and re-run free ingest.
   * Protects existing generated notes from silent chapter ID misalignment (P0-1).
   */
  async updateCourseSourceModes(
    courseId: string,
    updates: SourceModeUpdateInput[],
    opts?: {
      allowRechapterize?: boolean;
      resetDerivedArtifacts?: boolean;
      estimateOptions?: EstimateOptions;
    },
  ): Promise<IngestResult> {
    this.assertWritable();
    return this.store.withCourseLock(courseId, 'configure_sources', async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      if (course.isDemo) {
        throw new ReadOnlyCourseError('内置示例课不可修改来源解析模式。');
      }
      const updateMap = new Map(updates.map((u) => [u.sourceId, u]));
      for (const u of updates) {
        const src = course.sources.find((s) => s.id === u.sourceId);
        if (!src) throw new NotFoundError(`来源不存在：${u.sourceId}`);
        if (!isCoursewareSourceKind(src.kind))
          throw new ValidationError(`来源 ${src.name} 不是 PDF/PPTX 课件，无法设置习题模式`);
        if (u.contentMode) SourceContentModeSchema.parse(u.contentMode);
        if (u.exercisePageRanges) {
          for (const r of u.exercisePageRanges) {
            PageRangeSchema.parse(r);
            if (src.pageCount && r.start > src.pageCount) {
              throw new ValidationError(
                `页码区间 ${r.start}-${r.end} 超出 ${src.name} 总页数 ${src.pageCount}`,
              );
            }
          }
        }
      }

      const prevChapters = await this.store.loadChapters(courseId);
      let hasExistingNotes = false;
      for (const ch of prevChapters) {
        if (await this.store.loadChapterNotes(courseId, ch.id)) {
          hasExistingNotes = true;
          break;
        }
      }

      const nextSources = course.sources.map((s) => {
        const u = updateMap.get(s.id);
        if (!u) return s;
        return {
          ...s,
          contentMode: u.contentMode ?? s.contentMode,
          exercisePageRanges:
            u.exercisePageRanges !== undefined
              ? u.exercisePageRanges.length
                ? u.exercisePageRanges
                : undefined
              : s.exercisePageRanges,
        };
      });

      const willEnableV2 = opts?.allowRechapterize !== false;
      if (hasExistingNotes && prevChapters.length > 0) {
        // Preview if chapter structure/count would shift
        const segsBySource = new Map<string, Segment[]>();
        for (const s of nextSources) {
          segsBySource.set(s.id, await this.store.loadParsedSegments(courseId, s.id));
        }
        const previewChs = chapterizeCourse({
          courseId,
          sources: nextSources,
          segmentsBySource: segsBySource,
          scanWarnings: course.scanWarnings,
          allowExerciseSplit: willEnableV2,
        });
        const structureChanged =
          previewChs.length !== prevChapters.length ||
          previewChs.some(
            (c, i) =>
              c.pageStart !== prevChapters[i]?.pageStart ||
              c.pageEnd !== prevChapters[i]?.pageEnd ||
              c.pdfSourceId !== prevChapters[i]?.pdfSourceId,
          );
        if (structureChanged && !opts?.resetDerivedArtifacts) {
          throw new ValidationError(
            '修改习题模式将改变章节划分，请确认清理本课已生成笔记与题库后继续（传入 resetDerivedArtifacts: true）。',
          );
        }
        if (structureChanged && opts?.resetDerivedArtifacts) {
          await this.store.clearDerivedCourseArtifacts(courseId);
        }
      }

      const patchedCourse: Course = {
        ...course,
        chapterizerVersion: willEnableV2
          ? CURRENT_CHAPTERIZER_VERSION
          : (course.chapterizerVersion ?? 1),
        sources: nextSources,
        status: opts?.resetDerivedArtifacts ? 'estimated' : course.status,
        stats: opts?.resetDerivedArtifacts
          ? { chapterCount: 0, completedChapterCount: 0, questionCount: 0, ankiCardCount: 0 }
          : course.stats,
        updatedAt: new Date().toISOString(),
      };
      await this.store.saveCourse(patchedCourse);
      return this.ingestCourse(courseId, opts?.estimateOptions);
    });
  }

  private async collectValidCachedVlmPageKeys(
    course: Course,
    config: AppConfig,
    segmentsBySource?: Map<string, Segment[]>,
  ): Promise<Set<string>> {
    const keys = new Set<string>();
    if (course.isDemo) return keys;
    const targetModel = resolveEffectiveVlm(config)?.model ?? null;
    for (const src of course.sources) {
      if (!isCoursewareSourceKind(src.kind) || !src.pages?.length) continue;
      const candidatePages = src.pages.filter(
        (p) => p.kind !== 'text' && p.ocrStatus !== 'manual_override' && !p.manualOverride,
      );
      if (!candidatePages.length) continue;
      let segByPage: Map<number, Segment> | null = null;
      if (src.kind === 'pptx') {
        const segs =
          segmentsBySource?.get(src.id) ?? (await this.store.loadParsedSegments(course.id, src.id));
        segByPage = new Map(segs.filter((s) => s.page !== undefined).map((s) => [s.page!, s]));
      }
      await Promise.all(
        candidatePages.map(async (p) => {
          const artifact = await this.store.loadVlmPage(course.id, src.id, p.page);
          if (!artifact) return;
          const seg = segByPage?.get(p.page);
          if (
            isVlmPageArtifactValid({
              artifact,
              source: src,
              page: p.page,
              isExercisePage: p.isExercisePage,
              targetModel,
              slideImageIds: seg?.slideImageIds,
            })
          ) {
            keys.add(`${src.id}:${p.page}`);
          }
        }),
      );
    }
    return keys;
  }

  private async estimateCourseWithVlmCache(
    course: Course,
    chapters: Chapter[],
    config: AppConfig,
    options?: EstimateOptions,
    segmentsBySource?: Map<string, Segment[]>,
  ): Promise<CostEstimate> {
    const cachedVlmPageKeys =
      options?.cachedVlmPageKeys ??
      (await this.collectValidCachedVlmPageKeys(course, config, segmentsBySource));
    return estimateCourseCost(course, chapters, config, {
      ...options,
      cachedVlmPageKeys,
    });
  }

  async estimateCourse(courseId: string, options?: EstimateOptions): Promise<CostEstimate> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const chapters = await this.store.loadChapters(courseId);
    const config = await this.configStore.load();
    if (!chapters.length) {
      if (this.readOnly) {
        return this.estimateCourseWithVlmCache(course, chapters, config, options);
      }
      return (await this.ingestCourse(courseId, options)).estimate;
    }
    const estimate = await this.estimateCourseWithVlmCache(course, chapters, config, options);
    if (!this.readOnly) {
      await this.store.saveCourse({ ...course, estimate, updatedAt: new Date().toISOString() });
    }
    return estimate;
  }

  private async loadHydratedCourseSegments(course: Course): Promise<{
    segMap: Map<string, Segment>;
    verifiedPages: Set<string>;
    manualOverrides: ManualPageOverride[];
  }> {
    const segMap = new Map<string, Segment>();
    const verifiedPages = new Set<string>();
    const [manualOverrides, config] = await Promise.all([
      this.store.listManualPageOverrides(course.id),
      this.configStore.load(),
    ]);
    const targetModel = resolveEffectiveVlm(config)?.model ?? null;
    const manualByKey = new Map<string, ManualPageOverride>();
    for (const mo of manualOverrides) {
      if (mo.text.trim().length > 0) manualByKey.set(`${mo.sourceId}:${mo.page}`, mo);
    }

    for (const src of course.sources) {
      const segs = await this.store.loadParsedSegments(course.id, src.id);
      const pageMetaByPage = new Map((src.pages ?? []).map((p) => [p.page, p]));
      for (const s of segs) {
        if (s.kind === 'pdf_page' && s.page !== undefined) {
          const key = `${src.id}:${s.page}`;
          const meta = pageMetaByPage.get(s.page);
          const manual = manualByKey.get(key) ?? null;
          const vlmRaw =
            !manual && meta?.ocrStatus === 'vlm_done'
              ? await this.store.loadVlmPage(course.id, src.id, s.page)
              : null;
          const vlmValid =
            vlmRaw &&
            isVlmPageArtifactValid({
              artifact: vlmRaw,
              source: src,
              page: s.page,
              isExercisePage: meta?.isExercisePage,
              targetModel,
              slideImageIds: s.slideImageIds,
            })
              ? vlmRaw
              : null;
          const hyd = hydrateSegmentText({
            segment: s,
            pageMeta: meta,
            vlmArtifact: vlmValid,
            manualOverride: manual,
            allowVlm: !manual && vlmValid !== null,
          });
          segMap.set(s.id, hyd.segment);
          if (hyd.verified && (hyd.source === 'manual' || hyd.source === 'vlm')) {
            verifiedPages.add(key);
          }
        } else {
          segMap.set(s.id, s);
        }
      }
    }
    return { segMap, verifiedPages, manualOverrides };
  }

  async getCourseOverview(courseId: string): Promise<CourseOverview | null> {
    const course = await this.store.loadCourse(courseId);
    if (!course) return null;
    const [loadedChapters, config] = await Promise.all([
      this.store.loadChapters(courseId),
      this.configStore.load(),
    ]);
    const rawChapters = applyPdfParentGroups(loadedChapters, course.sources);

    const pureTextMode = resolveEffectiveVlm(config) === null;
    const { segMap, verifiedPages } = course.isDemo
      ? { segMap: new Map<string, Segment>(), verifiedPages: new Set<string>() }
      : await this.loadHydratedCourseSegments(course);

    const chapters: ChapterSummary[] = await Promise.all(
      rawChapters.map(async (ch) => {
        const notes = await this.store.loadChapterNotes(courseId, ch.id);
        if (!notes) return { ...ch, notesStatus: 'pending' as const };
        if (course.isDemo) return { ...ch, notesStatus: 'ready' as const };

        const segs = [...ch.pdfSegmentIds, ...ch.transcriptSegmentIds]
          .map((id) => segMap.get(id))
          .filter((s): s is Segment => Boolean(s));

        // P0-2: Pure-scan placeholder chapters flip to 'pending' as soon as ANY page gains readable text
        if (notes.providerModel === 'skipped-unreadable-scan') {
          const hasReadable = segs.some((s) => s.text.trim().length > 0);
          return { ...ch, notesStatus: hasReadable ? ('pending' as const) : ('ready' as const) };
        }

        if ((ch.kind ?? 'lecture') === 'exercise') {
          const batchSize = resolveEffectiveExerciseBatchSize(undefined, course, notes);
          const pdfSegs = ch.pdfSegmentIds
            .map((id) => segMap.get(id))
            .filter((s): s is Segment => Boolean(s));
          const batches = splitExercisePagesIntoBatches({
            chapter: ch,
            pdfSegments: pdfSegs,
            batchSize,
          });
          const storedBatches = new Map<
            number,
            NonNullable<Awaited<ReturnType<FSStore['loadExerciseBatch']>>>
          >();
          await Promise.all(
            batches.map(async (b) => {
              const stored = await this.store.loadExerciseBatch(courseId, ch.id, b.batchIndex);
              if (stored) storedBatches.set(b.batchIndex, stored);
            }),
          );
          const evalRes = evaluateExerciseChapterCache({
            chapter: ch,
            batches,
            batchSize,
            storedBatches,
            notes,
            pureTextMode,
            vlmVerifiedPages: verifiedPages,
            effectiveSolveMode: notes.exerciseMeta?.solveMode ?? 'solve_all',
            requestedSolveMode: 'auto',
            isDemo: course.isDemo,
          });
          return {
            ...ch,
            notesStatus: evalRes.fullyCached ? ('ready' as const) : ('pending' as const),
          };
        }

        const lectureReady = isLectureChapterCacheValid({
          chapter: ch,
          segments: segs,
          notes,
          pureTextMode,
          vlmVerifiedPages: verifiedPages,
          isDemo: course.isDemo,
        });
        return {
          ...ch,
          notesStatus: lectureReady ? ('ready' as const) : ('pending' as const),
        };
      }),
    );

    const [questions, cards, dueReviewCount, liveEstimate] = await Promise.all([
      this.getCourseQuestions(courseId),
      this.getCourseAnkiCards(courseId),
      this.getCourseDueReviewCount(courseId),
      !course.isDemo && (loadedChapters.length > 0 || course.estimate)
        ? this.estimateCourseWithVlmCache(course, loadedChapters, config, {
            exerciseBatchSize: course.exerciseBatchSize,
          })
        : Promise.resolve(course.estimate),
    ]);
    return {
      course: liveEstimate ? { ...course, estimate: liveEstimate } : course,
      chapters,
      questionCount: questions.length,
      ankiCardCount: cards.length,
      dueReviewCount,
    };
  }

  /**
   * Lightweight, mtime+size-cached due review count for a single course.
   * Returns 0 in a single `stat()` call when `mastery.jsonl` is absent or empty,
   * avoiding full question override / Anki / mastery replay on home page loads.
   */
  async getCourseDueReviewCount(courseId: string, nowMs: number = Date.now()): Promise<number> {
    const mStat = await fs.stat(this.store.masteryPath(courseId)).catch(() => null);
    if (!mStat || !mStat.isFile() || mStat.size === 0) {
      this.dueCountCache.delete(courseId);
      return 0;
    }
    const chPath = path.join(this.store.courseDir(courseId), 'artifacts', 'chapters.json');
    const cStat = await fs.stat(chPath).catch(() => null);
    const chaptersMtimeMs = cStat?.mtimeMs ?? 0;

    const cached = this.dueCountCache.get(courseId);
    if (
      cached &&
      cached.masteryMtimeMs === mStat.mtimeMs &&
      cached.masterySize === mStat.size &&
      cached.chaptersMtimeMs === chaptersMtimeMs &&
      (cached.nextUpcomingMs === null || nowMs < cached.nextUpcomingMs)
    ) {
      return cached.totalDue;
    }

    const [course, rawChapters] = await Promise.all([
      this.store.loadCourse(courseId),
      this.store.loadChapters(courseId),
    ]);
    if (!course) return 0;

    const chapters = applyPdfParentGroups(rawChapters, course.sources);
    const parentMap = new Map(chapters.map((c) => [c.id, getChapterParentLabels(c)]));
    const masteryData = await this.store.loadCourseMasteryMap(courseId, parentMap);
    if (Object.keys(masteryData.items).length === 0) {
      this.dueCountCache.set(courseId, {
        masteryMtimeMs: mStat.mtimeMs,
        masterySize: mStat.size,
        chaptersMtimeMs,
        totalDue: 0,
        nextUpcomingMs: null,
      });
      return 0;
    }

    // Load only chapter question artifacts (skip overrides, notes, and Anki cards)
    const chapterKinds = new Map<string, ChapterKind>(
      chapters.map((c) => [c.id, c.kind ?? 'lecture']),
    );
    const rawQuestions: Question[] = [];
    for (const ch of chapters) {
      const [base, extra] = await Promise.all([
        this.store.loadChapterQuestions(courseId, ch.id),
        this.store.loadChapterExtraQuestions(courseId, ch.id),
      ]);
      if (base) rawQuestions.push(...base.questions);
      if (extra) rawQuestions.push(...extra.questions);
    }
    const deduped = deduplicateQuestions(rawQuestions, { chapterKinds });
    const dueSummary = computeDueReviewSummary(deduped, masteryData.items, nowMs);
    const nextUpcomingMs = dueSummary.nextUpcomingAt
      ? parseStrictIsoTimestampMs(dueSummary.nextUpcomingAt)
      : null;

    this.dueCountCache.set(courseId, {
      masteryMtimeMs: mStat.mtimeMs,
      masterySize: mStat.size,
      chaptersMtimeMs,
      totalDue: dueSummary.totalDue,
      nextUpcomingMs,
    });
    return dueSummary.totalDue;
  }

  /** Batch lightweight due review counts for home page course cards. */
  async getCoursesDueReviewCounts(
    courseIds: string[],
    nowMs: number = Date.now(),
  ): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    await Promise.all(
      courseIds.map(async (cid) => {
        try {
          out[cid] = await this.getCourseDueReviewCount(cid, nowMs);
        } catch {
          out[cid] = 0;
        }
      }),
    );
    return out;
  }

  async getChapterDetail(courseId: string, chapterId: string): Promise<ChapterDetail | null> {
    const [course, chapters] = await Promise.all([
      this.store.loadCourse(courseId),
      this.store.loadChapters(courseId),
    ]);
    const chapter = chapters.find((c) => c.id === chapterId);
    if (!chapter) return null;

    const textSourceIds = (course?.sources ?? [])
      .filter((s) => !isCoursewareSourceKind(s.kind))
      .map((s) => s.id);
    if (chapter.transcriptSourceId && !textSourceIds.includes(chapter.transcriptSourceId)) {
      textSourceIds.push(chapter.transcriptSourceId);
    }

    const [
      notes,
      qArt,
      extraQArt,
      chapterCards,
      pdfAll,
      trChunks,
      missingScanPages,
      allOverrides,
      questionOverrides,
    ] = await Promise.all([
      this.store.loadChapterNotes(courseId, chapterId),
      this.store.loadChapterQuestions(courseId, chapterId),
      this.store.loadChapterExtraQuestions(courseId, chapterId),
      this.getCourseAnkiCards(courseId, { chapterId }),
      chapter.pdfSourceId
        ? this.store.loadParsedSegments(courseId, chapter.pdfSourceId)
        : Promise.resolve([]),
      Promise.all(textSourceIds.map((sid) => this.store.loadParsedSegments(courseId, sid))),
      this.getMissingScanPages(courseId, chapterId),
      chapter.pdfSourceId
        ? this.store.listManualPageOverrides(courseId, chapter.pdfSourceId)
        : Promise.resolve([]),
      this.store.loadQuestionOverrides(courseId),
    ]);

    const pdfSet = new Set(chapter.pdfSegmentIds);
    const trSet = new Set(chapter.transcriptSegmentIds);
    const chapterKinds = new Map<string, ChapterKind>([[chapter.id, chapter.kind ?? 'lecture']]);
    const mergedQuestions = applyQuestionOverrides(
      deduplicateQuestions([...(qArt?.questions ?? []), ...(extraQArt?.questions ?? [])], {
        chapterKinds,
      }),
      questionOverrides,
    );
    const manualOverrides = allOverrides.filter(
      (o) =>
        chapter.pageStart !== undefined &&
        chapter.pageEnd !== undefined &&
        o.page >= chapter.pageStart &&
        o.page <= chapter.pageEnd,
    );

    return {
      chapter,
      notes,
      questions: mergedQuestions.filter((q) => q.hidden !== true),
      ankiCards: chapterCards,
      pdfSegments: pdfAll.filter((s) => pdfSet.has(s.id)),
      transcriptSegments: trChunks.flat().filter((s) => trSet.has(s.id)),
      missingScanPages,
      manualOverrides,
    };
  }

  async getSourceSegments(
    courseId: string,
    sourceId: string,
    opts?: { offset?: number; limit?: number },
  ): Promise<{ total: number; segments: Segment[] }> {
    const [course, all, manualOverrides, config] = await Promise.all([
      this.store.loadCourse(courseId),
      this.store.loadParsedSegments(courseId, sourceId),
      this.store.listManualPageOverrides(courseId),
      this.configStore.load(),
    ]);
    const src = course?.sources.find((s) => s.id === sourceId);
    const targetModel = resolveEffectiveVlm(config)?.model ?? null;
    const pageMetaByPage = new Map((src?.pages ?? []).map((p) => [p.page, p]));
    const manualByPage = new Map<number, ManualPageOverride>();
    for (const mo of manualOverrides) {
      if (mo.sourceId === sourceId && mo.text.trim().length > 0) {
        manualByPage.set(mo.page, mo);
      }
    }

    const offset = Math.max(0, opts?.offset ?? 0);
    const sliced = all.slice(
      offset,
      offset + (opts?.limit && opts.limit > 0 ? opts.limit : all.length),
    );
    const hydrated = await Promise.all(
      sliced.map(async (seg) => {
        if (!src || seg.kind !== 'pdf_page' || seg.page === undefined) return seg;
        const pageMeta = pageMetaByPage.get(seg.page);
        const manual = manualByPage.get(seg.page) ?? null;
        const vlmRaw =
          !manual && pageMeta?.ocrStatus === 'vlm_done'
            ? await this.store.loadVlmPage(courseId, sourceId, seg.page)
            : null;
        const vlmValid =
          vlmRaw &&
          isVlmPageArtifactValid({
            artifact: vlmRaw,
            source: src,
            page: seg.page,
            isExercisePage: pageMeta?.isExercisePage,
            targetModel,
            slideImageIds: seg.slideImageIds,
          })
            ? vlmRaw
            : null;
        return hydrateSegmentText({
          segment: seg,
          pageMeta,
          vlmArtifact: vlmValid,
          manualOverride: manual,
          allowVlm: !manual && vlmValid !== null,
        }).segment;
      }),
    );

    return {
      total: all.length,
      segments: hydrated,
    };
  }

  async getSourceFilePath(
    courseId: string,
    sourceId: string,
  ): Promise<{ filePath: string; source: Source } | null> {
    const source = (await this.store.loadCourse(courseId))?.sources.find((s) => s.id === sourceId);
    return source
      ? { filePath: this.store.resolveCourseSubpath(courseId, source.relativePath), source }
      : null;
  }

  async getSlideMediaPath(
    courseId: string,
    sourceId: string,
    imageId: string,
  ): Promise<{ filePath: string; mimeType: string; byteSize: number } | null> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError('在线只读演示模式仅允许访问内置示例课课件媒体。');
    }
    const filePath = this.store.resolveSlideMediaPath(courseId, sourceId, imageId);
    const course = await this.store.loadCourse(courseId);
    if (!course) return null;
    if (!course.sources.some((s) => s.id === sourceId)) return null;
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return null;
      const fh = await fs.open(filePath, 'r');
      try {
        const head = Buffer.allocUnsafe(16);
        const { bytesRead } = await fh.read(head, 0, 16, 0);
        const detected = sniffSlideImageFormat(head.subarray(0, bytesRead));
        if (!detected) return null;
        const ext = path.extname(imageId).toLowerCase().slice(1);
        const extMatches =
          detected.ext === ext || (detected.ext === 'jpg' && (ext === 'jpg' || ext === 'jpeg'));
        if (!extMatches) return null;
        return { filePath, mimeType: detected.mimeType, byteSize: stat.size };
      } finally {
        await fh.close().catch(() => undefined);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async getCourseQuestions(
    courseId: string,
    filter?: string | (QuestionFilterOptions & { includeHidden?: boolean }),
  ): Promise<Question[]> {
    const [course, rawChapters, questionOverrides] = await Promise.all([
      this.store.loadCourse(courseId),
      this.store.loadChapters(courseId),
      this.store.loadQuestionOverrides(courseId),
    ]);
    const allChapters = applyPdfParentGroups(rawChapters, course?.sources);
    const scope: (QuestionFilterOptions & { includeHidden?: boolean }) | undefined =
      typeof filter === 'string' ? { chapterId: filter } : filter;
    const allowedIds = resolveChapterIdsForScope(allChapters, scope, course?.sources);
    const chs = allowedIds ? allChapters.filter((c) => allowedIds.has(c.id)) : allChapters;
    const chapterKinds = new Map<string, ChapterKind>(chs.map((c) => [c.id, c.kind ?? 'lecture']));

    const chapterBatches = await mapLimit(chs, FILE_IO_CONCURRENCY_LIMIT, async (ch) => {
      const [base, extra] = await Promise.all([
        this.store.loadChapterQuestions(courseId, ch.id),
        this.store.loadChapterExtraQuestions(courseId, ch.id),
      ]);
      const items: Question[] = [];
      if (base) items.push(...base.questions);
      if (extra) items.push(...extra.questions);
      return items;
    });
    const all: Question[] = [];
    for (const list of chapterBatches) all.push(...list);
    const merged = applyQuestionOverrides(
      deduplicateQuestions(all, { chapterKinds }),
      questionOverrides,
    );
    return scope?.includeHidden ? merged : merged.filter((q) => q.hidden !== true);
  }

  private async refreshAnkiCardsAndCourseStats(courseId: string): Promise<void> {
    const course = await this.store.loadCourse(courseId);
    if (!course) return;
    const [allQs, allCards] = await Promise.all([
      this.getCourseQuestions(courseId),
      this.getCourseAnkiCards(courseId),
    ]);
    await this.store.saveAnkiCards(courseId, allCards);
    if (allCards.length) {
      await this.store.saveAnkiCsv(courseId, exportCardsToAnkiCsv(allCards, course.title));
    }
    await this.store.saveCourse({
      ...course,
      stats: {
        ...course.stats,
        questionCount: allQs.length,
        ankiCardCount: allCards.length,
      },
      updatedAt: new Date().toISOString(),
    });
  }

  async solveQuestion(
    courseId: string,
    questionId: string,
    options: SolveQuestionOptions = {},
  ): Promise<SolveQuestionServiceResult> {
    this.assertWritable();
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读课程，不可发起单题求解。');
    }
    const [chapters, questions, config] = await Promise.all([
      this.store.loadChapters(courseId),
      this.getCourseQuestions(courseId),
      this.configStore.load(),
    ]);
    const question = questions.find((q) => q.id === questionId);
    if (!question) throw new NotFoundError(`题目不存在：${questionId}`);
    const chapter = chapters.find((c) => c.id === question.chapterId);

    const { segMap } = await this.loadHydratedCourseSegments(course);

    // P2-4 + v0.7 PPTX: Collect all unique cited PDF/PPTX stem pages (up to 4, excluding answer_key sources)
    const pdfPageInfos: PdfPageRenderTarget[] = [];
    const seenPdfPage = new Set<string>();
    const citedSegmentIds: string[] = [];
    for (const c of question.citations) {
      if (c.segmentId) citedSegmentIds.push(c.segmentId);
      if ((c.kind !== 'pdf' && c.kind !== 'pptx') || typeof c.page !== 'number') continue;
      const sid = c.sourceId ?? chapter?.pdfSourceId;
      if (!sid) continue;
      const src = course.sources.find(
        (s) => s.id === sid && isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key',
      );
      if (!src) continue;
      const key = `${src.id}:${c.page}`;
      if (seenPdfPage.has(key)) continue;
      seenPdfPage.add(key);

      if (src.kind === 'pptx') {
        const seg =
          (c.segmentId ? segMap.get(c.segmentId) : undefined) ??
          [...segMap.values()].find(
            (s) => s.sourceId === src.id && s.kind === 'pdf_page' && s.page === c.page,
          );
        const slideImagePaths: string[] = [];
        for (const imgId of seg?.slideImageIds ?? []) {
          const imgPath = this.store.resolveSlideMediaPath(courseId, src.id, imgId);
          const ok = await fs
            .stat(imgPath)
            .then((st) => st.isFile() && st.size > 0)
            .catch(() => false);
          if (ok) slideImagePaths.push(imgPath);
        }
        if (slideImagePaths.length > 0) {
          pdfPageInfos.push({
            pdfPath: this.store.resolveCourseSubpath(courseId, src.relativePath),
            sourceId: src.id,
            sourceKind: 'pptx',
            page: c.page,
            slideImagePaths,
          });
        }
      } else {
        pdfPageInfos.push({
          pdfPath: this.store.resolveCourseSubpath(courseId, src.relativePath),
          sourceId: src.id,
          sourceKind: 'pdf',
          page: c.page,
        });
      }
      if (pdfPageInfos.length >= 4) break;
    }
    const pdfPageInfo = pdfPageInfos[0];

    // Hydrate page text context across all cited pages for better solving accuracy
    let pageTextContext = '';
    if (chapter) {
      const citedTexts = [...new Set(citedSegmentIds)]
        .map((id) => segMap.get(id)?.text.trim() ?? '')
        .filter(Boolean);
      if (citedTexts.length > 0) {
        pageTextContext = citedTexts.join('\n\n');
      } else {
        pageTextContext = chapter.pdfSegmentIds
          .map((id) => segMap.get(id)?.text.trim() ?? '')
          .filter(Boolean)
          .join('\n\n');
      }
    }

    let llm: LLMProvider | null = null;
    let vlm: VLMProvider | null = null;
    let jsonMode: 'json_object' | 'prompt_only' = 'json_object';
    let maxOutputTokens = 6144;

    if (options.useMock) {
      const mock = new MockProvider(options.mockOptions);
      const enableVlm = options.mockVlm ?? resolveEffectiveVlm(config) !== null;
      llm = mock;
      vlm = enableVlm ? mock : null;
    } else {
      const llmCfg = resolveEffectiveLlm(config);
      const vlmCfg = resolveEffectiveVlm(config);
      if (llmCfg) {
        llm = new OpenAICompatProvider(llmCfg);
        jsonMode = llmCfg.jsonMode;
        maxOutputTokens = llmCfg.maxOutputTokens;
      }
      if (vlmCfg) {
        vlm = new OpenAICompatProvider(vlmCfg);
      }
    }

    const hasPdftoppm = await checkPdftoppmAvailable(config.pdftoppmPath || 'pdftoppm');
    const renderPdfPage =
      options.renderPdfPage ??
      (options.useMock && options.mockVlm && !hasPdftoppm
        ? async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64')
        : undefined);

    const solved = await solveSingleQuestion({
      courseId,
      question,
      chapter,
      mode: options.mode ?? 'auto',
      includeDiagram: options.includeDiagram ?? true,
      pageTextContext,
      pdfPageInfo,
      pdfPageInfos,
      llm,
      vlm,
      hasPdftoppm,
      pdftoppmPath: config.pdftoppmPath,
      jsonMode,
      maxOutputTokens,
      renderPdfPage,
    });

    await this.store.mutateQuestionOverrides(courseId, (ovMap) => {
      const prev = ovMap[question.id];
      if (options.mode === 'diagram_only') {
        // Preserve existing official / user_edited / inferred answer & explanation 100% untouched; attach diagram only.
        ovMap[question.id] = {
          ...prev,
          questionId: question.id,
          chapterId: question.chapterId,
          dedupeHash: question.dedupeHash,
          ...(solved.diagram ? { diagram: solved.diagram } : {}),
          updatedAt: new Date().toISOString(),
        };
        return;
      }
      ovMap[question.id] = {
        ...prev,
        questionId: question.id,
        chapterId: question.chapterId,
        dedupeHash: question.dedupeHash,
        answer: solved.answer,
        explanation: solved.explanation,
        ...(solved.diagram ? { diagram: solved.diagram } : {}),
        answerStatus: 'inferred',
        answerInferred: true,
        confidence: solved.solvedBy === 'vision' ? 'medium' : 'low',
        solvedBy: solved.solvedBy,
        updatedAt: new Date().toISOString(),
      };
    });

    await this.refreshAnkiCardsAndCourseStats(courseId);
    const updated = (
      await this.getCourseQuestions(courseId, { chapterId: question.chapterId })
    ).find((q) => q.id === question.id)!;

    return {
      question: updated,
      solvedBy: solved.solvedBy,
      model: solved.model,
      usage: solved.usage,
    };
  }

  /**
   * Load ONLY the exact source segments/pages cited by a question for the AI Tutor,
   * avoiding full-course hydration and never falling back to unrelated chapter starts.
   */
  private async loadCitedTutorPageContexts(
    course: Course,
    question: Question,
    chapter?: Chapter,
  ): Promise<TutorPageContextChunk[]> {
    const targetSourceIds = new Set<string>();
    const citedSegIds = new Set<string>();
    const citedPdfPages: Array<{ sourceId: string; page: number; label: string }> = [];
    const seenPageKey = new Set<string>();

    for (const c of question.citations) {
      const isSlideCite = c.kind === 'pdf' || c.kind === 'pptx';
      const sid = c.sourceId ?? (isSlideCite ? chapter?.pdfSourceId : chapter?.transcriptSourceId);
      if (sid) targetSourceIds.add(sid);
      if (c.segmentId) citedSegIds.add(c.segmentId);
      if (isSlideCite && typeof c.page === 'number' && sid) {
        const key = `${sid}:${c.page}`;
        if (!seenPageKey.has(key)) {
          seenPageKey.add(key);
          citedPdfPages.push({ sourceId: sid, page: c.page, label: c.label || `p.${c.page}` });
        }
      }
    }

    if (citedSegIds.size === 0 && citedPdfPages.length === 0) {
      return [];
    }

    // If a citation gave segmentId without sourceId, locate only the likely source(s)
    if (targetSourceIds.size === 0) {
      if (chapter?.pdfSourceId) targetSourceIds.add(chapter.pdfSourceId);
      if (chapter?.transcriptSourceId) targetSourceIds.add(chapter.transcriptSourceId);
      if (targetSourceIds.size === 0) {
        for (const s of course.sources) targetSourceIds.add(s.id);
      }
    }

    const segById = new Map<string, Segment>();
    const segBySourcePage = new Map<string, Segment[]>();
    const targetSources = course.sources.filter((s) => targetSourceIds.has(s.id));

    const tutorTargetModel = resolveEffectiveVlm(await this.configStore.load())?.model ?? null;
    await Promise.all(
      targetSources.map(async (src) => {
        const [segs, manualOverrides] = await Promise.all([
          this.store.loadParsedSegments(course.id, src.id),
          this.store.listManualPageOverrides(course.id, src.id),
        ]);
        const manualByPage = new Map<number, ManualPageOverride>();
        for (const mo of manualOverrides) {
          if (mo.text.trim().length > 0) manualByPage.set(mo.page, mo);
        }
        const pageMetaByPage = new Map((src.pages ?? []).map((p) => [p.page, p]));

        for (const s of segs) {
          const isTargetById = citedSegIds.has(s.id);
          const isTargetByPage =
            s.kind === 'pdf_page' && s.page !== undefined && seenPageKey.has(`${src.id}:${s.page}`);
          if (!isTargetById && !isTargetByPage) continue;

          let hydrated = s;
          if (s.kind === 'pdf_page' && s.page !== undefined) {
            const manual = manualByPage.get(s.page) ?? null;
            const meta = pageMetaByPage.get(s.page);
            const vlmRaw =
              !manual && meta?.ocrStatus === 'vlm_done'
                ? await this.store.loadVlmPage(course.id, src.id, s.page)
                : null;
            const vlmValid =
              vlmRaw &&
              isVlmPageArtifactValid({
                artifact: vlmRaw,
                source: src,
                page: s.page,
                isExercisePage: meta?.isExercisePage,
                targetModel: tutorTargetModel,
                slideImageIds: s.slideImageIds,
              })
                ? vlmRaw
                : null;
            const res = hydrateSegmentText({
              segment: s,
              pageMeta: meta,
              vlmArtifact: vlmValid,
              manualOverride: manual,
              allowVlm: !manual && vlmValid !== null,
            });
            hydrated = res.segment;
          }
          segById.set(hydrated.id, hydrated);
          if (hydrated.kind === 'pdf_page' && hydrated.page !== undefined) {
            const pKey = `${src.id}:${hydrated.page}`;
            const list = segBySourcePage.get(pKey) ?? [];
            list.push(hydrated);
            segBySourcePage.set(pKey, list);
          }
        }
      }),
    );

    const chunks: TutorPageContextChunk[] = [];
    const emittedSegIds = new Set<string>();
    const emittedPages = new Set<string>();

    for (const c of question.citations) {
      if (c.segmentId) {
        const seg = segById.get(c.segmentId);
        if (seg && !emittedSegIds.has(seg.id) && seg.text.trim()) {
          emittedSegIds.add(seg.id);
          if (seg.page !== undefined && seg.sourceId) {
            emittedPages.add(`${seg.sourceId}:${seg.page}`);
          }
          chunks.push({
            label: c.label || (seg.page ? `原书 p.${seg.page}` : seg.id),
            text: seg.text.trim(),
          });
          continue;
        }
      }
      if ((c.kind === 'pdf' || c.kind === 'pptx') && typeof c.page === 'number') {
        const sid = c.sourceId ?? chapter?.pdfSourceId;
        if (!sid) continue;
        const pKey = `${sid}:${c.page}`;
        if (emittedPages.has(pKey)) continue;
        const pageSegs = segBySourcePage.get(pKey) ?? [];
        const joined = pageSegs
          .map((s) => s.text.trim())
          .filter(Boolean)
          .join('\n');
        if (joined) {
          emittedPages.add(pKey);
          chunks.push({ label: c.label || `原书 p.${c.page}`, text: joined });
        }
      }
    }

    return chunks;
  }

  async askQuestionTutor(
    courseId: string,
    questionId: string,
    input: AskQuestionTutorInput,
  ): Promise<AskQuestionTutorResult> {
    this.assertWritable();
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

    const [chapters, questions, config] = await Promise.all([
      this.store.loadChapters(courseId),
      this.getCourseQuestions(courseId),
      this.configStore.load(),
    ]);
    const question = questions.find((q) => q.id === questionId);
    if (!question) throw new NotFoundError(`题目不存在：${questionId}`);
    const chapter = chapters.find((c) => c.id === question.chapterId);

    const { segMap } = await this.loadHydratedCourseSegments(course);
    const pdfPageInfos: PdfPageRenderTarget[] = [];
    const seenPdfPage = new Set<string>();
    for (const c of question.citations) {
      if ((c.kind !== 'pdf' && c.kind !== 'pptx') || typeof c.page !== 'number') continue;
      const sid = c.sourceId ?? chapter?.pdfSourceId;
      if (!sid) continue;
      const src = course.sources.find(
        (s) => s.id === sid && isCoursewareSourceKind(s.kind) && s.contentMode !== 'answer_key',
      );
      if (!src) continue;
      const key = `${src.id}:${c.page}`;
      if (seenPdfPage.has(key)) continue;
      seenPdfPage.add(key);

      if (src.kind === 'pptx') {
        const seg =
          (c.segmentId ? segMap.get(c.segmentId) : undefined) ??
          [...segMap.values()].find(
            (s) => s.sourceId === src.id && s.kind === 'pdf_page' && s.page === c.page,
          );
        const slideImagePaths: string[] = [];
        for (const imgId of seg?.slideImageIds ?? []) {
          const imgPath = this.store.resolveSlideMediaPath(courseId, src.id, imgId);
          const ok = await fs
            .stat(imgPath)
            .then((st) => st.isFile() && st.size > 0)
            .catch(() => false);
          if (ok) slideImagePaths.push(imgPath);
        }
        if (slideImagePaths.length > 0) {
          pdfPageInfos.push({
            pdfPath: this.store.resolveCourseSubpath(courseId, src.relativePath),
            sourceId: src.id,
            sourceKind: 'pptx',
            page: c.page,
            slideImagePaths,
          });
        }
      } else {
        const pdfPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
        const fileExists = await fs.access(pdfPath).then(
          () => true,
          () => false,
        );
        if (fileExists) {
          pdfPageInfos.push({ pdfPath, sourceId: src.id, sourceKind: 'pdf', page: c.page });
        }
      }
      if (pdfPageInfos.length >= 4) break;
    }

    const pageContexts = await this.loadCitedTutorPageContexts(course, question, chapter);

    let llm: LLMProvider | null = null;
    let vlm: VLMProvider | null = null;
    let maxOutputTokens = 2048;

    if (input.useMock) {
      const mock = new MockProvider(input.mockOptions);
      const enableVlm = input.mockVlm ?? resolveEffectiveVlm(config) !== null;
      llm = mock;
      vlm = enableVlm ? mock : null;
    } else {
      const llmCfg = resolveEffectiveLlm(config);
      const vlmCfg = resolveEffectiveVlm(config);
      if (llmCfg) {
        llm = new OpenAICompatProvider(llmCfg);
        maxOutputTokens = llmCfg.maxOutputTokens;
      }
      if (vlmCfg) {
        vlm = new OpenAICompatProvider(vlmCfg);
      }
    }

    const hasPdftoppm = await checkPdftoppmAvailable(config.pdftoppmPath || 'pdftoppm');
    const mockNeedsSyntheticRender =
      Boolean(input.useMock) && Boolean(vlm) && !hasPdftoppm && !input.renderPdfPage;
    const renderPdfPage =
      input.renderPdfPage ??
      (mockNeedsSyntheticRender
        ? async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64')
        : undefined);

    return askSingleQuestionTutor({
      courseId,
      question,
      chapter,
      message: input.message,
      history: input.history,
      includeImage: input.includeImage,
      pageContexts,
      pdfPageInfos,
      llm,
      vlm,
      hasPdftoppm,
      pdftoppmPath: config.pdftoppmPath,
      maxOutputTokens,
      turnSecret: this.tutorTurnSecret,
      verifyHistorySignatures: input.verifyHistorySignatures ?? true,
      renderPdfPage,
      signal: input.signal,
    });
  }

  async updateQuestionOverride(
    courseId: string,
    questionId: string,
    patch: UpdateQuestionOverrideInput,
  ): Promise<Question> {
    this.assertWritable();
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读课程，不可修改题目答案与笔记。');
    }
    const questions = await this.getCourseQuestions(courseId, { includeHidden: true });
    const question = questions.find((q) => q.id === questionId);
    if (!question) throw new NotFoundError(`题目不存在：${questionId}`);

    if (patch.hidden !== undefined && typeof patch.hidden !== 'boolean') {
      throw new ValidationError('hidden 必须为布尔值');
    }

    let sanitizedDiagram: Diagram | null | undefined = undefined;
    if (patch.diagram === null) {
      sanitizedDiagram = null;
    } else if (patch.diagram !== undefined) {
      const parsed = DiagramSchema.parse(patch.diagram);
      if (parsed.kind === 'svg') {
        const cleanSvg = sanitizeDiagramSvg(parsed.code);
        if (!cleanSvg) {
          throw new ValidationError('SVG 图示包含不安全或无效内容，已拦截。');
        }
        sanitizedDiagram = {
          kind: 'svg',
          code: cleanSvg,
          ...(parsed.caption?.trim() ? { caption: parsed.caption.trim() } : {}),
        };
      } else {
        sanitizedDiagram = {
          kind: 'mermaid',
          code: parsed.code.trim(),
          ...(parsed.caption?.trim() ? { caption: parsed.caption.trim() } : {}),
        };
      }
    }

    if (patch.answer !== undefined && patch.answer.length > MAX_OVERRIDE_ANSWER_CHARS) {
      throw new ValidationError(
        `参考答案超出长度上限（${patch.answer.length} / ${MAX_OVERRIDE_ANSWER_CHARS} 字符）`,
      );
    }
    if (patch.explanation !== undefined && patch.explanation.length > MANUAL_OVERRIDE_MAX_CHARS) {
      throw new ValidationError(
        `解析步骤超出长度上限（${patch.explanation.length} / ${MANUAL_OVERRIDE_MAX_CHARS} 字符）`,
      );
    }
    if (patch.userNote !== undefined && patch.userNote.length > MANUAL_OVERRIDE_MAX_CHARS) {
      throw new ValidationError(
        `个人笔记超出长度上限（${patch.userNote.length} / ${MANUAL_OVERRIDE_MAX_CHARS} 字符）`,
      );
    }
    if (
      patch.appendUserNote !== undefined &&
      patch.appendUserNote.length > MANUAL_OVERRIDE_MAX_CHARS
    ) {
      throw new ValidationError(
        `追加笔记超出长度上限（${patch.appendUserNote.length} / ${MANUAL_OVERRIDE_MAX_CHARS} 字符）`,
      );
    }

    const dedupedUserPatch =
      patch.userImageIds !== undefined ? [...new Set(patch.userImageIds)] : undefined;
    const dedupedStemPatch =
      patch.stemImageIds !== undefined ? [...new Set(patch.stemImageIds)] : undefined;

    if (dedupedUserPatch !== undefined) {
      for (const imgId of dedupedUserPatch) {
        assertSafeQuestionImageId(imgId);
      }
    }
    if (dedupedStemPatch !== undefined) {
      if (dedupedStemPatch.length > MAX_STEM_IMAGES_PER_QUESTION) {
        throw new ValidationError(`单题原书题图最多支持 ${MAX_STEM_IMAGES_PER_QUESTION} 张`);
      }
      for (const imgId of dedupedStemPatch) {
        assertSafeQuestionImageId(imgId);
      }
    }

    // Verify any referenced image files exist on disk before mutating overrides
    const referencedPatchIds = new Set<string>([
      ...(dedupedUserPatch ?? []),
      ...(dedupedStemPatch ?? []),
    ]);
    for (const imgId of referencedPatchIds) {
      const imgPath = this.store.resolveQuestionImagePath(courseId, imgId);
      const st = await fs.stat(imgPath).catch(() => null);
      if (!st || !st.isFile()) {
        throw new ValidationError(`引用的图片文件不存在：${imgId}`);
      }
    }

    // Collect image IDs already owned by OTHER questions (question-level base artifacts)
    const otherBaseQuestionImages = new Set<string>();
    for (const otherQ of questions) {
      if (otherQ.id === question.id) continue;
      for (const id of otherQ.userImageIds ?? []) otherBaseQuestionImages.add(id);
      for (const id of otherQ.stemImageIds ?? []) otherBaseQuestionImages.add(id);
    }

    const nextAnswer = patch.answer !== undefined ? patch.answer.trim() : undefined;
    const nextExplanation = patch.explanation !== undefined ? patch.explanation.trim() : undefined;
    const answerChanged = nextAnswer !== undefined && nextAnswer !== question.answer.trim();
    const explanationChanged =
      nextExplanation !== undefined && nextExplanation !== question.explanation.trim();
    const didEditAnswerOrExplanation = answerChanged || explanationChanged;
    const trimmedAppendNote = patch.appendUserNote?.trim();

    const orphanedImageIds = await this.store.mutateQuestionOverrides(
      courseId,
      (ovMap) => {
        const prev = ovMap[question.id];
        const prevUserImageIds = prev?.userImageIds ?? question.userImageIds ?? [];
        const prevStemImageIds = prev?.stemImageIds ?? question.stemImageIds ?? [];
        const finalUserImageIds = dedupedUserPatch ?? prevUserImageIds;
        const finalStemImageIds = dedupedStemPatch ?? prevStemImageIds;

        // Enforce strict server-side isolation between stemImageIds and userImageIds
        const userSet = new Set(finalUserImageIds);
        for (const id of finalStemImageIds) {
          if (userSet.has(id)) {
            throw new ValidationError(`图片 ${id} 不能同时归属原书题图和解析配图`);
          }
        }

        // Enforce ownership: disallow hijacking images owned by another question
        const ownedByOtherOverride = new Set<string>();
        for (const [k, entry] of Object.entries(ovMap)) {
          if (k === question.id || entry.questionId === question.id) continue;
          for (const id of entry.userImageIds ?? []) ownedByOtherOverride.add(id);
          for (const id of entry.stemImageIds ?? []) ownedByOtherOverride.add(id);
        }
        for (const imgId of [...(dedupedUserPatch ?? []), ...(dedupedStemPatch ?? [])]) {
          if (ownedByOtherOverride.has(imgId) || otherBaseQuestionImages.has(imgId)) {
            throw new ValidationError(`图片 ${imgId} 已被其他题目引用，禁止跨题绑定`);
          }
        }

        // Compute final userNote (atomic append against latest persisted note when appendUserNote is set)
        let resolvedUserNote: string | undefined =
          patch.userNote !== undefined ? patch.userNote.trim() : undefined;
        if (trimmedAppendNote) {
          const baseNote = (
            resolvedUserNote !== undefined
              ? resolvedUserNote
              : (prev?.userNote ?? question.userNote ?? '')
          ).trim();
          if (!baseNote) {
            resolvedUserNote = trimmedAppendNote;
          } else if (baseNote.includes(trimmedAppendNote)) {
            resolvedUserNote = baseNote;
          } else {
            resolvedUserNote = `${baseNote}\n\n${trimmedAppendNote}`;
          }
          if (resolvedUserNote.length > MANUAL_OVERRIDE_MAX_CHARS) {
            throw new ValidationError(
              `追加后个人笔记超出长度上限（${resolvedUserNote.length} / ${MANUAL_OVERRIDE_MAX_CHARS} 字符），请先精简已有笔记。`,
            );
          }
        }

        ovMap[question.id] = {
          ...prev,
          questionId: question.id,
          chapterId: question.chapterId,
          dedupeHash: question.dedupeHash,
          ...(answerChanged ? { answer: nextAnswer } : {}),
          ...(explanationChanged ? { explanation: nextExplanation } : {}),
          ...(sanitizedDiagram !== undefined ? { diagram: sanitizedDiagram } : {}),
          ...(resolvedUserNote !== undefined ? { userNote: resolvedUserNote } : {}),
          ...(dedupedUserPatch !== undefined ? { userImageIds: dedupedUserPatch } : {}),
          ...(dedupedStemPatch !== undefined ? { stemImageIds: dedupedStemPatch } : {}),
          ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
          ...(didEditAnswerOrExplanation
            ? {
                answerStatus: 'user_edited' as const,
                answerInferred: false,
                confidence: 'high' as const,
              }
            : {}),
          updatedAt: new Date().toISOString(),
        };

        const candidateRemoved = new Set<string>();
        if (dedupedUserPatch) {
          for (const id of prevUserImageIds) candidateRemoved.add(id);
        }
        if (dedupedStemPatch) {
          for (const id of prevStemImageIds) candidateRemoved.add(id);
        }
        if (!candidateRemoved.size) return [] as string[];

        const stillReferenced = new Set<string>(otherBaseQuestionImages);
        for (const entry of Object.values(ovMap)) {
          for (const imgId of entry.userImageIds ?? []) stillReferenced.add(imgId);
          for (const imgId of entry.stemImageIds ?? []) stillReferenced.add(imgId);
        }
        return [...candidateRemoved].filter((id) => !stillReferenced.has(id));
      },
      {
        afterCommit: async () => {
          await this.refreshAnkiCardsAndCourseStats(courseId);
          this.invalidateAnalyticsCaches(courseId);
          this.invalidateSearchIndexCache(courseId);
        },
      },
    );

    if (orphanedImageIds.length > 0) {
      await Promise.all(
        orphanedImageIds.map((imgId) =>
          this.store.deleteQuestionImage(courseId, imgId).catch(() => undefined),
        ),
      );
    }

    return (
      await this.getCourseQuestions(courseId, {
        chapterId: question.chapterId,
        includeHidden: true,
      })
    ).find((q) => q.id === question.id)!;
  }

  async deleteQuestionOverride(courseId: string, questionId: string): Promise<Question> {
    this.assertWritable();
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读课程，不可恢复覆盖层。');
    }
    const questions = await this.getCourseQuestions(courseId, { includeHidden: true });
    const question = questions.find((q) => q.id === questionId);
    if (!question) throw new NotFoundError(`题目不存在：${questionId}`);

    const otherBaseQuestionImages = new Set<string>();
    for (const otherQ of questions) {
      if (otherQ.id === question.id) continue;
      for (const id of otherQ.userImageIds ?? []) otherBaseQuestionImages.add(id);
      for (const id of otherQ.stemImageIds ?? []) otherBaseQuestionImages.add(id);
    }

    const orphanedImageIds = await this.store.mutateQuestionOverrides(
      courseId,
      (ovMap) => {
        const removedIds = new Set<string>();
        const collectAndDelete = (key: string) => {
          const entry = ovMap[key];
          if (!entry) return;
          for (const imgId of entry.userImageIds ?? []) removedIds.add(imgId);
          for (const imgId of entry.stemImageIds ?? []) removedIds.add(imgId);
          delete ovMap[key];
        };
        collectAndDelete(question.id);
        for (const [key, entry] of Object.entries(ovMap)) {
          if (
            entry.questionId === question.id ||
            (question.dedupeHash && entry.dedupeHash === question.dedupeHash)
          ) {
            collectAndDelete(key);
          }
        }
        if (!removedIds.size) return [] as string[];
        const stillReferenced = new Set<string>(otherBaseQuestionImages);
        for (const entry of Object.values(ovMap)) {
          for (const imgId of entry.userImageIds ?? []) stillReferenced.add(imgId);
          for (const imgId of entry.stemImageIds ?? []) stillReferenced.add(imgId);
        }
        return [...removedIds].filter((id) => !stillReferenced.has(id));
      },
      {
        afterCommit: async () => {
          await this.refreshAnkiCardsAndCourseStats(courseId);
          this.invalidateAnalyticsCaches(courseId);
          this.invalidateSearchIndexCache(courseId);
        },
      },
    );

    if (orphanedImageIds.length > 0) {
      await Promise.all(
        orphanedImageIds.map((imgId) =>
          this.store.deleteQuestionImage(courseId, imgId).catch(() => undefined),
        ),
      );
    }

    return (
      await this.getCourseQuestions(courseId, {
        chapterId: question.chapterId,
        includeHidden: true,
      })
    ).find((q) => q.id === question.id)!;
  }

  async saveQuestionImage(
    courseId: string,
    questionId: string,
    input: { bytes: Buffer; mimeType?: string; filename?: string; target?: QuestionImageTarget },
  ): Promise<SaveQuestionImageResult> {
    this.assertWritable();
    const target: QuestionImageTarget = input.target ?? 'user';
    if (target !== 'user' && target !== 'stem') {
      throw new ValidationError(`无效图片目标类型：${String(target)}（允许值：user | stem）`);
    }
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读课程，不可上传解析或原书题图。');
    }
    const questions = await this.getCourseQuestions(courseId);
    const question = questions.find((q) => q.id === questionId);
    if (!question) throw new NotFoundError(`题目不存在：${questionId}`);

    if (target === 'stem' && (question.stemImageIds?.length ?? 0) >= MAX_STEM_IMAGES_PER_QUESTION) {
      throw new ValidationError(
        `单题原书题图已达上限（最多 ${MAX_STEM_IMAGES_PER_QUESTION} 张），请先删除旧图后再上传`,
      );
    }

    if (!input.bytes || input.bytes.length === 0) {
      throw new ValidationError('上传的图片内容为空');
    }
    if (input.bytes.length > MAX_QUESTION_IMAGE_BYTES) {
      throw new CourseNotesError('图片大小超过 10 MB 上限', 413, 'FILE_TOO_LARGE');
    }

    const fmt = sniffAllowedImageFormat(input.bytes, input.mimeType);
    if (!fmt) {
      throw new ValidationError('仅允许上传 PNG、JPEG、WebP 或 GIF 图片文件');
    }

    const imageId = `qimg_${crypto.randomBytes(8).toString('hex')}.${fmt.ext}`;
    await this.store.saveQuestionImage(courseId, imageId, input.bytes);

    try {
      await this.store.mutateQuestionOverrides(courseId, (ovMap) => {
        const prev = ovMap[question.id];
        if (target === 'stem') {
          const existingIds = prev?.stemImageIds ?? question.stemImageIds ?? [];
          if (existingIds.length >= MAX_STEM_IMAGES_PER_QUESTION) {
            throw new ValidationError(
              `单题原书题图已达上限（最多 ${MAX_STEM_IMAGES_PER_QUESTION} 张），请先删除旧图后再上传`,
            );
          }
          ovMap[question.id] = {
            ...prev,
            questionId: question.id,
            chapterId: question.chapterId,
            dedupeHash: question.dedupeHash,
            stemImageIds: [...new Set([...existingIds, imageId])],
            updatedAt: new Date().toISOString(),
          };
        } else {
          const existingIds = prev?.userImageIds ?? question.userImageIds ?? [];
          ovMap[question.id] = {
            ...prev,
            questionId: question.id,
            chapterId: question.chapterId,
            dedupeHash: question.dedupeHash,
            userImageIds: [...new Set([...existingIds, imageId])],
            updatedAt: new Date().toISOString(),
          };
        }
      });
    } catch (err) {
      await this.store.deleteQuestionImage(courseId, imageId).catch(() => undefined);
      throw err;
    }

    const updated = (
      await this.getCourseQuestions(courseId, { chapterId: question.chapterId })
    ).find((q) => q.id === question.id)!;

    return {
      imageId,
      mimeType: fmt.mimeType,
      byteSize: input.bytes.length,
      target,
      question: updated,
    };
  }

  async deleteQuestionImage(
    courseId: string,
    questionId: string,
    imageId: string,
    options?: { target?: QuestionImageTarget },
  ): Promise<Question> {
    this.assertWritable();
    const target: QuestionImageTarget = options?.target ?? 'user';
    if (target !== 'user' && target !== 'stem') {
      throw new ValidationError(`无效图片目标类型：${String(target)}（允许值：user | stem）`);
    }
    assertSafeQuestionImageId(imageId);

    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读课程，不可删除题目图片。');
    }
    const questions = await this.getCourseQuestions(courseId);
    const question = questions.find((q) => q.id === questionId);
    if (!question) throw new NotFoundError(`题目不存在：${questionId}`);

    const otherQuestionImages = new Set<string>();
    for (const otherQ of questions) {
      if (otherQ.id === question.id) continue;
      for (const id of otherQ.userImageIds ?? []) otherQuestionImages.add(id);
      for (const id of otherQ.stemImageIds ?? []) otherQuestionImages.add(id);
    }

    const shouldDeleteFile = await this.store.mutateQuestionOverrides(courseId, (ovMap) => {
      const prev = ovMap[question.id];
      const existingList =
        target === 'stem'
          ? (prev?.stemImageIds ?? question.stemImageIds ?? [])
          : (prev?.userImageIds ?? question.userImageIds ?? []);
      if (!existingList.includes(imageId)) {
        throw new NotFoundError(
          `当前题目${target === 'stem' ? '原书题图' : '解析配图'}列表中不存在图片：${imageId}`,
        );
      }
      const filtered = existingList.filter((id) => id !== imageId);

      ovMap[question.id] = {
        ...prev,
        questionId: question.id,
        chapterId: question.chapterId,
        dedupeHash: question.dedupeHash,
        ...(target === 'stem' ? { stemImageIds: filtered } : { userImageIds: filtered }),
        updatedAt: new Date().toISOString(),
      };

      const stillReferenced = new Set<string>(otherQuestionImages);
      for (const entry of Object.values(ovMap)) {
        for (const id of entry.userImageIds ?? []) stillReferenced.add(id);
        for (const id of entry.stemImageIds ?? []) stillReferenced.add(id);
      }
      return !stillReferenced.has(imageId);
    });

    if (shouldDeleteFile) {
      await this.store.deleteQuestionImage(courseId, imageId).catch(() => undefined);
    }

    return (await this.getCourseQuestions(courseId, { chapterId: question.chapterId })).find(
      (q) => q.id === question.id,
    )!;
  }

  async getQuestionImagePath(
    courseId: string,
    imageId: string,
  ): Promise<{ filePath: string; mimeType: string; byteSize: number } | null> {
    const filePath = this.store.resolveQuestionImagePath(courseId, imageId);
    const course = await this.store.loadCourse(courseId);
    if (!course) return null;
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return null;
      return { filePath, mimeType: mimeFromImageId(imageId), byteSize: stat.size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async generateMoreQuestions(
    courseId: string,
    chapterId: string,
    options: GenerateMoreQuestionsOptions = {},
  ): Promise<GenerateMoreQuestionsServiceResult> {
    this.assertWritable();
    return this.store.withCourseLock(courseId, `more_questions:${chapterId}`, async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      if (course.isDemo) {
        throw new ReadOnlyCourseError('内置示例课为只读课程，不可追加生成新题。');
      }
      const chapters = await this.store.loadChapters(courseId);
      const chapter = chapters.find((c) => c.id === chapterId);
      if (!chapter) throw new NotFoundError(`章节不存在：${chapterId}`);

      const [{ segMap, verifiedPages }, config] = await Promise.all([
        this.loadHydratedCourseSegments(course),
        this.configStore.load(),
      ]);
      const chapterSegs = [...chapter.pdfSegmentIds, ...chapter.transcriptSegmentIds]
        .map((id) => segMap.get(id))
        .filter((s): s is Segment => Boolean(s));
      if (!chapterSegs.some((s) => s.text.trim().length > 0)) {
        throw new ValidationError(
          '该章暂无可读文本层，请先配置视觉模型（VLM）或手动补录扫描页文字后再生成新题。',
        );
      }

      const providers = createProviders(config, {
        useMock: options.useMock,
        mockOptions: options.mockOptions,
      });
      const existing = await this.getCourseQuestions(courseId, {
        chapterId,
        includeHidden: true,
      });
      const res = await generateMoreChapterQuestions({
        courseId,
        chapter,
        modality: course.modality,
        pureTextMode: providers.vlm === null,
        vlmVerifiedPages: verifiedPages,
        sources: course.sources,
        segmentMap: segMap,
        existingQuestions: existing,
        llm: providers.llm,
        jsonMode: providers.jsonMode,
        maxOutputTokens: providers.maxOutputTokens,
        count: options.count,
        focus: options.focus,
      });

      const prevExtra = await this.store.loadChapterExtraQuestions(courseId, chapterId);
      const combinedExtra = [...(prevExtra?.questions ?? []), ...res.added];
      await this.store.saveChapterExtraQuestions(courseId, {
        schemaVersion: SCHEMA_VERSION,
        courseId,
        chapterId,
        updatedAt: new Date().toISOString(),
        questions: combinedExtra,
      });

      // Refresh course stats & default anki-cards.json without touching notes inputHash
      const [allQs, allCards] = await Promise.all([
        this.getCourseQuestions(courseId),
        this.getCourseAnkiCards(courseId),
      ]);
      await this.store.saveAnkiCards(courseId, allCards);
      await this.store.saveCourse({
        ...course,
        stats: {
          ...course.stats,
          questionCount: allQs.length,
          ankiCardCount: allCards.length,
        },
        updatedAt: new Date().toISOString(),
      });

      const totalInChapter = (await this.getCourseQuestions(courseId, { chapterId })).length;
      return {
        added: res.added,
        totalInChapter,
        droppedDuplicates: res.droppedDuplicates,
        usage: res.usage,
      };
    });
  }

  async getCourseMastery(
    courseId: string,
    filter?: QuestionFilterOptions,
  ): Promise<{
    items: Record<string, QuestionMasteryEntry>;
    summary: MasterySummary;
    dueSummary: DueReviewSummary;
  }> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const [rawChapters, questions] = await Promise.all([
      this.store.loadChapters(courseId),
      this.getCourseQuestions(courseId, filter),
    ]);
    const chapters = applyPdfParentGroups(rawChapters, course.sources);
    const parentMap = new Map(chapters.map((c) => [c.id, getChapterParentLabels(c)]));
    const { items: rawItems } = await this.store.loadCourseMasteryMap(courseId, parentMap);
    const hashIndex = buildMasteryHashIndex(rawItems);

    // Rebind entries to current question IDs via dedupeHash fallback (P0-5)
    const boundItems: Record<string, QuestionMasteryEntry> = {};
    for (const q of questions) {
      const hit = resolveQuestionMastery(q, rawItems, hashIndex);
      if (hit) {
        boundItems[q.id] = { ...hit, questionId: q.id, chapterId: q.chapterId };
      }
    }
    return {
      items: boundItems,
      summary: summarizeMastery(questions, boundItems),
      dueSummary: computeDueReviewSummary(questions, boundItems),
    };
  }

  async setQuestionMastery(
    courseId: string,
    input: {
      questionId: string;
      status?: MasteryStatus | null;
      mistakeTag?: MistakeTag | null;
      lastAnswer?: string;
      incrementAttempt?: boolean;
      nowIso?: string;
      idempotencyKey?: string;
    },
  ): Promise<{
    entry: QuestionMasteryEntry | null;
    summary: MasterySummary;
    dueSummary: DueReviewSummary;
  }> {
    this.assertWritable();
    if (input.status === undefined && input.mistakeTag === undefined) {
      throw new ValidationError('请提供 status 或 mistakeTag 字段');
    }
    if (input.mistakeTag !== undefined && input.mistakeTag !== null) {
      const checkedTag = MistakeTagSchema.safeParse(input.mistakeTag);
      if (!checkedTag.success) {
        throw new ValidationError(
          `无效的错因标签 mistakeTag：${String(input.mistakeTag)}（允许值：concept | formula | calculation | diagram | approach | null）`,
        );
      }
    }

    const idemKey = input.idempotencyKey?.trim()
      ? `${courseId}:${input.questionId}:${input.idempotencyKey.trim()}`
      : null;
    if (idemKey) {
      const cached = this.masteryIdempotencyCache.get(idemKey);
      if (cached) return cached;
    }

    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const [rawChapters, questions] = await Promise.all([
      this.store.loadChapters(courseId),
      this.getCourseQuestions(courseId),
    ]);
    const chapters = applyPdfParentGroups(rawChapters, course.sources);
    const question = questions.find((q) => q.id === input.questionId);
    if (!question) throw new NotFoundError(`题目不存在：${input.questionId}`);

    const parentMap = new Map(chapters.map((c) => [c.id, getChapterParentLabels(c)]));
    const result = await this.store.mutateCourseMastery(
      courseId,
      async ({ readRawMap, appendRecord, writeCompacted }) => {
        if (idemKey) {
          const cached = this.masteryIdempotencyCache.get(idemKey);
          if (cached) return cached;
        }
        const { items: rawItems, recordCount } = await readRawMap(parentMap);
        const hashIndex = buildMasteryHashIndex(rawItems);
        const prev = resolveQuestionMastery(question, rawItems, hashIndex);
        const parsedNowMs = input.nowIso ? parseStrictIsoTimestampMs(input.nowIso) : null;
        const now =
          parsedNowMs !== null ? new Date(parsedNowMs).toISOString() : new Date().toISOString();
        const nowMs = parsedNowMs ?? Date.parse(now);

        let entry: QuestionMasteryEntry | null = null;
        let appended = 0;
        let activityEventToRecord: StudyActivityEvent | null = null;

        if (input.status === null) {
          await appendRecord({
            op: 'delete',
            questionId: question.id,
            chapterId: question.chapterId,
            at: now,
          });
          appended++;
          delete rawItems[question.id];
          if (prev && prev.questionId !== question.id) {
            await appendRecord({
              op: 'delete',
              questionId: prev.questionId,
              chapterId: prev.chapterId,
              at: now,
            });
            appended++;
            delete rawItems[prev.questionId];
          }
        } else {
          // Reject contradictory payload: status omitted (tag-only edit) MUST NOT silently drop lastAnswer / incrementAttempt:true
          if (
            input.status === undefined &&
            (input.lastAnswer !== undefined || input.incrementAttempt === true)
          ) {
            throw new ValidationError(
              '仅更新错因标签时不可同时提交 lastAnswer 或 incrementAttempt=true，请同时传入 status。',
            );
          }

          // Resolve effective status (allows status-omitted tag-only updates on existing wrong/review entries)
          let validStatus: MasteryStatus;
          if (input.status !== undefined) {
            validStatus = MasteryStatusSchema.parse(input.status);
          } else {
            if (!prev) {
              // Clearing mistakeTag on an unmarked question is an idempotent no-op
              if (input.mistakeTag === null) {
                const nextHashIndex = buildMasteryHashIndex(rawItems);
                const boundItems: Record<string, QuestionMasteryEntry> = {};
                for (const q of questions) {
                  const hit = resolveQuestionMastery(q, rawItems, nextHashIndex);
                  if (hit) {
                    boundItems[q.id] = { ...hit, questionId: q.id, chapterId: q.chapterId };
                  }
                }
                return {
                  entry: null,
                  summary: summarizeMastery(questions, boundItems),
                  dueSummary: computeDueReviewSummary(questions, boundItems, nowMs),
                };
              }
              throw new ValidationError('请先将题目标记为「错题」或「再看一遍」后再设置错因标签');
            }
            if (prev.status === 'mastered') {
              if (input.mistakeTag === null) {
                const cleanedEntry: QuestionMasteryEntry = {
                  ...prev,
                  questionId: question.id,
                  chapterId: question.chapterId,
                  dedupeHash: question.dedupeHash,
                };
                const hadDirtyTag =
                  cleanedEntry.mistakeTag !== undefined && cleanedEntry.mistakeTag !== null;
                delete cleanedEntry.mistakeTag;
                if (hadDirtyTag) {
                  await appendRecord({
                    op: 'set',
                    questionId: question.id,
                    chapterId: question.chapterId,
                    metaOnly: true,
                    entry: cleanedEntry,
                    at: now,
                  });
                  appended++;
                  rawItems[question.id] = cleanedEntry;
                  if (prev.questionId !== question.id) {
                    await appendRecord({
                      op: 'delete',
                      questionId: prev.questionId,
                      chapterId: prev.chapterId,
                      metaOnly: true,
                      at: now,
                    });
                    appended++;
                    delete rawItems[prev.questionId];
                  }
                }
                const nextHashIndex = buildMasteryHashIndex(rawItems);
                const boundItems: Record<string, QuestionMasteryEntry> = {};
                for (const q of questions) {
                  const hit = resolveQuestionMastery(q, rawItems, nextHashIndex);
                  if (hit) {
                    boundItems[q.id] = { ...hit, questionId: q.id, chapterId: q.chapterId };
                  }
                }
                return {
                  entry: cleanedEntry,
                  summary: summarizeMastery(questions, boundItems),
                  dueSummary: computeDueReviewSummary(questions, boundItems, nowMs),
                };
              }
              throw new ValidationError('已掌握题目无需设置错因标签');
            }
            validStatus = prev.status;
          }

          // Mistake tag rules:
          // - mastered -> ALWAYS auto-clear mistakeTag
          // - wrong / review + explicit mistakeTag -> set or clear (when null)
          // - wrong / review + mistakeTag omitted -> preserve previous mistakeTag
          const resolvedMistakeTag: MistakeTag | undefined =
            validStatus === 'mastered'
              ? undefined
              : input.mistakeTag === null
                ? undefined
                : input.mistakeTag !== undefined
                  ? input.mistakeTag
                  : (prev?.mistakeTag ?? undefined);

          // Tag-only edit: NEVER advances SM-2, NEVER increments attempts, NEVER appends study-activity.jsonl!
          const isTagOnlyEdit =
            Boolean(prev) &&
            prev!.status === validStatus &&
            input.mistakeTag !== undefined &&
            input.lastAnswer === undefined &&
            input.incrementAttempt !== true;

          if (isTagOnlyEdit && prev) {
            const nextEntry: QuestionMasteryEntry = {
              ...prev,
              questionId: question.id,
              chapterId: question.chapterId,
              dedupeHash: question.dedupeHash,
              status: validStatus,
            };
            if (resolvedMistakeTag) {
              nextEntry.mistakeTag = resolvedMistakeTag;
            } else {
              delete nextEntry.mistakeTag;
            }
            entry = nextEntry;
            await appendRecord({
              op: 'set',
              questionId: question.id,
              chapterId: question.chapterId,
              metaOnly: true,
              entry,
              at: now,
            });
            appended++;
            rawItems[question.id] = entry;
            if (prev.questionId !== question.id) {
              await appendRecord({
                op: 'delete',
                questionId: prev.questionId,
                chapterId: prev.chapterId,
                metaOnly: true,
                at: now,
              });
              appended++;
              delete rawItems[prev.questionId];
            }
          } else {
            // Backfill any pre-existing legacy mastery history into study-activity.jsonl BEFORE appending new lines
            // so the newly appended record is never counted twice!
            if (input.incrementAttempt !== false) {
              await this.store.ensureStudyActivityBackfilledFromMastery(courseId);
            }
            const sm2 = computeNextReviewState(prev, validStatus, now, {
              incrementAttempt: input.incrementAttempt,
            });
            const sameStatusNotDue =
              Boolean(prev) &&
              prev!.status === validStatus &&
              prev!.nextReviewAt !== undefined &&
              !isQuestionDueForReview(prev, nowMs);
            const prevAnchorIso = prev?.lastReviewedAt ?? prev?.updatedAt;
            const sm2Preserved =
              Boolean(prev) &&
              prev!.status === validStatus &&
              prevAnchorIso === sm2.lastReviewedAt &&
              prev!.nextReviewAt === sm2.nextReviewAt &&
              prev!.easeFactor === sm2.easeFactor &&
              prev!.repetitions === sm2.repetitions &&
              prev!.intervalDays === sm2.intervalDays;
            const isMetaOnlyNoAdvance =
              input.incrementAttempt === false || sameStatusNotDue || sm2Preserved;
            const nextAttempts = isMetaOnlyNoAdvance
              ? (prev?.attempts ?? 1)
              : (prev?.attempts ?? 0) + 1;
            entry = {
              questionId: question.id,
              chapterId: question.chapterId,
              dedupeHash: question.dedupeHash,
              status: validStatus,
              ...(resolvedMistakeTag ? { mistakeTag: resolvedMistakeTag } : {}),
              attempts: nextAttempts,
              lastAnswer:
                input.lastAnswer !== undefined ? input.lastAnswer.slice(0, 500) : prev?.lastAnswer,
              updatedAt: sm2.lastReviewedAt,
              ...sm2,
            };
            await appendRecord({
              op: 'set',
              questionId: question.id,
              chapterId: question.chapterId,
              ...(isMetaOnlyNoAdvance ? { metaOnly: true } : {}),
              entry,
              at: now,
            });
            appended++;
            rawItems[question.id] = entry;
            if (prev && prev.questionId !== question.id) {
              await appendRecord({
                op: 'delete',
                questionId: prev.questionId,
                chapterId: prev.chapterId,
                at: now,
              });
              appended++;
              delete rawItems[prev.questionId];
            }
            if (!isMetaOnlyNoAdvance) {
              activityEventToRecord = {
                id: newId('act'),
                kind: 'practice',
                at: now,
                questionId: question.id,
                chapterId: question.chapterId,
                count: 1,
                status: validStatus,
              };
            }
          }
        }

        // Compact rawItems inside the same write queue so concurrent appends are never lost
        // and historical orphan records remain intact for dedupeHash rebinding
        if (recordCount + appended >= 400) {
          await writeCompacted(rawItems);
        }

        if (activityEventToRecord) {
          await this.store.appendStudyActivityEvent(courseId, activityEventToRecord);
        }

        const nextHashIndex = buildMasteryHashIndex(rawItems);
        const boundItems: Record<string, QuestionMasteryEntry> = {};
        for (const q of questions) {
          const hit = resolveQuestionMastery(q, rawItems, nextHashIndex);
          if (hit) {
            boundItems[q.id] = { ...hit, questionId: q.id, chapterId: q.chapterId };
          }
        }
        const computed = {
          entry,
          summary: summarizeMastery(questions, boundItems),
          dueSummary: computeDueReviewSummary(questions, boundItems, nowMs),
        };
        if (idemKey) {
          if (this.masteryIdempotencyCache.size >= 500) {
            const oldestKey = this.masteryIdempotencyCache.keys().next().value;
            if (oldestKey) this.masteryIdempotencyCache.delete(oldestKey);
          }
          this.masteryIdempotencyCache.set(idemKey, computed);
        }
        return computed;
      },
    );
    this.invalidateAnalyticsCaches(courseId);
    return result;
  }

  async resetCourseMastery(courseId: string, scope?: QuestionFilterOptions): Promise<void> {
    this.assertWritable();
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const chapters = applyPdfParentGroups(await this.store.loadChapters(courseId), course.sources);
    const parentMap = new Map(chapters.map((c) => [c.id, getChapterParentLabels(c)]));
    const resolvedScopeIds = resolveChapterIdsForScope(chapters, scope, course.sources);
    await this.store.mutateCourseMastery(
      courseId,
      async ({ readRawMap, appendRecord, writeCompacted }) => {
        const now = new Date().toISOString();
        await appendRecord({
          op: 'reset_scope',
          chapterId: scope?.chapterId,
          parentTitle: scope?.parentTitle,
          chapterIds: resolvedScopeIds ? [...resolvedScopeIds] : undefined,
          at: now,
        });
        const { items: rawItems } = await readRawMap(parentMap);
        await writeCompacted(rawItems);
      },
    );
    this.invalidateAnalyticsCaches(courseId);
  }

  async getCourseAnkiCards(
    courseId: string,
    opts?: string | AnkiFilterOptions,
  ): Promise<AnkiCard[]> {
    const filter: AnkiFilterOptions = typeof opts === 'string' ? { chapterId: opts } : (opts ?? {});
    const effectiveReviewMode: FlashcardReviewMode =
      filter.reviewMode ?? (filter.onlyUnmastered ? 'unmastered' : 'all');
    const [course, rawChapters] = await Promise.all([
      this.store.loadCourse(courseId),
      this.store.loadChapters(courseId),
    ]);
    const allChapters = applyPdfParentGroups(rawChapters, course?.sources);
    const allowedIds = resolveChapterIdsForScope(
      allChapters,
      {
        chapterId: filter.chapterId,
        parentTitle: filter.parentTitle,
      },
      course?.sources,
    );
    const targetChapters = allowedIds
      ? allChapters.filter((c) => allowedIds.has(c.id))
      : allChapters;

    const notesList: ChapterNotesJSON[] = [];
    for (const ch of targetChapters) {
      const n = await this.store.loadChapterNotes(courseId, ch.id);
      if (n) notesList.push(n);
    }
    const allScopedQuestions = await this.getCourseQuestions(courseId, {
      chapterId: filter.chapterId,
      parentTitle: filter.parentTitle,
      includeHidden: true,
    });
    const questions = allScopedQuestions.filter((q) => q.hidden !== true);

    const parentMap = new Map(allChapters.map((c) => [c.id, getChapterParentLabels(c)]));
    const { items: masteryMap } = await this.store.loadCourseMasteryMap(courseId, parentMap);
    const excludeSet = filter.excludeQuestionIds?.length
      ? new Set(filter.excludeQuestionIds)
      : undefined;

    if (notesList.length > 0 || allScopedQuestions.length > 0) {
      return buildAnkiCards({
        courseId,
        notesList,
        questions,
        includeConcepts: Boolean(filter.includeConcepts),
        reviewMode: effectiveReviewMode,
        onlyUnmastered: effectiveReviewMode === 'unmastered',
        masteryMap,
        excludeQuestionIds: excludeSet,
      });
    }

    // Legacy fallback: filter persisted anki-cards.json if notes files don't exist
    const legacy = await this.store.loadAnkiCards(courseId);
    const hashIndex = buildMasteryHashIndex(masteryMap);
    return legacy.filter((c) => {
      if (allowedIds && !allowedIds.has(c.chapterId)) return false;
      if (c.tags.includes('summary') || c.tags.includes('exam-focus')) return false;
      if (!filter.includeConcepts && c.kind === 'concept') return false;
      if (effectiveReviewMode !== 'all') {
        if (c.kind !== 'question') return false;
        if (c.questionId && excludeSet?.has(c.questionId)) return false;
        const st =
          (c.questionId ? masteryMap[c.questionId] : undefined) ??
          (c.questionDedupeHash ? hashIndex.get(c.questionDedupeHash) : undefined);
        if (effectiveReviewMode === 'needs_review') {
          if (st?.status !== 'wrong' && st?.status !== 'review') return false;
        } else if (effectiveReviewMode === 'unmarked') {
          if (st?.status !== undefined) return false;
        } else if (st?.status === 'mastered') {
          return false;
        }
      }
      return true;
    });
  }

  async getMissingScanPages(courseId: string, chapterId?: string): Promise<MissingScanPageInfo[]> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const [chapters, overrides] = await Promise.all([
      this.store.loadChapters(courseId),
      this.store.listManualPageOverrides(courseId),
    ]);
    const ovByKey = new Map(overrides.map((o) => [`${o.sourceId}:${o.page}`, o]));
    const targetChapter = chapterId ? chapters.find((c) => c.id === chapterId) : undefined;
    if (chapterId && !targetChapter) throw new NotFoundError(`章节不存在：${chapterId}`);

    const list: MissingScanPageInfo[] = [];
    for (const src of course.sources) {
      if (!isCoursewareSourceKind(src.kind) || !src.pages) continue;
      if (targetChapter && targetChapter.pdfSourceId !== src.id) continue;
      for (const p of src.pages) {
        if (
          targetChapter &&
          (targetChapter.pageStart === undefined ||
            targetChapter.pageEnd === undefined ||
            p.page < targetChapter.pageStart ||
            p.page > targetChapter.pageEnd)
        ) {
          continue;
        }
        const ov = ovByKey.get(`${src.id}:${p.page}`);
        const isUnresolvedScan =
          p.kind === 'scanned' && p.ocrStatus !== 'vlm_done' && p.ocrStatus !== 'manual_override';
        const isFailedFormula = p.kind === 'formula_dense' && p.ocrStatus === 'vlm_failed';
        if (!isUnresolvedScan && !isFailedFormula) continue;

        const ownerCh =
          targetChapter ??
          chapters.find(
            (c) =>
              c.pdfSourceId === src.id &&
              c.pageStart !== undefined &&
              c.pageEnd !== undefined &&
              p.page >= c.pageStart &&
              p.page <= c.pageEnd,
          );
        list.push({
          sourceId: src.id,
          sourceName: src.name,
          chapterId: ownerCh?.id,
          chapterTitle: ownerCh?.title,
          page: p.page,
          kind: p.kind === 'scanned' ? 'scanned' : 'formula_dense',
          ocrStatus: p.ocrStatus,
          hasManualOverride: Boolean(ov && ov.text.trim().length > 0),
          manualText: ov?.text,
          warning: p.warning ?? (p.kind === 'scanned' ? SCAN_PAGE_WARNING_TEXT : undefined),
        });
      }
    }
    return list;
  }

  async saveManualPageText(
    courseId: string,
    input: { sourceId: string; page: number; text: string },
  ): Promise<SaveManualPageTextResult> {
    this.assertWritable();
    if (!Number.isInteger(input.page) || input.page < 1) {
      throw new ValidationError(`无效页码：${String(input.page)}`);
    }
    const sanitized = sanitizeManualText(input.text ?? '');
    if (sanitized.length > MANUAL_OVERRIDE_MAX_CHARS) {
      throw new ValidationError(
        `手动补录文本超出上限（${sanitized.length} / ${MANUAL_OVERRIDE_MAX_CHARS} 字符）`,
      );
    }

    return this.store.withCourseLock(
      courseId,
      `manual_page:${input.sourceId}:p${input.page}`,
      async () => {
        const course = await this.store.loadCourse(courseId);
        if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
        if (course.isDemo) {
          throw new ReadOnlyCourseError('内置示例课为只读课程，不可补录扫描页文字。');
        }
        const src = course.sources.find((s) => s.id === input.sourceId);
        if (!src) throw new NotFoundError(`来源不存在：${input.sourceId}`);
        if (!isCoursewareSourceKind(src.kind))
          throw new ValidationError(`来源 ${src.name} 不是 PDF/PPTX 课件文件`);
        const maxPage = src.pageCount ?? src.pages?.length ?? 0;
        if (maxPage > 0 && input.page > maxPage) {
          throw new ValidationError(`页码 ${input.page} 超出 ${src.name} 总页数 ${maxPage}`);
        }

        if (sanitized.length > 0) {
          await this.store.saveManualPageOverride(courseId, {
            schemaVersion: SCHEMA_VERSION,
            sourceId: src.id,
            page: input.page,
            text: sanitized,
            updatedAt: new Date().toISOString(),
          });
        } else {
          await this.store.deleteManualPageOverride(courseId, src.id, input.page);
        }

        const reconciled = await this.reconcileManualOverrides(courseId);
        const affectedChapterIds = reconciled.chapters
          .filter(
            (c) =>
              c.pdfSourceId === src.id &&
              c.pageStart !== undefined &&
              c.pageEnd !== undefined &&
              input.page >= c.pageStart &&
              input.page <= c.pageEnd,
          )
          .map((c) => c.id);
        const remainingMissingPages = await this.getMissingScanPages(courseId);

        return {
          affectedChapterIds,
          remainingMissingPages,
          course: reconciled.course,
          chapters: reconciled.chapters,
        };
      },
    );
  }

  startBuildJob = async (cid: string, opts?: StartBuildOptions): Promise<Job> => {
    this.assertWritable();
    return this.jobEngine.startBuildJob(cid, opts);
  };

  startBackfillAnswersJob = async (cid: string, opts?: StartBackfillOptions): Promise<Job> => {
    this.assertWritable();
    return this.jobEngine.startBackfillAnswersJob(cid, opts);
  };

  regenerateChapter = async (
    courseId: string,
    chapterId: string,
    opts?: Omit<StartBuildOptions, 'mode' | 'chapterIds'>,
  ): Promise<Job> => {
    this.assertWritable();
    return this.jobEngine.startBuildJob(courseId, {
      ...opts,
      mode: 'full',
      chapterIds: [chapterId],
    });
  };

  getJob = (jid: string, cid?: string): Promise<Job | null> => this.store.loadJob(jid, cid);
  getJobLogs = async (jid: string, cid?: string, limit = 100): Promise<JobLogEntry[]> => {
    const job = await this.store.loadJob(jid, cid);
    return job ? this.store.readJobLogs(job.courseId, job.id, limit) : [];
  };
  listJobs = (cid?: string): Promise<Job[]> => this.store.listJobs(cid);

  /** Inspect currently active (running/queued) jobs and non-stale course locks before graceful shutdown. */
  async getActiveWorkStatus(): Promise<{ activeJobs: Job[]; lockedCourseIds: string[] }> {
    const [jobs, courses] = await Promise.all([this.store.listJobs(), this.store.listCourses()]);
    const activeJobs = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
    const lockedCourseIds: string[] = [];
    for (const c of courses) {
      const lock = await this.store.getActiveCourseLock(c.id);
      if (lock) lockedCourseIds.push(c.id);
    }
    return { activeJobs, lockedCourseIds };
  }
  cancelJob = async (jid: string): Promise<Job> => {
    this.assertWritable();
    return this.jobEngine.cancelJob(jid);
  };
  retryJob = async (jid: string, opts?: ResumeBuildOptions): Promise<Job> => {
    this.assertWritable();
    return this.jobEngine.retryJob(jid, opts);
  };
  resumeJob = async (jid: string, opts?: ResumeBuildOptions): Promise<Job> => {
    this.assertWritable();
    return this.jobEngine.resumeJob(jid, opts);
  };
  resumeInterruptedJobs = (
    opts?: ResumeBuildOptions & { autoResume?: boolean },
  ): Promise<Job[]> => {
    if (this.readOnly) return Promise.resolve([]);
    return this.jobEngine.resumeInterruptedJobs(opts);
  };

  async listBridgeTasks(
    courseId: string,
    options?: ListBridgeTasksOptions,
  ): Promise<BridgeTaskListResult> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError();
    }
    return runListBridgeTasks(
      { store: this.store, configStore: this.configStore },
      courseId,
      options,
    );
  }

  async exportBridgeTask(
    courseId: string,
    taskId: string,
    options?: ExportBridgeTaskOptions,
  ): Promise<BridgeExportedTask> {
    this.assertWritable();
    return runExportBridgeTask(
      { store: this.store, configStore: this.configStore },
      courseId,
      taskId,
      options,
    );
  }

  async importBridgeResult(
    courseId: string,
    taskId: string,
    input: ImportBridgeResultInput,
  ): Promise<BridgeImportResult> {
    this.assertWritable();
    const res = await runImportBridgeResult(
      { store: this.store, configStore: this.configStore },
      courseId,
      taskId,
      input,
    );
    this.dueCountCache.delete(courseId);
    return res;
  }

  async finalizeBridgeCourse(
    courseId: string,
    options?: FinalizeBridgeCourseOptions,
  ): Promise<BridgeFinalizeResult> {
    this.assertWritable();
    const res = await runFinalizeBridgeCourse(
      { store: this.store, configStore: this.configStore },
      courseId,
      options,
    );
    this.dueCountCache.delete(courseId);
    return res;
  }

  async exportCourseBundle(
    courseId: string,
    options?: ExportCourseBundleOptions,
  ): Promise<ExportCourseBundleResult> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError('在线演示模式仅允许导出内置示例课。');
    }
    const effectiveOptions: ExportCourseBundleOptions = this.readOnly
      ? { ...options, includeMastery: false }
      : (options ?? {});
    return exportCourseBundle(this.store, courseId, effectiveOptions);
  }

  async importCourseBundle(
    zipPath: string,
    options?: ImportCourseBundleOptions,
  ): Promise<ImportCourseBundleServiceResult> {
    this.assertWritable();
    const res = await importCourseBundle(this.store, zipPath, options);
    this.invalidateAnalyticsCaches(res.course.id);
    const overview = (await this.getCourseOverview(res.course.id))!;
    return { ...res, overview };
  }

  async exportMarkdown(
    courseId: string,
    opts: { format: 'notes_md' | 'mistakes_md'; chapterId?: string; parentTitle?: string },
  ): Promise<MarkdownExportResult> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const rawChapters = await this.store.loadChapters(courseId);
    const allChapters = applyPdfParentGroups(rawChapters, course.sources);
    const allowedIds = resolveChapterIdsForScope(
      allChapters,
      { chapterId: opts.chapterId, parentTitle: opts.parentTitle },
      course.sources,
    );
    const targetChapters = allowedIds
      ? allChapters.filter((c) => allowedIds.has(c.id))
      : allChapters;

    const safe = course.title.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40) || courseId;
    const scopeTag = opts.chapterId
      ? `_${opts.chapterId}`
      : opts.parentTitle
        ? `_${opts.parentTitle.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 20)}`
        : '';

    if (opts.format === 'mistakes_md') {
      const [questions, masteryRes] = await Promise.all([
        this.getCourseQuestions(courseId, {
          chapterId: opts.chapterId,
          parentTitle: opts.parentTitle,
        }),
        this.getCourseMastery(courseId, {
          chapterId: opts.chapterId,
          parentTitle: opts.parentTitle,
        }),
      ]);
      const markdown = exportMistakeBookToMarkdown({
        course,
        chapters: targetChapters,
        questions,
        masteryMap: masteryRes.items,
      });
      return {
        filename: `${safe}${scopeTag}_错题本.md`,
        format: 'mistakes_md',
        markdown,
        contentType: 'text/markdown; charset=utf-8',
        itemCount: masteryRes.summary.needsReview,
      };
    }

    const notesByChapterId = new Map<string, ChapterNotesJSON>();
    const questionsByChapterId = new Map<string, Question[]>();
    const allQuestions = await this.getCourseQuestions(courseId, {
      chapterId: opts.chapterId,
      parentTitle: opts.parentTitle,
    });
    for (const q of allQuestions) {
      const list = questionsByChapterId.get(q.chapterId) ?? [];
      list.push(q);
      questionsByChapterId.set(q.chapterId, list);
    }
    for (const ch of targetChapters) {
      const n = await this.store.loadChapterNotes(courseId, ch.id);
      if (n) notesByChapterId.set(ch.id, n);
    }
    const markdown = exportCourseNotesToMarkdown({
      course,
      chapters: targetChapters,
      notesByChapterId,
      questionsByChapterId,
    });
    return {
      filename: `${safe}${scopeTag}_课程笔记.md`,
      format: 'notes_md',
      markdown,
      contentType: 'text/markdown; charset=utf-8',
      itemCount: targetChapters.length,
    };
  }

  async exportAnkiCsv(courseId: string, opts?: ExportCsvOptions): Promise<AnkiExportResult> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const format: ExportFormat = opts?.format ?? 'anki-csv';
    const effectiveReviewMode: FlashcardReviewMode =
      opts?.reviewMode ?? (opts?.onlyUnmastered ? 'unmastered' : 'all');
    const cards = await this.getCourseAnkiCards(courseId, {
      ...opts,
      reviewMode: effectiveReviewMode,
    });

    // P3-3: When filtering by reviewMode ('needs_review' | 'unmastered') and 0 cards match,
    // return a clean header-only CSV / XLSX workbook instead of throwing 400.
    if (!cards.length && effectiveReviewMode === 'all') {
      throw new ValidationError(`课程 ${courseId} 尚无已生成的闪卡，请先完成构建。`);
    }

    const chapters =
      opts?.chapterId || format === 'excel-xlsx'
        ? applyPdfParentGroups(await this.store.loadChapters(courseId), course.sources)
        : [];
    const chapterTitle = opts?.chapterId
      ? chapters.find((c) => c.id === opts.chapterId)?.title
      : undefined;
    const deckName = formatAnkiDeckName(course.title, {
      chapterId: opts?.chapterId,
      chapterTitle,
      parentTitle: opts?.parentTitle,
    });

    const safe = course.title.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40) || courseId;
    const scopeTag = opts?.chapterId
      ? `_${opts.chapterId}`
      : opts?.parentTitle
        ? `_${opts.parentTitle.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 20)}`
        : '';

    const isUnfilteredFull =
      !opts?.chapterId &&
      !opts?.parentTitle &&
      !opts?.includeConcepts &&
      effectiveReviewMode === 'all' &&
      !opts?.excludeQuestionIds?.length;
    const shouldWrite =
      !this.readOnly &&
      (opts?.writeFile === true ||
        (opts?.writeFile !== false && format === 'anki-csv' && isUnfilteredFull));

    if (format === 'excel-xlsx') {
      const chapterTitleMap = new Map<string, string>();
      for (const ch of chapters) {
        chapterTitleMap.set(ch.id, formatChapterBreadcrumb(ch));
      }
      const buffer = exportCardsToExcelXlsx(cards, {
        sheetName: '溯记闪卡',
        chapterTitleMap,
      });
      const filename = `${safe}${scopeTag}_excel.xlsx`;
      const outputPath = shouldWrite
        ? await this.store.saveExportFile(courseId, format, buffer)
        : undefined;
      return {
        filename,
        format,
        csv: '',
        buffer,
        contentType: EXCEL_XLSX_MIME,
        cardCount: cards.length,
        outputPath,
      };
    }

    const csv =
      format === 'excel-csv' ? exportCardsToExcelCsv(cards) : exportCardsToAnkiCsv(cards, deckName);
    const extTag = format === 'excel-csv' ? 'excel' : 'anki';
    const filename = `${safe}${scopeTag}_${extTag}.csv`;
    const outputPath = shouldWrite
      ? await this.store.saveExportFile(courseId, format, csv)
      : undefined;
    return {
      filename,
      format,
      csv,
      contentType: 'text/csv; charset=utf-8',
      cardCount: cards.length,
      outputPath,
    };
  }

  // ============================================================================
  // v0.6.0 Sprint Features: Mock Exam, Study Analytics, Global Search & Formulas, Variants
  // ============================================================================

  async generateMockExam(
    courseId: string,
    options: GenerateMockExamOptions = {},
  ): Promise<ExamPaper> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError('在线只读演示模式仅允许访问内置示例课。');
    }
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

    if (options.count !== undefined) {
      if (
        typeof options.count !== 'number' ||
        !Number.isInteger(options.count) ||
        options.count < EXAM_MIN_COUNT ||
        options.count > EXAM_MAX_COUNT
      ) {
        throw new ValidationError(
          `无效抽题数量 count（必须为 ${EXAM_MIN_COUNT}–${EXAM_MAX_COUNT} 之间的整数）`,
        );
      }
    }
    if (options.origin !== undefined) {
      const parsedOrigin = ExamOriginFilterSchema.safeParse(options.origin);
      if (!parsedOrigin.success) {
        throw new ValidationError(
          `无效来源筛选 origin：${String(options.origin)}（允许值：all | book | ai_generated）`,
        );
      }
    }
    if (options.pool !== undefined) {
      const parsedPool = ExamPoolFilterSchema.safeParse(options.pool);
      if (!parsedPool.success) {
        throw new ValidationError(
          `无效题池筛选 pool：${String(options.pool)}（允许值：all | needs_review | due_today | unmarked）`,
        );
      }
    }
    if (options.typeMix !== undefined) {
      const parsedMix = ExamTypeMixSchema.safeParse(options.typeMix);
      if (!parsedMix.success) {
        throw new ValidationError(
          `无效题型配比 typeMix：${parsedMix.error.issues[0]?.message ?? '必须为非负整数且总和在 1–60 之间'}`,
        );
      }
      const mix = parsedMix.data;
      const mixTotal =
        (mix.choice ?? 0) +
        (mix.fill_blank ?? 0) +
        (mix.short_answer ?? 0) +
        (mix.calculation ?? 0);
      if (mixTotal < 1 || mixTotal > EXAM_MAX_COUNT) {
        throw new ValidationError(
          `题型配比 typeMix 总题数必须为 ${EXAM_MIN_COUNT}–${EXAM_MAX_COUNT} 之间的正整数`,
        );
      }
      if (options.count !== undefined && options.count !== mixTotal) {
        throw new ValidationError(
          `参数冲突：同时传入 count (${options.count}) 与 typeMix（总和 ${mixTotal}）时两者必须一致`,
        );
      }
    }
    if (options.pointsByType !== undefined) {
      const parsedPts = ExamPointsByTypeSchema.safeParse(options.pointsByType);
      if (!parsedPts.success) {
        throw new ValidationError(
          `无效分值配置 pointsByType：${parsedPts.error.issues[0]?.message ?? '必须为正数'}`,
        );
      }
    }
    if (options.durationMinutes !== undefined) {
      if (
        typeof options.durationMinutes !== 'number' ||
        !Number.isInteger(options.durationMinutes) ||
        options.durationMinutes < 1 ||
        options.durationMinutes > 360
      ) {
        throw new ValidationError('无效限时 durationMinutes（必须为 1–360 之间的整数分钟）');
      }
    }

    const [rawChapters, questions, masteryRes] = await Promise.all([
      this.store.loadChapters(courseId),
      this.getCourseQuestions(courseId),
      this.getCourseMastery(courseId),
    ]);
    const chapters = applyPdfParentGroups(rawChapters, course.sources);

    const paper = generateMockExamPaper({
      courseId: course.id,
      courseTitle: course.title,
      title: options.title,
      chapters,
      questions,
      masteryMap: masteryRes.items,
      chapterIds: options.chapterIds,
      origin: options.origin,
      pool: options.pool,
      count: options.count,
      typeMix: options.typeMix,
      pointsByType: options.pointsByType,
      durationMinutes: options.durationMinutes,
      seed: options.seed,
      nowMs: options.nowMs,
    });

    if (!this.readOnly) {
      await this.store.saveIssuedExamPaper(courseId, paper);
    }
    return paper;
  }

  async listExamSessions(courseId: string): Promise<ExamSessionRecord[]> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError('在线只读演示模式仅允许查询内置示例课模考记录。');
    }
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    return this.store.loadCourseExamRecords(courseId);
  }

  async deleteExamSession(courseId: string, examId: string): Promise<boolean> {
    this.assertWritable();
    return this.store.withCourseLock(courseId, 'delete_exam', async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      const deleted = await this.store.deleteExamRecord(courseId, examId);
      if (deleted) {
        this.invalidateAnalyticsCaches(courseId);
      }
      return deleted;
    });
  }

  async submitExamSession(
    courseId: string,
    input: SubmitExamSessionInput,
  ): Promise<SubmitExamSessionResult> {
    this.assertWritable();
    const syncMastery = input.syncMastery === true;
    const submissionId = input.submissionId?.trim() || undefined;
    if (submissionId && !/^[a-zA-Z0-9_-]{1,120}$/.test(submissionId)) {
      throw new ValidationError('无效的提交幂等标识 submissionId');
    }

    return this.store.withCourseLock(courseId, 'submit_exam', async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

      const existingExams = await this.store.loadCourseExamRecords(courseId);

      // 1. Idempotency guard: replay exact saved session on retry without inflating exams or SM-2
      if (submissionId) {
        const existingBySub = existingExams.find((e) => e.submissionId === submissionId);
        if (existingBySub) {
          try {
            await this.store.ensureStudyActivityBackfilledFromMastery(courseId);
            const activityEvents = await this.store.loadStudyActivityEvents(courseId);
            const hasExamActivity = activityEvents.some(
              (ev) =>
                ev.kind === 'exam' &&
                (ev.examId === existingBySub.id || ev.id === `act_exam_${existingBySub.id}`),
            );
            if (!hasExamActivity) {
              const examActivity = buildExamStudyActivityEvent(existingBySub);
              if (examActivity) {
                await this.store.appendStudyActivityEvent(courseId, examActivity);
                this.invalidateAnalyticsCaches(courseId);
              }
            }
          } catch (healErr) {
            console.warn(
              `[TraceNote] 幂等重放补写模考活动事件失败（继续返回已存记录）：${
                healErr instanceof Error ? healErr.message : String(healErr)
              }`,
            );
          }
          return {
            record: existingBySub,
            syncedMasteryCount: existingBySub.syncedQuestionIds?.length ?? 0,
            idempotentReplay: true,
          };
        }
      }

      const serverNowMs = Date.now();
      const serverNowIso = new Date(serverNowMs).toISOString();

      // Validate submittedAt clock skew (cannot be > 5 minutes in the future!)
      let effectiveSubmittedIso = serverNowIso;
      if (input.submittedAt !== undefined) {
        const parsedSubMs = parseStrictIsoTimestampMs(input.submittedAt);
        if (parsedSubMs === null) {
          throw new ValidationError('无效交卷时间 submittedAt（必须为带时区的合法 ISO-8601 时间）');
        }
        if (parsedSubMs > serverNowMs + MAX_EXAM_FUTURE_CLOCK_SKEW_MS) {
          throw new ValidationError('交卷时间 submittedAt 不能晚于服务器当前时间');
        }
        effectiveSubmittedIso = new Date(parsedSubMs).toISOString();
      }

      const [rawChapters, questions] = await Promise.all([
        this.store.loadChapters(courseId),
        this.getCourseQuestions(courseId, { includeHidden: true }),
      ]);
      const chapters = applyPdfParentGroups(rawChapters, course.sources);
      const chapterTitleById: Record<string, string> = {};
      for (const ch of chapters) {
        chapterTitleById[ch.id] = formatChapterBreadcrumb(ch);
      }
      const questionById = new Map(questions.map((q) => [q.id, q]));

      // Build unique-only dedupeHash index (refuses ambiguous fallback when multiple questions share a hash)
      const hashCounts = new Map<string, number>();
      for (const q of questions) {
        if (q.dedupeHash) hashCounts.set(q.dedupeHash, (hashCounts.get(q.dedupeHash) ?? 0) + 1);
      }
      const uniqueQuestionByHash = new Map<string, Question>();
      for (const q of questions) {
        if (q.dedupeHash && hashCounts.get(q.dedupeHash) === 1) {
          uniqueQuestionByHash.set(q.dedupeHash, q);
        }
      }

      let finalRecord: ExamSessionRecord;
      if (input.record) {
        if (!input.allowTrustedRecord) {
          throw new ValidationError(
            '禁止直接提交客户端成绩记录，请通过 paperId 与作答 responses 提交由服务端权威判分',
          );
        }
        const explicitId = input.record.id?.trim() || newId('exam');
        const duplicateExisting = existingExams.find((e) => e.id === explicitId);
        if (duplicateExisting) {
          throw new CourseNotesError(
            `模考记录 ID ${explicitId} 已存在，请勿重复提交。`,
            409,
            'EXAM_ALREADY_EXISTS',
          );
        }
        const parsedRecord = ExamSessionRecordSchema.safeParse({
          ...input.record,
          id: explicitId,
          ...(submissionId ? { submissionId } : {}),
          courseId,
          submittedAt: input.submittedAt ? effectiveSubmittedIso : input.record.submittedAt,
          masterySynced: false,
        });
        if (!parsedRecord.success) {
          throw new ValidationError(
            `模考成绩记录格式无效：${parsedRecord.error.issues[0]?.message ?? '校验失败'}`,
          );
        }
        if (
          (parsedRecord.data.pendingReviewCount ?? 0) > 0 ||
          parsedRecord.data.results.some((r) => r.outcome === 'pending_review')
        ) {
          throw new ValidationError('模考记录包含未确认的待复核题，请完成人工判分后再保存');
        }
        finalRecord = parsedRecord.data;
      } else {
        const requestedPaperId = input.paperId?.trim() || input.paper?.id?.trim() || '';
        if (!requestedPaperId && !input.paper) {
          throw new ValidationError('提交模考必须提供试卷编号 paperId（或 paper）与作答 responses');
        }

        const issuedPaper = requestedPaperId
          ? await this.store.loadIssuedExamPaper(courseId, requestedPaperId)
          : null;
        if (input.requireIssuedPaper && !issuedPaper) {
          throw new ValidationError(
            `无效或已过期的试卷编号（${requestedPaperId || '空'}），请重新组卷后再交卷。`,
          );
        }

        let sourcePaper: ExamPaper;
        if (issuedPaper) {
          sourcePaper = issuedPaper;
        } else {
          const parsedClientPaper = ExamPaperSchema.safeParse({
            ...input.paper,
            courseId,
          });
          if (!parsedClientPaper.success) {
            throw new ValidationError(
              `模考试卷格式无效：${parsedClientPaper.error.issues[0]?.message ?? '校验失败'}`,
            );
          }
          sourcePaper = parsedClientPaper.data;
        }

        // Re-hydrate EVERY question from authoritative course question store (NEVER trust client answers/points!)
        const authoritativeQuestions = sourcePaper.questions.map((snap, idx) => {
          const authQ = questionById.get(snap.questionId);
          if (!authQ) {
            throw new ValidationError(`试卷包含不属于本课程或已删除的题目：${snap.questionId}`);
          }
          const authoritativePoints = issuedPaper
            ? snap.points
            : (sourcePaper.config.pointsByType?.[authQ.type] ??
              DEFAULT_EXAM_POINTS_BY_TYPE[authQ.type]);
          return {
            ...snap,
            order: idx + 1,
            questionId: authQ.id,
            chapterId: authQ.chapterId,
            chapterTitle: chapterTitleById[authQ.chapterId] ?? snap.chapterTitle,
            dedupeHash: authQ.dedupeHash,
            type: authQ.type,
            difficulty: authQ.difficulty,
            points: authoritativePoints,
            stem: authQ.stem,
            options: authQ.type === 'choice' && authQ.options ? [...authQ.options] : undefined,
            answer: authQ.answer,
            explanation: authQ.explanation,
            citations: authQ.citations,
          };
        });

        const authoritativePaper: ExamPaper = {
          ...sourcePaper,
          courseId,
          questionCount: authoritativeQuestions.length,
          totalPoints:
            Math.round(authoritativeQuestions.reduce((s, q) => s + q.points, 0) * 100) / 100,
          questions: authoritativeQuestions,
        };

        const graded = gradeExamSubmission(authoritativePaper, input.responses ?? [], {
          startedAt: input.startedAt,
          submittedAt: effectiveSubmittedIso,
          elapsedSec: input.elapsedSec,
          chapterTitleById,
          sessionId: newId('exam'),
          submissionId,
          masterySynced: false,
        });

        // P0 enforcement: subjective / low-confidence pending items MUST be explicitly confirmed before saving
        if (graded.pendingReviewCount > 0) {
          throw new ValidationError(
            `尚有 ${graded.pendingReviewCount} 道主观或待复核题未手动判定，请逐题点击「对 / 半对 / 错」确认后再提交保存。`,
          );
        }
        finalRecord = ExamSessionRecordSchema.parse(graded.record);
      }

      // 2. Sync mastery under the write queue first, then persist exam; rollback reverts ONLY this session's keys inside the write lock.
      let syncedMasteryCount = 0;
      const syncedQuestionIds: string[] = [];
      let masterySummary: MasterySummary | undefined;
      let dueSummary: DueReviewSummary | undefined;

      const rollbackBefore = new Map<string, QuestionMasteryEntry | undefined>();
      const rollbackAfter = new Map<string, QuestionMasteryEntry | null>();
      const parentMap = new Map(chapters.map((c) => [c.id, getChapterParentLabels(c)]));

      if (syncMastery) {
        const reviewNowMs = parseStrictIsoTimestampMs(finalRecord.submittedAt) ?? serverNowMs;
        const effectiveReviewIso = new Date(Math.min(reviewNowMs, serverNowMs)).toISOString();

        const syncRes = await this.store.mutateCourseMastery(
          courseId,
          async ({ readRawMap, appendRecordsAtomic, writeCompacted }) => {
            const { items: rawItems, recordCount } = await readRawMap(parentMap);
            // Build hash index ONCE outside the loop & update incrementally (O(n), NOT O(n^2)!)
            const hashIndex = buildMasteryHashIndex(rawItems);
            const batchRecords: MasteryLogRecord[] = [];
            const seenInExam = new Set<string>();

            for (const item of finalRecord.results) {
              const mappedStatus = mapExamOutcomeToMastery(item.outcome);
              if (!mappedStatus) continue; // unanswered / pending_review -> leave mastery untouched

              const question =
                questionById.get(item.questionId) ??
                (item.dedupeHash ? uniqueQuestionByHash.get(item.dedupeHash) : undefined);
              if (!question || seenInExam.has(question.id)) continue;
              seenInExam.add(question.id);

              const prev = resolveQuestionMastery(question, rawItems, hashIndex);
              // Backdating guard: NEVER allow a backdated exam submission to roll back a newer SM-2 review state!
              const prevAnchorMs =
                parseStrictIsoTimestampMs(prev?.lastReviewedAt) ??
                parseStrictIsoTimestampMs(prev?.updatedAt);
              if (prevAnchorMs !== null && reviewNowMs < prevAnchorMs) {
                continue;
              }

              const sm2 = computeNextReviewState(prev, mappedStatus, effectiveReviewIso);
              const prevAnchorIso = prev?.lastReviewedAt ?? prev?.updatedAt;
              const sm2Preserved =
                Boolean(prev) &&
                prev!.status === mappedStatus &&
                prevAnchorIso === sm2.lastReviewedAt &&
                prev!.nextReviewAt === sm2.nextReviewAt &&
                prev!.easeFactor === sm2.easeFactor &&
                prev!.repetitions === sm2.repetitions &&
                prev!.intervalDays === sm2.intervalDays;
              const sameStatusNotDue =
                Boolean(prev) &&
                prev!.status === mappedStatus &&
                prev!.nextReviewAt !== undefined &&
                !isQuestionDueForReview(prev, Math.min(reviewNowMs, serverNowMs));

              // Skip no-op writes when SM-2 preserved previous state (prevents log inflation & false attempts)
              if (sm2Preserved) {
                continue;
              }

              const nextAttempts = sameStatusNotDue
                ? (prev?.attempts ?? 1)
                : (prev?.attempts ?? 0) + 1;

              const entry: QuestionMasteryEntry = {
                questionId: question.id,
                chapterId: question.chapterId,
                dedupeHash: question.dedupeHash,
                status: mappedStatus,
                ...(mappedStatus !== 'mastered' && prev?.mistakeTag
                  ? { mistakeTag: prev.mistakeTag }
                  : {}),
                attempts: nextAttempts,
                lastAnswer:
                  item.userAnswer !== undefined ? item.userAnswer.slice(0, 500) : prev?.lastAnswer,
                updatedAt: serverNowIso,
                ...sm2,
              };

              const touchedKeys =
                prev && prev.questionId !== question.id
                  ? [question.id, prev.questionId]
                  : [question.id];
              for (const key of touchedKeys) {
                if (!rollbackBefore.has(key)) {
                  rollbackBefore.set(key, rawItems[key] ? { ...rawItems[key] } : undefined);
                }
              }

              batchRecords.push({
                op: 'set',
                questionId: question.id,
                chapterId: question.chapterId,
                sourceExamId: finalRecord.id,
                entry,
                at: effectiveReviewIso,
              });
              syncedMasteryCount++;
              syncedQuestionIds.push(question.id);
              rawItems[question.id] = entry;
              if (entry.dedupeHash) {
                hashIndex.set(entry.dedupeHash, entry);
              }

              if (prev && prev.questionId !== question.id) {
                batchRecords.push({
                  op: 'delete',
                  questionId: prev.questionId,
                  chapterId: prev.chapterId,
                  sourceExamId: finalRecord.id,
                  at: effectiveReviewIso,
                });
                delete rawItems[prev.questionId];
              }

              for (const key of touchedKeys) {
                rollbackAfter.set(key, rawItems[key] ? { ...rawItems[key] } : null);
              }
            }

            if (batchRecords.length > 0) {
              await this.store.ensureStudyActivityBackfilledFromMastery(courseId);
              await appendRecordsAtomic(batchRecords);
              if (recordCount + batchRecords.length >= 400) {
                await writeCompacted(rawItems);
              }
            }

            const finalHashIndex = buildMasteryHashIndex(rawItems);
            const boundItems: Record<string, QuestionMasteryEntry> = {};
            for (const q of questions) {
              const hit = resolveQuestionMastery(q, rawItems, finalHashIndex);
              if (hit) {
                boundItems[q.id] = { ...hit, questionId: q.id, chapterId: q.chapterId };
              }
            }
            return {
              summary: summarizeMastery(questions, boundItems),
              dueSummary: computeDueReviewSummary(questions, boundItems, serverNowMs),
            };
          },
        );
        masterySummary = syncRes.summary;
        dueSummary = syncRes.dueSummary;
      }

      const persistedRecord: ExamSessionRecord = ExamSessionRecordSchema.parse({
        ...finalRecord,
        masterySynced: syncMastery,
        ...(syncedQuestionIds.length > 0 ? { syncedQuestionIds } : {}),
      });

      try {
        await this.store.appendExamRecord(courseId, persistedRecord);
      } catch (err) {
        // Compensate ONLY keys written by this session inside the mastery write queue so concurrent unrelated writes survive.
        if (rollbackAfter.size > 0) {
          try {
            await this.store.mutateCourseMastery(
              courseId,
              async ({ readRawMap, appendRecordsAtomic }) => {
                const { items: currentItems } = await readRawMap(parentMap);
                const rollbackRecords: MasteryLogRecord[] = [];
                const atIso = new Date().toISOString();
                for (const [key, afterEntry] of rollbackAfter) {
                  const current = currentItems[key];
                  const stillOurs =
                    afterEntry === null
                      ? current === undefined
                      : Boolean(current) &&
                        current!.updatedAt === afterEntry.updatedAt &&
                        current!.lastReviewedAt === afterEntry.lastReviewedAt &&
                        current!.status === afterEntry.status &&
                        current!.attempts === afterEntry.attempts &&
                        (current!.mistakeTag ?? undefined) ===
                          (afterEntry.mistakeTag ?? undefined) &&
                        (current!.lastAnswer ?? undefined) ===
                          (afterEntry.lastAnswer ?? undefined) &&
                        current!.intervalDays === afterEntry.intervalDays &&
                        current!.easeFactor === afterEntry.easeFactor &&
                        current!.repetitions === afterEntry.repetitions &&
                        current!.nextReviewAt === afterEntry.nextReviewAt;
                  if (!stillOurs) continue;

                  const beforeEntry = rollbackBefore.get(key);
                  if (beforeEntry) {
                    rollbackRecords.push({
                      op: 'set',
                      questionId: beforeEntry.questionId,
                      chapterId: beforeEntry.chapterId,
                      entry: beforeEntry,
                      at: atIso,
                    });
                    currentItems[key] = beforeEntry;
                  } else {
                    rollbackRecords.push({
                      op: 'delete',
                      questionId: key,
                      ...(afterEntry?.chapterId ? { chapterId: afterEntry.chapterId } : {}),
                      at: atIso,
                    });
                    delete currentItems[key];
                  }
                }
                if (rollbackRecords.length > 0) {
                  await appendRecordsAtomic(rollbackRecords);
                }
              },
            );
          } catch (rollbackErr) {
            console.warn(
              `[TraceNote] 模考落盘失败后回滚 mastery 异常：${
                rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
              }`,
            );
          }
        }
        throw err;
      }

      // Activity append is non-fatal: exams.jsonl is already durable and analytics compensates uncovered exams.
      try {
        await this.store.ensureStudyActivityBackfilledFromMastery(courseId);
        const examActivity = buildExamStudyActivityEvent(persistedRecord);
        if (examActivity) {
          await this.store.appendStudyActivityEvent(courseId, examActivity);
        }
      } catch (activityErr) {
        console.warn(
          `[TraceNote] 模考活动事件追加失败（exams.jsonl 已落盘，统计层自动补偿）：${
            activityErr instanceof Error ? activityErr.message : String(activityErr)
          }`,
        );
      }

      this.invalidateAnalyticsCaches(courseId);
      return {
        record: persistedRecord,
        syncedMasteryCount,
        ...(masterySummary ? { masterySummary } : {}),
        ...(dueSummary ? { dueSummary } : {}),
      };
    });
  }

  async getCourseStudyAnalytics(
    courseId: string,
    opts: StudyAnalyticsQueryOptions = {},
  ): Promise<CourseStudyAnalytics> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError('在线只读演示模式仅允许查看内置示例课学习统计。');
    }
    if (
      opts.timeZone !== undefined &&
      opts.timeZone.trim() !== '' &&
      !isValidIanaTimeZone(opts.timeZone)
    ) {
      throw new ValidationError(`无效时区标识 timeZone："${opts.timeZone}"`);
    }
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

    const [rawChapters, questions, rawMasteryLogs, examRecords, activityEvents] = await Promise.all(
      [
        this.store.loadChapters(courseId),
        this.getCourseQuestions(courseId),
        this.store.loadRawMasteryLogRecordsLenient(courseId),
        this.store.loadCourseExamRecords(courseId),
        this.store.loadStudyActivityEvents(courseId),
      ],
    );
    const chapters = applyPdfParentGroups(rawChapters, course.sources);
    const parentMap = new Map(chapters.map((c) => [c.id, getChapterParentLabels(c)]));
    const masteryData = await this.store.loadCourseMasteryMap(courseId, parentMap);

    return computeStudyAnalytics({
      chapters,
      questions,
      masteryRecords: rawMasteryLogs,
      ...(activityEvents.length > 0 ? { activityEvents } : {}),
      currentMasteryMap: masteryData.items,
      examRecords,
      days: opts.days,
      nowMs: opts.nowMs,
      timeZone: opts.timeZone,
      tzOffsetMinutes: opts.tzOffsetMinutes,
    });
  }

  async getGlobalStudyAnalytics(
    opts: StudyAnalyticsQueryOptions = {},
  ): Promise<GlobalStudyAnalytics> {
    if (
      opts.timeZone !== undefined &&
      opts.timeZone.trim() !== '' &&
      !isValidIanaTimeZone(opts.timeZone)
    ) {
      throw new ValidationError(`无效时区标识 timeZone："${opts.timeZone}"`);
    }
    const useOverallCache = opts.nowMs === undefined;
    const overallCacheKey = `${this.readOnly ? 'ro' : 'rw'}:${opts.days ?? 84}:${opts.timeZone ?? ''}:${opts.tzOffsetMinutes ?? ''}`;
    if (useOverallCache) {
      const hit = this.globalAnalyticsOverallCache.get(overallCacheKey);
      if (hit && hit.expiresAtMs > Date.now()) {
        return hit.result;
      }
    }

    const nowMs = opts.nowMs ?? Date.now();
    const allCourses = await this.store.listCourses();
    const targetCourses = this.readOnly
      ? allCourses.filter((c) => c.id === DEMO_COURSE_ID || c.isDemo)
      : allCourses;

    const inputs: CourseActivitySummaryInput[] = await mapLimit(
      targetCourses,
      FILE_IO_CONCURRENCY_LIMIT,
      async (course) => {
        const [mStat, eStat, aStat] = await Promise.all([
          fs.stat(this.store.masteryPath(course.id)).catch(() => null),
          fs.stat(this.store.examsPath(course.id)).catch(() => null),
          fs.stat(this.store.studyActivityPath(course.id)).catch(() => null),
        ]);
        const mTag = mStat?.isFile() ? `${mStat.mtimeMs}:${mStat.ctimeMs}:${mStat.size}` : '0';
        const eTag = eStat?.isFile() ? `${eStat.mtimeMs}:${eStat.ctimeMs}:${eStat.size}` : '0';
        const aTag = aStat?.isFile() ? `${aStat.mtimeMs}:${aStat.ctimeMs}:${aStat.size}` : '0';
        const fingerprint = `${mTag}|${eTag}|${aTag}`;

        const hasAnyFile =
          (mStat?.isFile() && mStat.size > 0) ||
          (eStat?.isFile() && eStat.size > 0) ||
          (aStat?.isFile() && aStat.size > 0);
        if (!hasAnyFile) {
          this.globalAnalyticsCache.delete(course.id);
          return {
            courseId: course.id,
            courseTitle: course.title,
            events: [],
            examScores: [],
            dueReviewCount: 0,
          };
        }

        let cached = this.globalAnalyticsCache.get(course.id);
        if (!cached || cached.fingerprint !== fingerprint) {
          const [rawMasteryLogs, examRecords, activityEvents] = await Promise.all([
            mStat?.isFile() && mStat.size > 0
              ? this.store.loadRawMasteryLogRecordsLenient(course.id)
              : Promise.resolve([]),
            eStat?.isFile() && eStat.size > 0
              ? this.store.loadCourseExamRecords(course.id)
              : Promise.resolve([]),
            aStat?.isFile() && aStat.size > 0
              ? this.store.loadStudyActivityEvents(course.id)
              : Promise.resolve([]),
          ]);
          const events = extractCourseActivityEvents(
            rawMasteryLogs,
            examRecords,
            activityEvents.length > 0 ? activityEvents : undefined,
          );
          const examScores = examRecords
            .filter((e) => e.totalQuestions > 0 && e.answeredCount > 0)
            .map((e) => e.scorePercent);
          cached = { fingerprint, events, examScores };
          this.setGlobalAnalyticsCourseCache(course.id, cached);
        } else {
          // Refresh LRU order on cache hit
          this.setGlobalAnalyticsCourseCache(course.id, cached);
        }

        const dueReviewCount = this.readOnly
          ? 0
          : await this.getCourseDueReviewCount(course.id, nowMs).catch(() => 0);

        return {
          courseId: course.id,
          courseTitle: course.title,
          events: cached.events,
          examScores: cached.examScores,
          dueReviewCount,
        };
      },
    );

    const result = aggregateGlobalStudyAnalytics({
      courses: inputs,
      days: opts.days,
      nowMs,
      timeZone: opts.timeZone,
      tzOffsetMinutes: opts.tzOffsetMinutes,
    });
    if (useOverallCache) {
      if (this.globalAnalyticsOverallCache.size >= 32) {
        this.globalAnalyticsOverallCache.clear();
      }
      this.globalAnalyticsOverallCache.set(overallCacheKey, {
        expiresAtMs: Date.now() + GLOBAL_ANALYTICS_OVERALL_TTL_MS,
        result,
      });
    }
    return result;
  }

  async searchCourse(
    courseId: string,
    query: string,
    opts?: { kinds?: CourseSearchEntityKind[]; limit?: number },
  ): Promise<CourseSearchResult> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError('在线只读演示模式仅允许检索内置示例课内容。');
    }
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

    const fingerprint = await this.computeSearchIndexFingerprint(courseId);
    const cached = this.courseSearchIndexCache.get(courseId);
    let index: CourseGlobalIndex;

    if (cached && cached.fingerprint === fingerprint) {
      this.setSearchIndexCache(courseId, cached);
      index = cached.index;
    } else {
      const [rawChapters, questions] = await Promise.all([
        this.store.loadChapters(courseId),
        this.getCourseQuestions(courseId),
      ]);
      const chapters = applyPdfParentGroups(rawChapters, course.sources);
      const notesPairs = await mapLimit(
        chapters,
        FILE_IO_CONCURRENCY_LIMIT,
        async (ch) => [ch.id, await this.store.loadChapterNotes(courseId, ch.id)] as const,
      );
      const notesByChapterId = new Map<string, ChapterNotesJSON>();
      for (const [chId, note] of notesPairs) {
        if (note) notesByChapterId.set(chId, note);
      }

      index = buildCourseGlobalIndex({
        courseId: course.id,
        chapters,
        notesByChapterId,
        questions,
      });
      this.setSearchIndexCache(courseId, { fingerprint, index });
    }
    return searchCourseGlobal(index, query, opts);
  }

  async getCourseFormulaHandbook(courseId: string): Promise<CourseFormulaHandbookResult> {
    if (this.readOnly && courseId !== DEMO_COURSE_ID) {
      throw new ReadOnlyDemoError('在线只读演示模式仅允许查看内置示例课公式速查总表。');
    }
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

    const rawChapters = await this.store.loadChapters(courseId);
    const chapters = applyPdfParentGroups(rawChapters, course.sources);
    const notesPairs = await mapLimit(
      chapters,
      FILE_IO_CONCURRENCY_LIMIT,
      async (ch) => [ch.id, await this.store.loadChapterNotes(courseId, ch.id)] as const,
    );
    const notesByChapterId = new Map<string, ChapterNotesJSON>();
    for (const [chId, note] of notesPairs) {
      if (note) notesByChapterId.set(chId, note);
    }

    return {
      courseId: course.id,
      courseTitle: course.title,
      handbook: collectCourseFormulaHandbook(chapters, notesByChapterId),
    };
  }

  async exportCourseFormulaHandbookMarkdown(
    courseId: string,
  ): Promise<FormulaHandbookMarkdownResult> {
    const { courseTitle, handbook } = await this.getCourseFormulaHandbook(courseId);
    const markdown = exportFormulaHandbookMarkdown({ courseTitle, handbook });
    const safe = courseTitle.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40) || courseId;
    return {
      filename: `${safe}_公式速查手账.md`,
      markdown,
      contentType: 'text/markdown; charset=utf-8',
      formulaCount: handbook.totalUniqueFormulas,
    };
  }

  async generateQuestionVariants(
    courseId: string,
    questionId: string,
    options: GenerateQuestionVariantsOptions = {},
  ): Promise<GenerateQuestionVariantsServiceResult> {
    this.assertWritable();
    if (options.count !== undefined) {
      if (
        typeof options.count !== 'number' ||
        !Number.isInteger(options.count) ||
        options.count < 1 ||
        options.count > 3
      ) {
        throw new ValidationError('变式题数量 count 仅支持 1–3 之间的整数');
      }
    }
    const count: QuestionVariantCount = options.count ?? 2;

    return this.store.withCourseLock(courseId, `question_variant:${questionId}`, async () => {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      if (course.isDemo) {
        throw new ReadOnlyCourseError('内置示例课为只读课程，不可生成错题变式强化题。');
      }

      const [chapters, allQuestions, config] = await Promise.all([
        this.store.loadChapters(courseId),
        this.getCourseQuestions(courseId),
        this.configStore.load(),
      ]);
      const sourceQuestion = allQuestions.find((q) => q.id === questionId);
      if (!sourceQuestion) throw new NotFoundError(`题目不存在：${questionId}`);
      if (sourceQuestion.variantOfQuestionId) {
        throw new ValidationError(
          `题目 ${sourceQuestion.id} 本身已是变式题（源自 ${sourceQuestion.variantOfLabel ?? sourceQuestion.variantOfQuestionId}），请回到原题卡片发起变式强化，避免链式重复出题。`,
        );
      }
      const chapter = chapters.find((c) => c.id === sourceQuestion.chapterId);
      if (!chapter) throw new NotFoundError(`章节不存在：${sourceQuestion.chapterId}`);

      const { segMap, verifiedPages } = await this.loadHydratedCourseSegments(course);
      const providers = createProviders(config, {
        useMock: options.useMock,
        mockOptions: options.mockOptions,
      });

      const chapterExisting = await this.getCourseQuestions(courseId, {
        chapterId: chapter.id,
        includeHidden: true,
      });
      const res = await generateQuestionVariantsWithLLM({
        courseId,
        chapter,
        sourceQuestion,
        modality: course.modality,
        pureTextMode: providers.vlm === null,
        vlmVerifiedPages: verifiedPages,
        sources: course.sources,
        segmentMap: segMap,
        existingQuestions: chapterExisting,
        llm: providers.llm,
        jsonMode: providers.jsonMode,
        maxOutputTokens: providers.maxOutputTokens,
        count,
      });

      if (res.added.length > 0) {
        const prevExtra = await this.store.loadChapterExtraQuestions(courseId, chapter.id);
        await this.store.saveChapterExtraQuestions(courseId, {
          schemaVersion: SCHEMA_VERSION,
          courseId,
          chapterId: chapter.id,
          updatedAt: new Date().toISOString(),
          questions: [...(prevExtra?.questions ?? []), ...res.added],
        });
        await this.refreshAnkiCardsAndCourseStats(courseId);
        this.invalidateSearchIndexCache(courseId);
      }

      const totalInChapter = (await this.getCourseQuestions(courseId, { chapterId: chapter.id }))
        .length;
      return {
        sourceQuestionId: sourceQuestion.id,
        chapterId: chapter.id,
        added: res.added,
        totalInChapter,
        droppedDuplicates: res.droppedDuplicates,
        usage: res.usage,
      };
    });
  }
}
