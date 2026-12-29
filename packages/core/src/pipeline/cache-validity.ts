import { ValidationError, sha256Hex } from '../storage/fs-store.js';
import { CHAPTER_LIMITS, SCHEMA_VERSION, VLM_OCR_PROMPT_VERSION } from '../types/constants.js';
import type {
  Chapter,
  ChapterNotesJSON,
  ChapterQuestionsArtifact,
  Course,
  ExerciseBatchArtifact,
  ExerciseSolveMode,
  Segment,
  Source,
  VlmPageArtifact,
} from '../types/schemas.js';
import { computeChapterInputHash } from './chapter-generator.js';
import {
  computeExerciseBatchInputHash,
  computeExerciseChapterInputHash,
  normalizeExerciseBatchSize,
  type ExerciseBatchSpec,
} from './exercise-extractor.js';

/** Canonical cache hash model shared by all Zero-API Bridge imports (CLI & Web). */
export const BRIDGE_HASH_MODEL = 'bridge' as const;

const LEGACY_BRIDGE_PROVIDERS = new Set(['bridge', 'agent-subscription', 'web-ai-paste']);

/**
 * Returns true if an artifact was imported via the Zero-API Bridge (CLI or Web).
 * Bridge artifacts are treated as user-provided so later configuring a paid API model
 * will NOT treat them as stale or overwrite them.
 */
export function isBridgeProvidedArtifact(
  art: { hashModel?: string; providerModel?: string } | null | undefined,
): boolean {
  if (!art) return false;
  if (art.hashModel === BRIDGE_HASH_MODEL) return true;
  const pm = art.providerModel?.trim().toLowerCase() ?? '';
  if (!pm) return false;
  return (
    LEGACY_BRIDGE_PROVIDERS.has(pm) ||
    pm.startsWith('bridge:') ||
    pm.endsWith('-sub') ||
    pm.endsWith('-web-paste')
  );
}

/**
 * Validate and resolve the effective exercise batch page count, inheriting course/chapter defaults
 * when not explicitly specified. Rejects NaN, non-integers, and out-of-range values when explicit.
 */
export function resolveEffectiveExerciseBatchSize(
  explicit: number | undefined,
  course?: Pick<Course, 'exerciseBatchSize'> | null,
  existingNotes?: Pick<ChapterNotesJSON, 'exerciseMeta'> | null,
): number {
  if (explicit !== undefined) {
    if (
      typeof explicit !== 'number' ||
      !Number.isFinite(explicit) ||
      !Number.isInteger(explicit) ||
      explicit < 1 ||
      explicit > CHAPTER_LIMITS.maxExerciseBatchPages
    ) {
      throw new ValidationError(
        `无效习题批次页数 exerciseBatchSize：${String(explicit)}（必须为 1–${CHAPTER_LIMITS.maxExerciseBatchPages} 之间的正整数）`,
      );
    }
    return explicit;
  }
  const inherited = course?.exerciseBatchSize ?? existingNotes?.exerciseMeta?.batchSize;
  return normalizeExerciseBatchSize(inherited);
}

export function computePptxSlideImageFingerprint(slideImageIds?: string[]): string {
  if (!slideImageIds || slideImageIds.length === 0) return '';
  return slideImageIds.join(',');
}

export function computeVlmPageInputHash(params: {
  sha256: string;
  page: number;
  hashModel: string;
  promptTag: 'ak' | 'ex' | 'lec';
  /** Optional ordered slide-media image IDs fingerprint for PPTX slides so cache invalidates if image set changes. */
  imageFingerprint?: string;
}): string {
  const imgSuffix = params.imageFingerprint ? `:imgs=${params.imageFingerprint}` : '';
  return sha256Hex(
    `${params.sha256}:p${params.page}:${params.hashModel}:${SCHEMA_VERSION}:${VLM_OCR_PROMPT_VERSION}:${params.promptTag}${imgSuffix}`,
    16,
  );
}

/**
 * Unified VLM page cache validity check shared by JobEngine, CourseNotesService, and AgentBridge.
 * Accepts:
 * - Bridge-provided VLM caches regardless of any later configured API VLM model;
 * - API-generated VLM caches matching `targetModel` (or their own model when no targetModel is specified);
 * - Clean `v2-strict-ocr` `'lec'` caches even after a page is later promoted to exercise (`'ex'`).
 */
export function isVlmPageArtifactValid(params: {
  artifact: VlmPageArtifact | null;
  source: Pick<Source, 'sha256' | 'contentMode'> & { kind?: Source['kind'] };
  page: number;
  isExercisePage?: boolean;
  targetModel?: string | null;
  slideImageIds?: string[];
}): boolean {
  const { artifact, source, page, isExercisePage, targetModel, slideImageIds } = params;
  if (!artifact || !artifact.text.trim()) return false;

  const isAnswerKey = source.contentMode === 'answer_key';
  const promptTag: 'ak' | 'ex' | 'lec' = isAnswerKey ? 'ak' : isExercisePage ? 'ex' : 'lec';
  const imageFingerprint =
    source.kind === 'pptx' ? computePptxSlideImageFingerprint(slideImageIds) : undefined;

  const candidateModels = new Set<string>();
  if (isBridgeProvidedArtifact(artifact)) {
    candidateModels.add(BRIDGE_HASH_MODEL);
    // Backward compatibility with pre-fix v0.5 bridge VLM artifacts that hashed with providerModel
    if (artifact.hashModel) candidateModels.add(artifact.hashModel);
    if (artifact.providerModel) candidateModels.add(artifact.providerModel);
  } else {
    const model = targetModel ?? artifact.hashModel ?? artifact.providerModel;
    if (model) candidateModels.add(model);
  }

  for (const hashModel of candidateModels) {
    const exactHash = computeVlmPageInputHash({
      sha256: source.sha256,
      page,
      hashModel,
      promptTag,
      imageFingerprint,
    });
    if (artifact.inputHash === exactHash) return true;
    if (!isAnswerKey && promptTag === 'ex') {
      const lecHash = computeVlmPageInputHash({
        sha256: source.sha256,
        page,
        hashModel,
        promptTag: 'lec',
        imageFingerprint,
      });
      if (artifact.inputHash === lecHash) return true;
    }
  }
  return false;
}

/**
 * Unified lecture chapter cache validity check shared by JobEngine, getCourseOverview, and AgentBridge.
 */
export function isLectureChapterCacheValid(params: {
  chapter: Chapter;
  segments: Segment[];
  notes: ChapterNotesJSON | null;
  /** Pass `undefined` to check only `notes`; pass `null` when questions artifact is missing. */
  questionsArtifact?: ChapterQuestionsArtifact | null;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  targetModel?: string | null;
  isDemo?: boolean;
}): boolean {
  const { chapter, segments, notes, questionsArtifact, pureTextMode, vlmVerifiedPages, isDemo } =
    params;
  if (!notes) return false;
  if (questionsArtifact === null) return false;
  if (isDemo) return true;

  if (notes.providerModel === 'skipped-unreadable-scan') {
    return !segments.some((s) => s.text.trim().length > 0);
  }

  const candidateCombos: Array<{ providerModel: string; pureTextMode: boolean }> = [];
  if (isBridgeProvidedArtifact(notes)) {
    // Bridge artifacts use canonical (BRIDGE_HASH_MODEL, pureTextMode=false) because per-page
    // `vlmOk` and hydrated `text` already capture OCR changes accurately without spuriously
    // invalidating user-provided bridge chapters when a VLM key is added or removed later.
    candidateCombos.push({ providerModel: BRIDGE_HASH_MODEL, pureTextMode: false });
    candidateCombos.push({ providerModel: BRIDGE_HASH_MODEL, pureTextMode });
    const legacyModel = notes.hashModel ?? notes.providerModel;
    if (legacyModel && legacyModel !== BRIDGE_HASH_MODEL) {
      candidateCombos.push({ providerModel: legacyModel, pureTextMode });
      candidateCombos.push({ providerModel: legacyModel, pureTextMode: false });
    }
  } else {
    const model = params.targetModel ?? notes.hashModel ?? notes.providerModel;
    if (model) candidateCombos.push({ providerModel: model, pureTextMode });
  }

  for (const combo of candidateCombos) {
    const expectedHash = computeChapterInputHash({
      chapter,
      segments,
      providerModel: combo.providerModel,
      pureTextMode: combo.pureTextMode,
      vlmVerifiedPages,
    });
    if (
      notes.inputHash === expectedHash &&
      (questionsArtifact === undefined || questionsArtifact.inputHash === expectedHash)
    ) {
      return true;
    }
  }
  return false;
}

export interface ExerciseChapterCacheEvaluation {
  validBatches: Map<number, ExerciseBatchArtifact>;
  batchStatusByIndex: Map<number, 'completed' | 'pending'>;
  /** Canonical hashes computed for `targetModel ?? BRIDGE_HASH_MODEL` (used when building new batches). */
  targetBatchHashes: string[];
  targetChapterInputHash: string;
  /** Actual chapter hash derived from currently valid stored batches (handles bridge + API mix cleanly). */
  actualChapterInputHash: string | null;
  fullyCached: boolean;
  usedLegacySolveAllCompat: boolean;
}

/**
 * Unified exercise batch & chapter cache validity evaluator shared by JobEngine,
 * getCourseOverview, listBridgeTasks, exportBridgeTask, and importBridgeResult.
 *
 * Key invariants:
 * - Bridge-provided batches (`hashModel === 'bridge'`) remain valid even when a paid API model is later configured.
 * - `skipped-unreadable-scan` behaves identically across list, export, overview, and build.
 * - Legacy `auto -> extract_only` `solve_all` compatibility ONLY applies when the ENTIRE chapter's
 *   non-partial `notes` + `questions` match the complete `solve_all` chapter hash (never per-batch partial disguise).
 */
export function evaluateExerciseChapterCache(params: {
  chapter: Chapter;
  batches: ExerciseBatchSpec[];
  batchSize: number;
  storedBatches: Map<number, ExerciseBatchArtifact>;
  notes: ChapterNotesJSON | null;
  /** Pass `undefined` to check only `notes`; pass `null` when questions artifact is missing. */
  questionsArtifact?: ChapterQuestionsArtifact | null;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  effectiveSolveMode: 'extract_only' | 'solve_all';
  requestedSolveMode?: ExerciseSolveMode;
  targetModel?: string | null;
  isDemo?: boolean;
}): ExerciseChapterCacheEvaluation {
  const {
    chapter,
    batches,
    batchSize,
    storedBatches,
    notes,
    questionsArtifact,
    pureTextMode,
    vlmVerifiedPages,
    effectiveSolveMode,
    requestedSolveMode,
    targetModel,
    isDemo,
  } = params;

  const canonicalModel = targetModel ?? BRIDGE_HASH_MODEL;
  const targetBatchHashes = batches.map((batch) =>
    computeExerciseBatchInputHash({
      chapter,
      batch,
      providerModel: canonicalModel,
      pureTextMode,
      vlmVerifiedPages,
      solveMode: effectiveSolveMode,
    }),
  );
  const targetChapterInputHash = computeExerciseChapterInputHash(batchSize, targetBatchHashes);

  const validBatches = new Map<number, ExerciseBatchArtifact>();
  const batchStatusByIndex = new Map<number, 'completed' | 'pending'>();

  if (isDemo && notes && questionsArtifact !== null) {
    for (const b of batches) {
      batchStatusByIndex.set(b.batchIndex, 'completed');
      const stored = storedBatches.get(b.batchIndex);
      if (stored) validBatches.set(b.batchIndex, stored);
    }
    return {
      validBatches,
      batchStatusByIndex,
      targetBatchHashes,
      targetChapterInputHash,
      actualChapterInputHash: notes.inputHash,
      fullyCached: true,
      usedLegacySolveAllCompat: false,
    };
  }

  for (const batch of batches) {
    const stored = storedBatches.get(batch.batchIndex);
    let batchValid = false;
    if (stored) {
      const hasReadable = batch.segments.some((s) => s.text.trim().length > 0);
      if (stored.providerModel === 'skipped-unreadable-scan') {
        batchValid = !hasReadable;
      } else {
        const candidateCombos: Array<{ providerModel: string; pureTextMode: boolean }> = [];
        if (isBridgeProvidedArtifact(stored)) {
          candidateCombos.push({ providerModel: BRIDGE_HASH_MODEL, pureTextMode: false });
          candidateCombos.push({ providerModel: BRIDGE_HASH_MODEL, pureTextMode });
          const legacyModel = stored.hashModel ?? stored.providerModel;
          if (legacyModel && legacyModel !== BRIDGE_HASH_MODEL) {
            candidateCombos.push({ providerModel: legacyModel, pureTextMode });
            candidateCombos.push({ providerModel: legacyModel, pureTextMode: false });
          }
        } else {
          const model = targetModel ?? stored.hashModel ?? stored.providerModel;
          if (model) candidateCombos.push({ providerModel: model, pureTextMode });
        }
        for (const combo of candidateCombos) {
          const expected = computeExerciseBatchInputHash({
            chapter,
            batch,
            providerModel: combo.providerModel,
            pureTextMode: combo.pureTextMode,
            vlmVerifiedPages,
            solveMode: effectiveSolveMode,
          });
          if (stored.inputHash === expected) {
            batchValid = true;
            break;
          }
        }
      }
    }
    if (batchValid && stored) {
      validBatches.set(batch.batchIndex, stored);
      batchStatusByIndex.set(batch.batchIndex, 'completed');
    } else {
      batchStatusByIndex.set(batch.batchIndex, 'pending');
    }
  }

  const allBatchesValid = batches.length > 0 && validBatches.size === batches.length;
  const actualChapterInputHash = allBatchesValid
    ? computeExerciseChapterInputHash(
        batchSize,
        batches.map((b) => validBatches.get(b.batchIndex)!.inputHash),
      )
    : null;

  let fullyCached = false;
  if (notes && questionsArtifact !== null) {
    if (notes.providerModel === 'skipped-unreadable-scan') {
      const hasReadable = batches.some((b) => b.segments.some((s) => s.text.trim().length > 0));
      fullyCached = !hasReadable;
    } else if (
      actualChapterInputHash &&
      notes.inputHash === actualChapterInputHash &&
      (questionsArtifact === undefined || questionsArtifact.inputHash === actualChapterInputHash)
    ) {
      fullyCached = true;
    } else if (batches.length === 0 && notes.inputHash === targetChapterInputHash) {
      fullyCached = true;
    }
  }

  let usedLegacySolveAllCompat = false;
  // Whole-chapter legacy compatibility: when mode is 'auto' and an answer_key was appended later,
  // ONLY reuse a COMPLETE non-partial `solve_all` exercise chapter (never per-batch partial disguise!).
  if (
    !fullyCached &&
    (!requestedSolveMode || requestedSolveMode === 'auto') &&
    effectiveSolveMode === 'extract_only' &&
    notes &&
    questionsArtifact !== null &&
    notes.providerModel !== 'skipped-unreadable-scan' &&
    !notes.inputHash.endsWith(':partial') &&
    (questionsArtifact === undefined || !questionsArtifact.inputHash.endsWith(':partial'))
  ) {
    const legacyCandidateCombos: Array<{ providerModel: string; pureTextMode: boolean }> = [];
    if (isBridgeProvidedArtifact(notes)) {
      legacyCandidateCombos.push({ providerModel: BRIDGE_HASH_MODEL, pureTextMode: false });
      legacyCandidateCombos.push({ providerModel: BRIDGE_HASH_MODEL, pureTextMode });
      const legacyModel = notes.hashModel ?? notes.providerModel;
      if (legacyModel && legacyModel !== BRIDGE_HASH_MODEL) {
        legacyCandidateCombos.push({ providerModel: legacyModel, pureTextMode });
        legacyCandidateCombos.push({ providerModel: legacyModel, pureTextMode: false });
      }
    } else {
      const model = targetModel ?? notes.hashModel ?? notes.providerModel;
      if (model) legacyCandidateCombos.push({ providerModel: model, pureTextMode });
    }
    for (const combo of legacyCandidateCombos) {
      const legacyBatchHashes = batches.map((batch) =>
        computeExerciseBatchInputHash({
          chapter,
          batch,
          providerModel: combo.providerModel,
          pureTextMode: combo.pureTextMode,
          vlmVerifiedPages,
          solveMode: 'solve_all',
        }),
      );
      const legacyChapterHash = computeExerciseChapterInputHash(batchSize, legacyBatchHashes);
      if (
        notes.inputHash === legacyChapterHash &&
        (questionsArtifact === undefined || questionsArtifact.inputHash === legacyChapterHash)
      ) {
        fullyCached = true;
        usedLegacySolveAllCompat = true;
        for (const b of batches) {
          batchStatusByIndex.set(b.batchIndex, 'completed');
          const stored = storedBatches.get(b.batchIndex);
          if (stored) validBatches.set(b.batchIndex, stored);
        }
        break;
      }
    }
  }

  return {
    validBatches,
    batchStatusByIndex,
    targetBatchHashes,
    targetChapterInputHash,
    actualChapterInputHash,
    fullyCached,
    usedLegacySolveAllCompat,
  };
}
