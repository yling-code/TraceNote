import fs from 'node:fs/promises';
import path from 'node:path';
import { z, type ZodError } from 'zod';
import {
  PdftoppmMissingError,
  checkPdftoppmAvailable,
  renderPdfPageToPng,
} from '../parsers/pdf-vlm.js';
import { ConfigStore, resolveEffectiveVlm } from '../storage/config-store.js';
import {
  FSStore,
  NotFoundError,
  ReadOnlyCourseError,
  ValidationError,
  applyQuestionOverride,
  applyQuestionOverrides,
  buildQuestionOverrideHashIndex,
  sha256Hex,
  writeFileAtomic,
  writeJsonAtomic,
  readJsonIfExists,
} from '../storage/fs-store.js';
import {
  CURRENT_CHAPTERIZER_VERSION,
  PDFTOPPM_MISSING_HINT,
  SCHEMA_VERSION,
  VLM_OCR_ANSWER_KEY_PROMPT,
  VLM_OCR_DEFAULT_PROMPT,
  VLM_OCR_EXERCISE_PROMPT,
  VLM_OCR_PROMPT_VERSION,
} from '../types/constants.js';
import {
  BridgeQuestionSolveModeSchema,
  BridgeTaskKindSchema,
  DiagramSchema,
  ExerciseSolveModeSchema,
  LLMChapterOutputSchema,
  LLMExerciseBatchOutputSchema,
  LLMExerciseExtractOnlyOutputSchema,
  LLMMoreQuestionsOutputSchema,
  LLMSingleQuestionSolveOutputSchema,
  VlmPageArtifactSchema,
  type BridgeQuestionSolveMode,
  type BridgeTaskKind,
  type Chapter,
  type ChapterKind,
  type ChapterNotesJSON,
  type Course,
  type Diagram,
  type ExerciseBatchArtifact,
  type ExerciseSolveMode,
  type LLMChapterOutput,
  type ManualPageOverride,
  type PageKind,
  type Question,
  type QuestionOverrideEntry,
  type QuestionSolvedBy,
  type Segment,
  type Source,
  type VlmPageArtifact,
} from '../types/schemas.js';
import { isCoursewareSourceKind } from '../utils/chapter-groups.js';
import {
  detectFigureQuestion,
  resolveQuestionAnswerStatus,
  sanitizeDiagramSvg,
  validateMermaidSyntax,
} from '../utils/diagram-utils.js';
import {
  diagnoseJsonTruncation,
  extractJsonCandidates,
  repairAndParseJsonWithMeta,
  stripThinkingBlocks,
} from '../utils/json-repair.js';
import { getRecommendedQuestionRange } from '../utils/quiz-utils.js';
import { containmentRatio, normalizeForDedupe } from '../utils/text-utils.js';
import { ALIGNMENT_THRESHOLDS } from '../types/constants.js';
import { buildAnkiCards, exportCardsToAnkiCsv } from './anki-builder.js';
import {
  buildOutlineChapterMap,
  extractAnswerKeyEntriesFromPages,
  matchAndBackfillQuestions,
  type AnswerKeyPageInput,
  type BackfillTargetQuestion,
} from './answer-key-extractor.js';
import {
  BRIDGE_HASH_MODEL,
  computePptxSlideImageFingerprint,
  computeVlmPageInputHash,
  evaluateExerciseChapterCache,
  isLectureChapterCacheValid,
  isVlmPageArtifactValid,
  resolveEffectiveExerciseBatchSize,
} from './cache-validity.js';
import {
  LECTURE_CHAPTER_SYSTEM_PROMPT,
  buildLectureChapterUserPrompt,
  computeChapterInputHash,
  materializeChapterOutput,
} from './chapter-generator.js';
import { buildChapterRefContext, normRef, type ChapterRefContext } from './citation-validator.js';
import { estimateCourseCost } from './estimator.js';
import { classifySourceExercisePages } from './exercise-detector.js';
import {
  EXERCISE_EXTRACT_ONLY_SYSTEM_PROMPT,
  EXERCISE_SYSTEM_PROMPT,
  assembleExerciseChapter,
  buildExerciseBatchPrompt,
  computeExerciseBatchInputHash,
  materializeExerciseBatchOutput,
  resolveEffectiveExerciseSolveMode,
  splitDenseExercisePageText,
  splitExercisePagesIntoBatches,
  type ExerciseBatchSpec,
  type ParsedExerciseBatchPayload,
} from './exercise-extractor.js';
import { deduplicateQuestions } from './question-deduper.js';
import {
  DIAGRAM_ONLY_SYSTEM_PROMPT,
  TEXT_SOLVE_SYSTEM_PROMPT,
  buildDiagramOnlyPrompt,
  buildQuestionPromptBody,
  extractValidatedDiagram,
  type VisionAttachmentDescriptor,
} from './question-solver.js';
import {
  QUESTION_VARIANT_SYSTEM_PROMPT,
  buildQuestionVariantUserPrompt,
  formatVariantSourceLabel,
  materializeQuestionVariants,
  normalizeVariantCount,
  type QuestionVariantCount,
} from './question-variant.js';
import { detectSuspiciousVlmSolving, hydrateSegmentText } from './segment-hydrator.js';

export const DEFAULT_BRIDGE_PROVIDER_LABEL = 'agent-subscription' as const;
export const BRIDGE_LECTURE_CHAR_BUDGET = 28_000;
export const BRIDGE_EXERCISE_BATCH_CHAR_BUDGET = 12_000;
export const BRIDGE_EXERCISE_CONCISE_THRESHOLD = 6_000;

const MAX_BRIDGE_VLM_TEXT_CHARS = 100_000;
const SAFE_SEGMENT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const BATCH_TAG_RE = /^b0*([1-9]\d*)$/;
const PART_TAG_RE = /^p([1-9]\d*)\/([1-9]\d*)$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const BATCH_FIGURE_CUE_RE =
  /(?:\[插图[：:]|如图所示|见图\s*\d|如图\s*\d|图\s*\d+[-–—.]\d+|下图中|右图中|左图中|电路图|方框图|信号流图|波特图|根轨迹图|几何图)/;

const LECTURE_ARRAY_CAPS: ReadonlyArray<{
  path: string;
  get: (o: Record<string, unknown>) => unknown;
  cap: number;
}> = [
  {
    path: 'summary.keyTakeaways',
    get: (o) => (o.summary as Record<string, unknown> | undefined)?.keyTakeaways,
    cap: 6,
  },
  {
    path: 'summary.examFocus',
    get: (o) => (o.summary as Record<string, unknown> | undefined)?.examFocus,
    cap: 4,
  },
  { path: 'formulas', get: (o) => o.formulas, cap: 8 },
  {
    path: 'full.concepts',
    get: (o) => (o.full as Record<string, unknown> | undefined)?.concepts,
    cap: 6,
  },
  {
    path: 'full.derivations',
    get: (o) => (o.full as Record<string, unknown> | undefined)?.derivations,
    cap: 3,
  },
  {
    path: 'full.examples',
    get: (o) => (o.full as Record<string, unknown> | undefined)?.examples,
    cap: 3,
  },
  {
    path: 'full.pitfalls',
    get: (o) => (o.full as Record<string, unknown> | undefined)?.pitfalls,
    cap: 5,
  },
  { path: 'supplements', get: (o) => o.supplements, cap: 4 },
];

export type ParsedBridgeTaskId =
  | { kind: 'vlm_page'; sourceId: string; page: number; canonicalId: string }
  | {
      kind: 'lecture_chapter';
      chapterId: string;
      partIndex?: number;
      totalParts?: number;
      canonicalId: string;
    }
  | {
      kind: 'exercise_batch';
      chapterId: string;
      batchIndex: number;
      partIndex?: number;
      totalParts?: number;
      canonicalId: string;
    }
  | {
      kind: 'question_solve';
      questionId: string;
      explicitMode?: BridgeQuestionSolveMode;
      canonicalId: string;
    }
  | {
      kind: 'question_variant';
      questionId: string;
      variantCount?: QuestionVariantCount;
      canonicalId: string;
    };

export interface BridgeEngineDeps {
  store: FSStore;
  configStore: ConfigStore;
  /** Internal test hook invoked inside transaction right before final course sync (for rollback tests). */
  onBeforeFinalizeStats?: (taskId: string) => Promise<void> | void;
}

export interface ListBridgeTasksOptions {
  chapterIds?: string[];
  kinds?: BridgeTaskKind[];
  includeCompleted?: boolean;
  solveMode?: ExerciseSolveMode;
  questionMode?: BridgeQuestionSolveMode;
  exerciseBatchSize?: number;
}

export interface BridgeBudgetSplitItem {
  partIndex: number;
  totalParts: number;
  label: string;
  taskId: string;
  estimatedChars: number;
}

export interface BridgeContextBudget {
  estimatedChars: number;
  estimatedTokens: number;
  maxRecommendedChars: number;
  status: 'ok' | 'dense_concise' | 'too_large';
  splitPlan?: BridgeBudgetSplitItem[];
}

export interface BridgeTaskItem {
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
  tooLarge?: boolean;
}

export interface BridgeTaskSummary {
  total: number;
  pending: number;
  completed: number;
  requiresVisionPending: number;
  byKind: Record<BridgeTaskKind, { total: number; pending: number; completed: number }>;
}

export interface BridgeTaskListResult {
  courseId: string;
  courseTitle: string;
  courseStatus: Course['status'];
  solveMode: 'extract_only' | 'solve_all';
  exerciseBatchSize: number;
  tasks: BridgeTaskItem[];
  summary: BridgeTaskSummary;
}

export interface ExportBridgeTaskOptions {
  outDir?: string;
  renderPng?: boolean;
  solveMode?: ExerciseSolveMode;
  questionMode?: BridgeQuestionSolveMode;
  variantCount?: QuestionVariantCount;
  exerciseBatchSize?: number;
  /** Optional PNG render hook for testing without requiring Poppler pdftoppm. */
  renderPdfPage?: (pdfPath: string, page: number) => Promise<Buffer>;
}

export interface BridgeExportedTask {
  courseId: string;
  taskId: string;
  kind: BridgeTaskKind;
  title: string;
  status: 'pending' | 'completed';
  /** Deterministic fingerprint of export inputs/hydration/mode; pass back as `expectedSnapshotHash` to reject stale imports. */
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
  budget?: BridgeContextBudget;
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
    variantCount?: QuestionVariantCount;
    hasPdftoppm?: boolean;
  };
}

export interface ImportBridgeResultInput {
  rawText: string;
  providerLabel?: string;
  solveMode?: ExerciseSolveMode;
  questionMode?: BridgeQuestionSolveMode;
  variantCount?: QuestionVariantCount;
  exerciseBatchSize?: number;
  /** Optional snapshot fingerprint returned by `exportBridgeTask`; mismatches fail fast with stale-export error. */
  expectedSnapshotHash?: string;
  /** Explicitly allow overwriting an existing `official` or `user_edited` question answer in `question_solve` solve mode. */
  force?: boolean;
  /** Explicitly confirms the importing agent/user actually inspected visual page/slide images (marks `solvedBy: 'vision'`). */
  usedVision?: boolean;
}

export interface BridgeImportResult {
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
    partIndex?: number;
    totalParts?: number;
    completedParts?: number;
    assembledParent?: boolean;
    answerEntryCount?: number;
    solveMode?: 'extract_only' | 'solve_all';
    questionId?: string;
    questionMode?: BridgeQuestionSolveMode;
    droppedDuplicates?: number;
    hasDiagram?: boolean;
  };
}

export interface FinalizeBridgeCourseOptions {
  solveMode?: ExerciseSolveMode;
  exerciseBatchSize?: number;
}

export interface BridgeFinalizeResult {
  course: Course;
  chapters: Chapter[];
  reclassification: {
    newlyDetectedExercisePages: number;
    promotedExerciseChapterIds: string[];
    protectedChapterIds: string[];
  };
  backfill: {
    ran: boolean;
    extractedCount: number;
    matchedCount: number;
    preservedUserEditedCount: number;
    preservedOfficialCount: number;
    unmatchedEntryCount: number;
    remainingPendingCount: number;
  };
  stats: Course['stats'];
  remainingTasks: BridgeTaskSummary;
}

// ============================================================================
// Core Path Safety Guards (C-P1-1, C-P2-4, C-P3-1)
// ============================================================================

function stripWindowsExtendedPrefix(p: string): string {
  if (process.platform !== 'win32') return p;
  if (p.startsWith('\\\\?\\UNC\\')) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

function normalizeForCaseCompare(p: string): string {
  const cleaned = stripWindowsExtendedPrefix(path.resolve(p));
  return process.platform === 'win32' || process.platform === 'darwin'
    ? cleaned.toLowerCase()
    : cleaned;
}

/**
 * Resolve canonical realpath for a target path even when leaf directories/files do not yet exist:
 * walks up to the deepest existing ancestor, calls `fs.realpath` (resolving symlinks, junctions,
 * and Windows 8.3 short names), then appends remaining normalized segments.
 */
export async function canonicalizePathWithAncestors(rawPath: string): Promise<string> {
  const abs = stripWindowsExtendedPrefix(path.resolve(rawPath));
  const tail: string[] = [];
  let cursor = abs;

  while (true) {
    try {
      const real = stripWindowsExtendedPrefix(await fs.realpath(cursor));
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return abs;
      }
      tail.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

/**
 * Check whether `targetPath` is equal to or strictly inside `baseDir` using `path.relative`
 * (safe on Windows drive roots like `C:\` and case-insensitive on Windows/macOS).
 */
export function isPathSameOrInside(targetPath: string, baseDir: string): boolean {
  const targetComp = normalizeForCaseCompare(targetPath);
  const baseComp = normalizeForCaseCompare(baseDir);
  if (targetComp === baseComp) return true;
  const rel = path.relative(baseComp, targetComp);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const BRIDGE_RENDERS_WHITELIST_RE = /^courses\/[a-zA-Z0-9_-]+\/artifacts\/bridge-renders(?:\/|$)/i;

/**
 * Strict whitelist path guard shared by Core (`exportBridgeTask`) and CLI (`--out` / `--out-dir`):
 * - Resolves symlinks, junctions, Windows 8.3 short names, and `\\?\` prefixes via `realpath`.
 * - Rejects EVERY path inside `dataDir` EXCEPT `mode === 'dir'` pointing inside
 *   `dataDir/courses/<courseId>/artifacts/bridge-renders`.
 * - Rejects symlinks at target file path and mismatched file/directory types.
 */
export async function assertSafeBridgeTargetPath(params: {
  rawPath: string;
  dataDir: string;
  mode: 'file' | 'dir';
  label: string;
  baseCwd?: string;
}): Promise<string> {
  const trimmed = String(params.rawPath ?? '').trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new ValidationError(`非法 ${params.label} 路径：${params.rawPath}`);
  }
  const base = params.baseCwd ? path.resolve(params.baseCwd) : process.cwd();
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(base, trimmed);

  // Inspect lstat before following any leaf symlink
  const lst = await fs.lstat(resolved).catch(() => null);
  if (params.mode === 'file' && lst?.isSymbolicLink()) {
    throw new ValidationError(
      `安全拦截：${params.label} 目标路径为符号链接，禁止写入（${resolved}）。`,
    );
  }

  const [canonicalTarget, canonicalDataDir] = await Promise.all([
    canonicalizePathWithAncestors(resolved),
    canonicalizePathWithAncestors(params.dataDir),
  ]);

  if (isPathSameOrInside(canonicalTarget, canonicalDataDir)) {
    const relPosix = path
      .relative(normalizeForCaseCompare(canonicalDataDir), normalizeForCaseCompare(canonicalTarget))
      .replace(/\\/g, '/');
    const isAllowedRenderDir = params.mode === 'dir' && BRIDGE_RENDERS_WHITELIST_RE.test(relPosix);
    if (!isAllowedRenderDir) {
      throw new ValidationError(
        `安全拦截：${params.label} 路径不允许写入 data 目录内部状态路径（${resolved}），请改用数据目录之外的独立路径。`,
      );
    }
  }

  const st = await fs.stat(resolved).catch(() => null);
  if (params.mode === 'file' && st && st.isDirectory()) {
    throw new ValidationError(
      `无效 ${params.label}：目标路径已是目录，请指定文件路径（${resolved}）。`,
    );
  }
  if (params.mode === 'dir' && st && !st.isDirectory()) {
    throw new ValidationError(
      `无效 ${params.label}：目标路径已是普通文件，请指定目录路径（${resolved}）。`,
    );
  }
  return resolved;
}

// ============================================================================
// Transactional File Rollback Helper (C-P1-2)
// ============================================================================

interface FileSnapshot {
  filePath: string;
  existed: boolean;
  content?: Buffer;
}

async function withFileRollback<T>(pathsToSnapshot: string[], fn: () => Promise<T>): Promise<T> {
  const uniquePaths = [...new Set(pathsToSnapshot)];
  const snapshots: FileSnapshot[] = [];
  for (const filePath of uniquePaths) {
    try {
      const content = await fs.readFile(filePath);
      snapshots.push({ filePath, existed: true, content });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        snapshots.push({ filePath, existed: false });
      } else {
        throw err;
      }
    }
  }

  try {
    return await fn();
  } catch (err) {
    for (let i = snapshots.length - 1; i >= 0; i--) {
      const snap = snapshots[i]!;
      try {
        if (snap.existed && snap.content !== undefined) {
          await writeFileAtomic(snap.filePath, snap.content);
        } else {
          await fs.rm(snap.filePath, { force: true });
        }
      } catch {
        /* best-effort rollback */
      }
    }
    throw err;
  }
}

// ============================================================================
// Task ID Parsing (supporting :p<k>/<N> shards & :diagram_only explicit mode)
// ============================================================================

function assertSafeSegmentId(id: string, label: string): void {
  if (!SAFE_SEGMENT_ID_RE.test(id)) {
    throw new ValidationError(`非法 ${label}：${id}`);
  }
}

function parsePartTag(raw: string): { partIndex: number; totalParts: number } {
  const m = PART_TAG_RE.exec(raw);
  if (!m) {
    throw new ValidationError(`无效分片标识：${raw}（应为 p1/2、p2/2 等正整数分片格式）`);
  }
  const partIndex = Number.parseInt(m[1]!, 10);
  const totalParts = Number.parseInt(m[2]!, 10);
  if (totalParts < 2 || partIndex < 1 || partIndex > totalParts) {
    throw new ValidationError(
      `无效分片范围：${raw}（需满足 1 <= partIndex <= totalParts 且 totalParts >= 2）`,
    );
  }
  return { partIndex, totalParts };
}

export function parseBridgeTaskId(rawTaskId: string): ParsedBridgeTaskId {
  const trimmed = String(rawTaskId ?? '').trim();
  if (!trimmed) {
    throw new ValidationError(
      'taskId 不能为空（支持格式：vlm_page:<sourceId>:<page> | lecture_chapter:<chapterId>[:p<k>/<N>] | exercise_batch:<chapterId>:b<batchIndex>[:p<k>/<N>] | question_solve:<questionId>[:solve|:diagram_only] | question_variant:<questionId>[:c1|:c2|:c3]）',
    );
  }
  const parts = trimmed.split(':');
  const kind = parts[0];

  if (kind === 'vlm_page') {
    if (parts.length !== 3) {
      throw new ValidationError(
        `无效 vlm_page 任务标识：${trimmed}（应为 vlm_page:<sourceId>:<page>）`,
      );
    }
    const sourceId = parts[1]!;
    const pageRaw = parts[2]!;
    assertSafeSegmentId(sourceId, 'sourceId');
    if (!POSITIVE_INT_RE.test(pageRaw)) {
      throw new ValidationError(`无效页码：${pageRaw}（必须为正整数）`);
    }
    const page = Number.parseInt(pageRaw, 10);
    return { kind: 'vlm_page', sourceId, page, canonicalId: `vlm_page:${sourceId}:${page}` };
  }

  if (kind === 'lecture_chapter') {
    if (parts.length !== 2 && parts.length !== 3) {
      throw new ValidationError(
        `无效 lecture_chapter 任务标识：${trimmed}（应为 lecture_chapter:<chapterId> 或 lecture_chapter:<chapterId>:p<k>/<N>）`,
      );
    }
    const chapterId = parts[1]!;
    assertSafeSegmentId(chapterId, 'chapterId');
    if (parts.length === 3) {
      const { partIndex, totalParts } = parsePartTag(parts[2]!);
      return {
        kind: 'lecture_chapter',
        chapterId,
        partIndex,
        totalParts,
        canonicalId: `lecture_chapter:${chapterId}:p${partIndex}/${totalParts}`,
      };
    }
    return {
      kind: 'lecture_chapter',
      chapterId,
      canonicalId: `lecture_chapter:${chapterId}`,
    };
  }

  if (kind === 'exercise_batch') {
    if (parts.length !== 3 && parts.length !== 4) {
      throw new ValidationError(
        `无效 exercise_batch 任务标识：${trimmed}（应为 exercise_batch:<chapterId>:b<batchIndex> 或 exercise_batch:<chapterId>:b<batchIndex>:p<k>/<N>）`,
      );
    }
    const chapterId = parts[1]!;
    const batchRaw = parts[2]!;
    assertSafeSegmentId(chapterId, 'chapterId');
    const m = BATCH_TAG_RE.exec(batchRaw);
    if (!m) {
      throw new ValidationError(`无效批次标识：${batchRaw}（应为 b1、b2 等正整数批次）`);
    }
    const batchIndex = Number.parseInt(m[1]!, 10);
    if (parts.length === 4) {
      const { partIndex, totalParts } = parsePartTag(parts[3]!);
      return {
        kind: 'exercise_batch',
        chapterId,
        batchIndex,
        partIndex,
        totalParts,
        canonicalId: `exercise_batch:${chapterId}:b${batchIndex}:p${partIndex}/${totalParts}`,
      };
    }
    return {
      kind: 'exercise_batch',
      chapterId,
      batchIndex,
      canonicalId: `exercise_batch:${chapterId}:b${batchIndex}`,
    };
  }

  if (kind === 'question_solve' || kind === 'question_diagram') {
    if (kind === 'question_diagram') {
      if (parts.length !== 2) {
        throw new ValidationError(
          `无效 question_diagram 任务标识：${trimmed}（应为 question_diagram:<questionId>）`,
        );
      }
      const questionId = parts[1]!;
      assertSafeSegmentId(questionId, 'questionId');
      return {
        kind: 'question_solve',
        questionId,
        explicitMode: 'diagram_only',
        canonicalId: `question_solve:${questionId}:diagram_only`,
      };
    }
    if (parts.length !== 2 && parts.length !== 3) {
      throw new ValidationError(
        `无效 question_solve 任务标识：${trimmed}（应为 question_solve:<questionId> 或 question_solve:<questionId>:diagram_only）`,
      );
    }
    const questionId = parts[1]!;
    assertSafeSegmentId(questionId, 'questionId');
    if (parts.length === 3) {
      const rawMode = parts[2]!;
      if (rawMode !== 'solve' && rawMode !== 'diagram_only') {
        throw new ValidationError(
          `无效单题任务模式后缀：${rawMode}（允许值：solve | diagram_only）`,
        );
      }
      return {
        kind: 'question_solve',
        questionId,
        explicitMode: rawMode,
        canonicalId:
          rawMode === 'diagram_only'
            ? `question_solve:${questionId}:diagram_only`
            : `question_solve:${questionId}`,
      };
    }
    return {
      kind: 'question_solve',
      questionId,
      canonicalId: `question_solve:${questionId}`,
    };
  }

  if (kind === 'question_variant') {
    if (parts.length !== 2 && parts.length !== 3) {
      throw new ValidationError(
        `无效 question_variant 任务标识：${trimmed}（应为 question_variant:<questionId> 或 question_variant:<questionId>:c<1|2|3>）`,
      );
    }
    const questionId = parts[1]!;
    assertSafeSegmentId(questionId, 'questionId');
    if (parts.length === 3) {
      const m = /^c([1-3])$/i.exec(parts[2]!);
      if (!m) {
        throw new ValidationError(`无效变式题数量后缀：${parts[2]!}（允许值：c1 | c2 | c3）`);
      }
      const variantCount = Number.parseInt(m[1]!, 10) as QuestionVariantCount;
      return {
        kind: 'question_variant',
        questionId,
        variantCount,
        canonicalId: `question_variant:${questionId}:c${variantCount}`,
      };
    }
    return {
      kind: 'question_variant',
      questionId,
      canonicalId: `question_variant:${questionId}`,
    };
  }

  throw new ValidationError(
    `未知任务标识：${trimmed}（支持前缀：vlm_page: | lecture_chapter: | exercise_batch: | question_solve: | question_variant:）`,
  );
}

function resolveQuestionMode(
  parsed: Extract<ParsedBridgeTaskId, { kind: 'question_solve' }>,
  explicitOption?: BridgeQuestionSolveMode,
): BridgeQuestionSolveMode {
  if (explicitOption !== undefined) {
    const qm = BridgeQuestionSolveModeSchema.safeParse(explicitOption);
    if (!qm.success) {
      throw new ValidationError(
        `无效 questionMode：${String(explicitOption)}（允许值：solve | diagram_only）`,
      );
    }
  }
  if (parsed.explicitMode && explicitOption && parsed.explicitMode !== explicitOption) {
    throw new ValidationError(
      `任务标识模式（${parsed.explicitMode}）与参数 --mode / questionMode（${explicitOption}）冲突，请保持一致。`,
    );
  }
  return parsed.explicitMode ?? explicitOption ?? 'solve';
}

function normalizeProviderLabel(raw?: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 64);
  return cleaned || DEFAULT_BRIDGE_PROVIDER_LABEL;
}

// ============================================================================
// Field-Path Error Formatting & Strict Bridge Validation Helpers
// ============================================================================

function formatZodPath(segments: Array<string | number>): string {
  if (segments.length === 0) return '(root)';
  let out = '';
  for (const seg of segments) {
    if (typeof seg === 'number') {
      out += `[${seg}]`;
    } else if (out.length === 0) {
      out = seg;
    } else {
      out += `.${seg}`;
    }
  }
  return out;
}

function formatZodValidationError(
  error: ZodError,
  taskId: string,
  pathPrefix: Array<string | number> = [],
): ValidationError {
  const lines = error.issues.map((issue) => {
    const fullPath = formatZodPath([...pathPrefix, ...issue.path]);
    return `- ${fullPath}：${issue.message}`;
  });
  return new ValidationError(
    `任务 ${taskId} 的 JSON 字段校验失败（共 ${lines.length} 处错误，请按字段路径修正后重新导入）：\n${lines.join('\n')}`,
  );
}

function buildFieldIssuesError(taskId: string, issues: string[]): ValidationError {
  return new ValidationError(
    `任务 ${taskId} 的 JSON 字段校验失败（共 ${issues.length} 处错误，请按字段路径修正后重新导入）：\n${issues.join('\n')}`,
  );
}

function extractRawRefTokens(val: unknown): string[] | null {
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
  return null;
}

/**
 * Validate optional or required `diagram` object strictly before Zod coercion (D-P2-1):
 * - Only `undefined` or `null` means omitted.
 * - Any non-null value MUST have valid `kind` ("svg" | "mermaid"), non-empty `code`,
 *   pass `sanitizeDiagramSvg` (for svg) or `validateMermaidSyntax` (for mermaid).
 */
function validateStrictDiagramField(
  rawDiagram: unknown,
  fieldPath: string,
  issues: string[],
): void {
  if (rawDiagram === undefined || rawDiagram === null) return;
  if (typeof rawDiagram !== 'object' || Array.isArray(rawDiagram)) {
    issues.push(
      `- ${fieldPath}：diagram 必须为对象 {"kind":"svg"|"mermaid","code":"...","caption":"..."}，不需要配图时请省略或置 null`,
    );
    return;
  }
  const obj = rawDiagram as Record<string, unknown>;
  const rawKind = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : '';
  if (rawKind !== 'svg' && rawKind !== 'mermaid') {
    issues.push(
      `- ${fieldPath}.kind：不支持的示意图类型 "${String(obj.kind ?? '')}"（仅允许 "svg" 或 "mermaid"）`,
    );
    return;
  }
  const rawCode = typeof obj.code === 'string' ? obj.code.trim() : '';
  if (!rawCode) {
    issues.push(`- ${fieldPath}.code：示意图代码不能为空`);
    return;
  }
  if (rawKind === 'svg') {
    const clean = sanitizeDiagramSvg(rawCode);
    if (!clean) {
      issues.push(
        `- ${fieldPath}.code：SVG 示意图未通过安全白名单校验或结构不完整（必须含合法 <svg viewBox="..."> 及可视图形，严禁 <script>/<foreignObject>/事件属性/外链）`,
      );
    }
  } else {
    const checked = validateMermaidSyntax(rawCode);
    if (!checked.ok) {
      issues.push(`- ${fieldPath}.code：${checked.error}`);
    }
  }
}

function validateRefsListField(
  rawRefs: unknown,
  fieldPath: string,
  ctx: ChapterRefContext,
  allowedRefs: string[],
  issues: string[],
  opts?: { transcriptOnly?: boolean },
): void {
  if (allowedRefs.length === 0) return;
  const tokens = extractRawRefTokens(rawRefs);
  if (!tokens || tokens.length === 0) {
    issues.push(
      `- ${fieldPath}：缺少有效引用短号（必须至少包含 1 个允许短号：${allowedRefs.join(', ')}）`,
    );
    return;
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const entry = ctx.refMap.get(normRef(token));
    if (!entry) {
      issues.push(
        `- ${fieldPath}[${i}]："${token}" 不在允许引用列表 [${allowedRefs.join(', ')}] 中`,
      );
      continue;
    }
    if (
      opts?.transcriptOnly &&
      (entry.segment.kind === 'pdf_page' || !ctx.alignedSegmentIdSet.has(entry.segment.id))
    ) {
      issues.push(
        `- ${fieldPath}[${i}]："${token}" 不是已对齐逐字稿短号（supplements 仅允许引用已对齐逐字稿 T*/§*）`,
      );
    }
  }
}

function checkLectureArrayCaps(rawObj: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  for (const spec of LECTURE_ARRAY_CAPS) {
    const val = spec.get(rawObj);
    if (Array.isArray(val) && val.length > spec.cap) {
      warnings.push(
        `字段 ${spec.path} 接收 ${val.length} 条，超出上限 ${spec.cap} 条，已按上限保留前 ${spec.cap} 条（丢弃 ${val.length - spec.cap} 条）。`,
      );
    }
  }
  return warnings;
}

function validateStrictLectureContract(params: {
  rawObj: unknown;
  ctx: ChapterRefContext;
  allowedRefs: string[];
  hasReadableText: boolean;
  taskId: string;
}):
  | { ok: true; data: LLMChapterOutput; warnings: string[] }
  | { ok: false; error: ValidationError; score: number } {
  const { rawObj, ctx, allowedRefs, hasReadableText, taskId } = params;
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    return {
      ok: false,
      score: 0,
      error: buildFieldIssuesError(taskId, ['- (root)：必须输出 JSON 对象']),
    };
  }
  const obj = rawObj as Record<string, unknown>;
  let score = 0;
  for (const k of ['summary', 'formulas', 'full', 'supplements', 'questions']) {
    if (k in obj) score++;
  }

  // Run Zod schema first so standard structural errors (e.g. summary.overview, questions[0].options) surface cleanly
  const zodRes = LLMChapterOutputSchema.safeParse(obj);
  if (!zodRes.success) {
    return {
      ok: false,
      score,
      error: formatZodValidationError(zodRes.error, taskId),
    };
  }

  const issues: string[] = [];
  const warnings: string[] = checkLectureArrayCaps(obj);

  // D-P0-2: Anti-empty-shell structural contract
  if (!obj.full || typeof obj.full !== 'object' || Array.isArray(obj.full)) {
    issues.push('- full：缺少必填对象字段 full（含 concepts / derivations / examples / pitfalls）');
  }
  if (!Array.isArray(obj.questions)) {
    issues.push('- questions：缺少必填数组字段 questions');
  }

  const data = zodRes.data;
  if (hasReadableText) {
    const totalContentItems =
      data.summary.keyTakeaways.length +
      data.summary.examFocus.length +
      data.formulas.length +
      data.full.concepts.length +
      data.full.derivations.length +
      data.full.examples.length +
      data.full.pitfalls.length +
      data.questions.length;
    const overviewText = data.summary.overview.trim();
    const hasValidOverview = overviewText.length >= 10;
    // Allow honest `questions: []` for TOC / preface / reference-only pages when summary.overview explains the content,
    // while still rejecting completely empty shell notes.
    if (totalContentItems === 0 && !hasValidOverview) {
      issues.push(
        '- (root)：本章包含可读正文，不能提交空壳笔记（keyTakeaways / formulas / full / questions 不能全部为空，且 summary.overview 须为有效概述）',
      );
    }
  }

  // D-P2-1: Strict diagram validation on raw inputs BEFORE silent OptionalDiagramSchema drop
  const rawFull = (obj.full && typeof obj.full === 'object' ? obj.full : {}) as Record<
    string,
    unknown
  >;
  if (Array.isArray(rawFull.concepts)) {
    rawFull.concepts.forEach((c, i) => {
      if (c && typeof c === 'object') {
        validateStrictDiagramField(
          (c as Record<string, unknown>).diagram,
          `full.concepts[${i}].diagram`,
          issues,
        );
      }
    });
  }
  if (Array.isArray(rawFull.derivations)) {
    rawFull.derivations.forEach((d, i) => {
      if (d && typeof d === 'object') {
        validateStrictDiagramField(
          (d as Record<string, unknown>).diagram,
          `full.derivations[${i}].diagram`,
          issues,
        );
      }
    });
  }
  if (Array.isArray(obj.questions)) {
    obj.questions.forEach((q, i) => {
      if (q && typeof q === 'object') {
        validateStrictDiagramField(
          (q as Record<string, unknown>).diagram,
          `questions[${i}].diagram`,
          issues,
        );
      }
    });
  }

  // D-P1-5: Strict refs & supplement whitelist validation
  const rawSummary = (obj.summary && typeof obj.summary === 'object' ? obj.summary : {}) as Record<
    string,
    unknown
  >;
  if (Array.isArray(rawSummary.keyTakeaways)) {
    rawSummary.keyTakeaways.slice(0, 6).forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `summary.keyTakeaways[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }
  if (Array.isArray(rawSummary.examFocus)) {
    rawSummary.examFocus.slice(0, 4).forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `summary.examFocus[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }
  if (Array.isArray(obj.formulas)) {
    obj.formulas.slice(0, 8).forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `formulas[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }
  if (Array.isArray(rawFull.concepts)) {
    rawFull.concepts.slice(0, 6).forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `full.concepts[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }
  if (Array.isArray(rawFull.derivations)) {
    rawFull.derivations.slice(0, 3).forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `full.derivations[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }
  if (Array.isArray(rawFull.examples)) {
    rawFull.examples.slice(0, 3).forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `full.examples[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }
  if (Array.isArray(rawFull.pitfalls)) {
    rawFull.pitfalls.slice(0, 5).forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `full.pitfalls[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }
  if (Array.isArray(obj.questions)) {
    obj.questions.forEach((item, i) => {
      if (item && typeof item === 'object') {
        validateRefsListField(
          (item as Record<string, unknown>).refs,
          `questions[${i}].refs`,
          ctx,
          allowedRefs,
          issues,
        );
      }
    });
  }

  // Supplements strict aligned-transcript guard + overlap warning
  if (Array.isArray(obj.supplements) && obj.supplements.length > 0) {
    const hasAlignment =
      ctx.modality === 'mixed' &&
      Boolean(ctx.chapter.alignment && ctx.chapter.alignment.segmentIds.length > 0);
    if (!hasAlignment) {
      issues.push('- supplements：本章无已对齐课堂逐字稿，supplements 必须为空数组 []');
    } else {
      obj.supplements.slice(0, 4).forEach((item, i) => {
        if (!item || typeof item !== 'object') return;
        const sup = item as Record<string, unknown>;
        validateRefsListField(
          sup.refs,
          `supplements[${i}].refs`,
          ctx,
          [...ctx.transcriptRefs, ...ctx.textRefs],
          issues,
          { transcriptOnly: true },
        );
        if (
          typeof sup.content === 'string' &&
          ctx.chapterPdfText.length >= 40 &&
          containmentRatio(sup.content, ctx.chapterPdfText) >=
            ALIGNMENT_THRESHOLDS.noveltyMaxPdfOverlap
        ) {
          warnings.push(
            `supplements[${i}]（${String(sup.title ?? '')}）与 PDF 讲义正文重复度过高，已自动过滤。`,
          );
        }
      });
    }
  }

  if (issues.length > 0) {
    return {
      ok: false,
      score: score + 2,
      error: buildFieldIssuesError(taskId, issues),
    };
  }
  return { ok: true, data, warnings };
}

function validateStrictExerciseContract(params: {
  rawObj: unknown;
  ctx: ChapterRefContext;
  allowedRefs: string[];
  solveMode: 'extract_only' | 'solve_all';
  hasReadableText: boolean;
  isAnswerBatch: boolean;
  taskId: string;
}):
  | { ok: true; data: ParsedExerciseBatchPayload; warnings: string[] }
  | { ok: false; error: ValidationError; score: number } {
  const { rawObj, ctx, allowedRefs, solveMode, hasReadableText, isAnswerBatch, taskId } = params;
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    return {
      ok: false,
      score: 0,
      error: buildFieldIssuesError(taskId, ['- (root)：必须输出 JSON 对象']),
    };
  }
  const obj = rawObj as Record<string, unknown>;
  let score = 0;
  for (const k of ['questions', 'answerEntries', 'questionTypes', 'pitfalls', 'formulas']) {
    if (k in obj) score++;
  }

  const zodRes =
    solveMode === 'extract_only'
      ? LLMExerciseExtractOnlyOutputSchema.safeParse(obj)
      : LLMExerciseBatchOutputSchema.safeParse(obj);
  if (!zodRes.success) {
    return {
      ok: false,
      score,
      error: formatZodValidationError(zodRes.error, taskId),
    };
  }

  const issues: string[] = [];
  const warnings: string[] = [];

  // D-P0-2: Anti-empty-shell structural contract
  if (!Array.isArray(obj.questions) && !Array.isArray(obj.answerEntries)) {
    issues.push('- questions：缺少必填数组字段 questions（或 answerEntries）');
  }
  const data = zodRes.data;
  if (hasReadableText && data.questions.length === 0 && data.answerEntries.length === 0) {
    issues.push(
      isAnswerBatch
        ? '- answerEntries：本批为可读参考答案页，answerEntries 与 questions 不能同时为空'
        : '- questions：本批次包含可读习题正文，questions 与 answerEntries 不能同时为空',
    );
  }

  // D-P1-4 + D-P1-5 + D-P2-1: Explicit answerInferred, strict refs, strict diagram
  if (Array.isArray(obj.questions)) {
    obj.questions.forEach((rawQ, i) => {
      if (!rawQ || typeof rawQ !== 'object') return;
      const rq = rawQ as Record<string, unknown>;
      const ansText =
        typeof rq.answer === 'string' || typeof rq.answer === 'number'
          ? String(rq.answer).trim()
          : '';
      if (typeof rq.answerInferred !== 'boolean') {
        if (solveMode === 'solve_all' || ansText.length > 0) {
          issues.push(
            `- questions[${i}].answerInferred：必须显式提供布尔值（原书印有答案填 false，AI 推导填 true）`,
          );
        }
      }
      validateStrictDiagramField(rq.diagram, `questions[${i}].diagram`, issues);
      validateRefsListField(rq.refs, `questions[${i}].refs`, ctx, allowedRefs, issues);
    });
  }
  if (Array.isArray(obj.answerEntries)) {
    obj.answerEntries.forEach((rawAe, i) => {
      if (!rawAe || typeof rawAe !== 'object') return;
      validateRefsListField(
        (rawAe as Record<string, unknown>).refs,
        `answerEntries[${i}].refs`,
        ctx,
        allowedRefs,
        issues,
      );
    });
  }
  if (Array.isArray(obj.pitfalls)) {
    obj.pitfalls.forEach((rawPf, i) => {
      if (!rawPf || typeof rawPf !== 'object') return;
      validateRefsListField(
        (rawPf as Record<string, unknown>).refs,
        `pitfalls[${i}].refs`,
        ctx,
        allowedRefs,
        issues,
      );
    });
  }
  if (Array.isArray(obj.formulas)) {
    obj.formulas.forEach((rawF, i) => {
      if (!rawF || typeof rawF !== 'object') return;
      validateRefsListField(
        (rawF as Record<string, unknown>).refs,
        `formulas[${i}].refs`,
        ctx,
        allowedRefs,
        issues,
      );
    });
  }

  if (issues.length > 0) {
    return {
      ok: false,
      score: score + 2,
      error: buildFieldIssuesError(taskId, issues),
    };
  }
  return { ok: true, data, warnings };
}

function validateBridgeDiagramOnlyPayload(
  rawJson: unknown,
  taskId: string,
):
  | { ok: true; data: Diagram; warnings: string[] }
  | { ok: false; error: ValidationError; score: number } {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return {
      ok: false,
      score: 0,
      error: new ValidationError(
        `任务 ${taskId} 的 JSON 字段校验失败：\n- diagram：必须输出对象 {"diagram":{"kind":"svg"|"mermaid","code":"...","caption":"..."}}`,
      ),
    };
  }
  const obj = rawJson as Record<string, unknown>;
  const hasDiagramKey = 'diagram' in obj;
  const candidate = hasDiagramKey ? obj.diagram : rawJson;
  const score = hasDiagramKey ? 3 : 'kind' in obj && 'code' in obj ? 2 : 0;

  const issues: string[] = [];
  if (candidate === undefined || candidate === null) {
    issues.push(
      '- diagram：缺少必填字段 diagram（{"kind":"svg"|"mermaid","code":"...","caption":"..."}）',
    );
    return { ok: false, score, error: buildFieldIssuesError(taskId, issues) };
  }
  validateStrictDiagramField(candidate, 'diagram', issues);
  if (issues.length > 0) {
    return { ok: false, score: score + 1, error: buildFieldIssuesError(taskId, issues) };
  }

  const parsed = DiagramSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      score: score + 1,
      error: formatZodValidationError(parsed.error, taskId, ['diagram']),
    };
  }
  try {
    return { ok: true, data: extractValidatedDiagram(rawJson), warnings: [] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      score: score + 1,
      error: new ValidationError(`任务 ${taskId} 的 JSON 字段校验失败：\n- diagram.code：${msg}`),
    };
  }
}

function validateBridgeSingleSolvePayload(
  rawJson: unknown,
  taskId: string,
  questionId: string,
):
  | {
      ok: true;
      data: z.infer<typeof LLMSingleQuestionSolveOutputSchema>;
      warnings: string[];
    }
  | { ok: false; error: ValidationError; score: number } {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return {
      ok: false,
      score: 0,
      error: buildFieldIssuesError(taskId, ['- (root)：必须输出 JSON 对象']),
    };
  }
  const obj = rawJson as Record<string, unknown>;
  let score = 0;
  if ('answer' in obj) score += 2;
  if ('explanation' in obj) score += 2;
  if ('diagram' in obj) score += 1;

  // D-P2-2: Reject a diagram-only payload accidentally submitted under `solve` mode!
  if ('diagram' in obj && !('answer' in obj) && !('explanation' in obj)) {
    return {
      ok: false,
      score: 3,
      error: new ValidationError(
        `任务 ${taskId} 检测到仅含 diagram 的补图载荷，但当前导入模式为 solve。请改用 --mode diagram_only（或任务标识 question_solve:${questionId}:diagram_only）导入，避免误改原题答案。`,
      ),
    };
  }

  const issues: string[] = [];
  validateStrictDiagramField(obj.diagram, 'diagram', issues);
  const zodRes = LLMSingleQuestionSolveOutputSchema.safeParse(obj);
  if (!zodRes.success) {
    const zErr = formatZodValidationError(zodRes.error, taskId);
    if (issues.length > 0) {
      return {
        ok: false,
        score: score + 1,
        error: new ValidationError(`${zErr.message}\n${issues.join('\n')}`),
      };
    }
    return { ok: false, score: score + 1, error: zErr };
  }
  if (issues.length > 0) {
    return { ok: false, score: score + 2, error: buildFieldIssuesError(taskId, issues) };
  }

  // Normalize validated Mermaid code if present
  const data = { ...zodRes.data };
  if (data.diagram?.kind === 'mermaid') {
    const checked = validateMermaidSyntax(data.diagram.code);
    if (checked.ok) {
      data.diagram = { ...data.diagram, code: checked.code };
    }
  }
  return { ok: true, data, warnings: [] };
}

function validateBridgeQuestionVariantPayload(
  rawJson: unknown,
  taskId: string,
):
  | {
      ok: true;
      data: z.infer<typeof LLMMoreQuestionsOutputSchema>;
      warnings: string[];
    }
  | { ok: false; error: ValidationError; score: number } {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return {
      ok: false,
      score: 0,
      error: buildFieldIssuesError(taskId, ['- (root)：必须输出 JSON 对象 {"questions":[...]}']),
    };
  }
  const obj = rawJson as Record<string, unknown>;
  const score = Array.isArray(obj.questions) ? 4 : 0;
  if (!Array.isArray(obj.questions) || obj.questions.length === 0) {
    return {
      ok: false,
      score,
      error: buildFieldIssuesError(taskId, ['- questions：必须包含至少 1 道变式题']),
    };
  }
  const issues: string[] = [];
  obj.questions.forEach((item, idx) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      validateStrictDiagramField(
        (item as Record<string, unknown>).diagram,
        `questions[${idx}].diagram`,
        issues,
      );
    }
  });
  const zodRes = LLMMoreQuestionsOutputSchema.safeParse(obj);
  if (!zodRes.success) {
    const zErr = formatZodValidationError(zodRes.error, taskId);
    if (issues.length > 0) {
      return {
        ok: false,
        score: score + 1,
        error: new ValidationError(`${zErr.message}\n${issues.join('\n')}`),
      };
    }
    return { ok: false, score: score + 1, error: zErr };
  }
  if (issues.length > 0) {
    return { ok: false, score: score + 2, error: buildFieldIssuesError(taskId, issues) };
  }
  if (zodRes.data.questions.length === 0) {
    return {
      ok: false,
      score: score + 1,
      error: buildFieldIssuesError(taskId, ['- questions：必须包含至少 1 道变式题']),
    };
  }
  return { ok: true, data: zodRes.data, warnings: [] };
}

// ============================================================================
// Schema-Aware Multi-Candidate JSON Selector + Truncation Diagnostics
// (D-P1-1, D-P1-2, D-P1-3, D-P2-4)
// ============================================================================

function parseBridgeJsonForValidator<T>(
  rawText: string,
  taskId: string,
  validate: (
    parsed: unknown,
  ) =>
    | { ok: true; data: T; warnings: string[] }
    | { ok: false; error: ValidationError; score: number },
): { data: T; warnings: string[] } {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    throw new ValidationError(`任务 ${taskId} 的导入内容不能为空`);
  }

  const candidates = extractJsonCandidates(trimmed);
  const validMatches: Array<{
    canonicalJson: string;
    data: T;
    warnings: string[];
    repairedEscapes: string[];
  }> = [];
  const parsedFailures: Array<{ error: ValidationError; score: number; order: number }> = [];
  const parseErrors: Array<{ text: string; message: string; isFence: boolean }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i]!;
    let parsedMeta: { value: unknown; repairedEscapes: string[] };
    try {
      parsedMeta = repairAndParseJsonWithMeta(cand.text);
    } catch (err) {
      parseErrors.push({
        text: cand.text,
        message: err instanceof Error ? err.message : String(err),
        isFence: cand.source === 'fence',
      });
      continue;
    }

    const res = validate(parsedMeta.value);
    if (res.ok) {
      const canonicalJson = JSON.stringify(parsedMeta.value);
      if (!validMatches.some((m) => m.canonicalJson === canonicalJson)) {
        validMatches.push({
          canonicalJson,
          data: res.data,
          warnings: res.warnings,
          repairedEscapes: parsedMeta.repairedEscapes,
        });
      }
    } else {
      parsedFailures.push({ error: res.error, score: res.score, order: i });
    }
  }

  if (validMatches.length === 1) {
    const match = validMatches[0]!;
    const warnings = [...match.warnings];
    if (match.repairedEscapes.length > 0) {
      warnings.push(
        `已自动修复单反斜杠 LaTeX 转义（${match.repairedEscapes.slice(0, 8).join(', ')}${match.repairedEscapes.length > 8 ? '…' : ''}），建议下次在 JSON 字符串中双写反斜杠。`,
      );
    }
    return { data: match.data, warnings };
  }

  if (validMatches.length > 1) {
    throw new ValidationError(
      `任务 ${taskId} 检测到 ${validMatches.length} 个互相冲突的合法 JSON 候选结果（例如同时包含草稿与终稿代码块），请只保留最终 1 份 JSON 后重新导入。`,
    );
  }

  if (parsedFailures.length > 0) {
    // Pick highest structural match score; on ties, prefer the LAST candidate (final answer over earlier example/draft)
    parsedFailures.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.order - a.order));
    throw parsedFailures[0]!.error;
  }

  // No candidate parsed as JSON -> check for EOF truncation first (D-P2-4)
  const sortedErrors = [...parseErrors].sort((a, b) => {
    if (a.isFence !== b.isFence) return a.isFence ? -1 : 1;
    return b.text.length - a.text.length;
  });
  for (const pe of sortedErrors) {
    const diag = diagnoseJsonTruncation(pe.text);
    if (diag.truncated) {
      const loc = diag.fieldPath ?? '(root)';
      throw new ValidationError(
        `任务 ${taskId} 的 JSON 输出疑似被长度截断（truncated: true，截断字段路径：${loc}，原因：${diag.reason}）。请精简 ${loc} 字段篇幅或改用分片子任务导出，不要仅修改反斜杠重试。`,
      );
    }
  }

  const primaryMsg = sortedErrors[0]?.message ?? '无法解析为 JSON 对象';
  throw new ValidationError(
    `任务 ${taskId} 的输出不是合法 JSON（${primaryMsg}）。请确保输出为完整闭合的 JSON 对象（支持 \`\`\`json 代码块包裹）。`,
  );
}

function sanitizeVlmPageText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim();
}

/**
 * Smart `vlm_page` input parser (D-P1-1):
 * 1. Strips paired/unclosed `<think>` blocks first.
 * 2. Inspects all fenced blocks (any language tag or untagged) and balanced `{...}` slices:
 *    - Accepts JSON object ONLY when it carries a string `text` property (rejecting ambiguity if multiple distinct objects match).
 *    - Rejects explicitly broken JSON objects like `{"text": ""}` or `{"text": 123}` or truncated `{"text": "...`.
 * 3. Falls back cleanly to plain OCR text when raw math text starts with `{` (e.g. `{x | x > 0} 表示正实数集`).
 */
function parseBridgeVlmPageText(
  rawText: string,
  taskId: string,
): { text: string; warnings: string[] } {
  const stripped = stripThinkingBlocks(String(rawText ?? ''));
  if (!stripped) {
    throw new ValidationError(
      `任务 ${taskId} 的导入内容校验失败：\n- text：VLM OCR 转录正文不能为空`,
    );
  }

  const candidates = extractJsonCandidates(stripped);
  const validJsonTexts: Array<{ text: string; repairedEscapes: string[] }> = [];
  const seenTexts = new Set<string>();
  let sawExplicitInvalidVlmJson: ValidationError | null = null;
  let sawTruncatedVlmJson: ValidationError | null = null;

  for (const cand of candidates) {
    if (!cand.text.startsWith('{')) continue;
    try {
      const parsedMeta = repairAndParseJsonWithMeta(cand.text);
      const val = parsedMeta.value;
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const obj = val as Record<string, unknown>;
        if ('text' in obj) {
          if (typeof obj.text !== 'string') {
            sawExplicitInvalidVlmJson = new ValidationError(
              `任务 ${taskId} 的 JSON 字段校验失败：\n- text：转录正文 text 必须为非空字符串`,
            );
            continue;
          }
          const cleaned = sanitizeVlmPageText(obj.text);
          if (!cleaned) {
            sawExplicitInvalidVlmJson = new ValidationError(
              `任务 ${taskId} 的导入内容校验失败：\n- text：VLM OCR 转录正文不能为空`,
            );
            continue;
          }
          if (!seenTexts.has(cleaned)) {
            seenTexts.add(cleaned);
            validJsonTexts.push({ text: cleaned, repairedEscapes: parsedMeta.repairedEscapes });
          }
        } else if (cand.source === 'fence' && cand.lang === 'json') {
          sawExplicitInvalidVlmJson = new ValidationError(
            `任务 ${taskId} 的 JSON 字段校验失败：\n- text：Required（VLM OCR JSON 必须包含非空字符串字段 text）`,
          );
        }
      }
    } catch {
      if (/^\{\s*"text"\s*:/i.test(cand.text)) {
        const diag = diagnoseJsonTruncation(cand.text);
        if (diag.truncated) {
          sawTruncatedVlmJson = new ValidationError(
            `任务 ${taskId} 的 JSON 输出疑似被长度截断（truncated: true，截断字段路径：${diag.fieldPath ?? 'text'}，原因：${diag.reason}）。请缩短单页输出或直接输出纯 OCR 文本后重新导入。`,
          );
        }
      }
    }
  }

  if (validJsonTexts.length > 1) {
    throw new ValidationError(
      `任务 ${taskId} 检测到 ${validJsonTexts.length} 个互相冲突的 VLM JSON 结果，请只保留最终 1 份结果后重新导入。`,
    );
  }
  if (validJsonTexts.length === 1) {
    const chosen = validJsonTexts[0]!;
    if (chosen.text.length > MAX_BRIDGE_VLM_TEXT_CHARS) {
      throw new ValidationError(
        `任务 ${taskId} 的导入内容校验失败：\n- text：转录正文超出长度上限（${chosen.text.length} / ${MAX_BRIDGE_VLM_TEXT_CHARS} 字符）`,
      );
    }
    const warnings: string[] = [];
    if (chosen.repairedEscapes.length > 0) {
      warnings.push(
        `已自动修复单反斜杠 LaTeX 转义（${chosen.repairedEscapes.slice(0, 8).join(', ')}）。`,
      );
    }
    return { text: chosen.text, warnings };
  }

  if (sawTruncatedVlmJson) throw sawTruncatedVlmJson;
  if (sawExplicitInvalidVlmJson) throw sawExplicitInvalidVlmJson;

  // Plain text / markdown OCR output: strip single outer wrapper fence (any text/md/untagged fence)
  let plain = stripped;
  const singleFence = /^```(?:[a-zA-Z0-9_-]*)\s*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(plain);
  if (singleFence) {
    plain = singleFence[1]!;
  }
  const cleaned = sanitizeVlmPageText(plain);
  if (!cleaned) {
    throw new ValidationError(
      `任务 ${taskId} 的导入内容校验失败：\n- text：VLM OCR 转录正文不能为空`,
    );
  }
  if (cleaned.length > MAX_BRIDGE_VLM_TEXT_CHARS) {
    throw new ValidationError(
      `任务 ${taskId} 的导入内容校验失败：\n- text：转录正文超出长度上限（${cleaned.length} / ${MAX_BRIDGE_VLM_TEXT_CHARS} 字符）`,
    );
  }
  return { text: cleaned, warnings: [] };
}

// ============================================================================
// Context Budgeting & Deterministic Sharding for Oversized Tasks (D-P1-9)
// ============================================================================

interface LecturePartSpec {
  partIndex: number;
  totalParts: number;
  chapter: Chapter;
  segments: Segment[];
  estimatedChars: number;
  label: string;
}

function buildLectureParts(chapter: Chapter, segMap: Map<string, Segment>): LecturePartSpec[] {
  const orderedPdfIds = chapter.pdfSegmentIds.filter((id) => segMap.has(id));
  const orderedTrIds = chapter.transcriptSegmentIds.filter((id) => segMap.has(id));
  const allEntries: Array<{ id: string; isPdf: boolean; seg: Segment; chars: number }> = [
    ...orderedPdfIds.map((id) => {
      const seg = segMap.get(id)!;
      return { id, isPdf: true, seg, chars: seg.text.length };
    }),
    ...orderedTrIds.map((id) => {
      const seg = segMap.get(id)!;
      return { id, isPdf: false, seg, chars: seg.text.length };
    }),
  ];
  const totalChars = allEntries.reduce((s, e) => s + e.chars, 0);
  if (totalChars <= BRIDGE_LECTURE_CHAR_BUDGET || allEntries.length === 0) {
    return [];
  }

  // Group segments into budget-sized parts; if a single segment exceeds budget, slice its text cleanly
  const expanded: Array<{ id: string; isPdf: boolean; seg: Segment; chars: number }> = [];
  for (const e of allEntries) {
    if (e.chars <= BRIDGE_LECTURE_CHAR_BUDGET) {
      expanded.push(e);
      continue;
    }
    const maxPiece = Math.floor(BRIDGE_LECTURE_CHAR_BUDGET * 0.85);
    let offset = 0;
    let pieceIdx = 0;
    while (offset < e.seg.text.length) {
      let end = Math.min(e.seg.text.length, offset + maxPiece);
      if (end < e.seg.text.length) {
        const nl = e.seg.text.lastIndexOf('\n', end);
        if (nl > offset + maxPiece * 0.4) end = nl;
      }
      const chunkText = e.seg.text.slice(offset, end).trim();
      if (chunkText) {
        expanded.push({
          id: `${e.id}__part${++pieceIdx}`,
          isPdf: e.isPdf,
          seg: { ...e.seg, id: `${e.id}__part${pieceIdx}`, text: chunkText },
          chars: chunkText.length,
        });
      }
      offset = end;
    }
  }

  const buckets: Array<typeof expanded> = [];
  let cur: typeof expanded = [];
  let curChars = 0;
  for (const item of expanded) {
    if (cur.length > 0 && curChars + item.chars > BRIDGE_LECTURE_CHAR_BUDGET) {
      buckets.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += item.chars;
  }
  if (cur.length > 0) buckets.push(cur);
  if (buckets.length < 2) return [];

  const totalParts = buckets.length;
  return buckets.map((bucket, idx) => {
    const partIndex = idx + 1;
    const pdfIds = bucket.filter((b) => b.isPdf).map((b) => b.id);
    const trIds = bucket.filter((b) => !b.isPdf).map((b) => b.id);
    const pages = bucket.map((b) => b.seg.page).filter((p): p is number => typeof p === 'number');
    const pageTag =
      pages.length > 0
        ? `p.${Math.min(...pages)}–p.${Math.max(...pages)}`
        : `分片 ${partIndex}/${totalParts}`;
    return {
      partIndex,
      totalParts,
      chapter: {
        ...chapter,
        pdfSegmentIds: pdfIds,
        transcriptSegmentIds: trIds,
        alignment: chapter.alignment
          ? {
              ...chapter.alignment,
              segmentIds: chapter.alignment.segmentIds.filter((sid) =>
                trIds.some((tid) => tid === sid || tid.startsWith(`${sid}__part`)),
              ),
            }
          : null,
      },
      segments: bucket.map((b) => b.seg),
      estimatedChars: bucket.reduce((s, b) => s + b.chars, 0),
      label: pageTag,
    };
  });
}

interface ExerciseBatchPartSpec {
  partIndex: number;
  totalParts: number;
  batch: ExerciseBatchSpec;
  segmentOverrides: Map<string, Segment>;
  estimatedChars: number;
  label: string;
}

function recursivelySplitDenseText(text: string, maxChars: number, depth = 0): string[] {
  if (text.length <= maxChars || depth >= 4) return [text];
  const pair = splitDenseExercisePageText(text);
  if (!pair) return [text];
  return [
    ...recursivelySplitDenseText(pair[0], maxChars, depth + 1),
    ...recursivelySplitDenseText(pair[1], maxChars, depth + 1),
  ];
}

function buildExerciseBatchParts(batch: ExerciseBatchSpec): ExerciseBatchPartSpec[] {
  const totalChars = batch.segments.reduce((s, seg) => s + seg.text.length, 0);
  if (totalChars <= BRIDGE_EXERCISE_BATCH_CHAR_BUDGET) return [];

  const rawSlices: Array<{ segs: Segment[]; overrides: Map<string, Segment>; label: string }> = [];
  for (const seg of batch.segments) {
    const pNum = seg.page ?? seg.index + 1;
    if (seg.text.length <= BRIDGE_EXERCISE_BATCH_CHAR_BUDGET) {
      rawSlices.push({ segs: [seg], overrides: new Map([[seg.id, seg]]), label: `p.${pNum}` });
    } else {
      const pieces = recursivelySplitDenseText(
        seg.text,
        Math.floor(BRIDGE_EXERCISE_BATCH_CHAR_BUDGET * 0.85),
      );
      pieces.forEach((piece, idx) => {
        const slicedSeg: Segment = { ...seg, text: piece };
        rawSlices.push({
          segs: [slicedSeg],
          overrides: new Map([[seg.id, slicedSeg]]),
          label: `p.${pNum} (${idx + 1}/${pieces.length})`,
        });
      });
    }
  }

  if (rawSlices.length < 2) return [];
  const totalParts = rawSlices.length;
  return rawSlices.map((sl, idx) => {
    const partIndex = idx + 1;
    const pStart = sl.segs[0]!.page ?? sl.segs[0]!.index + 1;
    const pEnd = sl.segs[sl.segs.length - 1]!.page ?? sl.segs[sl.segs.length - 1]!.index + 1;
    return {
      partIndex,
      totalParts,
      batch: {
        ...batch,
        pageStart: pStart,
        pageEnd: pEnd,
        segments: sl.segs,
        prevTailText: idx === 0 ? batch.prevTailText : '',
        nextHeadText: idx === totalParts - 1 ? batch.nextHeadText : '',
      },
      segmentOverrides: sl.overrides,
      estimatedChars: sl.segs.reduce((s, seg) => s + seg.text.length, 0),
      label: sl.label,
    };
  });
}

function mergeLecturePartOutputs(parts: LLMChapterOutput[]): LLMChapterOutput {
  const overviews = parts.map((p) => p.summary.overview.trim()).filter(Boolean);
  const seenText = new Set<string>();
  const dedupeText = <T extends { text: string }>(arr: T[], cap: number): T[] => {
    const out: T[] = [];
    for (const item of arr) {
      const k = normalizeForDedupe(item.text);
      if (k && !seenText.has(k)) {
        seenText.add(k);
        out.push(item);
        if (out.length >= cap) break;
      }
    }
    return out;
  };
  const keyTakeaways = dedupeText(
    parts.flatMap((p) => p.summary.keyTakeaways),
    6,
  );
  seenText.clear();
  const examFocus = dedupeText(
    parts.flatMap((p) => p.summary.examFocus),
    4,
  );
  seenText.clear();
  const pitfalls = dedupeText(
    parts.flatMap((p) => p.full.pitfalls),
    5,
  );

  const seenFormula = new Set<string>();
  const formulas = parts
    .flatMap((p) => p.formulas)
    .filter((f) => {
      const k = normalizeForDedupe(`${f.name}|${f.latex}`);
      if (!k || seenFormula.has(k)) return false;
      seenFormula.add(k);
      return true;
    })
    .slice(0, 8);

  const seenTitle = new Set<string>();
  const dedupeTitle = <T extends { title: string }>(arr: T[], cap: number): T[] => {
    seenTitle.clear();
    const out: T[] = [];
    for (const item of arr) {
      const k = normalizeForDedupe(item.title);
      if (k && !seenTitle.has(k)) {
        seenTitle.add(k);
        out.push(item);
        if (out.length >= cap) break;
      }
    }
    return out;
  };

  return LLMChapterOutputSchema.parse({
    summary: {
      overview: overviews.join('\n'),
      keyTakeaways,
      examFocus,
    },
    formulas,
    full: {
      concepts: dedupeTitle(
        parts.flatMap((p) => p.full.concepts),
        6,
      ),
      derivations: dedupeTitle(
        parts.flatMap((p) => p.full.derivations),
        3,
      ),
      examples: dedupeTitle(
        parts.flatMap((p) => p.full.examples),
        3,
      ),
      pitfalls,
    },
    supplements: dedupeTitle(
      parts.flatMap((p) => p.supplements),
      4,
    ),
    questions: parts.flatMap((p) => p.questions),
  });
}

function mergeExerciseBatchPartOutputs(
  parts: ParsedExerciseBatchPayload[],
): ParsedExerciseBatchPayload {
  return {
    questions: parts.flatMap((p) => p.questions) as ParsedExerciseBatchPayload['questions'],
    answerEntries: parts.flatMap((p) => p.answerEntries),
    questionTypes: [...new Set(parts.flatMap((p) => p.questionTypes))],
    pitfalls: parts.flatMap((p) => p.pitfalls),
    formulas: parts.flatMap((p) => p.formulas),
  };
}

interface StoredBridgePart<T> {
  snapshotHash: string;
  partIndex: number;
  totalParts: number;
  payload: T;
  createdAt: string;
}

function bridgePartFilePath(
  store: FSStore,
  courseId: string,
  parentKey: string,
  partIndex: number,
  totalParts: number,
): string {
  const safeKey = parentKey.replace(/[^a-zA-Z0-9_-]+/g, '_');
  return path.join(store.bridgePartsDir(courseId), `${safeKey}_p${partIndex}of${totalParts}.json`);
}

// ============================================================================
// Context Hydration & Helpers
// ============================================================================

interface HydratedBridgeContext {
  course: Course;
  chapters: Chapter[];
  pureTextMode: boolean;
  configuredVlmModel: string | null;
  pdftoppmPath?: string;
  segMap: Map<string, Segment>;
  verifiedPages: Set<string>;
  manualByKey: Map<string, ManualPageOverride>;
}

async function loadHydratedBridgeContext(
  deps: BridgeEngineDeps,
  courseId: string,
): Promise<HydratedBridgeContext> {
  const course = await deps.store.loadCourse(courseId);
  if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

  const [chapters, manualOverrides, config] = await Promise.all([
    deps.store.loadChapters(courseId),
    deps.store.listManualPageOverrides(courseId),
    deps.configStore.load(),
  ]);
  const effectiveVlm = resolveEffectiveVlm(config);
  const pureTextMode = effectiveVlm === null;
  const configuredVlmModel = effectiveVlm?.model ?? null;
  const manualByKey = new Map<string, ManualPageOverride>();
  for (const mo of manualOverrides) {
    if (mo.text.trim().length > 0) manualByKey.set(`${mo.sourceId}:${mo.page}`, mo);
  }

  const segMap = new Map<string, Segment>();
  const verifiedPages = new Set<string>();
  for (const src of course.sources) {
    const segs = await deps.store.loadParsedSegments(courseId, src.id);
    const pageMetaByPage = new Map((src.pages ?? []).map((p) => [p.page, p]));
    for (const s of segs) {
      if (s.kind === 'pdf_page' && s.page !== undefined) {
        const key = `${src.id}:${s.page}`;
        const meta = pageMetaByPage.get(s.page);
        const manual = manualByKey.get(key) ?? null;
        const vlmRaw =
          !manual && meta?.ocrStatus === 'vlm_done'
            ? await deps.store.loadVlmPage(courseId, src.id, s.page)
            : null;
        const vlmValid =
          vlmRaw &&
          isVlmPageArtifactValid({
            artifact: vlmRaw,
            source: src,
            page: s.page,
            isExercisePage: meta?.isExercisePage,
            targetModel: configuredVlmModel,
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

  return {
    course,
    chapters,
    pureTextMode,
    configuredVlmModel,
    pdftoppmPath: config.pdftoppmPath,
    segMap,
    verifiedPages,
    manualByKey,
  };
}

async function loadMergedCourseQuestions(
  store: FSStore,
  courseId: string,
  chapters: Chapter[],
): Promise<Question[]> {
  const questionOverrides = await store.loadQuestionOverrides(courseId);
  const chapterKinds = new Map<string, ChapterKind>(
    chapters.map((c) => [c.id, c.kind ?? 'lecture']),
  );
  const rawQuestions: Question[] = [];
  for (const ch of chapters) {
    const [base, extra] = await Promise.all([
      store.loadChapterQuestions(courseId, ch.id),
      store.loadChapterExtraQuestions(courseId, ch.id),
    ]);
    if (base) rawQuestions.push(...base.questions);
    if (extra) rawQuestions.push(...extra.questions);
  }
  return applyQuestionOverrides(
    deduplicateQuestions(rawQuestions, { chapterKinds }),
    questionOverrides,
  );
}

interface RenderedBridgeImage extends VisionAttachmentDescriptor {
  sourceId: string;
  imagePath: string;
}

async function collectExistingPptxSlideImages(
  store: FSStore,
  courseId: string,
  sourceId: string,
  slideImageIds?: string[],
): Promise<{ imagePaths: string[]; missingIds: string[] }> {
  if (!slideImageIds?.length) return { imagePaths: [], missingIds: [] };
  const imagePaths: string[] = [];
  const missingIds: string[] = [];
  for (const imgId of slideImageIds) {
    const imgPath = store.resolveSlideMediaPath(courseId, sourceId, imgId);
    const exists = await fs
      .stat(imgPath)
      .then((st) => st.isFile() && st.size > 0)
      .catch(() => false);
    if (exists) imagePaths.push(imgPath);
    else missingIds.push(imgId);
  }
  return { imagePaths, missingIds };
}

async function renderBridgePdfPages(params: {
  store: FSStore;
  courseId: string;
  targets: Array<{
    sourceId: string;
    sourceKind?: Source['kind'];
    pdfPath: string;
    page: number;
    slideImageIds?: string[];
  }>;
  outDir?: string;
  pdftoppmPath?: string;
  renderPdfPage?: (pdfPath: string, page: number) => Promise<Buffer>;
}): Promise<{
  imagePaths: string[];
  renderedImages: RenderedBridgeImage[];
  warnings: string[];
  hasPdftoppm: boolean;
}> {
  const { store, courseId, targets, outDir, pdftoppmPath, renderPdfPage } = params;
  if (!targets.length) {
    return { imagePaths: [], renderedImages: [], warnings: [], hasPdftoppm: true };
  }

  const hasPdfTargets = targets.some((t) => t.sourceKind !== 'pptx');
  let resolvedDir: string | null = null;
  let hasPdftoppm = true;
  const warnings: string[] = [];
  let canRenderPdf = false;

  if (hasPdfTargets) {
    if (outDir !== undefined) {
      // C-P2-4: Enforce dataDir whitelist guard directly inside Core!
      resolvedDir = await assertSafeBridgeTargetPath({
        rawPath: outDir,
        dataDir: store.dataDir,
        mode: 'dir',
        label: 'outDir',
      });
    } else {
      resolvedDir = store.resolveCourseSubpath(
        courseId,
        path.posix.join('artifacts', 'bridge-renders'),
      );
    }

    if (!renderPdfPage) {
      hasPdftoppm = await checkPdftoppmAvailable(pdftoppmPath || 'pdftoppm');
      if (!hasPdftoppm) {
        warnings.push(PDFTOPPM_MISSING_HINT);
      } else {
        canRenderPdf = true;
      }
    } else {
      canRenderPdf = true;
    }

    if (canRenderPdf && resolvedDir) {
      await fs.mkdir(resolvedDir, { recursive: true });
    }
  }

  const imagePaths: string[] = [];
  const renderedImages: RenderedBridgeImage[] = [];

  // Iterate strictly in `targets` order so PDF & PPTX attachments NEVER reverse relative to citations!
  for (const target of targets) {
    if (target.sourceKind === 'pptx') {
      const { imagePaths: foundPaths, missingIds } = await collectExistingPptxSlideImages(
        store,
        courseId,
        target.sourceId,
        target.slideImageIds,
      );
      if (missingIds.length > 0) {
        warnings.push(
          `PPTX 第 ${target.page} 页缺失 ${missingIds.length} 张已声明的嵌入原图（${missingIds.join(', ')}）。`,
        );
      }
      if (!target.slideImageIds?.length) {
        warnings.push(`PPTX 第 ${target.page} 页未包含可导出的嵌入位图。`);
      }
      for (let i = 0; i < foundPaths.length; i++) {
        const imgPath = foundPaths[i]!;
        imagePaths.push(imgPath);
        renderedImages.push({
          sourceId: target.sourceId,
          sourceKind: 'pptx',
          page: target.page,
          imagePath: imgPath,
          subIndex: i + 1,
          subTotal: foundPaths.length,
        });
      }
      continue;
    }

    if (!canRenderPdf || !resolvedDir) continue;

    assertSafeSegmentId(target.sourceId, 'sourceId');
    const filename = `${target.sourceId}_p${target.page}.png`;
    const destPath = path.resolve(resolvedDir, filename);
    // C-P3-1: Use path.relative instead of startsWith(resolvedDir + path.sep) so drive roots (C:\) work!
    const rel = path.relative(resolvedDir, destPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new ValidationError(`图片渲染输出路径越界：${filename}`);
    }
    try {
      const png = renderPdfPage
        ? await renderPdfPage(target.pdfPath, target.page)
        : await renderPdfPageToPng(target.pdfPath, target.page, { binaryPath: pdftoppmPath });
      await writeFileAtomic(destPath, png);
      imagePaths.push(destPath);
      renderedImages.push({
        sourceId: target.sourceId,
        sourceKind: 'pdf',
        page: target.page,
        imagePath: destPath,
      });
    } catch (err) {
      if (err instanceof PdftoppmMissingError) {
        if (hasPdftoppm) warnings.push(PDFTOPPM_MISSING_HINT);
        hasPdftoppm = false;
        canRenderPdf = false;
        continue;
      }
      warnings.push(
        `渲染第 ${target.page} 页 PNG 失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return { imagePaths, renderedImages, warnings, hasPdftoppm };
}

function buildCombinedPrompt(params: {
  systemPrompt: string;
  userPrompt: string;
  allowedRefs: string[];
  expectedFormatHint: string;
  imagePaths: string[];
}): string {
  const sections: string[] = ['【系统指令】\n' + params.systemPrompt];
  if (params.allowedRefs.length > 0) {
    sections.push(`【允许引用的编号（仅限以下短号，严禁编造）】\n${params.allowedRefs.join(', ')}`);
  }
  if (params.imagePaths.length > 0) {
    sections.push(
      `【已渲染页面截图（本地多模态 Agent 可直接 read_file 查看）】\n${params.imagePaths.map((p) => `- ${p}`).join('\n')}`,
    );
  }
  if (params.expectedFormatHint.trim()) {
    sections.push(`【预期输出格式示例】\n${params.expectedFormatHint.trim()}`);
  }
  sections.push('【任务输入】\n' + params.userPrompt);
  return sections.join('\n\n');
}

function buildLectureExpectedFormatHint(allowedRefs: string[], allowSupplements: boolean): string {
  const sampleRef = allowedRefs[0] ?? 'P1';
  const supplementSample = allowSupplements
    ? [
        {
          title: '口头补充要点',
          content: '讲义外补充解释',
          refs: [allowedRefs.find((r) => !r.startsWith('P')) ?? 'T001'],
        },
      ]
    : [];
  return JSON.stringify(
    {
      summary: {
        overview: '本章核心脉络综述',
        keyTakeaways: [{ text: '核心结论 1', refs: [sampleRef] }],
        examFocus: [{ text: '高频考点 1', refs: [sampleRef] }],
      },
      formulas: [
        {
          name: '核心公式名称',
          latex: 'y = f(x)',
          variables: 'x: 自变量；y: 因变量',
          conditions: '适用条件（可选）',
          refs: [sampleRef],
        },
      ],
      full: {
        concepts: [{ title: '概念名', explanation: '精确解释', refs: [sampleRef] }],
        derivations: [{ title: '推导名', steps: ['步骤 1', '步骤 2'], refs: [sampleRef] }],
        examples: [{ title: '例题名', problem: '题干', solution: '解答过程', refs: [sampleRef] }],
        pitfalls: [{ text: '常见易错点', refs: [sampleRef] }],
      },
      supplements: supplementSample,
      questions: [
        {
          type: 'choice',
          difficulty: 'medium',
          answerInferred: true,
          stem: '题干内容（公式用 $...$）',
          options: ['A. 选项一', 'B. 选项二', 'C. 选项三', 'D. 选项四'],
          answer: 'A',
          explanation: '分步解析',
          refs: [sampleRef],
        },
      ],
    },
    null,
    2,
  );
}

function buildExerciseExpectedFormatHint(
  allowedRefs: string[],
  solveMode: 'extract_only' | 'solve_all',
  isAnswerBatch: boolean,
): string {
  const sampleRef = allowedRefs[0] ?? 'P1';
  const sampleQuestion =
    solveMode === 'extract_only'
      ? {
          sourceNumber: '习题1-1',
          answerInferred: false,
          type: 'calculation',
          difficulty: 'medium',
          stem: '原题完整题干（公式用 $...$）',
          answer: '',
          explanation: '',
          refs: [sampleRef],
        }
      : {
          sourceNumber: '习题1-1',
          answerInferred: true,
          type: 'calculation',
          difficulty: 'medium',
          stem: '原题完整题干（公式用 $...$）',
          answer: '原书答案或推导最终答案（原书自带答案请置 answerInferred: false）',
          explanation: '完整解答步骤',
          refs: [sampleRef],
        };
  return JSON.stringify(
    {
      questions: isAnswerBatch ? [] : [sampleQuestion],
      answerEntries: isAnswerBatch
        ? [{ sourceNumber: '习题1-1', answer: '参考答案原文', refs: [sampleRef] }]
        : [],
      questionTypes: ['计算题'],
      pitfalls: [{ text: '高频易错点（可选）', refs: [sampleRef] }],
      formulas: [],
    },
    null,
    2,
  );
}

function makeEmptyKindCounts(): BridgeTaskSummary['byKind'] {
  return {
    vlm_page: { total: 0, pending: 0, completed: 0 },
    lecture_chapter: { total: 0, pending: 0, completed: 0 },
    exercise_batch: { total: 0, pending: 0, completed: 0 },
    question_solve: { total: 0, pending: 0, completed: 0 },
    question_variant: { total: 0, pending: 0, completed: 0 },
  };
}

function summarizeTasks(allTasks: BridgeTaskItem[]): BridgeTaskSummary {
  const byKind = makeEmptyKindCounts();
  let pending = 0;
  let completed = 0;
  let requiresVisionPending = 0;
  for (const t of allTasks) {
    byKind[t.kind].total++;
    if (t.status === 'pending') {
      pending++;
      byKind[t.kind].pending++;
      if (t.requiresVision) requiresVisionPending++;
    } else {
      completed++;
      byKind[t.kind].completed++;
    }
  }
  return {
    total: allTasks.length,
    pending,
    completed,
    requiresVisionPending,
    byKind,
  };
}

function computeVlmSnapshotHash(params: {
  source: Source;
  page: number;
  promptTag: 'ak' | 'ex' | 'lec';
  manualText?: string;
  slideImageIds?: string[];
}): string {
  const imageFingerprint =
    params.source.kind === 'pptx' ? computePptxSlideImageFingerprint(params.slideImageIds) : '';
  return sha256Hex(
    JSON.stringify({
      kind: 'vlm_page',
      sourceId: params.source.id,
      page: params.page,
      sha256: params.source.sha256,
      promptVersion: VLM_OCR_PROMPT_VERSION,
      promptTag: params.promptTag,
      imageFingerprint,
      manualHash: params.manualText ? sha256Hex(params.manualText, 12) : '',
    }),
    16,
  );
}

function computeLectureSnapshotHash(params: {
  chapter: Chapter;
  segments: Segment[];
  verifiedPages: Set<string>;
  unresolvedScanPages: number[];
  partIndex?: number;
  totalParts?: number;
}): string {
  const baseHash = computeChapterInputHash({
    chapter: params.chapter,
    segments: params.segments,
    providerModel: BRIDGE_HASH_MODEL,
    pureTextMode: false,
    vlmVerifiedPages: params.verifiedPages,
  });
  return sha256Hex(
    JSON.stringify({
      kind: 'lecture_chapter',
      baseHash,
      unresolvedScanPages: params.unresolvedScanPages,
      partIndex: params.partIndex ?? null,
      totalParts: params.totalParts ?? null,
    }),
    16,
  );
}

function computeExerciseSnapshotHash(params: {
  chapter: Chapter;
  batch: ExerciseBatchSpec;
  batchSize: number;
  solveMode: 'extract_only' | 'solve_all';
  verifiedPages: Set<string>;
  unresolvedScanPages: number[];
  partIndex?: number;
  totalParts?: number;
}): string {
  const baseHash = computeExerciseBatchInputHash({
    chapter: params.chapter,
    batch: params.batch,
    providerModel: BRIDGE_HASH_MODEL,
    pureTextMode: false,
    vlmVerifiedPages: params.verifiedPages,
    solveMode: params.solveMode,
  });
  return sha256Hex(
    JSON.stringify({
      kind: 'exercise_batch',
      baseHash,
      batchSize: params.batchSize,
      solveMode: params.solveMode,
      unresolvedScanPages: params.unresolvedScanPages,
      partIndex: params.partIndex ?? null,
      totalParts: params.totalParts ?? null,
    }),
    16,
  );
}

function computeQuestionSnapshotHash(params: {
  question: Question;
  questionMode: BridgeQuestionSolveMode;
  pageTextContext: string;
}): string {
  return sha256Hex(
    JSON.stringify({
      kind: 'question_solve',
      questionId: params.question.id,
      dedupeHash: params.question.dedupeHash,
      questionMode: params.questionMode,
      stem: params.question.stem,
      answer: params.question.answer,
      answerStatus: resolveQuestionAnswerStatus(params.question),
      pageTextHash: sha256Hex(params.pageTextContext.slice(0, 4000), 12),
    }),
    16,
  );
}

function computeQuestionVariantSnapshotHash(params: {
  question: Question;
  variantCount: QuestionVariantCount;
}): string {
  return sha256Hex(
    JSON.stringify({
      kind: 'question_variant',
      questionId: params.question.id,
      dedupeHash: params.question.dedupeHash,
      stem: params.question.stem,
      answer: params.question.answer,
      explanation: params.question.explanation,
      userNote: params.question.userNote ?? '',
      variantCount: params.variantCount,
    }),
    16,
  );
}

function findMatchedOverrideKey(
  ovMap: Record<string, QuestionOverrideEntry>,
  question: Pick<Question, 'id' | 'dedupeHash'>,
): { key: string; entry: QuestionOverrideEntry } | null {
  const direct = ovMap[question.id];
  if (
    direct &&
    (!direct.dedupeHash || !question.dedupeHash || direct.dedupeHash === question.dedupeHash)
  ) {
    return { key: question.id, entry: direct };
  }
  if (!question.dedupeHash) return null;
  let best: { key: string; entry: QuestionOverrideEntry } | null = null;
  for (const [k, entry] of Object.entries(ovMap)) {
    if (entry.dedupeHash !== question.dedupeHash) continue;
    if (!best || entry.updatedAt > best.entry.updatedAt) {
      best = { key: k, entry };
    }
  }
  return best;
}

// ============================================================================
// Public Core API: listBridgeTasks / exportBridgeTask / importBridgeResult / finalizeBridgeCourse
// ============================================================================

export async function listBridgeTasks(
  deps: BridgeEngineDeps,
  courseId: string,
  options: ListBridgeTasksOptions = {},
): Promise<BridgeTaskListResult> {
  if (options.solveMode !== undefined) {
    const parsedMode = ExerciseSolveModeSchema.safeParse(options.solveMode);
    if (!parsedMode.success) {
      throw new ValidationError(
        `无效 solveMode：${String(options.solveMode)}（允许值：auto | extract_only | solve_all）`,
      );
    }
  }
  if (options.questionMode !== undefined) {
    const parsedQm = BridgeQuestionSolveModeSchema.safeParse(options.questionMode);
    if (!parsedQm.success) {
      throw new ValidationError(
        `无效 questionMode：${String(options.questionMode)}（允许值：solve | diagram_only）`,
      );
    }
  }
  let kindFilter: Set<BridgeTaskKind> | null = null;
  if (options.kinds && options.kinds.length > 0) {
    kindFilter = new Set<BridgeTaskKind>();
    for (const k of options.kinds) {
      const parsedKind = BridgeTaskKindSchema.safeParse(k);
      if (!parsedKind.success) {
        throw new ValidationError(
          `无效任务类型 kind：${String(k)}（允许值：vlm_page | lecture_chapter | exercise_batch | question_solve | question_variant）`,
        );
      }
      kindFilter.add(parsedKind.data);
    }
  }

  const ctx = await loadHydratedBridgeContext(deps, courseId);
  const { course, chapters, pureTextMode, configuredVlmModel, segMap, verifiedPages, manualByKey } =
    ctx;
  const orderedChapters = [...chapters].sort((a, b) => a.index - b.index);

  let chapterIdSet: Set<string> | null = null;
  if (options.chapterIds && options.chapterIds.length > 0) {
    const existingIds = new Set(orderedChapters.map((c) => c.id));
    chapterIdSet = new Set<string>();
    for (const chId of options.chapterIds) {
      if (!existingIds.has(chId)) {
        throw new NotFoundError(`章节不存在：${chId}`);
      }
      chapterIdSet.add(chId);
    }
  }

  const effectiveSolveMode = resolveEffectiveExerciseSolveMode(options.solveMode, course.sources);
  const defaultBatchSize = resolveEffectiveExerciseBatchSize(options.exerciseBatchSize, course);

  const vlmTasks: BridgeTaskItem[] = [];
  const vlmPendingByPageKey = new Map<string, string>();
  const orderedSources = [...course.sources].sort((a, b) => a.order - b.order);

  for (const src of orderedSources) {
    if (!isCoursewareSourceKind(src.kind) || !src.pages?.length) continue;
    for (const p of src.pages) {
      if (p.kind !== 'scanned' && p.kind !== 'formula_dense') continue;
      const ownerChapter = orderedChapters.find(
        (c) =>
          c.pdfSourceId === src.id &&
          c.pageStart !== undefined &&
          c.pageEnd !== undefined &&
          p.page >= c.pageStart &&
          p.page <= c.pageEnd,
      );
      if (chapterIdSet && (!ownerChapter || !chapterIdSet.has(ownerChapter.id))) {
        continue;
      }
      const seg = [...segMap.values()].find(
        (s) => s.sourceId === src.id && s.kind === 'pdf_page' && s.page === p.page,
      );
      // PPTX pages with 0 extracted bitmaps cannot be OCR'd via embedded bitmaps and reject vlm_done import:
      // never list them as pending vlm_page tasks or wire them into downstream dependsOn (manual override handles them).
      if (src.kind === 'pptx' && (seg?.slideImageIds?.length ?? 0) === 0) continue;
      const key = `${src.id}:${p.page}`;
      const manual = manualByKey.has(key);
      const vlmArt =
        !manual && p.ocrStatus === 'vlm_done'
          ? await deps.store.loadVlmPage(courseId, src.id, p.page)
          : null;
      // D-P0-1: Verify actual VLM inputHash via unified validator, not just ocrStatus!
      const completed =
        manual ||
        (p.ocrStatus === 'vlm_done' &&
          isVlmPageArtifactValid({
            artifact: vlmArt,
            source: src,
            page: p.page,
            isExercisePage: p.isExercisePage,
            targetModel: configuredVlmModel,
            slideImageIds: seg?.slideImageIds,
          }));
      const taskId = `vlm_page:${src.id}:${p.page}`;
      if (!completed) {
        vlmPendingByPageKey.set(key, taskId);
      }

      const roleTag =
        src.contentMode === 'answer_key' ? ' · 答案册' : p.isExercisePage ? ' · 习题页' : '';
      const kindTag = p.kind === 'scanned' ? '扫描页' : '公式密集页';
      vlmTasks.push({
        taskId,
        kind: 'vlm_page',
        status: completed ? 'completed' : 'pending',
        title: `${src.name} 第 ${p.page} 页（${kindTag}${roleTag}）`,
        estimatedChars: seg?.text.length ?? p.charCount,
        requiresVision: true,
        dependsOn: [],
        sourceId: src.id,
        sourceName: src.name,
        page: p.page,
        pageKind: p.kind,
        chapterId: ownerChapter?.id,
        chapterTitle: ownerChapter?.title,
      });
    }
  }

  const chapterTasks: BridgeTaskItem[] = [];
  const filteredChapters = chapterIdSet
    ? orderedChapters.filter((c) => chapterIdSet.has(c.id))
    : orderedChapters;

  for (const ch of filteredChapters) {
    if ((ch.kind ?? 'lecture') === 'exercise') {
      const [notes, qArt] = await Promise.all([
        deps.store.loadChapterNotes(courseId, ch.id),
        deps.store.loadChapterQuestions(courseId, ch.id),
      ]);
      const chBatchSize = resolveEffectiveExerciseBatchSize(
        options.exerciseBatchSize,
        course,
        notes,
      );
      const pdfSegs = ch.pdfSegmentIds
        .map((id) => segMap.get(id))
        .filter((s): s is Segment => Boolean(s));
      const batches = splitExercisePagesIntoBatches({
        chapter: ch,
        pdfSegments: pdfSegs,
        batchSize: chBatchSize,
      });
      const storedBatches = new Map<number, ExerciseBatchArtifact>();
      await Promise.all(
        batches.map(async (b) => {
          const stored = await deps.store.loadExerciseBatch(courseId, ch.id, b.batchIndex);
          if (stored) storedBatches.set(b.batchIndex, stored);
        }),
      );
      const evalRes = evaluateExerciseChapterCache({
        chapter: ch,
        batches,
        batchSize: chBatchSize,
        storedBatches,
        notes,
        questionsArtifact: qArt,
        pureTextMode,
        vlmVerifiedPages: verifiedPages,
        effectiveSolveMode,
        requestedSolveMode: options.solveMode ?? 'auto',
        isDemo: course.isDemo,
      });

      for (const batch of batches) {
        const batchCompleted = evalRes.batchStatusByIndex.get(batch.batchIndex) === 'completed';
        const dependsOn: string[] = [];
        for (const seg of batch.segments) {
          if (seg.page !== undefined) {
            const dep = vlmPendingByPageKey.get(`${seg.sourceId}:${seg.page}`);
            if (dep && !dependsOn.includes(dep)) dependsOn.push(dep);
          }
        }
        const batchText = batch.segments.map((s) => s.text).join('\n');
        const requiresVision = dependsOn.length > 0 || BATCH_FIGURE_CUE_RE.test(batchText);

        // D-P1-9: Auto-shard oversized exercise batches into budgeted `:p<k>/<N>` subtasks
        const parts = !batchCompleted ? buildExerciseBatchParts(batch) : [];
        if (parts.length >= 2) {
          const parentKey = `exercise_batch_${ch.id}_b${batch.batchIndex}`;
          for (const part of parts) {
            const partSnap = computeExerciseSnapshotHash({
              chapter: ch,
              batch: part.batch,
              batchSize: chBatchSize,
              solveMode: effectiveSolveMode,
              verifiedPages,
              unresolvedScanPages: [],
              partIndex: part.partIndex,
              totalParts: part.totalParts,
            });
            const storedPart = await readJsonIfExists<StoredBridgePart<ParsedExerciseBatchPayload>>(
              bridgePartFilePath(deps.store, courseId, parentKey, part.partIndex, part.totalParts),
            );
            const partDone = Boolean(storedPart && storedPart.snapshotHash === partSnap);
            chapterTasks.push({
              taskId: `exercise_batch:${ch.id}:b${batch.batchIndex}:p${part.partIndex}/${part.totalParts}`,
              kind: 'exercise_batch',
              status: partDone ? 'completed' : 'pending',
              title: `${ch.title}（习题第 ${batch.batchIndex}/${batch.totalBatches} 批 · 分片 ${part.partIndex}/${part.totalParts}，${part.label}）`,
              estimatedChars: part.estimatedChars,
              requiresVision,
              dependsOn,
              sourceId: ch.pdfSourceId,
              chapterId: ch.id,
              chapterTitle: ch.title,
              batchIndex: batch.batchIndex,
              totalBatches: batch.totalBatches,
              partIndex: part.partIndex,
              totalParts: part.totalParts,
              pageStart: part.batch.pageStart,
              pageEnd: part.batch.pageEnd,
              solveMode: effectiveSolveMode,
            });
          }
          continue;
        }

        chapterTasks.push({
          taskId: `exercise_batch:${ch.id}:b${batch.batchIndex}`,
          kind: 'exercise_batch',
          status: batchCompleted ? 'completed' : 'pending',
          title: `${ch.title}（习题第 ${batch.batchIndex}/${batch.totalBatches} 批，p.${batch.pageStart}–p.${batch.pageEnd}）`,
          estimatedChars: batch.segments.reduce((sum, s) => sum + s.text.length, 0),
          requiresVision,
          dependsOn,
          sourceId: ch.pdfSourceId,
          chapterId: ch.id,
          chapterTitle: ch.title,
          batchIndex: batch.batchIndex,
          totalBatches: batch.totalBatches,
          pageStart: batch.pageStart,
          pageEnd: batch.pageEnd,
          solveMode: effectiveSolveMode,
        });
      }
      continue;
    }

    // Lecture chapter
    const segs = [...ch.pdfSegmentIds, ...ch.transcriptSegmentIds]
      .map((id) => segMap.get(id))
      .filter((s): s is Segment => Boolean(s));
    const [notes, qArt] = await Promise.all([
      deps.store.loadChapterNotes(courseId, ch.id),
      deps.store.loadChapterQuestions(courseId, ch.id),
    ]);
    const completed = isLectureChapterCacheValid({
      chapter: ch,
      segments: segs,
      notes,
      questionsArtifact: qArt,
      pureTextMode,
      vlmVerifiedPages: verifiedPages,
      isDemo: course.isDemo,
    });
    const dependsOn: string[] = [];
    for (const segId of ch.pdfSegmentIds) {
      const seg = segMap.get(segId);
      if (seg?.page !== undefined) {
        const dep = vlmPendingByPageKey.get(`${seg.sourceId}:${seg.page}`);
        if (dep && !dependsOn.includes(dep)) dependsOn.push(dep);
      }
    }

    // D-P1-9: Auto-shard oversized lecture chapters into budgeted `:p<k>/<N>` subtasks
    const lectureParts = !completed ? buildLectureParts(ch, segMap) : [];
    if (lectureParts.length >= 2) {
      const parentKey = `lecture_chapter_${ch.id}`;
      for (const part of lectureParts) {
        const partSnap = computeLectureSnapshotHash({
          chapter: part.chapter,
          segments: part.segments,
          verifiedPages,
          unresolvedScanPages: [],
          partIndex: part.partIndex,
          totalParts: part.totalParts,
        });
        const storedPart = await readJsonIfExists<StoredBridgePart<LLMChapterOutput>>(
          bridgePartFilePath(deps.store, courseId, parentKey, part.partIndex, part.totalParts),
        );
        const partDone = Boolean(storedPart && storedPart.snapshotHash === partSnap);
        chapterTasks.push({
          taskId: `lecture_chapter:${ch.id}:p${part.partIndex}/${part.totalParts}`,
          kind: 'lecture_chapter',
          status: partDone ? 'completed' : 'pending',
          title: `${ch.title}（分片 ${part.partIndex}/${part.totalParts}，${part.label}）`,
          estimatedChars: part.estimatedChars,
          requiresVision: dependsOn.length > 0,
          dependsOn,
          sourceId: ch.pdfSourceId,
          chapterId: ch.id,
          chapterTitle: ch.title,
          partIndex: part.partIndex,
          totalParts: part.totalParts,
          pageStart: ch.pageStart,
          pageEnd: ch.pageEnd,
        });
      }
      continue;
    }

    chapterTasks.push({
      taskId: `lecture_chapter:${ch.id}`,
      kind: 'lecture_chapter',
      status: completed ? 'completed' : 'pending',
      title: ch.title,
      estimatedChars: segs.reduce((sum, s) => sum + s.text.length, 0),
      requiresVision: dependsOn.length > 0,
      dependsOn,
      sourceId: ch.pdfSourceId,
      chapterId: ch.id,
      chapterTitle: ch.title,
      pageStart: ch.pageStart,
      pageEnd: ch.pageEnd,
    });
  }

  // Question solve / diagram_only tasks
  const questionTasks: BridgeTaskItem[] = [];
  const qModeFilter: BridgeQuestionSolveMode = options.questionMode ?? 'solve';
  if (!kindFilter || kindFilter.has('question_solve')) {
    const questions = await loadMergedCourseQuestions(deps.store, courseId, filteredChapters);
    const chById = new Map(filteredChapters.map((c) => [c.id, c]));
    for (const q of questions) {
      const ch = chById.get(q.chapterId);
      const ansStatus = resolveQuestionAnswerStatus(q);
      const completed =
        qModeFilter === 'diagram_only' ? Boolean(q.diagram) : ansStatus !== 'pending';
      const hasPdfCite = q.citations.some(
        (c) => (c.kind === 'pdf' || c.kind === 'pptx') && typeof c.page === 'number',
      );
      const requiresVision = detectFigureQuestion(q).hasFigure && hasPdfCite;
      const estimatedChars =
        q.stem.length +
        (q.options?.join('\n').length ?? 0) +
        (q.answer?.length ?? 0) +
        (q.explanation?.length ?? 0);
      const label = q.sourceNumber ? `${q.sourceNumber} · ${q.id}` : q.id;
      questionTasks.push({
        taskId:
          qModeFilter === 'diagram_only'
            ? `question_solve:${q.id}:diagram_only`
            : `question_solve:${q.id}`,
        kind: 'question_solve',
        status: completed ? 'completed' : 'pending',
        title: `${qModeFilter === 'diagram_only' ? '单题补图' : '单题求解'}：${label}`,
        estimatedChars,
        requiresVision,
        dependsOn: [],
        chapterId: q.chapterId,
        chapterTitle: ch?.title,
        questionId: q.id,
        questionMode: qModeFilter,
        questionSourceNumber: q.sourceNumber,
      });
    }
  }

  // On-demand lightweight 5th task kind: question_variant (only emitted when explicitly requested in kinds)
  const variantTasks: BridgeTaskItem[] = [];
  if (kindFilter && kindFilter.has('question_variant')) {
    const questions = await loadMergedCourseQuestions(deps.store, courseId, filteredChapters);
    const chById = new Map(filteredChapters.map((c) => [c.id, c]));
    const variantParentIds = new Set(
      questions.map((q) => q.variantOfQuestionId).filter((id): id is string => Boolean(id)),
    );
    for (const q of questions) {
      if (q.variantOfQuestionId) continue;
      const ch = chById.get(q.chapterId);
      const label = formatVariantSourceLabel(q);
      const estimatedChars =
        q.stem.length +
        (q.options?.join('\n').length ?? 0) +
        (q.answer?.length ?? 0) +
        (q.explanation?.length ?? 0) +
        (q.userNote?.length ?? 0);
      variantTasks.push({
        taskId: `question_variant:${q.id}`,
        kind: 'question_variant',
        status: variantParentIds.has(q.id) ? 'completed' : 'pending',
        title: `同考点变式强化：${label}`,
        estimatedChars,
        requiresVision: false,
        dependsOn: [],
        chapterId: q.chapterId,
        chapterTitle: ch?.title,
        questionId: q.id,
        questionSourceNumber: q.sourceNumber,
      });
    }
  }

  const orderedAll = [...vlmTasks, ...chapterTasks, ...questionTasks, ...variantTasks];
  const scopedAll = kindFilter ? orderedAll.filter((t) => kindFilter.has(t.kind)) : orderedAll;
  const summary = summarizeTasks(scopedAll);
  const tasks = options.includeCompleted
    ? scopedAll
    : scopedAll.filter((t) => t.status === 'pending');

  return {
    courseId: course.id,
    courseTitle: course.title,
    courseStatus: course.status,
    solveMode: effectiveSolveMode,
    exerciseBatchSize: defaultBatchSize,
    tasks,
    summary,
  };
}

export async function exportBridgeTask(
  deps: BridgeEngineDeps,
  courseId: string,
  taskId: string,
  options: ExportBridgeTaskOptions = {},
): Promise<BridgeExportedTask> {
  const parsed = parseBridgeTaskId(taskId);
  if (options.solveMode !== undefined) {
    const sm = ExerciseSolveModeSchema.safeParse(options.solveMode);
    if (!sm.success) {
      throw new ValidationError(
        `无效 solveMode：${String(options.solveMode)}（允许值：auto | extract_only | solve_all）`,
      );
    }
  }
  if (options.questionMode !== undefined) {
    const qm = BridgeQuestionSolveModeSchema.safeParse(options.questionMode);
    if (!qm.success) {
      throw new ValidationError(
        `无效 questionMode：${String(options.questionMode)}（允许值：solve | diagram_only）`,
      );
    }
  }

  const ctx = await loadHydratedBridgeContext(deps, courseId);
  const {
    course,
    chapters,
    pureTextMode,
    configuredVlmModel,
    pdftoppmPath,
    segMap,
    verifiedPages,
    manualByKey,
  } = ctx;
  const effectiveSolveMode = resolveEffectiveExerciseSolveMode(options.solveMode, course.sources);

  if (parsed.kind === 'vlm_page') {
    const src = course.sources.find((s) => s.id === parsed.sourceId);
    if (!src) throw new NotFoundError(`来源不存在：${parsed.sourceId}`);
    if (!isCoursewareSourceKind(src.kind)) {
      throw new ValidationError(`来源 ${src.name} 不是 PDF/PPTX 课件，无法执行 vlm_page 识图任务`);
    }
    const maxPage = src.pageCount ?? src.pages?.length ?? 0;
    if (maxPage > 0 && parsed.page > maxPage) {
      throw new ValidationError(`页码 ${parsed.page} 超出 ${src.name} 总页数 ${maxPage}`);
    }
    const rawSeg = [...segMap.values()].find(
      (s) => s.sourceId === src.id && s.kind === 'pdf_page' && s.page === parsed.page,
    );
    const pageMeta = src.pages?.find((p) => p.page === parsed.page);
    const key = `${src.id}:${parsed.page}`;
    const manual = manualByKey.get(key);
    const existingVlm =
      !manual && pageMeta?.ocrStatus === 'vlm_done'
        ? await deps.store.loadVlmPage(courseId, src.id, parsed.page)
        : null;
    const status: 'pending' | 'completed' =
      manual ||
      (pageMeta?.ocrStatus === 'vlm_done' &&
        isVlmPageArtifactValid({
          artifact: existingVlm,
          source: src,
          page: parsed.page,
          isExercisePage: pageMeta?.isExercisePage,
          targetModel: configuredVlmModel,
          slideImageIds: rawSeg?.slideImageIds,
        }))
        ? 'completed'
        : 'pending';

    const promptTag: 'ak' | 'ex' | 'lec' =
      src.contentMode === 'answer_key' ? 'ak' : pageMeta?.isExercisePage ? 'ex' : 'lec';
    const systemPrompt =
      promptTag === 'ak'
        ? VLM_OCR_ANSWER_KEY_PROMPT
        : promptTag === 'ex'
          ? VLM_OCR_EXERCISE_PROMPT
          : VLM_OCR_DEFAULT_PROMPT;

    const pdfPath = deps.store.resolveCourseSubpath(courseId, src.relativePath);
    const isPptx = src.kind === 'pptx';
    const exportWarnings: string[] = [];
    let imagePaths: string[] = [];
    let hasPdftoppmMeta: boolean | undefined;

    if (isPptx) {
      const checked = await collectExistingPptxSlideImages(
        deps.store,
        courseId,
        src.id,
        rawSeg?.slideImageIds,
      );
      if (!rawSeg?.slideImageIds?.length) {
        exportWarnings.push(
          `PPTX 第 ${parsed.page} 页未提取到可用嵌入位图（可能为矢量/SVG/超限插图），建议在阅读器核对原课件后使用手动补录功能。`,
        );
      } else if (checked.missingIds.length > 0) {
        exportWarnings.push(
          `PPTX 第 ${parsed.page} 页缺失 ${checked.missingIds.length} 张已声明的嵌入原图（${checked.missingIds.join(', ')}），请重新解析课件后再执行识图。`,
        );
      }
      // Strictly respect `options.renderPng` so Web/remote bridge exports NEVER leak host filesystem paths!
      if (options.renderPng) {
        imagePaths = checked.imagePaths;
      }
    } else if (options.renderPng) {
      const pdfRes = await renderBridgePdfPages({
        store: deps.store,
        courseId,
        targets: [{ sourceId: src.id, sourceKind: src.kind, pdfPath, page: parsed.page }],
        outDir: options.outDir,
        pdftoppmPath,
        renderPdfPage: options.renderPdfPage,
      });
      imagePaths = pdfRes.imagePaths;
      exportWarnings.push(...pdfRes.warnings);
      hasPdftoppmMeta = pdfRes.hasPdftoppm;
    }

    const rawTextSnippet = (rawSeg?.originalText ?? rawSeg?.text ?? '').trim();
    const pageKindLabel =
      pageMeta?.kind === 'scanned'
        ? isPptx
          ? '纯图幻灯片'
          : '扫描页'
        : pageMeta?.kind === 'formula_dense'
          ? '公式密集页'
          : isPptx
            ? 'PPTX 幻灯片'
            : 'PDF 页面';

    const userLines: string[] = [
      `# ${isPptx ? 'PPTX 幻灯片' : 'PDF 页面'} OCR 转录：${src.name} 第 ${parsed.page} 页（${pageKindLabel}）`,
      `来源 ID：${src.id}；内容模式：${src.contentMode ?? 'auto'}；页码：p.${parsed.page}`,
    ];
    if (isPptx) {
      const declaredCount = rawSeg?.slideImageIds?.length ?? 0;
      if (imagePaths.length > 0) {
        userLines.push(
          `本页共 ${imagePaths.length} 张幻灯片嵌入原图素材（同一页的不同插图，并非连续多页），请全部逐张查看后合并转录：`,
          ...imagePaths.map((p, idx) => `${idx + 1}. ${p}`),
        );
      } else if (declaredCount > 0) {
        userLines.push(
          `本页包含 ${declaredCount} 张幻灯片嵌入原图，请在左侧幻灯片阅读器中查看或附上全部原图后逐字转录（支持直接输出纯文本，或输出 JSON {"text":"..."}）。`,
        );
      } else {
        userLines.push(
          '警告：本页未提取到可用嵌入位图（可能为矢量/SVG/超限图），请对照原 PPTX 幻灯片页面完成转录或改用手动补录。',
        );
      }
    } else if (imagePaths.length > 0) {
      userLines.push(`请直接查看渲染图片文件：${imagePaths[0]}`);
    } else {
      userLines.push(
        '请结合原 PDF 对应页面图像进行严格逐字 OCR 转录（支持直接输出纯文本，或输出 JSON {"text":"..."}）。',
      );
    }
    if (rawTextSnippet) {
      userLines.push(
        `\n## 原${isPptx ? '幻灯片' : ' PDF '}文本层参考（可能残缺，一切以视觉图像为准）\n${rawTextSnippet.slice(0, 2000)}`,
      );
    }
    const userPrompt = userLines.join('\n');
    const expectedFormatHint = JSON.stringify(
      {
        text: '按原排版顺序逐字转录的纯文本（公式用 $...$ / $$...$$，空白横线用 ____，插图仅标注 [插图：图名]，严禁解题或补全留白）',
      },
      null,
      2,
    );
    const combinedPrompt = buildCombinedPrompt({
      systemPrompt,
      userPrompt,
      allowedRefs: [],
      expectedFormatHint,
      imagePaths,
    });
    const snapshotHash = computeVlmSnapshotHash({
      source: src,
      page: parsed.page,
      promptTag,
      manualText: manual?.text,
      slideImageIds: rawSeg?.slideImageIds,
    });

    return {
      courseId,
      taskId: parsed.canonicalId,
      kind: 'vlm_page',
      title: `${src.name} 第 ${parsed.page} 页（${pageKindLabel}）`,
      status,
      snapshotHash,
      systemPrompt,
      userPrompt,
      combinedPrompt,
      expectedFormatHint,
      allowedRefs: [],
      estimatedChars: rawTextSnippet.length,
      requiresVision: true,
      imagePaths,
      warnings: exportWarnings,
      budget: {
        estimatedChars: rawTextSnippet.length,
        estimatedTokens: Math.ceil(rawTextSnippet.length / 1.6),
        maxRecommendedChars: MAX_BRIDGE_VLM_TEXT_CHARS,
        status: 'ok',
      },
      meta: {
        sourceId: src.id,
        sourceName: src.name,
        page: parsed.page,
        hasPdftoppm: hasPdftoppmMeta,
      },
    };
  }

  if (parsed.kind === 'lecture_chapter') {
    const chapter = chapters.find((c) => c.id === parsed.chapterId);
    if (!chapter) throw new NotFoundError(`章节不存在：${parsed.chapterId}`);
    if ((chapter.kind ?? 'lecture') === 'exercise') {
      throw new ValidationError(
        `章节 ${chapter.id}（${chapter.title}）为习题拆解章，请改用 exercise_batch:${chapter.id}:b1 任务导出。`,
      );
    }

    const parts = buildLectureParts(chapter, segMap);
    let activeChapter = chapter;
    let activeSegMap = segMap;
    let partMeta: LecturePartSpec | null = null;
    if (parsed.partIndex !== undefined && parsed.totalParts !== undefined) {
      if (parts.length !== parsed.totalParts) {
        throw new ValidationError(
          `章节 ${chapter.id} 当前推荐分片数为 ${parts.length}，与任务 ${parsed.canonicalId} 不匹配，请先重新执行 bridge list。`,
        );
      }
      partMeta = parts.find((p) => p.partIndex === parsed.partIndex) ?? null;
      if (!partMeta) {
        throw new NotFoundError(`讲义分片不存在：${parsed.canonicalId}`);
      }
      activeChapter = partMeta.chapter;
      activeSegMap = new Map(segMap);
      for (const s of partMeta.segments) activeSegMap.set(s.id, s);
    }

    const refCtx = buildChapterRefContext({
      chapter: activeChapter,
      modality: course.modality,
      pureTextMode,
      vlmVerifiedPages: verifiedPages,
      sources: course.sources,
      segmentMap: activeSegMap,
    });
    const segs = [...activeChapter.pdfSegmentIds, ...activeChapter.transcriptSegmentIds]
      .map((id) => activeSegMap.get(id))
      .filter((s): s is Segment => Boolean(s));
    const effectiveChars = [...refCtx.refMap.values()].reduce(
      (sum, e) => sum + e.segment.text.replace(/\s+/g, '').length,
      0,
    );
    const totalChars = segs.reduce((sum, s) => sum + s.text.length, 0);
    const questionRange = getRecommendedQuestionRange(effectiveChars);
    const systemPrompt = LECTURE_CHAPTER_SYSTEM_PROMPT;
    const partBanner = partMeta
      ? `\n\n[分片模式] 当前为本章第 ${partMeta.partIndex}/${partMeta.totalParts} 分片（${partMeta.label}），请仅基于本分片提供的原文提炼笔记与练习题，系统会在集齐全部 ${partMeta.totalParts} 个分片后自动合并。`
      : '';
    const userPrompt =
      buildLectureChapterUserPrompt(refCtx, questionRange, effectiveChars) + partBanner;
    const allowedRefs = [...refCtx.pdfRefs, ...refCtx.transcriptRefs, ...refCtx.textRefs];
    const expectedFormatHint = buildLectureExpectedFormatHint(
      allowedRefs,
      course.modality === 'mixed' && Boolean(activeChapter.alignment?.segmentIds.length),
    );

    const warnings: string[] = [];
    const pdfTargets: Array<{
      sourceId: string;
      sourceKind?: Source['kind'];
      pdfPath: string;
      page: number;
      slideImageIds?: string[];
    }> = [];
    const seenPages = new Set<string>();
    const unresolvedScanPages: number[] = [];
    for (const segId of activeChapter.pdfSegmentIds) {
      const seg = activeSegMap.get(segId);
      if (!seg || seg.kind !== 'pdf_page' || seg.page === undefined) continue;
      const src = course.sources.find(
        (s) => s.id === seg.sourceId && isCoursewareSourceKind(s.kind),
      );
      if (!src) continue;
      const key = `${src.id}:${seg.page}`;
      const pMeta = src.pages?.find((p) => p.page === seg.page);
      if (pMeta && pMeta.kind !== 'text' && !verifiedPages.has(key) && !manualByKey.has(key)) {
        unresolvedScanPages.push(seg.page);
      }
      if (!seenPages.has(key)) {
        seenPages.add(key);
        pdfTargets.push({
          sourceId: src.id,
          sourceKind: src.kind,
          pdfPath: deps.store.resolveCourseSubpath(courseId, src.relativePath),
          page: seg.page,
          slideImageIds: seg.slideImageIds,
        });
      }
    }
    if (unresolvedScanPages.length > 0) {
      warnings.push(
        `本章包含尚未 OCR 的扫描/公式密集页（p.${unresolvedScanPages.join(', p.')}），建议先完成对应 vlm_page 任务再生成本章笔记。`,
      );
    }

    const tooLarge = !partMeta && parts.length >= 2;
    const budget: BridgeContextBudget = {
      estimatedChars: totalChars,
      estimatedTokens: Math.ceil(totalChars / 1.6),
      maxRecommendedChars: BRIDGE_LECTURE_CHAR_BUDGET,
      status: tooLarge ? 'too_large' : 'ok',
      ...(tooLarge
        ? {
            splitPlan: parts.map((p) => ({
              partIndex: p.partIndex,
              totalParts: p.totalParts,
              label: p.label,
              taskId: `lecture_chapter:${chapter.id}:p${p.partIndex}/${p.totalParts}`,
              estimatedChars: p.estimatedChars,
            })),
          }
        : {}),
    };
    if (tooLarge) {
      warnings.push(
        `本章正文共 ${totalChars} 字符，超出单次推荐预算（${BRIDGE_LECTURE_CHAR_BUDGET} 字符），极易触发上下文截断；建议改按 budget.splitPlan 拆分为 ${parts.length} 个子分片任务逐个导出与导入。`,
      );
    }

    const renderRes = options.renderPng
      ? await renderBridgePdfPages({
          store: deps.store,
          courseId,
          targets: pdfTargets,
          outDir: options.outDir,
          pdftoppmPath,
          renderPdfPage: options.renderPdfPage,
        })
      : { imagePaths: [], warnings: [], hasPdftoppm: undefined };
    warnings.push(...renderRes.warnings);

    const snapshotHash = computeLectureSnapshotHash({
      chapter: activeChapter,
      segments: segs,
      verifiedPages,
      unresolvedScanPages,
      partIndex: partMeta?.partIndex,
      totalParts: partMeta?.totalParts,
    });

    let status: 'pending' | 'completed' = 'pending';
    if (partMeta) {
      const parentKey = `lecture_chapter_${chapter.id}`;
      const storedPart = await readJsonIfExists<StoredBridgePart<LLMChapterOutput>>(
        bridgePartFilePath(
          deps.store,
          courseId,
          parentKey,
          partMeta.partIndex,
          partMeta.totalParts,
        ),
      );
      if (storedPart && storedPart.snapshotHash === snapshotHash) status = 'completed';
    } else {
      const [notes, qArt] = await Promise.all([
        deps.store.loadChapterNotes(courseId, chapter.id),
        deps.store.loadChapterQuestions(courseId, chapter.id),
      ]);
      if (
        isLectureChapterCacheValid({
          chapter,
          segments: segs,
          notes,
          questionsArtifact: qArt,
          pureTextMode,
          vlmVerifiedPages: verifiedPages,
          isDemo: course.isDemo,
        })
      ) {
        status = 'completed';
      }
    }

    const combinedPrompt = buildCombinedPrompt({
      systemPrompt,
      userPrompt,
      allowedRefs,
      expectedFormatHint,
      imagePaths: renderRes.imagePaths,
    });

    return {
      courseId,
      taskId: parsed.canonicalId,
      kind: 'lecture_chapter',
      title: partMeta
        ? `${chapter.title}（分片 ${partMeta.partIndex}/${partMeta.totalParts}，${partMeta.label}）`
        : chapter.title,
      status,
      snapshotHash,
      systemPrompt,
      userPrompt,
      combinedPrompt,
      expectedFormatHint,
      allowedRefs,
      estimatedChars: totalChars,
      requiresVision: unresolvedScanPages.length > 0,
      imagePaths: renderRes.imagePaths,
      warnings,
      budget,
      meta: {
        sourceId: chapter.pdfSourceId,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        partIndex: partMeta?.partIndex,
        totalParts: partMeta?.totalParts,
        pageStart: chapter.pageStart,
        pageEnd: chapter.pageEnd,
        hasPdftoppm: renderRes.hasPdftoppm,
      },
    };
  }

  if (parsed.kind === 'exercise_batch') {
    const chapter = chapters.find((c) => c.id === parsed.chapterId);
    if (!chapter) throw new NotFoundError(`章节不存在：${parsed.chapterId}`);
    if ((chapter.kind ?? 'lecture') !== 'exercise') {
      throw new ValidationError(
        `章节 ${chapter.id}（${chapter.title}）为讲义章，请改用 lecture_chapter:${chapter.id} 任务导出。`,
      );
    }

    const [notes, qArt] = await Promise.all([
      deps.store.loadChapterNotes(courseId, chapter.id),
      deps.store.loadChapterQuestions(courseId, chapter.id),
    ]);
    const chBatchSize = resolveEffectiveExerciseBatchSize(options.exerciseBatchSize, course, notes);
    const pdfSegs = chapter.pdfSegmentIds
      .map((id) => segMap.get(id))
      .filter((s): s is Segment => Boolean(s));
    const batches = splitExercisePagesIntoBatches({
      chapter,
      pdfSegments: pdfSegs,
      batchSize: chBatchSize,
    });
    const batch = batches.find((b) => b.batchIndex === parsed.batchIndex);
    if (!batch) {
      throw new NotFoundError(
        `习题批次不存在：${parsed.canonicalId}（本章共 ${batches.length} 批）`,
      );
    }

    const parts = buildExerciseBatchParts(batch);
    let activeBatch = batch;
    let activeSegMap = segMap;
    let partMeta: ExerciseBatchPartSpec | null = null;
    if (parsed.partIndex !== undefined && parsed.totalParts !== undefined) {
      if (parts.length !== parsed.totalParts) {
        throw new ValidationError(
          `习题批次 ${chapter.id}:b${batch.batchIndex} 当前推荐分片数为 ${parts.length}，与任务 ${parsed.canonicalId} 不匹配，请重新执行 bridge list。`,
        );
      }
      partMeta = parts.find((p) => p.partIndex === parsed.partIndex) ?? null;
      if (!partMeta) {
        throw new NotFoundError(`习题分片不存在：${parsed.canonicalId}`);
      }
      activeBatch = partMeta.batch;
      activeSegMap = new Map(segMap);
      for (const [k, v] of partMeta.segmentOverrides.entries()) activeSegMap.set(k, v);
    }

    const subChapter: Chapter = {
      ...chapter,
      pdfSegmentIds: activeBatch.segments.map((s) => s.id),
      transcriptSegmentIds: [],
    };
    const refCtx = buildChapterRefContext({
      chapter: subChapter,
      modality: course.modality,
      pureTextMode,
      vlmVerifiedPages: verifiedPages,
      sources: course.sources,
      segmentMap: activeSegMap,
    });

    const batchChars = activeBatch.segments.reduce((sum, s) => sum + s.text.length, 0);
    const useConcise = batchChars >= BRIDGE_EXERCISE_CONCISE_THRESHOLD;
    const systemPrompt =
      effectiveSolveMode === 'extract_only'
        ? EXERCISE_EXTRACT_ONLY_SYSTEM_PROMPT
        : EXERCISE_SYSTEM_PROMPT;
    const partBanner = partMeta
      ? `\n\n[分片拆题模式] 当前为第 ${batch.batchIndex} 批的第 ${partMeta.partIndex}/${partMeta.totalParts} 分片（${partMeta.label}），请完整提取本分片内全部原题，集齐后自动合并入批。`
      : '';
    const userPrompt =
      buildExerciseBatchPrompt({
        ctx: refCtx,
        batch: activeBatch,
        concise: useConcise,
        solveMode: effectiveSolveMode,
      }) + partBanner;
    const allowedRefs = [...refCtx.pdfRefs];
    const expectedFormatHint = buildExerciseExpectedFormatHint(
      allowedRefs,
      effectiveSolveMode,
      activeBatch.isAnswerBatch,
    );

    const warnings: string[] = [];
    const pdfTargets: Array<{
      sourceId: string;
      sourceKind?: Source['kind'];
      pdfPath: string;
      page: number;
      slideImageIds?: string[];
    }> = [];
    const unresolvedScanPages: number[] = [];
    const seenPages = new Set<string>();
    for (const seg of activeBatch.segments) {
      if (seg.page === undefined) continue;
      const src = course.sources.find(
        (s) => s.id === seg.sourceId && isCoursewareSourceKind(s.kind),
      );
      if (!src) continue;
      const key = `${src.id}:${seg.page}`;
      const pMeta = src.pages?.find((p) => p.page === seg.page);
      if (pMeta && pMeta.kind !== 'text' && !verifiedPages.has(key) && !manualByKey.has(key)) {
        unresolvedScanPages.push(seg.page);
      }
      if (!seenPages.has(key)) {
        seenPages.add(key);
        pdfTargets.push({
          sourceId: src.id,
          sourceKind: src.kind,
          pdfPath: deps.store.resolveCourseSubpath(courseId, src.relativePath),
          page: seg.page,
          slideImageIds: seg.slideImageIds,
        });
      }
    }
    if (unresolvedScanPages.length > 0) {
      warnings.push(
        `本批次包含尚未 OCR 的扫描/公式密集页（p.${unresolvedScanPages.join(', p.')}），建议先完成对应 vlm_page 任务。`,
      );
    }

    const tooLarge = !partMeta && parts.length >= 2;
    const budget: BridgeContextBudget = {
      estimatedChars: batchChars,
      estimatedTokens: Math.ceil(batchChars / 1.6),
      maxRecommendedChars: BRIDGE_EXERCISE_BATCH_CHAR_BUDGET,
      status: tooLarge ? 'too_large' : useConcise ? 'dense_concise' : 'ok',
      ...(tooLarge
        ? {
            splitPlan: parts.map((p) => ({
              partIndex: p.partIndex,
              totalParts: p.totalParts,
              label: p.label,
              taskId: `exercise_batch:${chapter.id}:b${batch.batchIndex}:p${p.partIndex}/${p.totalParts}`,
              estimatedChars: p.estimatedChars,
            })),
          }
        : {}),
    };
    if (tooLarge) {
      warnings.push(
        `本习题批次共 ${batchChars} 字符，超出单批推荐预算（${BRIDGE_EXERCISE_BATCH_CHAR_BUDGET} 字符），极易漏题或 JSON 截断；建议改按 budget.splitPlan 拆分为 ${parts.length} 个分片逐个导入。`,
      );
    }

    const renderRes = options.renderPng
      ? await renderBridgePdfPages({
          store: deps.store,
          courseId,
          targets: pdfTargets,
          outDir: options.outDir,
          pdftoppmPath,
          renderPdfPage: options.renderPdfPage,
        })
      : { imagePaths: [], warnings: [], hasPdftoppm: undefined };
    warnings.push(...renderRes.warnings);

    const snapshotHash = computeExerciseSnapshotHash({
      chapter,
      batch: activeBatch,
      batchSize: chBatchSize,
      solveMode: effectiveSolveMode,
      verifiedPages,
      unresolvedScanPages,
      partIndex: partMeta?.partIndex,
      totalParts: partMeta?.totalParts,
    });

    let status: 'pending' | 'completed' = 'pending';
    if (partMeta) {
      const parentKey = `exercise_batch_${chapter.id}_b${batch.batchIndex}`;
      const storedPart = await readJsonIfExists<StoredBridgePart<ParsedExerciseBatchPayload>>(
        bridgePartFilePath(
          deps.store,
          courseId,
          parentKey,
          partMeta.partIndex,
          partMeta.totalParts,
        ),
      );
      if (storedPart && storedPart.snapshotHash === snapshotHash) status = 'completed';
    } else {
      const storedBatches = new Map<number, ExerciseBatchArtifact>();
      await Promise.all(
        batches.map(async (b) => {
          const stored = await deps.store.loadExerciseBatch(courseId, chapter.id, b.batchIndex);
          if (stored) storedBatches.set(b.batchIndex, stored);
        }),
      );
      const evalRes = evaluateExerciseChapterCache({
        chapter,
        batches,
        batchSize: chBatchSize,
        storedBatches,
        notes,
        questionsArtifact: qArt,
        pureTextMode,
        vlmVerifiedPages: verifiedPages,
        effectiveSolveMode,
        requestedSolveMode: options.solveMode ?? 'auto',
        isDemo: course.isDemo,
      });
      status = evalRes.batchStatusByIndex.get(batch.batchIndex) ?? 'pending';
    }

    const batchText = activeBatch.segments.map((s) => s.text).join('\n');
    const combinedPrompt = buildCombinedPrompt({
      systemPrompt,
      userPrompt,
      allowedRefs,
      expectedFormatHint,
      imagePaths: renderRes.imagePaths,
    });

    return {
      courseId,
      taskId: parsed.canonicalId,
      kind: 'exercise_batch',
      title: partMeta
        ? `${chapter.title}（习题第 ${batch.batchIndex}/${batch.totalBatches} 批 · 分片 ${partMeta.partIndex}/${partMeta.totalParts}，${partMeta.label}）`
        : `${chapter.title}（习题第 ${batch.batchIndex}/${batch.totalBatches} 批，p.${batch.pageStart}–p.${batch.pageEnd}）`,
      status,
      snapshotHash,
      systemPrompt,
      userPrompt,
      combinedPrompt,
      expectedFormatHint,
      allowedRefs,
      estimatedChars: batchChars,
      requiresVision: unresolvedScanPages.length > 0 || BATCH_FIGURE_CUE_RE.test(batchText),
      imagePaths: renderRes.imagePaths,
      warnings,
      budget,
      meta: {
        sourceId: chapter.pdfSourceId,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        batchIndex: batch.batchIndex,
        totalBatches: batch.totalBatches,
        partIndex: partMeta?.partIndex,
        totalParts: partMeta?.totalParts,
        pageStart: activeBatch.pageStart,
        pageEnd: activeBatch.pageEnd,
        solveMode: effectiveSolveMode,
        exerciseBatchSize: chBatchSize,
        hasPdftoppm: renderRes.hasPdftoppm,
      },
    };
  }

  // question_variant (5th lightweight zero-API bridge task)
  if (parsed.kind === 'question_variant') {
    const variantCount = normalizeVariantCount(parsed.variantCount ?? options.variantCount);
    const questions = await loadMergedCourseQuestions(deps.store, courseId, chapters);
    const question = questions.find((q) => q.id === parsed.questionId);
    if (!question) throw new NotFoundError(`题目不存在：${parsed.questionId}`);
    if (question.variantOfQuestionId) {
      throw new ValidationError(
        `题目 ${question.id} 本身已是变式题（源自 ${question.variantOfLabel ?? question.variantOfQuestionId}），请回到原题发起变式强化，避免链式重复出题。`,
      );
    }
    const chapter = chapters.find((c) => c.id === question.chapterId);
    const chapterQuestions = questions.filter((q) => q.chapterId === question.chapterId);

    const refCtx = chapter
      ? buildChapterRefContext({
          chapter,
          modality: course.modality,
          pureTextMode,
          vlmVerifiedPages: verifiedPages,
          sources: course.sources,
          segmentMap: segMap,
        })
      : undefined;
    const allowedRefs = refCtx
      ? [...refCtx.pdfRefs, ...refCtx.transcriptRefs, ...refCtx.textRefs]
      : [];

    const userPrompt = buildQuestionVariantUserPrompt({
      sourceQuestion: question,
      chapter,
      count: variantCount,
      existingQuestions: chapterQuestions,
      allowedRefs,
    });
    const sampleRef = allowedRefs[0] ? [allowedRefs[0]] : [];
    const expectedFormatHint = JSON.stringify(
      {
        questions: [
          {
            type: question.type,
            difficulty: question.difficulty,
            stem: '更换数值/条件后的同考点变式题干（公式用 $...$ / $$...$$）',
            ...(question.type === 'choice'
              ? { options: ['A. 选项一', 'B. 选项二', 'C. 选项三', 'D. 选项四'] }
              : {}),
            answer: '完整准确参考答案',
            explanation: '完整分步解析与易错提醒',
            refs: sampleRef,
          },
        ],
      },
      null,
      2,
    );
    const combinedPrompt = buildCombinedPrompt({
      systemPrompt: QUESTION_VARIANT_SYSTEM_PROMPT,
      userPrompt,
      allowedRefs,
      expectedFormatHint,
      imagePaths: [],
    });
    const snapshotHash = computeQuestionVariantSnapshotHash({ question, variantCount });
    const hasExistingVariant = chapterQuestions.some((q) => q.variantOfQuestionId === question.id);
    const estChars = userPrompt.length;

    return {
      courseId,
      taskId: parsed.canonicalId,
      kind: 'question_variant',
      title: `同考点变式强化（${variantCount} 题）：${formatVariantSourceLabel(question)}`,
      status: hasExistingVariant ? 'completed' : 'pending',
      snapshotHash,
      systemPrompt: QUESTION_VARIANT_SYSTEM_PROMPT,
      userPrompt,
      combinedPrompt,
      expectedFormatHint,
      allowedRefs,
      estimatedChars: estChars,
      requiresVision: false,
      imagePaths: [],
      warnings: [],
      budget: {
        estimatedChars: estChars,
        estimatedTokens: Math.ceil(estChars / 1.6),
        maxRecommendedChars: 16_000,
        status: 'ok',
      },
      meta: {
        chapterId: question.chapterId,
        chapterTitle: chapter?.title,
        questionId: question.id,
        variantCount,
      },
    };
  }

  // question_solve
  const questionMode = resolveQuestionMode(parsed, options.questionMode);
  const questions = await loadMergedCourseQuestions(deps.store, courseId, chapters);
  const question = questions.find((q) => q.id === parsed.questionId);
  if (!question) throw new NotFoundError(`题目不存在：${parsed.questionId}`);
  const chapter = chapters.find((c) => c.id === question.chapterId);

  const pdfTargets: Array<{
    sourceId: string;
    sourceKind?: Source['kind'];
    pdfPath: string;
    page: number;
    slideImageIds?: string[];
  }> = [];
  const seenPdfPage = new Set<string>();
  const citedSegmentIds: string[] = [];
  for (const c of question.citations) {
    if (c.segmentId) citedSegmentIds.push(c.segmentId);
    if ((c.kind !== 'pdf' && c.kind !== 'pptx') || typeof c.page !== 'number') continue;
    const sid = c.sourceId ?? chapter?.pdfSourceId;
    if (!sid) continue;
    const src = course.sources.find((s) => s.id === sid && isCoursewareSourceKind(s.kind));
    if (!src) continue;
    const key = `${src.id}:${c.page}`;
    if (seenPdfPage.has(key)) continue;
    seenPdfPage.add(key);
    const matchingSeg = [...segMap.values()].find(
      (s) => s.sourceId === src.id && s.kind === 'pdf_page' && s.page === c.page,
    );
    pdfTargets.push({
      sourceId: src.id,
      sourceKind: src.kind,
      pdfPath: deps.store.resolveCourseSubpath(courseId, src.relativePath),
      page: c.page,
      slideImageIds: matchingSeg?.slideImageIds,
    });
    if (pdfTargets.length >= 4) break;
  }

  let pageTextContext = '';
  if (chapter) {
    const citedTexts = [...new Set(citedSegmentIds)]
      .map((id) => segMap.get(id)?.text.trim() ?? '')
      .filter(Boolean);
    pageTextContext =
      citedTexts.length > 0
        ? citedTexts.join('\n\n')
        : chapter.pdfSegmentIds
            .map((id) => segMap.get(id)?.text.trim() ?? '')
            .filter(Boolean)
            .join('\n\n');
  }

  const renderRes = options.renderPng
    ? await renderBridgePdfPages({
        store: deps.store,
        courseId,
        targets: pdfTargets,
        outDir: options.outDir,
        pdftoppmPath,
        renderPdfPage: options.renderPdfPage,
      })
    : { imagePaths: [], renderedImages: [], warnings: [], hasPdftoppm: undefined };

  const renderedVisionImages: VisionAttachmentDescriptor[] | undefined =
    renderRes.renderedImages.length > 0
      ? renderRes.renderedImages.map((img) => ({
          sourceKind: img.sourceKind,
          page: img.page,
          ...(img.subIndex !== undefined ? { subIndex: img.subIndex } : {}),
          ...(img.subTotal !== undefined ? { subTotal: img.subTotal } : {}),
        }))
      : undefined;
  const renderedPages =
    renderRes.renderedImages.length > 0
      ? [...new Set(renderRes.renderedImages.map((img) => img.page))]
      : undefined;
  const systemPrompt =
    questionMode === 'diagram_only' ? DIAGRAM_ONLY_SYSTEM_PROMPT : TEXT_SOLVE_SYSTEM_PROMPT;
  const userPrompt =
    questionMode === 'diagram_only'
      ? buildDiagramOnlyPrompt({ question, chapterTitle: chapter?.title })
      : buildQuestionPromptBody({
          question,
          chapterTitle: chapter?.title,
          pageTextContext,
          includeDiagram: true,
          visionPages: renderedPages,
          visionImages: renderedVisionImages,
        });
  const expectedFormatHint =
    questionMode === 'diagram_only'
      ? JSON.stringify(
          {
            diagram: {
              kind: 'svg',
              code: '<svg viewBox="0 0 560 320" xmlns="http://www.w3.org/2000/svg"><line x1="40" y1="260" x2="520" y2="260" stroke="#141920" stroke-width="2"/><text x="260" y="295" font-size="13" fill="#141920">x</text></svg>',
              caption: '简短中文图题',
            },
          },
          null,
          2,
        )
      : JSON.stringify(
          {
            answer: '最终答案',
            explanation: '完整推导步骤（公式用 $...$ / $$...$$）',
            diagram: {
              kind: 'mermaid',
              code: 'flowchart TD\n  A[已知条件] --> B[核心结论]',
              caption: '可选示意图（无需配图时省略 diagram 字段）',
            },
          },
          null,
          2,
        );

  const combinedPrompt = buildCombinedPrompt({
    systemPrompt,
    userPrompt,
    allowedRefs: [],
    expectedFormatHint,
    imagePaths: renderRes.imagePaths,
  });

  const effStatus = resolveQuestionAnswerStatus(question);
  const warnings = [...renderRes.warnings];
  if (questionMode === 'solve' && (effStatus === 'official' || effStatus === 'user_edited')) {
    warnings.push(
      `本题已有${effStatus === 'user_edited' ? '用户手改' : '官方'}答案，默认受保护不被 solve 模式覆写；若只需补充解析图请切换 diagram_only 模式，或导入时显式传入 --force。`,
    );
  }

  const status: 'pending' | 'completed' =
    questionMode === 'diagram_only'
      ? question.diagram
        ? 'completed'
        : 'pending'
      : effStatus === 'pending'
        ? 'pending'
        : 'completed';

  const snapshotHash = computeQuestionSnapshotHash({
    question,
    questionMode,
    pageTextContext,
  });

  const estChars =
    question.stem.length +
    (question.options?.join('\n').length ?? 0) +
    pageTextContext.slice(0, 4000).length;

  return {
    courseId,
    taskId:
      questionMode === 'diagram_only'
        ? `question_solve:${question.id}:diagram_only`
        : parsed.canonicalId,
    kind: 'question_solve',
    title: `${questionMode === 'diagram_only' ? '单题补图' : '单题求解'}：${question.sourceNumber ? `${question.sourceNumber} · ` : ''}${question.id}`,
    status,
    snapshotHash,
    systemPrompt,
    userPrompt,
    combinedPrompt,
    expectedFormatHint,
    allowedRefs: [],
    estimatedChars: estChars,
    requiresVision: detectFigureQuestion(question).hasFigure && pdfTargets.length > 0,
    imagePaths: renderRes.imagePaths,
    warnings,
    budget: {
      estimatedChars: estChars,
      estimatedTokens: Math.ceil(estChars / 1.6),
      maxRecommendedChars: 16_000,
      status: 'ok',
    },
    meta: {
      chapterId: question.chapterId,
      chapterTitle: chapter?.title,
      questionId: question.id,
      questionMode,
      hasPdftoppm: renderRes.hasPdftoppm,
    },
  };
}

async function syncCourseStatsAndAnki(
  deps: BridgeEngineDeps,
  courseId: string,
  overrides?: {
    sources?: Source[];
    scanWarnings?: Course['scanWarnings'];
    exerciseBatchSize?: number;
    recomputeEstimate?: boolean;
  },
): Promise<Course> {
  const course = await deps.store.loadCourse(courseId);
  if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
  const [allChapters, questionOverrides, config] = await Promise.all([
    deps.store.loadChapters(courseId),
    deps.store.loadQuestionOverrides(courseId),
    deps.configStore.load(),
  ]);
  const chapterKinds = new Map<string, ChapterKind>(
    allChapters.map((c) => [c.id, c.kind ?? 'lecture']),
  );

  const allNotes: ChapterNotesJSON[] = [];
  const rawQs: Question[] = [];
  for (const ch of allChapters) {
    const [n, q, extraQ] = await Promise.all([
      deps.store.loadChapterNotes(courseId, ch.id),
      deps.store.loadChapterQuestions(courseId, ch.id),
      deps.store.loadChapterExtraQuestions(courseId, ch.id),
    ]);
    if (n) allNotes.push(n);
    if (q) rawQs.push(...q.questions);
    if (extraQ) rawQs.push(...extraQ.questions);
  }

  const dedupedQs = applyQuestionOverrides(
    deduplicateQuestions(rawQs, { chapterKinds }),
    questionOverrides,
  );
  const cards =
    allNotes.length > 0 || dedupedQs.length > 0
      ? buildAnkiCards({ courseId, notesList: allNotes, questions: dedupedQs })
      : [];
  if (allNotes.length > 0 || dedupedQs.length > 0) {
    await deps.store.saveAnkiCards(courseId, cards);
    if (cards.length > 0) {
      await deps.store.saveAnkiCsv(courseId, exportCardsToAnkiCsv(cards, course.title));
    }
  }

  const nextStatus: Course['status'] =
    allChapters.length > 0 && allNotes.length >= allChapters.length
      ? 'ready'
      : allNotes.length > 0
        ? 'partial'
        : course.status === 'draft'
          ? 'draft'
          : 'estimated';

  const now = new Date().toISOString();
  const nextCourseBase: Course = {
    ...course,
    ...(overrides?.exerciseBatchSize !== undefined
      ? { exerciseBatchSize: overrides.exerciseBatchSize }
      : {}),
    sources: overrides?.sources ?? course.sources,
    scanWarnings: overrides?.scanWarnings ?? course.scanWarnings,
    status: nextStatus,
    stats: {
      chapterCount: allChapters.length,
      completedChapterCount: allNotes.length,
      questionCount: dedupedQs.length,
      ankiCardCount: cards.length,
    },
    updatedAt: now,
  };
  const finalCourse: Course = overrides?.recomputeEstimate
    ? {
        ...nextCourseBase,
        estimate: estimateCourseCost(nextCourseBase, allChapters, config, {
          exerciseBatchSize: nextCourseBase.exerciseBatchSize,
        }),
      }
    : nextCourseBase;
  await deps.store.saveCourse(finalCourse);
  return finalCourse;
}

function assertExpectedSnapshotMatch(
  expectedSnapshotHash: string | undefined,
  currentSnapshotHash: string,
  taskId: string,
): void {
  const expected = expectedSnapshotHash?.trim();
  if (!expected) return;
  if (expected !== currentSnapshotHash) {
    throw new ValidationError(
      `任务 ${taskId} 的输入快照已过期（导出指纹 ${expected} 与当前快照 ${currentSnapshotHash} 不一致，可能是依赖页刚完成 OCR、模式或批次配置已变化），请重新执行 bridge export 后再导入。`,
    );
  }
}

export async function importBridgeResult(
  deps: BridgeEngineDeps,
  courseId: string,
  taskId: string,
  input: ImportBridgeResultInput,
): Promise<BridgeImportResult> {
  const parsed = parseBridgeTaskId(taskId);
  if (input.solveMode !== undefined) {
    const sm = ExerciseSolveModeSchema.safeParse(input.solveMode);
    if (!sm.success) {
      throw new ValidationError(
        `无效 solveMode：${String(input.solveMode)}（允许值：auto | extract_only | solve_all）`,
      );
    }
  }
  if (input.questionMode !== undefined) {
    const qm = BridgeQuestionSolveModeSchema.safeParse(input.questionMode);
    if (!qm.success) {
      throw new ValidationError(
        `无效 questionMode：${String(input.questionMode)}（允许值：solve | diagram_only）`,
      );
    }
  }

  const providerLabel = normalizeProviderLabel(input.providerLabel);

  return deps.store.withCourseLock(courseId, `bridge_import:${parsed.canonicalId}`, async () => {
    const ctx = await loadHydratedBridgeContext(deps, courseId);
    const { course, chapters, pureTextMode, segMap, verifiedPages, manualByKey } = ctx;
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读课程，不可写入桥接导入结果。');
    }

    const effectiveSolveMode = resolveEffectiveExerciseSolveMode(input.solveMode, course.sources);
    const now = new Date().toISOString();
    const warnings: string[] = [];

    if (parsed.kind === 'vlm_page') {
      const src = course.sources.find((s) => s.id === parsed.sourceId);
      if (!src) throw new NotFoundError(`来源不存在：${parsed.sourceId}`);
      if (!isCoursewareSourceKind(src.kind)) {
        throw new ValidationError(`来源 ${src.name} 不是 PDF/PPTX 课件，无法导入 vlm_page 结果`);
      }
      const maxPage = src.pageCount ?? src.pages?.length ?? 0;
      if (maxPage > 0 && parsed.page > maxPage) {
        throw new ValidationError(`页码 ${parsed.page} 超出 ${src.name} 总页数 ${maxPage}`);
      }

      const rawSeg = [...segMap.values()].find(
        (s) => s.sourceId === src.id && s.kind === 'pdf_page' && s.page === parsed.page,
      );
      if (src.kind === 'pptx') {
        const declaredImgIds = rawSeg?.slideImageIds ?? [];
        if (declaredImgIds.length === 0) {
          throw new ValidationError(
            `PPTX 第 ${parsed.page} 页未包含已提取的嵌入位图，禁止写入 vlm_done 缓存（如需补充本页文字，请使用手动补录功能）。`,
          );
        }
        const checked = await collectExistingPptxSlideImages(
          deps.store,
          courseId,
          src.id,
          declaredImgIds,
        );
        if (checked.missingIds.length > 0) {
          throw new ValidationError(
            `PPTX 第 ${parsed.page} 页缺失嵌入原图（${checked.missingIds.join(', ')}），禁止写入残缺的 vlm_done 缓存，请先重新解析课件。`,
          );
        }
      }

      const pageMeta = src.pages?.find((p) => p.page === parsed.page);
      const promptTag: 'ak' | 'ex' | 'lec' =
        src.contentMode === 'answer_key' ? 'ak' : pageMeta?.isExercisePage ? 'ex' : 'lec';
      const pageKey = `${src.id}:${parsed.page}`;
      const manual = manualByKey.get(pageKey);
      const currentSnapshot = computeVlmSnapshotHash({
        source: src,
        page: parsed.page,
        promptTag,
        manualText: manual?.text,
        slideImageIds: rawSeg?.slideImageIds,
      });
      assertExpectedSnapshotMatch(input.expectedSnapshotHash, currentSnapshot, parsed.canonicalId);

      // Phase 1: Parse, validate & compute ALL derived objects in memory before writing any file!
      const parsedVlm = parseBridgeVlmPageText(input.rawText, parsed.canonicalId);
      const text = parsedVlm.text;
      warnings.push(...parsedVlm.warnings);

      // D-P0-1 / C-P2-2: Always hash with canonical BRIDGE_HASH_MODEL; keep providerLabel purely as provenance metadata
      const inputHash = computeVlmPageInputHash({
        sha256: src.sha256,
        page: parsed.page,
        hashModel: BRIDGE_HASH_MODEL,
        promptTag,
        imageFingerprint:
          src.kind === 'pptx' ? computePptxSlideImageFingerprint(rawSeg?.slideImageIds) : undefined,
      });

      const art: VlmPageArtifact = VlmPageArtifactSchema.parse({
        schemaVersion: SCHEMA_VERSION,
        inputHash,
        hashModel: BRIDGE_HASH_MODEL,
        sourceId: src.id,
        page: parsed.page,
        providerModel: providerLabel,
        text,
        createdAt: now,
      });

      const solveWarn =
        src.contentMode === 'answer_key'
          ? null
          : detectSuspiciousVlmSolving(text, Boolean(pageMeta?.isExercisePage));
      if (solveWarn) warnings.push(solveWarn);

      const hasManualOverride = Boolean(manual);
      if (hasManualOverride) {
        warnings.push(
          '本页存在手动补录文本（优先级高于 VLM 缓存），已写入 VLM 缓存并保留手动补录状态；清空手动补录后将自动恢复该 VLM 缓存。',
        );
      }

      const updatedSources = course.sources.map((s) => {
        if (s.id !== src.id || !s.pages) return s;
        return {
          ...s,
          pages: s.pages.map((p) =>
            p.page !== parsed.page
              ? p
              : hasManualOverride
                ? p
                : {
                    ...p,
                    ocrStatus: 'vlm_done' as const,
                    warning: solveWarn ?? undefined,
                  },
          ),
        };
      });
      const updatedScanWarnings = course.scanWarnings.filter(
        (w) => !(w.sourceId === src.id && w.page === parsed.page),
      );
      const updatedChapters = chapters.map((ch) =>
        ch.pdfSourceId === src.id &&
        ch.pageStart !== undefined &&
        ch.pageEnd !== undefined &&
        parsed.page >= ch.pageStart &&
        parsed.page <= ch.pageEnd
          ? {
              ...ch,
              warnings: ch.warnings.filter(
                (w) => !(w.sourceId === src.id && w.page === parsed.page),
              ),
            }
          : ch,
      );

      // Phase 2: Transactional multi-file commit with automatic rollback on any error (C-P1-2)
      const savedCourse = await withFileRollback(
        [
          deps.store.vlmPagePath(courseId, src.id, parsed.page),
          deps.store.chaptersPath(courseId),
          deps.store.courseFilePath(courseId),
          deps.store.ankiCardsPath(courseId),
          deps.store.ankiCsvPath(courseId),
          deps.store.coursesIndexPath(),
        ],
        async () => {
          await deps.store.saveVlmPage(courseId, art);
          await deps.store.saveChapters(courseId, updatedChapters);
          await deps.onBeforeFinalizeStats?.(parsed.canonicalId);
          return syncCourseStatsAndAnki(deps, courseId, {
            sources: updatedSources,
            scanWarnings: updatedScanWarnings,
            recomputeEstimate: true,
          });
        },
      );

      return {
        courseId,
        taskId: parsed.canonicalId,
        kind: 'vlm_page',
        providerModel: providerLabel,
        importedAt: now,
        warnings,
        courseStatus: savedCourse.status,
        stats: savedCourse.stats,
        details: {
          sourceId: src.id,
          page: parsed.page,
          charCount: text.length,
        },
      };
    }

    if (parsed.kind === 'lecture_chapter') {
      const chapter = chapters.find((c) => c.id === parsed.chapterId);
      if (!chapter) throw new NotFoundError(`章节不存在：${parsed.chapterId}`);
      if ((chapter.kind ?? 'lecture') === 'exercise') {
        throw new ValidationError(
          `章节 ${chapter.id}（${chapter.title}）为习题拆解章，请改用 exercise_batch:${chapter.id}:b1 导入。`,
        );
      }

      const parts = buildLectureParts(chapter, segMap);
      let activeChapter = chapter;
      let activeSegMap = segMap;
      let partMeta: LecturePartSpec | null = null;
      if (parsed.partIndex !== undefined && parsed.totalParts !== undefined) {
        if (parts.length !== parsed.totalParts) {
          throw new ValidationError(
            `章节 ${chapter.id} 当前推荐分片数为 ${parts.length}，与任务 ${parsed.canonicalId} 不匹配，请先重新执行 bridge list。`,
          );
        }
        partMeta = parts.find((p) => p.partIndex === parsed.partIndex) ?? null;
        if (!partMeta) throw new NotFoundError(`讲义分片不存在：${parsed.canonicalId}`);
        activeChapter = partMeta.chapter;
        activeSegMap = new Map(segMap);
        for (const s of partMeta.segments) activeSegMap.set(s.id, s);
      }

      const activeSegs = [...activeChapter.pdfSegmentIds, ...activeChapter.transcriptSegmentIds]
        .map((id) => activeSegMap.get(id))
        .filter((s): s is Segment => Boolean(s));
      const unresolvedScanPages: number[] = [];
      for (const segId of activeChapter.pdfSegmentIds) {
        const seg = activeSegMap.get(segId);
        if (!seg || seg.kind !== 'pdf_page' || seg.page === undefined) continue;
        const src = course.sources.find(
          (s) => s.id === seg.sourceId && isCoursewareSourceKind(s.kind),
        );
        const pMeta = src?.pages?.find((p) => p.page === seg.page);
        const key = `${seg.sourceId}:${seg.page}`;
        if (pMeta && pMeta.kind !== 'text' && !verifiedPages.has(key) && !manualByKey.has(key)) {
          unresolvedScanPages.push(seg.page);
        }
      }
      const currentSnapshot = computeLectureSnapshotHash({
        chapter: activeChapter,
        segments: activeSegs,
        verifiedPages,
        unresolvedScanPages,
        partIndex: partMeta?.partIndex,
        totalParts: partMeta?.totalParts,
      });
      assertExpectedSnapshotMatch(input.expectedSnapshotHash, currentSnapshot, parsed.canonicalId);

      const activeRefCtx = buildChapterRefContext({
        chapter: activeChapter,
        modality: course.modality,
        pureTextMode,
        vlmVerifiedPages: verifiedPages,
        sources: course.sources,
        segmentMap: activeSegMap,
      });
      const allowedRefs = [
        ...activeRefCtx.pdfRefs,
        ...activeRefCtx.transcriptRefs,
        ...activeRefCtx.textRefs,
      ];
      const hasReadableText = activeSegs.some((s) => s.text.trim().length > 0);

      const parsedRes = parseBridgeJsonForValidator(input.rawText, parsed.canonicalId, (rawObj) =>
        validateStrictLectureContract({
          rawObj,
          ctx: activeRefCtx,
          allowedRefs,
          hasReadableText,
          taskId: parsed.canonicalId,
        }),
      );
      warnings.push(...parsedRes.warnings);

      // Sharded lecture part handling (D-P1-9)
      if (partMeta) {
        const parentKey = `lecture_chapter_${chapter.id}`;
        const partFile = bridgePartFilePath(
          deps.store,
          courseId,
          parentKey,
          partMeta.partIndex,
          partMeta.totalParts,
        );
        const partPayload: StoredBridgePart<LLMChapterOutput> = {
          snapshotHash: currentSnapshot,
          partIndex: partMeta.partIndex,
          totalParts: partMeta.totalParts,
          payload: parsedRes.data,
          createdAt: now,
        };

        // Check if all parts are ready
        const allPartsPayloads: Array<{ partIndex: number; payload: LLMChapterOutput }> = [];
        const allPartFiles: string[] = [];
        for (const p of parts) {
          const pf = bridgePartFilePath(deps.store, courseId, parentKey, p.partIndex, p.totalParts);
          allPartFiles.push(pf);
          if (p.partIndex === partMeta.partIndex) {
            allPartsPayloads.push({ partIndex: p.partIndex, payload: parsedRes.data });
            continue;
          }
          const loaded = await readJsonIfExists<StoredBridgePart<LLMChapterOutput>>(pf);
          const expectedPartSnap = computeLectureSnapshotHash({
            chapter: p.chapter,
            segments: p.segments,
            verifiedPages,
            unresolvedScanPages: [],
            partIndex: p.partIndex,
            totalParts: p.totalParts,
          });
          if (loaded && loaded.snapshotHash === expectedPartSnap) {
            allPartsPayloads.push({ partIndex: p.partIndex, payload: loaded.payload });
          }
        }

        const assembledParent = allPartsPayloads.length === parts.length;
        const fullSegs = [...chapter.pdfSegmentIds, ...chapter.transcriptSegmentIds]
          .map((id) => segMap.get(id))
          .filter((s): s is Segment => Boolean(s));
        let materialized: ReturnType<typeof materializeChapterOutput> | null = null;
        if (assembledParent) {
          allPartsPayloads.sort((a, b) => a.partIndex - b.partIndex);
          const mergedParsed = mergeLecturePartOutputs(allPartsPayloads.map((x) => x.payload));
          const fullRefCtx = buildChapterRefContext({
            chapter,
            modality: course.modality,
            pureTextMode,
            vlmVerifiedPages: verifiedPages,
            sources: course.sources,
            segmentMap: segMap,
          });
          const fullHash = computeChapterInputHash({
            chapter,
            segments: fullSegs,
            providerModel: BRIDGE_HASH_MODEL,
            pureTextMode: false,
            vlmVerifiedPages: verifiedPages,
          });
          materialized = materializeChapterOutput({
            courseId,
            chapter,
            parsed: mergedParsed,
            ctx: fullRefCtx,
            inputHash: fullHash,
            hashModel: BRIDGE_HASH_MODEL,
            providerModel: providerLabel,
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              estimatedCost: 0,
              currency: 'CNY',
              attempts: 1,
            },
            generatedAt: now,
          });
        }

        const savedCourse = await withFileRollback(
          [
            partFile,
            ...(assembledParent
              ? [
                  ...allPartFiles,
                  deps.store.chapterNotesPath(courseId, chapter.id),
                  deps.store.chapterQuestionsPath(courseId, chapter.id),
                  deps.store.courseFilePath(courseId),
                  deps.store.ankiCardsPath(courseId),
                  deps.store.ankiCsvPath(courseId),
                  deps.store.coursesIndexPath(),
                ]
              : []),
          ],
          async () => {
            await writeJsonAtomic(partFile, partPayload);
            if (materialized) {
              await deps.store.saveChapterNotes(courseId, materialized.notes);
              await deps.store.saveChapterQuestions(courseId, materialized.questionsArtifact);
              await Promise.all(
                allPartFiles.map((f) => fs.rm(f, { force: true }).catch(() => undefined)),
              );
              await deps.onBeforeFinalizeStats?.(parsed.canonicalId);
              return syncCourseStatsAndAnki(deps, courseId);
            }
            return course;
          },
        );

        return {
          courseId,
          taskId: parsed.canonicalId,
          kind: 'lecture_chapter',
          providerModel: providerLabel,
          importedAt: now,
          warnings,
          courseStatus: savedCourse.status,
          stats: savedCourse.stats,
          details: {
            chapterId: chapter.id,
            partIndex: partMeta.partIndex,
            totalParts: partMeta.totalParts,
            completedParts: allPartsPayloads.length,
            assembledParent,
            formulaCount: materialized?.notes.formulas.length ?? parsedRes.data.formulas.length,
            supplementCount:
              materialized?.notes.supplements.length ?? parsedRes.data.supplements.length,
            questionCount:
              materialized?.questionsArtifact.questions.length ?? parsedRes.data.questions.length,
          },
        };
      }

      // Full lecture chapter materialization using canonical BRIDGE_HASH_MODEL
      const inputHash = computeChapterInputHash({
        chapter,
        segments: activeSegs,
        providerModel: BRIDGE_HASH_MODEL,
        pureTextMode: false,
        vlmVerifiedPages: verifiedPages,
      });

      const { notes, questionsArtifact } = materializeChapterOutput({
        courseId,
        chapter,
        parsed: parsedRes.data,
        ctx: activeRefCtx,
        inputHash,
        hashModel: BRIDGE_HASH_MODEL,
        providerModel: providerLabel,
        usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, currency: 'CNY', attempts: 1 },
        generatedAt: now,
      });

      const savedCourse = await withFileRollback(
        [
          deps.store.chapterNotesPath(courseId, chapter.id),
          deps.store.chapterQuestionsPath(courseId, chapter.id),
          deps.store.courseFilePath(courseId),
          deps.store.ankiCardsPath(courseId),
          deps.store.ankiCsvPath(courseId),
          deps.store.coursesIndexPath(),
        ],
        async () => {
          await deps.store.saveChapterNotes(courseId, notes);
          await deps.store.saveChapterQuestions(courseId, questionsArtifact);
          await deps.onBeforeFinalizeStats?.(parsed.canonicalId);
          return syncCourseStatsAndAnki(deps, courseId);
        },
      );

      return {
        courseId,
        taskId: parsed.canonicalId,
        kind: 'lecture_chapter',
        providerModel: providerLabel,
        importedAt: now,
        warnings,
        courseStatus: savedCourse.status,
        stats: savedCourse.stats,
        details: {
          chapterId: chapter.id,
          formulaCount: notes.formulas.length,
          supplementCount: notes.supplements.length,
          questionCount: questionsArtifact.questions.length,
        },
      };
    }

    if (parsed.kind === 'exercise_batch') {
      const chapter = chapters.find((c) => c.id === parsed.chapterId);
      if (!chapter) throw new NotFoundError(`章节不存在：${parsed.chapterId}`);
      if ((chapter.kind ?? 'lecture') !== 'exercise') {
        throw new ValidationError(
          `章节 ${chapter.id}（${chapter.title}）为讲义章，请改用 lecture_chapter:${chapter.id} 导入。`,
        );
      }

      const existingNotes = await deps.store.loadChapterNotes(courseId, chapter.id);
      const batchSize = resolveEffectiveExerciseBatchSize(
        input.exerciseBatchSize,
        course,
        existingNotes,
      );

      const pdfSegs = chapter.pdfSegmentIds
        .map((id) => segMap.get(id))
        .filter((s): s is Segment => Boolean(s));
      const batches = splitExercisePagesIntoBatches({
        chapter,
        pdfSegments: pdfSegs,
        batchSize,
      });
      const batch = batches.find((b) => b.batchIndex === parsed.batchIndex);
      if (!batch) {
        throw new NotFoundError(
          `习题批次不存在：${parsed.canonicalId}（本章共 ${batches.length} 批）`,
        );
      }

      const parts = buildExerciseBatchParts(batch);
      let activeBatch = batch;
      let activeSegMap = segMap;
      let partMeta: ExerciseBatchPartSpec | null = null;
      if (parsed.partIndex !== undefined && parsed.totalParts !== undefined) {
        if (parts.length !== parsed.totalParts) {
          throw new ValidationError(
            `习题批次 ${chapter.id}:b${batch.batchIndex} 当前推荐分片数为 ${parts.length}，与任务 ${parsed.canonicalId} 不匹配，请先重新执行 bridge list。`,
          );
        }
        partMeta = parts.find((p) => p.partIndex === parsed.partIndex) ?? null;
        if (!partMeta) throw new NotFoundError(`习题分片不存在：${parsed.canonicalId}`);
        activeBatch = partMeta.batch;
        activeSegMap = new Map(segMap);
        for (const [k, v] of partMeta.segmentOverrides.entries()) activeSegMap.set(k, v);
      }

      const unresolvedScanPages: number[] = [];
      for (const seg of activeBatch.segments) {
        if (seg.page === undefined) continue;
        const src = course.sources.find(
          (s) => s.id === seg.sourceId && isCoursewareSourceKind(s.kind),
        );
        const pMeta = src?.pages?.find((p) => p.page === seg.page);
        const key = `${seg.sourceId}:${seg.page}`;
        if (pMeta && pMeta.kind !== 'text' && !verifiedPages.has(key) && !manualByKey.has(key)) {
          unresolvedScanPages.push(seg.page);
        }
      }
      const currentSnapshot = computeExerciseSnapshotHash({
        chapter,
        batch: activeBatch,
        batchSize,
        solveMode: effectiveSolveMode,
        verifiedPages,
        unresolvedScanPages,
        partIndex: partMeta?.partIndex,
        totalParts: partMeta?.totalParts,
      });
      assertExpectedSnapshotMatch(input.expectedSnapshotHash, currentSnapshot, parsed.canonicalId);

      const activeSubChapter: Chapter = {
        ...chapter,
        pdfSegmentIds: activeBatch.segments.map((s) => s.id),
        transcriptSegmentIds: [],
      };
      const activeRefCtx = buildChapterRefContext({
        chapter: activeSubChapter,
        modality: course.modality,
        pureTextMode,
        vlmVerifiedPages: verifiedPages,
        sources: course.sources,
        segmentMap: activeSegMap,
      });
      const allowedRefs = [...activeRefCtx.pdfRefs];
      const hasReadableText = activeBatch.segments.some((s) => s.text.trim().length > 0);

      const parsedRes = parseBridgeJsonForValidator(input.rawText, parsed.canonicalId, (rawObj) =>
        validateStrictExerciseContract({
          rawObj,
          ctx: activeRefCtx,
          allowedRefs,
          solveMode: effectiveSolveMode,
          hasReadableText,
          isAnswerBatch: activeBatch.isAnswerBatch,
          taskId: parsed.canonicalId,
        }),
      );
      warnings.push(...parsedRes.warnings);

      // Handle sharded exercise batch parts (D-P1-9)
      let finalBatchPayload: ParsedExerciseBatchPayload | null = partMeta ? null : parsedRes.data;
      let partFileToWrite: {
        path: string;
        data: StoredBridgePart<ParsedExerciseBatchPayload>;
      } | null = null;
      let partFilesToRemove: string[] = [];
      let completedPartsCount: number | undefined;
      let assembledParent: boolean | undefined;

      if (partMeta) {
        const parentKey = `exercise_batch_${chapter.id}_b${batch.batchIndex}`;
        const pf = bridgePartFilePath(
          deps.store,
          courseId,
          parentKey,
          partMeta.partIndex,
          partMeta.totalParts,
        );
        partFileToWrite = {
          path: pf,
          data: {
            snapshotHash: currentSnapshot,
            partIndex: partMeta.partIndex,
            totalParts: partMeta.totalParts,
            payload: parsedRes.data,
            createdAt: now,
          },
        };
        const collected: Array<{ partIndex: number; payload: ParsedExerciseBatchPayload }> = [];
        const allPartFiles: string[] = [];
        for (const p of parts) {
          const candidatePath = bridgePartFilePath(
            deps.store,
            courseId,
            parentKey,
            p.partIndex,
            p.totalParts,
          );
          allPartFiles.push(candidatePath);
          if (p.partIndex === partMeta.partIndex) {
            collected.push({ partIndex: p.partIndex, payload: parsedRes.data });
            continue;
          }
          const loaded =
            await readJsonIfExists<StoredBridgePart<ParsedExerciseBatchPayload>>(candidatePath);
          const expectedSnap = computeExerciseSnapshotHash({
            chapter,
            batch: p.batch,
            batchSize,
            solveMode: effectiveSolveMode,
            verifiedPages,
            unresolvedScanPages: [],
            partIndex: p.partIndex,
            totalParts: p.totalParts,
          });
          if (loaded && loaded.snapshotHash === expectedSnap) {
            collected.push({ partIndex: p.partIndex, payload: loaded.payload });
          }
        }
        completedPartsCount = collected.length;
        assembledParent = collected.length === parts.length;
        if (assembledParent) {
          collected.sort((a, b) => a.partIndex - b.partIndex);
          finalBatchPayload = mergeExerciseBatchPartOutputs(collected.map((c) => c.payload));
          partFilesToRemove = allPartFiles;
        }
      }

      if (!finalBatchPayload && partFileToWrite) {
        await writeJsonAtomic(partFileToWrite.path, partFileToWrite.data);
        return {
          courseId,
          taskId: parsed.canonicalId,
          kind: 'exercise_batch',
          providerModel: providerLabel,
          importedAt: now,
          warnings,
          courseStatus: course.status,
          stats: course.stats,
          details: {
            chapterId: chapter.id,
            batchIndex: batch.batchIndex,
            totalBatches: batches.length,
            partIndex: partMeta?.partIndex,
            totalParts: partMeta?.totalParts,
            completedParts: completedPartsCount,
            assembledParent: false,
            assembledChapter: false,
            questionCount: parsedRes.data.questions.length,
            answerEntryCount: parsedRes.data.answerEntries.length,
            solveMode: effectiveSolveMode,
          },
        };
      }

      // Compute full batch artifact & check chapter assembly in memory BEFORE touching disk!
      const fullSubChapter: Chapter = {
        ...chapter,
        pdfSegmentIds: batch.segments.map((s) => s.id),
        transcriptSegmentIds: [],
      };
      const fullRefCtx = buildChapterRefContext({
        chapter: fullSubChapter,
        modality: course.modality,
        pureTextMode,
        vlmVerifiedPages: verifiedPages,
        sources: course.sources,
        segmentMap: segMap,
      });
      const batchHash = computeExerciseBatchInputHash({
        chapter,
        batch,
        providerModel: BRIDGE_HASH_MODEL,
        pureTextMode: false,
        vlmVerifiedPages: verifiedPages,
        solveMode: effectiveSolveMode,
      });

      const batchArt = materializeExerciseBatchOutput({
        courseId,
        chapter,
        batch,
        parsed: finalBatchPayload!,
        ctx: fullRefCtx,
        inputHash: batchHash,
        hashModel: BRIDGE_HASH_MODEL,
        providerModel: providerLabel,
        solveMode: effectiveSolveMode,
        usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, currency: 'CNY', attempts: 1 },
        generatedAt: now,
      });

      // Evaluate all batches with the unified cache evaluator (supporting mixed CLI/Web/API batches!)
      const storedBatches = new Map<number, ExerciseBatchArtifact>();
      for (const b of batches) {
        if (b.batchIndex === batch.batchIndex) {
          storedBatches.set(b.batchIndex, batchArt);
        } else {
          const loaded = await deps.store.loadExerciseBatch(courseId, chapter.id, b.batchIndex);
          if (loaded) storedBatches.set(b.batchIndex, loaded);
        }
      }
      const evalRes = evaluateExerciseChapterCache({
        chapter,
        batches,
        batchSize,
        storedBatches,
        notes: null,
        questionsArtifact: null,
        pureTextMode,
        vlmVerifiedPages: verifiedPages,
        effectiveSolveMode,
        requestedSolveMode: input.solveMode ?? 'auto',
      });

      let assembled: ReturnType<typeof assembleExerciseChapter> | null = null;
      if (
        evalRes.validBatches.size === batches.length &&
        batches.length > 0 &&
        evalRes.actualChapterInputHash
      ) {
        const orderedValid = batches.map((b) => evalRes.validBatches.get(b.batchIndex)!);
        assembled = assembleExerciseChapter({
          courseId,
          chapter,
          batches: orderedValid,
          totalBatches: batches.length,
          batchSize,
          chapterInputHash: evalRes.actualChapterInputHash,
          hashModel: BRIDGE_HASH_MODEL,
          solveMode: effectiveSolveMode,
        });
      }

      const rollbackTargets = [
        deps.store.exerciseBatchPath(courseId, chapter.id, batch.batchIndex),
        deps.store.courseFilePath(courseId),
        deps.store.ankiCardsPath(courseId),
        deps.store.ankiCsvPath(courseId),
        deps.store.coursesIndexPath(),
      ];
      if (partFileToWrite) rollbackTargets.push(partFileToWrite.path);
      if (partFilesToRemove.length) rollbackTargets.push(...partFilesToRemove);
      if (assembled) {
        rollbackTargets.push(
          deps.store.chapterNotesPath(courseId, chapter.id),
          deps.store.chapterQuestionsPath(courseId, chapter.id),
        );
      }

      const savedCourse = await withFileRollback(rollbackTargets, async () => {
        if (partFileToWrite) {
          await writeJsonAtomic(partFileToWrite.path, partFileToWrite.data);
        }
        await deps.store.saveExerciseBatch(courseId, batchArt);
        await deps.store.clearExerciseSubPageCache(
          courseId,
          chapter.id,
          batch.batchIndex,
          batch.segments.map((s) => s.page ?? s.index + 1),
        );
        if (partFilesToRemove.length > 0) {
          await Promise.all(
            partFilesToRemove.map((f) => fs.rm(f, { force: true }).catch(() => undefined)),
          );
        }
        if (assembled) {
          await deps.store.saveChapterNotes(courseId, assembled.notes);
          await deps.store.saveChapterQuestions(courseId, assembled.questionsArtifact);
        }
        await deps.onBeforeFinalizeStats?.(parsed.canonicalId);
        return syncCourseStatsAndAnki(deps, courseId, {
          ...(input.exerciseBatchSize !== undefined ? { exerciseBatchSize: batchSize } : {}),
        });
      });

      return {
        courseId,
        taskId: parsed.canonicalId,
        kind: 'exercise_batch',
        providerModel: providerLabel,
        importedAt: now,
        warnings,
        courseStatus: savedCourse.status,
        stats: savedCourse.stats,
        details: {
          chapterId: chapter.id,
          batchIndex: batch.batchIndex,
          totalBatches: batches.length,
          completedBatches: evalRes.validBatches.size,
          assembledChapter: Boolean(assembled),
          ...(partMeta
            ? {
                partIndex: partMeta.partIndex,
                totalParts: partMeta.totalParts,
                completedParts: completedPartsCount,
                assembledParent: true,
              }
            : {}),
          questionCount: assembled
            ? assembled.questionsArtifact.questions.length
            : batchArt.questions.length,
          answerEntryCount: batchArt.answerEntries.length,
          solveMode: effectiveSolveMode,
        },
      };
    }

    // question_variant (5th lightweight zero-API bridge task)
    if (parsed.kind === 'question_variant') {
      const variantCount = normalizeVariantCount(parsed.variantCount ?? input.variantCount);
      const questions = await loadMergedCourseQuestions(deps.store, courseId, chapters);
      const question = questions.find((q) => q.id === parsed.questionId);
      if (!question) throw new NotFoundError(`题目不存在：${parsed.questionId}`);
      if (question.variantOfQuestionId) {
        throw new ValidationError(
          `题目 ${question.id} 本身已是变式题（源自 ${question.variantOfLabel ?? question.variantOfQuestionId}），请回到原题发起变式强化，避免链式重复出题。`,
        );
      }
      const chapter = chapters.find((c) => c.id === question.chapterId);
      if (!chapter) throw new NotFoundError(`章节不存在：${question.chapterId}`);

      const currentSnapshot = computeQuestionVariantSnapshotHash({ question, variantCount });
      assertExpectedSnapshotMatch(input.expectedSnapshotHash, currentSnapshot, parsed.canonicalId);

      const parsedVariants = parseBridgeJsonForValidator(
        input.rawText,
        parsed.canonicalId,
        (rawObj) => validateBridgeQuestionVariantPayload(rawObj, parsed.canonicalId),
      );
      warnings.push(...parsedVariants.warnings);

      const refCtx = buildChapterRefContext({
        chapter,
        modality: course.modality,
        pureTextMode,
        vlmVerifiedPages: verifiedPages,
        sources: course.sources,
        segmentMap: segMap,
      });

      const chapterExisting = questions.filter((q) => q.chapterId === chapter.id);
      const { added, droppedDuplicates, rejectedInvalid } = materializeQuestionVariants({
        courseId,
        chapterId: chapter.id,
        sourceQuestion: question,
        parsed: parsedVariants.data,
        existingQuestions: chapterExisting,
        maxAccept: variantCount,
        refContext: refCtx,
      });
      if (added.length === 0) {
        throw new ValidationError(
          `任务 ${parsed.canonicalId} 导入的候选变式题全部被过滤（重复或同义复述 ${droppedDuplicates} 题，题型/格式不符 ${rejectedInvalid} 题），请让 AI 更换数值与问法后重新生成。`,
        );
      }

      const savedCourse = await withFileRollback(
        [
          deps.store.chapterExtraQuestionsPath(courseId, chapter.id),
          deps.store.courseFilePath(courseId),
          deps.store.ankiCardsPath(courseId),
          deps.store.ankiCsvPath(courseId),
          deps.store.coursesIndexPath(),
        ],
        async () => {
          const prevExtra = await deps.store.loadChapterExtraQuestions(courseId, chapter.id);
          await deps.store.saveChapterExtraQuestions(courseId, {
            schemaVersion: SCHEMA_VERSION,
            courseId,
            chapterId: chapter.id,
            updatedAt: now,
            questions: [...(prevExtra?.questions ?? []), ...added],
          });
          await deps.onBeforeFinalizeStats?.(parsed.canonicalId);
          return syncCourseStatsAndAnki(deps, courseId);
        },
      );

      return {
        courseId,
        taskId: parsed.canonicalId,
        kind: 'question_variant',
        providerModel: providerLabel,
        importedAt: now,
        warnings,
        courseStatus: savedCourse.status,
        stats: savedCourse.stats,
        details: {
          chapterId: chapter.id,
          questionId: question.id,
          questionCount: added.length,
          droppedDuplicates,
        },
      };
    }

    // question_solve
    const questionMode = resolveQuestionMode(parsed, input.questionMode);
    const questions = await loadMergedCourseQuestions(deps.store, courseId, chapters);
    const question = questions.find((q) => q.id === parsed.questionId);
    if (!question) throw new NotFoundError(`题目不存在：${parsed.questionId}`);
    const chapter = chapters.find((c) => c.id === question.chapterId);

    // Recompute current question snapshot for D-P1-7 check
    const citedSegmentIds = question.citations
      .map((c) => c.segmentId)
      .filter((s): s is string => Boolean(s));
    let pageTextContext = '';
    if (chapter) {
      const citedTexts = [...new Set(citedSegmentIds)]
        .map((id) => segMap.get(id)?.text.trim() ?? '')
        .filter(Boolean);
      pageTextContext =
        citedTexts.length > 0
          ? citedTexts.join('\n\n')
          : chapter.pdfSegmentIds
              .map((id) => segMap.get(id)?.text.trim() ?? '')
              .filter(Boolean)
              .join('\n\n');
    }
    const currentSnapshot = computeQuestionSnapshotHash({
      question,
      questionMode,
      pageTextContext,
    });
    assertExpectedSnapshotMatch(input.expectedSnapshotHash, currentSnapshot, parsed.canonicalId);

    // C-P0-1: Protect existing `official` and `user_edited` answers against silent overwrite in `solve` mode!
    const effectiveAnswerStatus = resolveQuestionAnswerStatus(question);
    if (
      questionMode === 'solve' &&
      (effectiveAnswerStatus === 'official' || effectiveAnswerStatus === 'user_edited') &&
      !input.force
    ) {
      throw new ValidationError(
        `题目 ${question.id} 已有${effectiveAnswerStatus === 'user_edited' ? '用户手改（user_edited）' : '官方（official）'}答案，为防止 AI 推断覆盖已核定答案，默认拒绝 solve 模式覆写。若仅需补画示意图请改用 --mode diagram_only（或 question_solve:${question.id}:diagram_only）；若确需覆盖请显式传入 --force / force: true。`,
      );
    }

    let hasDiagram = false;
    let diagramOnlyPayload: Diagram | null = null;
    let solvePayload: z.infer<typeof LLMSingleQuestionSolveOutputSchema> | null = null;
    let solvedBy: QuestionSolvedBy = 'text';

    if (questionMode === 'diagram_only') {
      const parsedDiag = parseBridgeJsonForValidator(input.rawText, parsed.canonicalId, (rawObj) =>
        validateBridgeDiagramOnlyPayload(rawObj, parsed.canonicalId),
      );
      diagramOnlyPayload = parsedDiag.data;
      warnings.push(...parsedDiag.warnings);
      hasDiagram = true;
    } else {
      const parsedSolve = parseBridgeJsonForValidator(input.rawText, parsed.canonicalId, (rawObj) =>
        validateBridgeSingleSolvePayload(rawObj, parsed.canonicalId, question.id),
      );
      solvePayload = parsedSolve.data;
      warnings.push(...parsedSolve.warnings);
      const hasPdfCite = question.citations.some(
        (c) => (c.kind === 'pdf' || c.kind === 'pptx') && typeof c.page === 'number',
      );
      // Only mark `solvedBy: 'vision'` when caller explicitly confirms visual images were inspected!
      solvedBy = input.usedVision === true && hasPdfCite ? 'vision' : 'text';
      hasDiagram = Boolean(solvePayload.diagram);
    }

    const savedCourse = await withFileRollback(
      [
        deps.store.questionOverridesPath(courseId),
        deps.store.courseFilePath(courseId),
        deps.store.ankiCardsPath(courseId),
        deps.store.ankiCsvPath(courseId),
        deps.store.coursesIndexPath(),
      ],
      async () => {
        await deps.store.mutateQuestionOverrides(courseId, (ovMap) => {
          // D-P1-11: Verify dedupeHash before reusing/merging an existing override entry!
          const matched = findMatchedOverrideKey(ovMap, question);
          const prev = matched?.entry;
          if (matched && matched.key !== question.id) {
            delete ovMap[matched.key];
          }
          if (questionMode === 'diagram_only') {
            ovMap[question.id] = {
              ...prev,
              questionId: question.id,
              chapterId: question.chapterId,
              dedupeHash: question.dedupeHash,
              diagram: diagramOnlyPayload!,
              updatedAt: now,
            };
          } else {
            ovMap[question.id] = {
              ...prev,
              questionId: question.id,
              chapterId: question.chapterId,
              dedupeHash: question.dedupeHash,
              answer: solvePayload!.answer.trim(),
              explanation: solvePayload!.explanation.trim(),
              ...(solvePayload!.diagram ? { diagram: solvePayload!.diagram } : {}),
              answerStatus: 'inferred',
              answerInferred: true,
              confidence: solvedBy === 'vision' ? 'medium' : 'low',
              solvedBy,
              updatedAt: now,
            };
          }
        });
        await deps.onBeforeFinalizeStats?.(parsed.canonicalId);
        return syncCourseStatsAndAnki(deps, courseId);
      },
    );

    return {
      courseId,
      taskId:
        questionMode === 'diagram_only'
          ? `question_solve:${question.id}:diagram_only`
          : parsed.canonicalId,
      kind: 'question_solve',
      providerModel: providerLabel,
      importedAt: now,
      warnings,
      courseStatus: savedCourse.status,
      stats: savedCourse.stats,
      details: {
        chapterId: question.chapterId,
        questionId: question.id,
        questionMode,
        hasDiagram,
      },
    };
  });
}

export async function finalizeBridgeCourse(
  deps: BridgeEngineDeps,
  courseId: string,
  options: FinalizeBridgeCourseOptions = {},
): Promise<BridgeFinalizeResult> {
  if (options.solveMode !== undefined) {
    const sm = ExerciseSolveModeSchema.safeParse(options.solveMode);
    if (!sm.success) {
      throw new ValidationError(
        `无效 solveMode：${String(options.solveMode)}（允许值：auto | extract_only | solve_all）`,
      );
    }
  }

  return deps.store.withCourseLock(courseId, 'bridge_finalize', async () => {
    const ctx = await loadHydratedBridgeContext(deps, courseId);
    const { course, chapters, segMap, verifiedPages } = ctx;
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读课程，不可执行桥接收尾。');
    }

    const effectiveBatchSize = resolveEffectiveExerciseBatchSize(options.exerciseBatchSize, course);

    // Phase 1: Compute ALL reclassification & backfill changes in memory BEFORE writing to disk!
    const sourcesClone: Source[] = course.sources.map((s) => ({
      ...s,
      pages: s.pages?.map((p) => ({ ...p })),
    }));
    const chaptersClone: Chapter[] = chapters.map((c) => ({ ...c }));

    let newlyDetectedExercisePages = 0;
    const promotedExerciseChapterIds: string[] = [];
    const protectedChapterIds: string[] = [];
    let sourcesChanged = false;
    let chaptersChanged = false;

    for (const src of sourcesClone) {
      if (
        !isCoursewareSourceKind(src.kind) ||
        src.contentMode === 'lecture' ||
        src.contentMode === 'answer_key' ||
        !src.pages?.length
      ) {
        continue;
      }
      const allowPostOcrDetect =
        (course.chapterizerVersion ?? 1) >= CURRENT_CHAPTERIZER_VERSION ||
        src.contentMode === 'auto';
      if (!allowPostOcrDetect) continue;
      const hasHydratedScan = src.pages.some(
        (p) => p.kind !== 'text' && verifiedPages.has(`${src.id}:${p.page}`),
      );
      if (!hasHydratedScan) continue;

      const srcSegs: Segment[] = [];
      for (const seg of segMap.values()) {
        if (seg.sourceId === src.id && seg.kind === 'pdf_page') srcSegs.push(seg);
      }
      const reClassified = classifySourceExercisePages(src, srcSegs, { useHydratedText: true });
      const byPage = new Map(reClassified.pages.map((p) => [p.page, p]));
      for (const p of src.pages) {
        const next = byPage.get(p.page);
        if (!next) continue;
        if (Boolean(next.isExercisePage) && !p.isExercisePage) {
          newlyDetectedExercisePages++;
          sourcesChanged = true;
        } else if (Boolean(next.isAnswerPage) !== Boolean(p.isAnswerPage)) {
          sourcesChanged = true;
        }
        p.isExercisePage = next.isExercisePage;
        p.isAnswerPage = next.isAnswerPage;
        p.exerciseSignalScore = next.exerciseSignalScore;
      }

      for (const ch of chaptersClone) {
        if (ch.pdfSourceId !== src.id || !ch.pageStart || !ch.pageEnd) continue;
        if ((ch.kind ?? 'lecture') === 'exercise') continue;
        const chPages = src.pages.filter((p) => p.page >= ch.pageStart! && p.page <= ch.pageEnd!);
        const exCount = chPages.filter((p) => p.isExercisePage).length;
        if (chPages.length > 0 && (exCount >= 2 || exCount * 2 >= chPages.length)) {
          // Strict protection: NEVER reclassify or delete a chapter that already has generated notes!
          const existingNotes = await deps.store.loadChapterNotes(courseId, ch.id);
          if (existingNotes && existingNotes.providerModel !== 'skipped-unreadable-scan') {
            protectedChapterIds.push(ch.id);
            continue;
          }
          const ansPages = chPages.filter((p) => p.isAnswerPage).map((p) => p.page);
          ch.kind = 'exercise';
          ch.answerPageNumbers = ansPages.length ? ansPages : undefined;
          promotedExerciseChapterIds.push(ch.id);
          chaptersChanged = true;
        }
      }
    }

    // Prepare zero-LLM deterministic answer-key backfill payloads in memory
    const answerKeySources = sourcesClone.filter(
      (s) => isCoursewareSourceKind(s.kind) && s.contentMode === 'answer_key',
    );
    const backfill = {
      ran: false,
      extractedCount: 0,
      matchedCount: 0,
      preservedUserEditedCount: 0,
      preservedOfficialCount: 0,
      unmatchedEntryCount: 0,
      remainingPendingCount: 0,
    };

    const baseQuestionsToSave: Array<
      NonNullable<Awaited<ReturnType<FSStore['loadChapterQuestions']>>>
    > = [];
    const extraQuestionsToSave: Array<
      NonNullable<Awaited<ReturnType<FSStore['loadChapterExtraQuestions']>>>
    > = [];
    let matchedIds = new Set<string>();
    const matchedDedupeHashes = new Set<string>();
    let hasQuestionOverridesToClean = false;

    if (answerKeySources.length > 0) {
      const akPages: AnswerKeyPageInput[] = [];
      for (const src of answerKeySources) {
        const outlineMap = buildOutlineChapterMap(
          src.outline,
          src.pageCount ?? src.pages?.length ?? 0,
        );
        const srcSegs = [...segMap.values()]
          .filter((s) => s.sourceId === src.id && s.kind === 'pdf_page' && s.page !== undefined)
          .sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
        for (const seg of srcSegs) {
          akPages.push({
            sourceId: src.id,
            sourceName: src.name,
            sourceKind: src.kind,
            page: seg.page!,
            segmentId: seg.id,
            text: seg.text,
            outlineChapterNum: outlineMap.get(seg.page!) ?? null,
          });
        }
      }

      const extractedEntries = await extractAnswerKeyEntriesFromPages({
        courseId,
        pages: akPages,
        singleAnswerKeySource: answerKeySources.length <= 1,
      });
      backfill.ran = true;
      backfill.extractedCount = extractedEntries.length;

      if (extractedEntries.length > 0) {
        const questionOverrides = await deps.store.loadQuestionOverrides(courseId);
        const ovHashIndex = buildQuestionOverrideHashIndex(questionOverrides);

        const baseByChapter = new Map<
          string,
          Awaited<ReturnType<FSStore['loadChapterQuestions']>>
        >();
        const extraByChapter = new Map<
          string,
          Awaited<ReturnType<FSStore['loadChapterExtraQuestions']>>
        >();
        const targets: BackfillTargetQuestion[] = [];

        for (const ch of chaptersClone) {
          const [baseArt, extraArt] = await Promise.all([
            deps.store.loadChapterQuestions(courseId, ch.id),
            deps.store.loadChapterExtraQuestions(courseId, ch.id),
          ]);
          baseByChapter.set(ch.id, baseArt);
          extraByChapter.set(ch.id, extraArt);
          for (const q of baseArt?.questions ?? []) {
            const eff = applyQuestionOverride(q, questionOverrides, ovHashIndex);
            targets.push({
              question: q,
              chapter: ch,
              effectiveStatus: resolveQuestionAnswerStatus(eff),
            });
          }
          for (const q of extraArt?.questions ?? []) {
            const eff = applyQuestionOverride(q, questionOverrides, ovHashIndex);
            targets.push({
              question: q,
              chapter: ch,
              effectiveStatus: resolveQuestionAnswerStatus(eff),
            });
          }
        }

        const bfRes = matchAndBackfillQuestions({ targets, entries: extractedEntries });
        backfill.matchedCount = bfRes.matchedCount;
        backfill.preservedUserEditedCount = bfRes.preservedUserEditedCount;
        backfill.preservedOfficialCount = bfRes.preservedOfficialCount;
        backfill.unmatchedEntryCount = bfRes.unmatchedEntryCount;
        backfill.remainingPendingCount = bfRes.remainingPendingCount;

        matchedIds = new Set(bfRes.updatedQuestionsById.keys());
        for (const q of bfRes.updatedQuestionsById.values()) {
          if (q.dedupeHash) matchedDedupeHashes.add(q.dedupeHash);
        }

        for (const ch of chaptersClone) {
          const baseArt = baseByChapter.get(ch.id);
          if (baseArt && baseArt.questions.some((q) => matchedIds.has(q.id))) {
            baseQuestionsToSave.push({
              ...baseArt,
              questions: baseArt.questions.map((q) => bfRes.updatedQuestionsById.get(q.id) ?? q),
            });
          }
          const extraArt = extraByChapter.get(ch.id);
          if (extraArt && extraArt.questions.some((q) => matchedIds.has(q.id))) {
            extraQuestionsToSave.push({
              ...extraArt,
              questions: extraArt.questions.map((q) => bfRes.updatedQuestionsById.get(q.id) ?? q),
              updatedAt: new Date().toISOString(),
            });
          }
        }

        hasQuestionOverridesToClean =
          matchedIds.size > 0 && Object.keys(questionOverrides).length > 0;
      }
    }

    // Phase 2: Transactional multi-file commit with full rollback on error (C-P1-2)
    const rollbackTargets = [
      deps.store.chaptersPath(courseId),
      deps.store.courseFilePath(courseId),
      deps.store.ankiCardsPath(courseId),
      deps.store.ankiCsvPath(courseId),
      deps.store.coursesIndexPath(),
      ...baseQuestionsToSave.map((art) => deps.store.chapterQuestionsPath(courseId, art.chapterId)),
      ...extraQuestionsToSave.map((art) =>
        deps.store.chapterExtraQuestionsPath(courseId, art.chapterId),
      ),
      ...(hasQuestionOverridesToClean ? [deps.store.questionOverridesPath(courseId)] : []),
    ];

    const finalCourse = await withFileRollback(rollbackTargets, async () => {
      if (chaptersChanged) {
        await deps.store.saveChapters(courseId, chaptersClone);
      }
      for (const art of baseQuestionsToSave) {
        await deps.store.saveChapterQuestions(courseId, art);
      }
      for (const art of extraQuestionsToSave) {
        await deps.store.saveChapterExtraQuestions(courseId, art);
      }
      if (hasQuestionOverridesToClean) {
        await deps.store.mutateQuestionOverrides(courseId, (ovMap) => {
          for (const [key, entry] of Object.entries(ovMap)) {
            const hit =
              matchedIds.has(entry.questionId) ||
              matchedIds.has(key) ||
              (entry.dedupeHash ? matchedDedupeHashes.has(entry.dedupeHash) : false);
            if (!hit || entry.answerStatus === 'user_edited') continue;
            const cleaned = {
              ...entry,
              answer: undefined,
              explanation: undefined,
              answerStatus: undefined,
              answerInferred: undefined,
              confidence: undefined,
              solvedBy: undefined,
              updatedAt: new Date().toISOString(),
            };
            const hasResidual =
              cleaned.userNote !== undefined ||
              (cleaned.userImageIds && cleaned.userImageIds.length > 0) ||
              (cleaned.stemImageIds && cleaned.stemImageIds.length > 0) ||
              cleaned.diagram !== undefined;
            if (hasResidual) {
              ovMap[key] = cleaned;
            } else {
              delete ovMap[key];
            }
          }
        });
      }
      await deps.onBeforeFinalizeStats?.('bridge_finalize');
      return syncCourseStatsAndAnki(deps, courseId, {
        sources: sourcesChanged ? sourcesClone : undefined,
        ...(options.exerciseBatchSize !== undefined
          ? { exerciseBatchSize: effectiveBatchSize }
          : {}),
        recomputeEstimate: true,
      });
    });

    const remaining = await listBridgeTasks(deps, courseId, {
      solveMode: options.solveMode,
      exerciseBatchSize: effectiveBatchSize,
    });

    return {
      course: finalCourse,
      chapters: chaptersClone,
      reclassification: {
        newlyDetectedExercisePages,
        promotedExerciseChapterIds,
        protectedChapterIds,
      },
      backfill,
      stats: finalCourse.stats,
      remainingTasks: remaining.summary,
    };
  });
}
