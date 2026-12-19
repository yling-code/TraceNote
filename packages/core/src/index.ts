export * from './shared.js';
export {
  CourseNotesService,
  MAX_STEM_IMAGES_PER_QUESTION,
  type AnkiExportResult,
  type AnkiFilterOptions,
  type AppendSourcesInput,
  type AppendSourcesResult,
  type AskQuestionTutorInput,
  type AskQuestionTutorResult,
  type ChapterDetail,
  type ChapterSummary,
  type CourseNotesServiceOptions,
  type CourseOverview,
  type CreateCourseInput,
  type CreateSourceFileInput,
  type ExportCsvOptions,
  type GenerateMoreQuestionsOptions,
  type GenerateMoreQuestionsServiceResult,
  type ImportCourseBundleServiceResult,
  type IngestResult,
  type MarkdownExportResult,
  type MissingScanPageInfo,
  type QuestionFilterOptions,
  type QuestionImageTarget,
  type SaveManualPageTextResult,
  type SaveQuestionImageResult,
  type SolveQuestionOptions,
  type SolveQuestionServiceResult,
  type SourceModeUpdateInput,
  type UpdateQuestionOverrideInput,
} from './service.js';
export {
  FSStore,
  CourseNotesError,
  CourseLockedError,
  NotFoundError,
  ValidationError,
  UpstreamProviderError,
  ReadOnlyCourseError,
  ReadOnlyDemoError,
  SAFE_QUESTION_IMAGE_ID_RE,
  assertSafeQuestionImageId,
  applyQuestionOverride,
  applyQuestionOverrides,
  buildQuestionOverrideHashIndex,
  sanitizeRawFilename,
  sha256File,
  sha256Hex,
  newId,
  writeFileAtomic,
} from './storage/fs-store.js';
export { findWorkspaceRoot, loadRootEnvOnce, resolveDefaultDataDir } from './storage/env.js';
export { ConfigStore, resolveEffectiveLlm, resolveEffectiveVlm } from './storage/config-store.js';
export {
  DEFAULT_MAX_JSON_ENTRY_BYTES,
  exportCourseBundle,
  importCourseBundle,
  resolveCourseBundleLimits,
  type CourseBundleLimits,
  type ExportCourseBundleOptions,
  type ExportCourseBundleResult,
  type ImportCourseBundleOptions,
  type ImportCourseBundleResult,
  type ImportCourseBundleStats,
} from './storage/course-bundle.js';
export {
  DEFAULT_ZIP_MAX_ENTRIES,
  DEFAULT_ZIP_MAX_ENTRY_BYTES,
  DEFAULT_ZIP_MAX_TOTAL_BYTES,
  MAX_ZIP32_ENTRIES,
  MAX_ZIP32_SIZE_OR_OFFSET,
  crc32Buffer,
  crc32Update,
  openZipArchive,
  toDosDateTime,
  validateZipEntryPath,
  writeZipArchiveToFile,
  type ZipArchiveReader,
  type ZipEntryMeta,
  type ZipReadLimits,
  type ZipWriteEntry,
} from './utils/zip-archive.js';
export { parsePdfFile, resolvePdfjsAssetUrls, type ParsedPdfResult } from './parsers/pdf-parser.js';
export {
  checkPdftoppmAvailable,
  isAllowedPdftoppmBinary,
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
  BRIDGE_HASH_MODEL,
  computeVlmPageInputHash,
  evaluateExerciseChapterCache,
  isBridgeProvidedArtifact,
  isLectureChapterCacheValid,
  isVlmPageArtifactValid,
  resolveEffectiveExerciseBatchSize,
  type ExerciseChapterCacheEvaluation,
} from './pipeline/cache-validity.js';
export {
  BRIDGE_EXERCISE_BATCH_CHAR_BUDGET,
  BRIDGE_EXERCISE_CONCISE_THRESHOLD,
  BRIDGE_LECTURE_CHAR_BUDGET,
  DEFAULT_BRIDGE_PROVIDER_LABEL,
  assertSafeBridgeTargetPath,
  canonicalizePathWithAncestors,
  exportBridgeTask,
  finalizeBridgeCourse,
  importBridgeResult,
  isPathSameOrInside,
  listBridgeTasks,
  parseBridgeTaskId,
  type BridgeBudgetSplitItem,
  type BridgeContextBudget,
  type BridgeEngineDeps,
  type BridgeExportedTask,
  type BridgeFinalizeResult,
  type BridgeImportResult,
  type BridgeTaskItem,
  type BridgeTaskListResult,
  type BridgeTaskSummary,
  type ExportBridgeTaskOptions,
  type FinalizeBridgeCourseOptions,
  type ImportBridgeResultInput,
  type ListBridgeTasksOptions,
  type ParsedBridgeTaskId,
} from './pipeline/agent-bridge.js';
export {
  EXERCISE_EXTRACT_ONLY_SYSTEM_PROMPT,
  EXERCISE_MULTIPAGE_SATURATION_ANSWERS,
  EXERCISE_MULTIPAGE_SATURATION_QUESTIONS,
  EXERCISE_SYSTEM_PROMPT,
  assembleExerciseChapter,
  buildExerciseBatchPrompt,
  computeExerciseBatchInputHash,
  computeExerciseChapterInputHash,
  extractExerciseBatch,
  materializeExerciseBatchOutput,
  normalizeExerciseBatchSize,
  resolveEffectiveExerciseSolveMode,
  splitDenseExercisePageText,
  splitExercisePageIntoProblemChunks,
  splitExercisePagesIntoBatches,
  type ExerciseBatchSpec,
  type ExerciseProgressReporter,
  type ExerciseSubPageCache,
  type ExerciseSubPageCacheEntry,
  type ParsedExerciseBatchPayload,
} from './pipeline/exercise-extractor.js';
export {
  buildOutlineChapterMap,
  extractAnswerKeyEntriesFromPages,
  extractChapterNumberFromHeading,
  extractLeadingProblemNumberFromStem,
  matchAndBackfillQuestions,
  parseChineseOrArabicNumber,
  parseProblemNumber,
  splitAnswerAndExplanation,
  type AnswerKeyPageInput,
  type BackfillMatchResult,
  type BackfillTargetQuestion,
  type ExtractedAnswerKeyEntry,
  type ParsedProblemNumber,
} from './pipeline/answer-key-extractor.js';
export {
  DIAGRAM_ONLY_SYSTEM_PROMPT,
  TEXT_SOLVE_SYSTEM_PROMPT,
  buildDiagramOnlyPrompt,
  buildQuestionPromptBody,
  extractExplicitPlainTextAnswer,
  extractValidatedDiagram,
  solveSingleQuestion,
  type PdfPageRenderTarget,
  type QuestionSolveMode,
  type SolveSingleQuestionParams,
  type SolveSingleQuestionResult,
} from './pipeline/question-solver.js';
export {
  TUTOR_DEFAULT_MAX_INPUT_TOKENS,
  TUTOR_MAX_ANSWER_CHARS,
  TUTOR_MAX_EXPLANATION_CHARS,
  TUTOR_MAX_HISTORY_ITEM_CHARS,
  TUTOR_MAX_HISTORY_MESSAGES,
  TUTOR_MAX_HISTORY_ROUNDS,
  TUTOR_MAX_MESSAGE_CHARS,
  TUTOR_MAX_OPTIONS_CHARS,
  TUTOR_MAX_PAGE_CONTEXT_CHARS,
  TUTOR_MAX_STEM_CHARS,
  TUTOR_MAX_USER_NOTE_CHARS,
  askSingleQuestionTutor,
  buildQuestionTutorPrompt,
  buildTutorSystemPrompt,
  estimateTutorTokens,
  sanitizeTutorHistory,
  sanitizeTutorMessage,
  signTutorTurn,
  stripSavedTutorBlocksFromNote,
  truncateMathSafe,
  verifyTutorTurnSignature,
  type AskSingleQuestionTutorParams,
  type AskSingleQuestionTutorResult,
  type SanitizeTutorHistoryOptions,
  type TutorPageContextChunk,
} from './pipeline/question-tutor.js';
export {
  MINIMAL_1X1_PNG_BASE64,
  MINIMAL_VLM_PING_PNG_BASE64,
  testModelConnection,
  type ModelConnectionTestInput,
  type ModelConnectionTestResult,
} from './providers/connection-test.js';
export {
  generateMoreChapterQuestions,
  type GenerateMoreQuestionsResult,
  type MoreQuestionsFocus,
} from './pipeline/question-generator.js';
export {
  detectSuspiciousVlmSolving,
  hydrateSegmentText,
  type HydratedSegmentResult,
} from './pipeline/segment-hydrator.js';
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
  LECTURE_CHAPTER_SYSTEM_PROMPT,
  buildLectureChapterUserPrompt,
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
export {
  JobEngine,
  type ResumeBuildOptions,
  type StartBackfillOptions,
  type StartBuildOptions,
} from './engine/job-engine.js';
export {
  buildSyntheticPdf,
  type BuildPdfInput,
  type PdfBookmarkSpec,
  type PdfLineSpec,
  type PdfPageSpec,
} from './demo/pdf-builder.js';
export { seedDemoCourseIfNeeded } from './demo/seed-demo.js';
