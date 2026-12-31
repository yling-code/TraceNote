import { z } from 'zod';
import { sanitizeDiagramSvg } from '../utils/diagram-utils.js';
import { CHAPTER_LIMITS, SCHEMA_VERSION } from './constants.js';

export const CurrencySchema = z.enum(['CNY', 'USD']);
export const ProviderPresetSchema = z.enum(['deepseek', 'qwen', 'gemini', 'openai', 'custom']);
export const CourseModalitySchema = z.enum(['pdf_only', 'transcript_only', 'mixed']);
export const CourseStatusSchema = z.enum([
  'draft',
  'ingesting',
  'estimated',
  'building',
  'partial',
  'ready',
  'failed',
]);
export const SourceKindSchema = z.enum(['pdf', 'pptx', 'srt', 'vtt', 'md', 'txt', 'pasted_text']);
export const SourceContentModeSchema = z.enum(['auto', 'lecture', 'exercise', 'answer_key']);
export const ChapterKindSchema = z.enum(['lecture', 'exercise']);
export const MasteryStatusSchema = z.enum(['mastered', 'review', 'wrong']);
export const MistakeTagSchema = z.enum([
  'concept',
  'formula',
  'calculation',
  'diagram',
  'approach',
]);
export const ExportFormatSchema = z.enum([
  'anki-csv',
  'excel-csv',
  'excel-xlsx',
  'notes_md',
  'mistakes_md',
]);
export const ExerciseSolveModeSchema = z.enum(['auto', 'extract_only', 'solve_all']);
export const BridgeTaskKindSchema = z.enum([
  'vlm_page',
  'lecture_chapter',
  'exercise_batch',
  'question_solve',
  'question_variant',
]);
export const BridgeQuestionSolveModeSchema = z.enum(['solve', 'diagram_only']);
export const DiagramKindSchema = z.enum(['mermaid', 'svg']);
export const QuestionAnswerStatusSchema = z.enum([
  'official',
  'inferred',
  'user_edited',
  'pending',
]);
export const QuestionSolvedBySchema = z.enum(['vision', 'text']);
export const PageRangeSchema = z
  .object({
    start: z.number().int().positive(),
    end: z.number().int().positive(),
  })
  .refine((r) => r.start <= r.end, { message: '页码区间起始页不能大于结束页' });
export const PageKindSchema = z.enum(['text', 'scanned', 'formula_dense']);
export const CitationKindSchema = z.enum(['pdf', 'pptx', 'transcript', 'text', 'inferred']);
export const ConfidenceLevelSchema = z.enum(['high', 'medium', 'low']);
export const QuestionTypeSchema = z.enum(['choice', 'fill_blank', 'short_answer', 'calculation']);
export const DifficultyLevelSchema = z.enum(['easy', 'medium', 'hard']);
export const JobTypeSchema = z.enum(['ingest', 'build', 'backfill_answers']);
export const JobStageSchema = z.enum([
  'parse',
  'chapterize',
  'align',
  'estimate',
  'vlm_ocr',
  'generate_chapters',
  'backfill_answers',
  'build_anki',
]);
export const JobStatusSchema = z.enum([
  'queued',
  'running',
  'interrupted',
  'cancelled',
  'failed',
  'completed',
]);
export const BuildModeSchema = z.enum(['trial', 'full']);

export const ProviderPricingSchema = z.object({
  inputPerMTok: z.number().nonnegative().default(2.0),
  outputPerMTok: z.number().nonnegative().default(8.0),
  imagePerPage: z.number().nonnegative().default(0.015),
  currency: CurrencySchema.default('CNY'),
  charsPerToken: z.number().positive().default(1.6),
});

export const ProviderConfigSchema = z.object({
  preset: ProviderPresetSchema.default('custom'),
  baseUrl: z.string().min(1),
  apiKey: z.string().default(''),
  model: z.string().min(1),
  supportsVision: z.boolean().default(false),
  jsonMode: z.enum(['json_object', 'prompt_only']).default('json_object'),
  maxOutputTokens: z.number().int().min(1024).max(16384).default(6144),
  timeoutMs: z.number().int().min(5_000).max(300_000).default(90_000),
  concurrency: z.number().int().min(1).max(6).default(2),
  pricing: ProviderPricingSchema.default({}),
});

export const ModelProfileSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/, '配置方案 ID 仅支持字母、数字、下划线与连字符'),
  name: z
    .string()
    .transform((s) => s.trim())
    .refine((s) => s.length >= 1 && s.length <= 40, '配置方案名称须为 1–40 字'),
  llm: ProviderConfigSchema.nullable().default(null),
  vlm: z
    .union([ProviderConfigSchema, z.literal('same')])
    .nullable()
    .default(null),
  updatedAt: z.string().min(1),
});

export const AppConfigSchema = z.object({
  llm: ProviderConfigSchema.nullable().default(null),
  vlm: z
    .union([ProviderConfigSchema, z.literal('same')])
    .nullable()
    .default(null),
  pdftoppmPath: z.string().optional(),
  demoDismissed: z.boolean().optional(),
  profiles: z.array(ModelProfileSchema).max(20, '最多支持保存 20 套模型配置方案').optional(),
  activeProfileId: z.string().optional(),
});

export const CapabilitiesSchema = z.object({
  hasTextLLM: z.boolean(),
  hasVLM: z.boolean(),
  hasPdftoppm: z.boolean(),
  mode: z.enum(['unconfigured', 'text_only', 'multimodal']),
  llmModel: z.string().optional(),
  vlmModel: z.string().optional(),
  pdftoppmHint: z.string().optional(),
});

export const ScanPageWarningSchema = z.object({
  sourceId: z.string(),
  sourceName: z.string(),
  page: z.number().int().positive(),
  kind: z.enum(['scanned', 'formula_dense']),
  reason: z.enum(['scanned_no_vlm', 'formula_no_vlm', 'vlm_failed', 'pdftoppm_missing']),
  message: z.string(),
});

export const PdfPageMetaSchema = z.object({
  page: z.number().int().positive(),
  kind: PageKindSchema,
  charCount: z.number().int().nonnegative(),
  imageOpCount: z.number().int().nonnegative(),
  mathSymbolCount: z.number().int().nonnegative(),
  garbledCount: z.number().int().nonnegative().default(0),
  ocrStatus: z
    .enum(['not_needed', 'vlm_done', 'skipped_no_vlm', 'vlm_failed', 'manual_override'])
    .default('not_needed'),
  manualOverride: z.boolean().optional(),
  isExercisePage: z.boolean().optional(),
  isAnswerPage: z.boolean().optional(),
  exerciseSignalScore: z.number().nonnegative().optional(),
  warning: z.string().optional(),
});

export const PdfOutlineItemSchema = z.object({
  title: z.string().min(1),
  page: z.number().int().positive(),
  level: z.number().int().nonnegative(),
});

export const SourceSchema = z.object({
  id: z.string(),
  courseId: z.string(),
  order: z.number().int().nonnegative().default(0),
  kind: SourceKindSchema,
  name: z.string(),
  relativePath: z.string(),
  byteSize: z.number().int().nonnegative(),
  sha256: z.string(),
  contentMode: SourceContentModeSchema.optional(),
  exercisePageRanges: z.array(PageRangeSchema).optional(),
  pageCount: z.number().int().nonnegative().optional(),
  pages: z.array(PdfPageMetaSchema).optional(),
  outline: z.array(PdfOutlineItemSchema).optional(),
  hasTimestamps: z.boolean().optional(),
  durationSec: z.number().nonnegative().optional(),
  paragraphCount: z.number().int().nonnegative().optional(),
  charCount: z.number().int().nonnegative(),
  createdAt: z.string(),
});

export const SegmentSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  kind: z.enum(['pdf_page', 'transcript_cue', 'text_paragraph']),
  index: z.number().int().nonnegative(),
  text: z.string(),
  originalText: z.string().optional(),
  isManualOverride: z.boolean().optional(),
  manualOverrideAt: z.string().optional(),
  page: z.number().int().positive().optional(),
  pageKind: PageKindSchema.optional(),
  startSec: z.number().nonnegative().optional(),
  endSec: z.number().nonnegative().optional(),
  paragraphIndex: z.number().int().positive().optional(),
  headingCandidates: z.array(z.string()).optional(),
  slideTitle: z.string().optional(),
  slideBodyText: z.string().optional(),
  speakerNotes: z.string().optional(),
  vlmOcrText: z.string().optional(),
  hasVisualContent: z.boolean().optional(),
  slideImageIds: z.array(z.string()).optional(),
  warning: z.string().optional(),
});

export const CostEstimateSchema = z.object({
  totalPdfPages: z.number().int().nonnegative(),
  textPdfPages: z.number().int().nonnegative(),
  detectedScanPages: z.number().int().nonnegative(),
  detectedFormulaPages: z.number().int().nonnegative(),
  vlmPagesToProcess: z.number().int().nonnegative(),
  cachedVlmPages: z.number().int().nonnegative().optional(),
  totalChars: z.number().int().nonnegative(),
  estimatedChapters: z.number().int().nonnegative(),
  exerciseChapters: z.number().int().nonnegative().optional(),
  estimatedExerciseBatches: z.number().int().nonnegative().optional(),
  estimatedInputTokens: z.number().int().nonnegative(),
  estimatedOutputTokens: z.number().int().nonnegative(),
  currency: CurrencySchema,
  estimatedCost: z.number().nonnegative(),
  pricingAssumption: z.string(),
  trialScope: z.object({
    chapters: z.number().int().nonnegative(),
    pages: z.number().int().nonnegative(),
    vlmPages: z.number().int().nonnegative(),
    estimatedCost: z.number().nonnegative(),
  }),
  mode: z.enum(['text_only', 'multimodal']),
  warnings: z.array(z.string()),
});

export const CourseSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  description: z.string().optional(),
  isDemo: z.boolean().default(false),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  category: z.string().max(24).optional(),
  chapterizerVersion: z.number().int().positive().optional(),
  demoSeedVersion: z.number().int().positive().optional(),
  exerciseBatchSize: z.number().int().min(1).max(CHAPTER_LIMITS.maxExerciseBatchPages).optional(),
  modality: CourseModalitySchema,
  status: CourseStatusSchema,
  sources: z.array(SourceSchema),
  scanWarnings: z.array(ScanPageWarningSchema).default([]),
  estimate: CostEstimateSchema.optional(),
  latestJobId: z.string().optional(),
  stats: z.object({
    chapterCount: z.number().int().nonnegative().default(0),
    completedChapterCount: z.number().int().nonnegative().default(0),
    questionCount: z.number().int().nonnegative().default(0),
    ankiCardCount: z.number().int().nonnegative().default(0),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const CitationSchema = z.object({
  kind: CitationKindSchema,
  label: z.string(),
  sourceId: z.string().optional(),
  segmentId: z.string().optional(),
  page: z.number().int().positive().optional(),
  startSec: z.number().nonnegative().optional(),
  endSec: z.number().nonnegative().optional(),
  paragraphIndex: z.number().int().positive().optional(),
  quote: z.string().optional(),
  confidence: ConfidenceLevelSchema,
});

const TimeRangeSchema = z.object({ startSec: z.number(), endSec: z.number() });
const ParaRangeSchema = z.object({ start: z.number().int(), end: z.number().int() });

export const AlignmentEvidenceSchema = z.object({
  matchedKeywords: z.array(z.string()),
  titleMatched: z.boolean(),
  score: z.number().min(0).max(1),
  timeRange: TimeRangeSchema.optional(),
  paragraphRange: ParaRangeSchema.optional(),
  segmentIds: z.array(z.string()),
  reason: z.string(),
});

export const ChapterSchema = z.object({
  id: z.string(),
  courseId: z.string(),
  index: z.number().int().positive(),
  title: z.string(),
  parentTitle: z.string().optional(),
  /** Outer PDF/handout group title when a course spans multiple PDFs or a chunked bookmark-less PDF (never overwrites `parentTitle`). */
  sourceGroupTitle: z.string().optional(),
  level: z.number().int().nonnegative().default(0),
  kind: ChapterKindSchema.default('lecture'),
  origin: z.enum(['pdf_outline', 'pdf_heading', 'semantic_chunk']),
  pdfSourceId: z.string().optional(),
  pageStart: z.number().int().positive().optional(),
  pageEnd: z.number().int().positive().optional(),
  answerPageNumbers: z.array(z.number().int().positive()).optional(),
  pdfSegmentIds: z.array(z.string()).default([]),
  transcriptSourceId: z.string().optional(),
  transcriptSegmentIds: z.array(z.string()).default([]),
  alignment: AlignmentEvidenceSchema.nullable().default(null),
  charCount: z.number().int().nonnegative().default(0),
  warnings: z.array(ScanPageWarningSchema).default([]),
});

const CitedBase = {
  citations: z.array(CitationSchema),
  inferred: z.boolean(),
  confidence: ConfidenceLevelSchema,
};

export const CitedPointSchema = z.object({ text: z.string(), ...CitedBase });
export const FormulaItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  latex: z.string(),
  variables: z.string(),
  conditions: z.string().optional(),
  ...CitedBase,
});
export const DiagramSchema = z.object({
  kind: DiagramKindSchema,
  code: z.string().min(1),
  caption: z.string().optional(),
});

function coerceOptionalDiagram(val: unknown): unknown {
  if (val === undefined || val === null || typeof val !== 'object' || Array.isArray(val)) {
    return undefined;
  }
  const obj = val as Record<string, unknown>;
  const rawKind = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : '';
  const rawCode = typeof obj.code === 'string' ? obj.code.trim() : '';
  if ((rawKind !== 'mermaid' && rawKind !== 'svg') || !rawCode) {
    return undefined;
  }
  let code = rawCode;
  if (rawKind === 'svg') {
    const clean = sanitizeDiagramSvg(rawCode);
    if (!clean) return undefined;
    code = clean;
  }
  const caption =
    typeof obj.caption === 'string' && obj.caption.trim().length > 0
      ? obj.caption.trim()
      : undefined;
  return caption ? { kind: rawKind, code, caption } : { kind: rawKind, code };
}

export const OptionalDiagramSchema = z.preprocess(coerceOptionalDiagram, DiagramSchema.optional());

export const ConceptBlockSchema = z.object({
  title: z.string(),
  explanation: z.string(),
  diagram: OptionalDiagramSchema,
  ...CitedBase,
});
export const DerivationBlockSchema = z.object({
  title: z.string(),
  steps: z.array(z.string()),
  diagram: OptionalDiagramSchema,
  ...CitedBase,
});
export const ExampleBlockSchema = z.object({
  title: z.string(),
  problem: z.string(),
  solution: z.string(),
  ...CitedBase,
});
export const SupplementItemSchema = z.object({
  title: z.string(),
  content: z.string(),
  citations: z.array(CitationSchema).min(1),
  evidence: z.object({
    matchedKeywords: z.array(z.string()),
    timeRange: TimeRangeSchema.optional(),
    paragraphRange: ParaRangeSchema.optional(),
    transcriptExcerpt: z.string(),
  }),
  confidence: ConfidenceLevelSchema,
});

export const UsageStatsSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCost: z.number().nonnegative(),
  currency: CurrencySchema,
  attempts: z.number().int().positive().optional(),
});

export const ExerciseChapterMetaSchema = z.object({
  totalBatches: z.number().int().nonnegative(),
  completedBatches: z.number().int().nonnegative(),
  batchSize: z.number().int().positive(),
  extractedCount: z.number().int().nonnegative(),
  questionTypes: z.array(z.string()).default([]),
  failedBatches: z.array(z.number().int().positive()).optional(),
  solveMode: z.enum(['extract_only', 'solve_all']).optional(),
});

export const ChapterNotesJSONSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  promptVersion: z.string(),
  inputHash: z.string(),
  hashModel: z.string().optional(),
  chapterKind: ChapterKindSchema.optional(),
  exerciseMeta: ExerciseChapterMetaSchema.optional(),
  courseId: z.string(),
  chapterId: z.string(),
  chapterTitle: z.string(),
  generatedAt: z.string(),
  providerModel: z.string(),
  usage: UsageStatsSchema,
  summary: z.object({
    overview: z.string(),
    keyTakeaways: z.array(CitedPointSchema),
    examFocus: z.array(CitedPointSchema),
  }),
  formulas: z.array(FormulaItemSchema),
  full: z.object({
    concepts: z.array(ConceptBlockSchema),
    derivations: z.array(DerivationBlockSchema),
    examples: z.array(ExampleBlockSchema),
    pitfalls: z.array(CitedPointSchema),
  }),
  supplements: z.array(SupplementItemSchema),
  warnings: z.array(z.string()),
});

function enrichLegacyQuestionAnswerStatus(val: unknown): unknown {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return val;
  const obj = val as Record<string, unknown>;
  if (obj.answerStatus !== undefined && obj.answerStatus !== null && obj.answerStatus !== '') {
    return obj;
  }
  const derived = obj.answerInferred
    ? 'inferred'
    : typeof obj.answer === 'string' && obj.answer.trim().length > 0
      ? 'official'
      : 'pending';
  return { ...obj, answerStatus: derived };
}

const BaseQuestionSchema = z
  .object({
    id: z.string(),
    courseId: z.string(),
    chapterId: z.string(),
    sourceNumber: z.string().optional(),
    variantOfQuestionId: z.string().optional(),
    variantOfLabel: z.string().optional(),
    answerInferred: z.boolean().optional(),
    answerStatus: QuestionAnswerStatusSchema.optional(),
    diagram: OptionalDiagramSchema,
    userNote: z.string().optional(),
    userImageIds: z.array(z.string()).optional(),
    stemImageIds: z.array(z.string()).optional(),
    hidden: z.boolean().optional(),
    solvedBy: QuestionSolvedBySchema.optional(),
    type: QuestionTypeSchema,
    difficulty: DifficultyLevelSchema,
    stem: z.string(),
    options: z.array(z.string()).optional(),
    answer: z.string(),
    explanation: z.string(),
    ...CitedBase,
    dedupeHash: z.string(),
  })
  .superRefine((q, ctx) => {
    if (q.type === 'choice' && (!q.options || q.options.length < 2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: '选择题至少需要 2 个选项',
      });
    }
  });

export const QuestionSchema = z.preprocess(enrichLegacyQuestionAnswerStatus, BaseQuestionSchema);

export const QuestionOverrideEntrySchema = z.object({
  questionId: z.string(),
  chapterId: z.string().optional(),
  dedupeHash: z.string().optional(),
  answer: z.string().optional(),
  explanation: z.string().optional(),
  diagram: z.preprocess(
    (v) => (v === null ? null : coerceOptionalDiagram(v)),
    DiagramSchema.nullable().optional(),
  ),
  answerStatus: QuestionAnswerStatusSchema.optional(),
  answerInferred: z.boolean().optional(),
  confidence: ConfidenceLevelSchema.optional(),
  solvedBy: QuestionSolvedBySchema.optional(),
  userNote: z.string().optional(),
  userImageIds: z.array(z.string()).optional(),
  stemImageIds: z.array(z.string()).optional(),
  hidden: z.boolean().optional(),
  updatedAt: z.string(),
});

export const QuestionOverridesArtifactSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  courseId: z.string(),
  updatedAt: z.string(),
  overrides: z.record(z.string(), QuestionOverrideEntrySchema).default({}),
});

export const ChapterQuestionsArtifactSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  inputHash: z.string(),
  hashModel: z.string().optional(),
  courseId: z.string(),
  chapterId: z.string(),
  generatedAt: z.string(),
  questions: z.array(QuestionSchema),
});

export const ChapterExtraQuestionsArtifactSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  courseId: z.string(),
  chapterId: z.string(),
  updatedAt: z.string(),
  questions: z.array(QuestionSchema),
});

export const ExerciseAnswerEntrySchema = z.object({
  sourceNumber: z.string().min(1),
  answer: z.string().min(1),
  citations: z.array(CitationSchema).default([]),
});

export const ExerciseBatchArtifactSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  promptVersion: z.string(),
  inputHash: z.string(),
  hashModel: z.string().optional(),
  courseId: z.string(),
  chapterId: z.string(),
  batchIndex: z.number().int().positive(),
  totalBatches: z.number().int().positive(),
  pageStart: z.number().int().positive(),
  pageEnd: z.number().int().positive(),
  providerModel: z.string(),
  generatedAt: z.string(),
  usage: UsageStatsSchema,
  questions: z.array(QuestionSchema),
  answerEntries: z.array(ExerciseAnswerEntrySchema).default([]),
  questionTypes: z.array(z.string()).default([]),
  pitfalls: z.array(CitedPointSchema).default([]),
  formulas: z.array(FormulaItemSchema).default([]),
});

const IsoDateTimeWithOffsetSchema = z.string().datetime({ offset: true });

export const QuestionMasteryEntrySchema = z.object({
  questionId: z.string(),
  chapterId: z.string(),
  dedupeHash: z.string().optional(),
  status: MasteryStatusSchema,
  mistakeTag: MistakeTagSchema.nullable().optional().catch(undefined),
  attempts: z.number().int().nonnegative().default(1),
  lastAnswer: z.string().optional(),
  updatedAt: IsoDateTimeWithOffsetSchema,
  intervalDays: z.number().nonnegative().optional(),
  easeFactor: z.number().min(1.3).max(3.0).optional(),
  repetitions: z.number().int().nonnegative().optional(),
  nextReviewAt: IsoDateTimeWithOffsetSchema.optional(),
  lastReviewedAt: IsoDateTimeWithOffsetSchema.optional(),
});

export const QuestionTutorRoleSchema = z.enum(['user', 'assistant']);

export const QuestionTutorHistoryItemSchema = z.object({
  role: QuestionTutorRoleSchema,
  content: z.string(),
  signature: z.string().optional(),
});

export const CourseBundleManifestSchema = z.object({
  bundleFormat: z.literal('tracenote-course-bundle'),
  formatVersion: z.literal(1),
  appVersion: z.string().min(1),
  courseTitle: z.string().min(1),
  chapterCount: z.number().int().nonnegative(),
  questionCount: z.number().int().nonnegative(),
  includesRawFiles: z.boolean(),
  includesMastery: z.boolean(),
  includesUserOverrides: z.boolean(),
  exportedAt: z.string().min(1),
});

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,120}$/;

function isSafeEntityId(val: string): boolean {
  return SAFE_ID_RE.test(val);
}

export const MasteryLogRecordSchema = z.object({
  op: z.enum(['set', 'delete', 'reset_scope']).default('set'),
  questionId: z.string().optional(),
  chapterId: z.string().optional(),
  parentTitle: z.string().optional(),
  /** Snapshot of chapter IDs matched when `reset_scope` was recorded, immune to later regrouping. */
  chapterIds: z.array(z.string()).optional(),
  /** Explicit exam ID when this mastery write originated from an exam submission sync. */
  sourceExamId: z.string().optional(),
  /** True for metadata-only edits (e.g. mistakeTag update) that MUST NOT count as study activity or advance SM-2. */
  metaOnly: z.boolean().optional(),
  entry: QuestionMasteryEntrySchema.optional(),
  at: z.string(),
});

export const StudyActivityEventSchema = z.object({
  id: z.string().min(1).max(160),
  kind: z.enum(['practice', 'exam']),
  at: IsoDateTimeWithOffsetSchema,
  questionId: z.string().optional(),
  chapterId: z.string().optional(),
  examId: z.string().optional(),
  count: z.number().int().nonnegative().default(1),
  questionIds: z.array(z.string()).max(200).optional(),
  sourceExamId: z.string().optional(),
  status: MasteryStatusSchema.optional(),
});

export const ExamOriginFilterSchema = z.enum(['all', 'book', 'ai_generated']);
export const ExamPoolFilterSchema = z.enum(['all', 'needs_review', 'due_today', 'unmarked']);
export const ExamOutcomeSchema = z.enum([
  'correct',
  'partial',
  'wrong',
  'unanswered',
  'pending_review',
]);

export const ExamTypeMixSchema = z
  .object({
    choice: z.number().int().nonnegative().max(60).optional(),
    fill_blank: z.number().int().nonnegative().max(60).optional(),
    short_answer: z.number().int().nonnegative().max(60).optional(),
    calculation: z.number().int().nonnegative().max(60).optional(),
  })
  .superRefine((mix, ctx) => {
    const values = [mix.choice, mix.fill_blank, mix.short_answer, mix.calculation].filter(
      (v): v is number => v !== undefined,
    );
    if (values.length === 0) return;
    const total = values.reduce((sum, n) => sum + n, 0);
    if (total < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '题型配比 typeMix 总题数必须至少为 1',
      });
    } else if (total > 60) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '题型配比 typeMix 总题数不能超过 60',
      });
    }
  });

export const ExamPointsByTypeSchema = z.object({
  choice: z.number().finite().positive().max(1000).optional(),
  fill_blank: z.number().finite().positive().max(1000).optional(),
  short_answer: z.number().finite().positive().max(1000).optional(),
  calculation: z.number().finite().positive().max(1000).optional(),
});

export const ExamPaperConfigSchema = z.object({
  chapterIds: z.array(z.string()).max(200).optional(),
  origin: ExamOriginFilterSchema.default('all'),
  pool: ExamPoolFilterSchema.default('all'),
  count: z.number().int().min(1).max(60),
  typeMix: ExamTypeMixSchema.optional(),
  asOfIso: z.string().optional(),
  pointsByType: ExamPointsByTypeSchema.optional(),
});

export const ExamPaperQuestionSnapshotSchema = z.object({
  order: z.number().int().positive(),
  questionId: z.string(),
  chapterId: z.string(),
  chapterTitle: z.string().optional(),
  dedupeHash: z.string(),
  sourceNumber: z.string().optional(),
  variantOfQuestionId: z.string().optional(),
  variantOfLabel: z.string().optional(),
  type: QuestionTypeSchema,
  difficulty: DifficultyLevelSchema,
  points: z.number().finite().positive().max(1000),
  stem: z.string(),
  options: z.array(z.string()).optional(),
  answer: z.string(),
  explanation: z.string(),
  stemImageIds: z.array(z.string()).optional(),
  citations: z.array(CitationSchema).default([]),
});

export const ExamPaperSchema = z.object({
  id: z.string().refine(isSafeEntityId, { message: '无效试卷 ID' }),
  courseId: z.string(),
  title: z.string().min(1),
  createdAt: z.string(),
  durationMinutes: z.number().int().min(1).max(360).default(45),
  seed: z.string().optional(),
  config: ExamPaperConfigSchema,
  availablePoolCount: z.number().int().nonnegative().optional(),
  shortfallByType: z.record(QuestionTypeSchema, z.number().int().nonnegative()).optional(),
  totalPoints: z.number().nonnegative(),
  questionCount: z.number().int().nonnegative().max(200),
  questions: z.array(ExamPaperQuestionSnapshotSchema).max(200),
});

export const ExamQuestionResultSchema = z.object({
  questionId: z.string(),
  chapterId: z.string(),
  dedupeHash: z.string().optional(),
  type: QuestionTypeSchema.optional(),
  points: z.number().nonnegative(),
  earnedPoints: z.number().nonnegative(),
  userAnswer: z.string().optional(),
  outcome: ExamOutcomeSchema,
  autoSuggestedOutcome: ExamOutcomeSchema.optional(),
  autoConfidence: ConfidenceLevelSchema.optional(),
  autoReason: z.string().optional(),
  needsManualReview: z.boolean().optional(),
  matchedRatio: z.number().min(0).max(1).optional(),
  manuallyOverridden: z.boolean().optional(),
});

export const ExamChapterScoreSchema = z.object({
  chapterId: z.string(),
  chapterTitle: z.string(),
  totalQuestions: z.number().int().nonnegative(),
  answeredQuestions: z.number().int().nonnegative(),
  correctCount: z.number().int().nonnegative(),
  partialCount: z.number().int().nonnegative(),
  wrongCount: z.number().int().nonnegative(),
  unansweredCount: z.number().int().nonnegative(),
  totalPoints: z.number().nonnegative(),
  answeredPoints: z.number().nonnegative().optional(),
  earnedPoints: z.number().nonnegative(),
  accuracy: z.number().min(0).max(1),
  scoreRate: z.number().min(0).max(1),
});

export const ExamSessionRecordSchema = z.object({
  id: z.string().refine(isSafeEntityId, { message: '无效模考记录 ID' }),
  submissionId: z.string().refine(isSafeEntityId, { message: '无效提交幂等 ID' }).optional(),
  courseId: z.string(),
  paperId: z.string().optional(),
  title: z.string().min(1),
  startedAt: IsoDateTimeWithOffsetSchema,
  submittedAt: IsoDateTimeWithOffsetSchema,
  durationMinutes: z.number().int().min(1).max(360).optional(),
  elapsedSec: z.number().int().nonnegative(),
  totalQuestions: z.number().int().nonnegative(),
  answeredCount: z.number().int().nonnegative(),
  correctCount: z.number().int().nonnegative(),
  partialCount: z.number().int().nonnegative(),
  wrongCount: z.number().int().nonnegative(),
  unansweredCount: z.number().int().nonnegative(),
  pendingReviewCount: z.number().int().nonnegative().optional(),
  totalPoints: z.number().nonnegative(),
  earnedPoints: z.number().nonnegative(),
  scorePercent: z.number().min(0).max(100),
  accuracy: z.number().min(0).max(1),
  chapterScores: z.array(ExamChapterScoreSchema).max(200).default([]),
  weakChapterIds: z.array(z.string()).max(200).default([]),
  results: z.array(ExamQuestionResultSchema).max(200),
  masterySynced: z.boolean().default(false),
  syncedQuestionIds: z.array(z.string()).max(200).optional(),
  seed: z.string().optional(),
  config: ExamPaperConfigSchema.optional(),
});

export const ExamLogRecordSchema = z
  .object({
    op: z.enum(['add', 'delete']).default('add'),
    examId: z.string().refine(isSafeEntityId, { message: '无效 examId' }),
    record: ExamSessionRecordSchema.optional(),
    at: z.string(),
  })
  .superRefine((val, ctx) => {
    if (val.op === 'add') {
      if (!val.record) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['record'],
          message: 'op="add" 时必须提供 record',
        });
      } else if (val.record.id !== val.examId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['examId'],
          message: `examId（${val.examId}）必须与 record.id（${val.record.id}）一致`,
        });
      }
    }
  });

export const ManualPageOverrideSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  sourceId: z.string(),
  page: z.number().int().positive(),
  text: z.string(),
  updatedAt: z.string(),
});

export const VlmPageArtifactSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  inputHash: z.string(),
  hashModel: z.string().optional(),
  sourceId: z.string(),
  page: z.number().int().positive(),
  providerModel: z.string(),
  text: z.string(),
  createdAt: z.string(),
});

export const AnkiCardSchema = z.object({
  id: z.string(),
  courseId: z.string(),
  chapterId: z.string(),
  questionId: z.string().optional(),
  questionDedupeHash: z.string().optional(),
  kind: z.enum(['formula', 'concept', 'pitfall', 'question', 'supplement']),
  front: z.string(),
  back: z.string(),
  tags: z.array(z.string()),
  citations: z.array(CitationSchema),
  dedupeHash: z.string(),
});

function coerceStringValue(val: unknown): unknown {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) {
    return val
      .map((item) =>
        typeof item === 'string' || typeof item === 'number' ? String(item).trim() : '',
      )
      .filter(Boolean)
      .join('；');
  }
  if (val && typeof val === 'object') {
    return Object.entries(val as Record<string, unknown>)
      .map(([k, v]) => (v !== undefined && v !== null ? `${k}: ${String(v).trim()}` : ''))
      .filter(Boolean)
      .join('；');
  }
  return val;
}

function coerceScalarToString(val: unknown): unknown {
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return val;
}

function coerceOptionalString(val: unknown): unknown {
  if (val === undefined || val === null) return undefined;
  return coerceScalarToString(val);
}

function coerceLinesToArray(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val
      .map((item) =>
        typeof item === 'string'
          ? item.trim()
          : typeof item === 'number' || typeof item === 'boolean'
            ? String(item)
            : '',
      )
      .filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(/\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return val;
}

function coerceTokensToArray(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val
      .map((item) =>
        typeof item === 'string' || typeof item === 'number' ? String(item).trim() : '',
      )
      .filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(/[\s,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return val;
}

const Refs = z
  .preprocess(
    (v) => (v === undefined || v === null ? [] : coerceTokensToArray(v)),
    z.array(z.string().min(1)),
  )
  .default([]);

const LLMFormulaItemSchema = z.object({
  name: z.string().min(1),
  latex: z.string().min(1),
  variables: z
    .preprocess((v) => (v === undefined || v === null ? '' : coerceStringValue(v)), z.string())
    .default(''),
  conditions: z.preprocess(coerceOptionalString, z.string().optional()),
  refs: Refs,
});

function coerceDifficulty(val: unknown): unknown {
  if (val === undefined || val === null) return 'medium';
  if (typeof val !== 'string') return val;
  const s = val.trim().toLowerCase();
  if (!s) return 'medium';
  if (
    s === 'easy' ||
    s === 'simple' ||
    s === 'basic' ||
    s === 'beginner' ||
    s === 'low' ||
    s === '1' ||
    /^(?:易|简单|基础|入门|容易|偏易|较低|基础题)$/.test(s)
  ) {
    return 'easy';
  }
  if (
    s === 'medium' ||
    s === 'mid' ||
    s === 'normal' ||
    s === 'moderate' ||
    s === 'intermediate' ||
    s === '2' ||
    /^(?:中|中等|适中|一般|普通|中档|进阶|中等题)$/.test(s)
  ) {
    return 'medium';
  }
  if (
    s === 'hard' ||
    s === 'difficult' ||
    s === 'advanced' ||
    s === 'high' ||
    s === 'complex' ||
    s === 'challenge' ||
    s === '3' ||
    /^(?:难|困难|较难|偏难|高难|综合|拔高|难题|压轴)$/.test(s)
  ) {
    return 'hard';
  }
  return s;
}

function coerceQuestionType(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const s = val
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (
    s === 'choice' ||
    s === 'multiple_choice' ||
    s === 'single_choice' ||
    s === 'mcq' ||
    s === 'select' ||
    s === 'selection' ||
    /^(?:选择|选择题|单选|单选题|多选|多选题)$/.test(s)
  ) {
    return 'choice';
  }
  if (
    s === 'fill_blank' ||
    s === 'fill' ||
    s === 'blank' ||
    s === 'fill_in_blank' ||
    s === 'fill_in_the_blank' ||
    s === 'cloze' ||
    /^(?:填空|填空题)$/.test(s)
  ) {
    return 'fill_blank';
  }
  if (
    s === 'short_answer' ||
    s === 'short' ||
    s === 'essay' ||
    s === 'qa' ||
    s === 'q&a' ||
    s === 'concept' ||
    s === 'definition' ||
    s === 'explain' ||
    s === 'true_false' ||
    s === 'boolean' ||
    /^(?:简答|简答题|问答|问答题|论述|论述题|概念|概念题|判断|判断题)$/.test(s)
  ) {
    return 'short_answer';
  }
  if (
    s === 'calculation' ||
    s === 'calc' ||
    s === 'compute' ||
    s === 'computation' ||
    s === 'math' ||
    s === 'problem' ||
    s === 'solve' ||
    s === 'proof' ||
    s === 'prove' ||
    s === 'derivation' ||
    s === 'derive' ||
    s === 'analysis' ||
    s === 'design' ||
    /^(?:计算|计算题|证明|证明题|推导|推导题|综合|综合题|分析|分析题|解答|解答题|应用|应用题|画图|作图|作图题)$/.test(
      s,
    )
  ) {
    return 'calculation';
  }
  return s;
}

const NonBlankStringSchema = z.string().refine((s) => s.trim().length > 0, {
  message: '内容不能为空白',
});

const LLMQuestionItemSchema = z
  .object({
    sourceNumber: z.preprocess(coerceOptionalString, z.string().optional()),
    answerInferred: z.boolean().optional(),
    diagram: OptionalDiagramSchema,
    type: z.preprocess(coerceQuestionType, QuestionTypeSchema),
    difficulty: z.preprocess(coerceDifficulty, DifficultyLevelSchema).default('medium'),
    stem: NonBlankStringSchema,
    options: z.preprocess(
      (v) => (v === undefined || v === null ? undefined : coerceLinesToArray(v)),
      z.array(NonBlankStringSchema).optional(),
    ),
    answer: z.preprocess(coerceScalarToString, NonBlankStringSchema),
    explanation: z.preprocess(coerceStringValue, NonBlankStringSchema),
    refs: Refs,
  })
  .superRefine((q, ctx) => {
    if (q.type === 'choice' && (!q.options || q.options.length < 2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: '选择题至少需要 2 个选项',
      });
    }
  });

const LLMExtractOnlyQuestionItemSchema = z
  .object({
    sourceNumber: z.preprocess(coerceOptionalString, z.string().optional()),
    answerInferred: z.boolean().optional(),
    diagram: OptionalDiagramSchema,
    type: z.preprocess(coerceQuestionType, QuestionTypeSchema),
    difficulty: z.preprocess(coerceDifficulty, DifficultyLevelSchema).default('medium'),
    stem: NonBlankStringSchema,
    options: z.preprocess(
      (v) => (v === undefined || v === null ? undefined : coerceLinesToArray(v)),
      z.array(NonBlankStringSchema).optional(),
    ),
    answer: z
      .preprocess((v) => (v === undefined || v === null ? '' : coerceScalarToString(v)), z.string())
      .default(''),
    explanation: z
      .preprocess((v) => (v === undefined || v === null ? '' : coerceStringValue(v)), z.string())
      .default(''),
    refs: Refs,
  })
  .superRefine((q, ctx) => {
    if (q.type === 'choice' && (!q.options || q.options.length < 2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: '选择题至少需要 2 个选项',
      });
    }
  });

const LLMChapterFullSchema = z.object({
  concepts: z
    .array(
      z.object({
        title: z.string().min(1),
        explanation: z.string().min(1),
        diagram: OptionalDiagramSchema,
        refs: Refs,
      }),
    )
    .default([])
    .transform((a) => a.slice(0, 6)),
  derivations: z
    .array(
      z.object({
        title: z.string().min(1),
        steps: z.preprocess(coerceLinesToArray, z.array(z.string().min(1)).min(1)),
        diagram: OptionalDiagramSchema,
        refs: Refs,
      }),
    )
    .default([])
    .transform((a) => a.slice(0, 3)),
  examples: z
    .array(
      z.object({
        title: z.string().min(1),
        problem: z.string().min(1),
        solution: z.string().min(1),
        refs: Refs,
      }),
    )
    .default([])
    .transform((a) => a.slice(0, 3)),
  pitfalls: z
    .array(z.object({ text: z.string().min(1), refs: Refs }))
    .default([])
    .transform((a) => a.slice(0, 5)),
});

export const LLMChapterOutputSchema = z.object({
  summary: z.object({
    overview: z.string().min(1),
    keyTakeaways: z
      .array(z.object({ text: z.string().min(1), refs: Refs }))
      .default([])
      .transform((a) => a.slice(0, 6)),
    examFocus: z
      .array(z.object({ text: z.string().min(1), refs: Refs }))
      .default([])
      .transform((a) => a.slice(0, 4)),
  }),
  formulas: z
    .array(LLMFormulaItemSchema)
    .default([])
    .transform((a) => a.slice(0, 8)),
  full: z.preprocess((v) => (v === undefined || v === null ? {} : v), LLMChapterFullSchema),
  supplements: z
    .array(z.object({ title: z.string().min(1), content: z.string().min(1), refs: Refs }))
    .default([])
    .transform((a) => a.slice(0, 4)),
  questions: z.array(LLMQuestionItemSchema).default([]),
});

export const LLMExerciseBatchOutputSchema = z.object({
  questions: z.array(LLMQuestionItemSchema).default([]),
  answerEntries: z
    .array(
      z.object({
        sourceNumber: z.preprocess(coerceScalarToString, z.string().min(1)),
        answer: z.preprocess(coerceScalarToString, z.string().min(1)),
        refs: Refs,
      }),
    )
    .default([]),
  questionTypes: z
    .preprocess(
      (v) => (v === undefined || v === null ? [] : coerceTokensToArray(v)),
      z.array(z.string().min(1)),
    )
    .default([]),
  pitfalls: z.array(z.object({ text: z.string().min(1), refs: Refs })).default([]),
  formulas: z.array(LLMFormulaItemSchema).default([]),
});

export const LLMExerciseExtractOnlyOutputSchema = z.object({
  questions: z.array(LLMExtractOnlyQuestionItemSchema).default([]),
  answerEntries: z
    .array(
      z.object({
        sourceNumber: z.preprocess(coerceScalarToString, z.string().min(1)),
        answer: z.preprocess(coerceScalarToString, z.string().min(1)),
        refs: Refs,
      }),
    )
    .default([]),
  questionTypes: z
    .preprocess(
      (v) => (v === undefined || v === null ? [] : coerceTokensToArray(v)),
      z.array(z.string().min(1)),
    )
    .default([]),
  pitfalls: z.array(z.object({ text: z.string().min(1), refs: Refs })).default([]),
  formulas: z.array(LLMFormulaItemSchema).default([]),
});

export const LLMSingleQuestionSolveOutputSchema = z.object({
  answer: z.preprocess(coerceScalarToString, z.string().min(1)),
  explanation: z.preprocess(coerceStringValue, z.string().min(1)),
  diagram: OptionalDiagramSchema,
});

export const LLMAnswerKeyPageOutputSchema = z.object({
  entries: z
    .array(
      z.object({
        sourceNumber: z.preprocess(coerceScalarToString, z.string().min(1)),
        chapterHint: z.preprocess(coerceOptionalString, z.string().optional()),
        answer: z.preprocess(coerceStringValue, z.string().min(1)),
        explanation: z
          .preprocess(
            (v) => (v === undefined || v === null ? '' : coerceStringValue(v)),
            z.string(),
          )
          .default(''),
      }),
    )
    .default([]),
});

export const LLMMoreQuestionsOutputSchema = z.object({
  questions: z.array(LLMQuestionItemSchema).default([]),
});

export const JobStageStateSchema = z.object({
  stage: JobStageSchema,
  status: z.enum(['pending', 'running', 'completed', 'skipped', 'failed']),
  totalUnits: z.number().int().nonnegative(),
  completedUnits: z.number().int().nonnegative(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
});

export const JobLogEntrySchema = z.object({
  at: z.string(),
  level: z.enum(['info', 'warn', 'error']),
  stage: JobStageSchema.optional(),
  message: z.string(),
});

export const JobSchema = z.object({
  id: z.string(),
  courseId: z.string(),
  type: JobTypeSchema,
  mode: BuildModeSchema.default('full'),
  exerciseSolveMode: ExerciseSolveModeSchema.optional(),
  useMock: z.boolean().default(false),
  trialConfig: z
    .object({
      maxChapters: z.number().int().positive().default(1),
      maxPages: z.number().int().positive().optional(),
    })
    .optional(),
  targetChapterIds: z.array(z.string()).default([]),
  status: JobStatusSchema,
  currentStage: JobStageSchema,
  progressPercent: z.number().min(0).max(100),
  stages: z.array(JobStageStateSchema),
  failedUnits: z.array(z.object({ unitKey: z.string(), stage: JobStageSchema, error: z.string() })),
  bootId: z.string().optional(),
  pid: z.number().int().positive().optional(),
  heartbeatAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().optional(),
});

export type Currency = z.infer<typeof CurrencySchema>;
export type ProviderPreset = z.infer<typeof ProviderPresetSchema>;
export type ProviderPricing = z.infer<typeof ProviderPricingSchema>;
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type ModelProfile = z.infer<typeof ModelProfileSchema>;
export type AppConfig = z.infer<typeof AppConfigSchema>;
export type Capabilities = z.infer<typeof CapabilitiesSchema>;
export type CourseModality = z.infer<typeof CourseModalitySchema>;
export type CourseStatus = z.infer<typeof CourseStatusSchema>;
export type SourceKind = z.infer<typeof SourceKindSchema>;
export type SourceContentMode = z.infer<typeof SourceContentModeSchema>;
export type ChapterKind = z.infer<typeof ChapterKindSchema>;
export type MasteryStatus = z.infer<typeof MasteryStatusSchema>;
export type MistakeTag = z.infer<typeof MistakeTagSchema>;
export type ExportFormat = z.infer<typeof ExportFormatSchema>;
export type ExerciseSolveMode = z.infer<typeof ExerciseSolveModeSchema>;
export type BridgeTaskKind = z.infer<typeof BridgeTaskKindSchema>;
export type BridgeQuestionSolveMode = z.infer<typeof BridgeQuestionSolveModeSchema>;
export type DiagramKind = z.infer<typeof DiagramKindSchema>;
export type Diagram = z.infer<typeof DiagramSchema>;
export type QuestionAnswerStatus = z.infer<typeof QuestionAnswerStatusSchema>;
export type QuestionSolvedBy = z.infer<typeof QuestionSolvedBySchema>;
export type QuestionOverrideEntry = z.infer<typeof QuestionOverrideEntrySchema>;
export type QuestionOverridesArtifact = z.infer<typeof QuestionOverridesArtifactSchema>;
export type PageRange = z.infer<typeof PageRangeSchema>;
export type PageKind = z.infer<typeof PageKindSchema>;
export type ScanPageWarning = z.infer<typeof ScanPageWarningSchema>;
export type PdfPageMeta = z.infer<typeof PdfPageMetaSchema>;
export type PdfOutlineItem = z.infer<typeof PdfOutlineItemSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type Segment = z.infer<typeof SegmentSchema>;
export type CostEstimate = z.infer<typeof CostEstimateSchema>;
export type Course = z.infer<typeof CourseSchema>;
export type CitationKind = z.infer<typeof CitationKindSchema>;
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;
export type Citation = z.infer<typeof CitationSchema>;
export type AlignmentEvidence = z.infer<typeof AlignmentEvidenceSchema>;
export type Chapter = z.infer<typeof ChapterSchema>;
export type CitedPoint = z.infer<typeof CitedPointSchema>;
export type FormulaItem = z.infer<typeof FormulaItemSchema>;
export type ConceptBlock = z.infer<typeof ConceptBlockSchema>;
export type DerivationBlock = z.infer<typeof DerivationBlockSchema>;
export type ExampleBlock = z.infer<typeof ExampleBlockSchema>;
export type SupplementItem = z.infer<typeof SupplementItemSchema>;
export type UsageStats = z.infer<typeof UsageStatsSchema>;
export type ExerciseChapterMeta = z.infer<typeof ExerciseChapterMetaSchema>;
export type ChapterNotesJSON = z.infer<typeof ChapterNotesJSONSchema>;
export type QuestionType = z.infer<typeof QuestionTypeSchema>;
export type DifficultyLevel = z.infer<typeof DifficultyLevelSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type ChapterQuestionsArtifact = z.infer<typeof ChapterQuestionsArtifactSchema>;
export type ChapterExtraQuestionsArtifact = z.infer<typeof ChapterExtraQuestionsArtifactSchema>;
export type ExerciseAnswerEntry = z.infer<typeof ExerciseAnswerEntrySchema>;
export type ExerciseBatchArtifact = z.infer<typeof ExerciseBatchArtifactSchema>;
export type QuestionMasteryEntry = z.infer<typeof QuestionMasteryEntrySchema>;
export type QuestionTutorRole = z.infer<typeof QuestionTutorRoleSchema>;
export type QuestionTutorHistoryItem = z.infer<typeof QuestionTutorHistoryItemSchema>;
export type CourseBundleManifest = z.infer<typeof CourseBundleManifestSchema>;
export type MasteryLogRecord = z.infer<typeof MasteryLogRecordSchema>;
export type StudyActivityEvent = z.infer<typeof StudyActivityEventSchema>;
export type ExamOriginFilter = z.infer<typeof ExamOriginFilterSchema>;
export type ExamPoolFilter = z.infer<typeof ExamPoolFilterSchema>;
export type ExamOutcome = z.infer<typeof ExamOutcomeSchema>;
export type ExamTypeMix = z.infer<typeof ExamTypeMixSchema>;
export type ExamPointsByType = z.infer<typeof ExamPointsByTypeSchema>;
export type ExamPaperConfig = z.infer<typeof ExamPaperConfigSchema>;
export type ExamPaperQuestionSnapshot = z.infer<typeof ExamPaperQuestionSnapshotSchema>;
export type ExamPaper = z.infer<typeof ExamPaperSchema>;
export type ExamQuestionResult = z.infer<typeof ExamQuestionResultSchema>;
export type ExamChapterScore = z.infer<typeof ExamChapterScoreSchema>;
export type ExamSessionRecord = z.infer<typeof ExamSessionRecordSchema>;
export type ExamLogRecord = z.infer<typeof ExamLogRecordSchema>;
export type ManualPageOverride = z.infer<typeof ManualPageOverrideSchema>;
export type VlmPageArtifact = z.infer<typeof VlmPageArtifactSchema>;
export type AnkiCard = z.infer<typeof AnkiCardSchema>;
export type LLMChapterOutput = z.infer<typeof LLMChapterOutputSchema>;
export type LLMExerciseBatchOutput = z.infer<typeof LLMExerciseBatchOutputSchema>;
export type LLMExerciseExtractOnlyOutput = z.infer<typeof LLMExerciseExtractOnlyOutputSchema>;
export type LLMSingleQuestionSolveOutput = z.infer<typeof LLMSingleQuestionSolveOutputSchema>;
export type LLMAnswerKeyPageOutput = z.infer<typeof LLMAnswerKeyPageOutputSchema>;
export type LLMMoreQuestionsOutput = z.infer<typeof LLMMoreQuestionsOutputSchema>;
export type JobType = z.infer<typeof JobTypeSchema>;
export type JobStage = z.infer<typeof JobStageSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type BuildMode = z.infer<typeof BuildModeSchema>;
export type JobStageState = z.infer<typeof JobStageStateSchema>;
export type JobLogEntry = z.infer<typeof JobLogEntrySchema>;
export type Job = z.infer<typeof JobSchema>;
