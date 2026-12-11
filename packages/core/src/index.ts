export * from './shared.js';
export {
  CourseNotesService,
  type AnkiExportResult,
  type AnkiFilterOptions,
  type AppendSourcesInput,
  type AppendSourcesResult,
  type ChapterDetail,
  type ChapterSummary,
  type CourseNotesServiceOptions,
  type CourseOverview,
  type CreateCourseInput,
  type CreateSourceFileInput,
  type ExportCsvOptions,
  type GenerateMoreQuestionsOptions,
  type GenerateMoreQuestionsServiceResult,
  type IngestResult,
  type MissingScanPageInfo,
  type QuestionFilterOptions,
  type SaveManualPageTextResult,
  type SourceModeUpdateInput,
} from './service.js';
export {
  FSStore,
  CourseNotesError,
  CourseLockedError,
  NotFoundError,
  ValidationError,
  ReadOnlyCourseError,
  ReadOnlyDemoError,
  sha256Hex,
  newId,
} from './storage/fs-store.js';
export { findWorkspaceRoot, loadRootEnvOnce, resolveDefaultDataDir } from './storage/env.js';
export { ConfigStore, resolveEffectiveLlm, resolveEffectiveVlm } from './storage/config-store.js';
export { parsePdfFile, resolvePdfjsAssetUrls, type ParsedPdfResult } from './parsers/pdf-parser.js';
export {
  checkPdftoppmAvailable,
  renderPdfPageToPng,
  PdftoppmMissingError,
} from './parsers/pdf-vlm.js';
export { parseTextContent, type ParsedTextResult } from './parsers/text-parser.js';
export { chapterizeCourse } from './pipeline/chapterer.js';
export {
  analyzeExercisePage,
  classifySourceExercisePages,
  type PageExerciseSignal,
} from './pipeline/exercise-detector.js';
export {
  EXERCISE_MULTIPAGE_SATURATION_ANSWERS,
  EXERCISE_MULTIPAGE_SATURATION_QUESTIONS,
  assembleExerciseChapter,
  computeExerciseBatchInputHash,
  computeExerciseChapterInputHash,
  extractExerciseBatch,
  normalizeExerciseBatchSize,
  splitDenseExercisePageText,
  splitExercisePagesIntoBatches,
  type ExerciseBatchSpec,
  type ExerciseSubPageCache,
  type ExerciseSubPageCacheEntry,
} from './pipeline/exercise-extractor.js';
export {
  generateMoreChapterQuestions,
  type GenerateMoreQuestionsResult,
  type MoreQuestionsFocus,
} from './pipeline/question-generator.js';
export { hydrateSegmentText, type HydratedSegmentResult } from './pipeline/segment-hydrator.js';
export { alignChaptersWithTranscripts } from './pipeline/aligner.js';
export {
  estimateCourseCost,
  selectTrialChapters,
  type EstimateOptions,
} from './pipeline/estimator.js';
export {
  buildChapterRefContext,
  expandAndValidateRefs,
  validateSupplements,
} from './pipeline/citation-validator.js';
export {
  computeChapterInputHash,
  generateChapterArtifacts,
  materializeChapterOutput,
} from './pipeline/chapter-generator.js';
export {
  computeQuestionDedupeHash,
  deduplicateQuestions,
  filterNewUniqueQuestions,
  mergeExerciseBatchQuestions,
} from './pipeline/question-deduper.js';
export {
  buildAnkiCards,
  exportCardsToAnkiCsv,
  exportCardsToExcelCsv,
  exportCardsToExcelXlsx,
  type BuildAnkiCardsParams,
} from './pipeline/anki-builder.js';
export { OpenAICompatProvider } from './providers/openai-compat.js';
export {
  MockProvider,
  type MockCallLedgerEntry,
  type MockProviderOptions,
} from './providers/mock-provider.js';
export { createProviders, type ProviderBundle } from './providers/factory.js';
export type {
  LLMProvider,
  VLMProvider,
  TextCompletionRequest,
  TextCompletionResponse,
  VisionOcrRequest,
  VisionOcrResponse,
} from './providers/types.js';
export { JobEngine, type ResumeBuildOptions, type StartBuildOptions } from './engine/job-engine.js';
export {
  buildSyntheticPdf,
  type BuildPdfInput,
  type PdfBookmarkSpec,
  type PdfLineSpec,
  type PdfPageSpec,
} from './demo/pdf-builder.js';
export { seedDemoCourseIfNeeded } from './demo/seed-demo.js';
