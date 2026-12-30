import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { PdftoppmMissingError, renderPdfPageToPng } from '../parsers/pdf-vlm.js';
import { buildAnkiCards, exportCardsToAnkiCsv } from '../pipeline/anki-builder.js';
import {
  buildOutlineChapterMap,
  extractAnswerKeyEntriesFromPages,
  matchAndBackfillQuestions,
  type AnswerKeyPageInput,
  type BackfillTargetQuestion,
} from '../pipeline/answer-key-extractor.js';
import {
  computePptxSlideImageFingerprint,
  computeVlmPageInputHash,
  evaluateExerciseChapterCache,
  isLectureChapterCacheValid,
  isVlmPageArtifactValid,
  resolveEffectiveExerciseBatchSize,
} from '../pipeline/cache-validity.js';
import { getSlideBodyOnlyText } from '../parsers/pptx-parser.js';
import {
  computeChapterInputHash,
  generateChapterArtifacts,
} from '../pipeline/chapter-generator.js';
import { selectTrialChapters } from '../pipeline/estimator.js';
import { classifySourceExercisePages } from '../pipeline/exercise-detector.js';
import {
  assembleExerciseChapter,
  computeExerciseChapterInputHash,
  extractExerciseBatch,
  resolveEffectiveExerciseSolveMode,
  splitExercisePagesIntoBatches,
  type ExerciseBatchSpec,
} from '../pipeline/exercise-extractor.js';
import { deduplicateQuestions } from '../pipeline/question-deduper.js';
import { detectSuspiciousVlmSolving, hydrateSegmentText } from '../pipeline/segment-hydrator.js';
import { createProviders } from '../providers/factory.js';
import { MockProvider, type MockProviderOptions } from '../providers/mock-provider.js';
import { OpenAICompatProvider } from '../providers/openai-compat.js';
import type { LLMProvider, VLMProvider } from '../providers/types.js';
import { ConfigStore, resolveEffectiveLlm, resolveEffectiveVlm } from '../storage/config-store.js';
import {
  CourseLockedError,
  FSStore,
  NotFoundError,
  ReadOnlyCourseError,
  ValidationError,
  applyQuestionOverride,
  applyQuestionOverrides,
  buildQuestionOverrideHashIndex,
  isPidAlive,
  newId,
} from '../storage/fs-store.js';
import {
  CURRENT_CHAPTERIZER_VERSION,
  SCAN_PAGE_WARNING_TEXT,
  SCHEMA_VERSION,
  VLM_OCR_ANSWER_KEY_PROMPT,
  VLM_OCR_DEFAULT_PROMPT,
  VLM_OCR_EXERCISE_PROMPT,
} from '../types/constants.js';
import type {
  BuildMode,
  Chapter,
  ChapterKind,
  ChapterNotesJSON,
  Course,
  ExerciseBatchArtifact,
  ExerciseSolveMode,
  Job,
  JobStage,
  JobStageState,
  ManualPageOverride,
  Question,
  ScanPageWarning,
  Segment,
  SourceKind,
  VlmPageArtifact,
} from '../types/schemas.js';
import { isCoursewareSourceKind } from '../utils/chapter-groups.js';
import { resolveQuestionAnswerStatus } from '../utils/diagram-utils.js';

export interface StartBuildOptions {
  mode?: BuildMode;
  maxChapters?: number;
  maxPages?: number;
  /** Optional explicit chapter subset (e.g. single-chapter regeneration after manual scan override). */
  chapterIds?: string[];
  /** Number of pages per batch for `kind='exercise'` chapters (1..4, default 2). */
  exerciseBatchSize?: number;
  /** Exercise solving strategy: 'auto' (extract_only if answer_key exists, else solve_all), 'extract_only', or 'solve_all'. */
  exerciseSolveMode?: ExerciseSolveMode;
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  awaitCompletion?: boolean;
}

export interface ResumeBuildOptions {
  exerciseBatchSize?: number;
  exerciseSolveMode?: ExerciseSolveMode;
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  awaitCompletion?: boolean;
  staleMs?: number;
}

export interface StartBackfillOptions {
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  awaitCompletion?: boolean;
}

class JobCancelledError extends Error {
  constructor() {
    super('任务已被取消');
    this.name = 'JobCancelledError';
  }
}

function withLlmConcurrencyLimit(llm: LLMProvider, maxConcurrent: number): LLMProvider {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  const waiters: Array<() => void> = [];

  const acquire = (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new JobCancelledError());
    }
    if (active < limit) {
      active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onGrant = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = waiters.indexOf(onGrant);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(signal?.reason ?? new JobCancelledError());
      };
      waiters.push(onGrant);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  };

  const release = () => {
    const next = waiters.shift();
    if (next) {
      next();
    } else {
      active = Math.max(0, active - 1);
    }
  };

  return {
    modelName: llm.modelName,
    async completeJson(req) {
      await acquire(req.signal);
      try {
        return await llm.completeJson(req);
      } finally {
        release();
      }
    },
  };
}

const STAGE_WEIGHTS: Record<string, number> = {
  vlm_ocr: 20,
  generate_chapters: 70,
  backfill_answers: 15,
  build_anki: 10,
};

function calcProgress(stages: JobStageState[]): number {
  let totalWeight = 0;
  let weightedDone = 0;
  for (const s of stages) {
    const w = STAGE_WEIGHTS[s.stage] ?? 0;
    if (w <= 0) continue;
    totalWeight += w;
    if (s.status === 'completed' || s.status === 'skipped') weightedDone += w;
    else if ((s.status === 'running' || s.status === 'failed') && s.totalUnits > 0) {
      weightedDone += (w * Math.min(s.completedUnits, s.totalUnits)) / s.totalUnits;
    }
  }
  if (totalWeight <= 0) return 0;
  return Math.min(100, Math.round((weightedDone / totalWeight) * 100));
}

export class JobEngine {
  readonly bootId = crypto.randomUUID();
  private readonly activeCtrls = new Map<string, AbortController>();
  private readonly running = new Map<string, Promise<Job>>();

  constructor(
    private readonly store: FSStore,
    private readonly configStore: ConfigStore,
    private readonly onNeedIngest: (courseId: string) => Promise<Course>,
  ) {}

  async startBuildJob(courseId: string, options: StartBuildOptions = {}): Promise<Job> {
    let course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    if (course.isDemo) {
      throw new ReadOnlyCourseError(
        '内置示例课为只读体验课程，不可发起重新构建。请新建课程导入你的资料。',
      );
    }
    const activeLock = await this.store.getActiveCourseLock(courseId);
    if (activeLock) throw new CourseLockedError(courseId, activeLock);

    let chapters = await this.store.loadChapters(courseId);
    if (!chapters.length) {
      course = await this.onNeedIngest(courseId);
      chapters = await this.store.loadChapters(courseId);
    }
    if (!chapters.length) throw new ValidationError(`课程 ${courseId} 未解析出任何章节。`);

    const mode: BuildMode = options.mode ?? 'full';
    let targets: Chapter[];
    if (options.chapterIds?.length) {
      const wanted = [...new Set(options.chapterIds)];
      const byId = new Map(chapters.map((c) => [c.id, c]));
      for (const cid of wanted) {
        if (!byId.has(cid)) throw new NotFoundError(`章节不存在：${cid}`);
      }
      targets = chapters.filter((c) => wanted.includes(c.id));
    } else if (mode === 'trial') {
      targets = selectTrialChapters(chapters, {
        maxChapters: options.maxChapters ?? 1,
        maxPages: options.maxPages,
      });
    } else {
      targets = chapters;
    }

    const hasAnswerKey = course.sources.some((s) => s.contentMode === 'answer_key');
    const now = new Date().toISOString();
    const stages: JobStageState[] = [
      { stage: 'vlm_ocr', status: 'pending', totalUnits: 0, completedUnits: 0 },
      { stage: 'generate_chapters', status: 'pending', totalUnits: 0, completedUnits: 0 },
      ...(hasAnswerKey
        ? [
            {
              stage: 'backfill_answers' as const,
              status: 'pending' as const,
              totalUnits: 0,
              completedUnits: 0,
            },
          ]
        : []),
      { stage: 'build_anki', status: 'pending', totalUnits: 1, completedUnits: 0 },
    ];
    const job: Job = {
      id: newId('job'),
      courseId,
      type: 'build',
      mode,
      exerciseSolveMode: options.exerciseSolveMode,
      useMock: Boolean(options.useMock),
      trialConfig:
        mode === 'trial' && !options.chapterIds?.length
          ? { maxChapters: options.maxChapters ?? 1, maxPages: options.maxPages }
          : undefined,
      targetChapterIds: targets.map((c) => c.id),
      status: 'queued',
      currentStage: 'vlm_ocr',
      progressPercent: 0,
      stages,
      failedUnits: [],
      bootId: this.bootId,
      pid: process.pid,
      heartbeatAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await this.store.clearCancelSignal(courseId, job.id);
    await this.store.saveJob(job);
    await this.store.saveCourse({ ...course, latestJobId: job.id, updatedAt: now });
    return this.launch(job, options);
  }

  /**
   * Launch an independent answer-key backfill job (zero re-runs of completed lecture/exercise chapters).
   */
  async startBackfillAnswersJob(
    courseId: string,
    options: StartBackfillOptions = {},
  ): Promise<Job> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    if (course.isDemo) {
      throw new ReadOnlyCourseError('内置示例课为只读体验课程，不可执行答案回填。');
    }
    const answerKeys = course.sources.filter(
      (s) => isCoursewareSourceKind(s.kind) && s.contentMode === 'answer_key',
    );
    if (!answerKeys.length) {
      throw new ValidationError(
        '本课程尚未配置配套答案册（请上传或标记至少 1 份 contentMode="answer_key" 的 PDF）。',
      );
    }
    const activeLock = await this.store.getActiveCourseLock(courseId);
    if (activeLock) throw new CourseLockedError(courseId, activeLock);

    const now = new Date().toISOString();
    const job: Job = {
      id: newId('job'),
      courseId,
      type: 'backfill_answers',
      mode: 'full',
      useMock: Boolean(options.useMock),
      targetChapterIds: [],
      status: 'queued',
      currentStage: 'vlm_ocr',
      progressPercent: 0,
      stages: [
        { stage: 'vlm_ocr', status: 'pending', totalUnits: 0, completedUnits: 0 },
        { stage: 'backfill_answers', status: 'pending', totalUnits: 0, completedUnits: 0 },
        { stage: 'build_anki', status: 'pending', totalUnits: 1, completedUnits: 0 },
      ],
      failedUnits: [],
      bootId: this.bootId,
      pid: process.pid,
      heartbeatAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await this.store.clearCancelSignal(courseId, job.id);
    await this.store.saveJob(job);
    await this.store.saveCourse({ ...course, latestJobId: job.id, updatedAt: now });
    return this.launch(job, options);
  }

  async resumeJob(jobId: string, options: ResumeBuildOptions = {}): Promise<Job> {
    const job = await this.store.loadJob(jobId);
    if (!job) throw new NotFoundError(`任务不存在：${jobId}`);
    if (job.status === 'completed') return job;
    const inflight = this.running.get(jobId);
    if (inflight) return options.awaitCompletion === false ? job : inflight;

    const activeLock = await this.store.getActiveCourseLock(job.courseId, options.staleMs);
    if (activeLock && activeLock.jobId !== jobId) {
      throw new CourseLockedError(job.courseId, activeLock);
    }

    await this.store.clearCancelSignal(job.courseId, job.id);
    const now = new Date().toISOString();
    const updated: Job = {
      ...job,
      status: 'queued',
      failedUnits: [],
      bootId: this.bootId,
      pid: process.pid,
      heartbeatAt: now,
      updatedAt: now,
      finishedAt: undefined,
    };
    await this.store.saveJob(updated);
    return this.launch(updated, { ...options, useMock: options.useMock ?? job.useMock });
  }

  retryJob = (jobId: string, options?: ResumeBuildOptions) => this.resumeJob(jobId, options);

  private launch(job: Job, options: ResumeBuildOptions): Promise<Job> {
    const promise = this.execute(job.id, job.courseId, options);
    this.running.set(job.id, promise);
    promise.finally(() => this.running.delete(job.id));
    if (options.awaitCompletion === false) {
      promise.catch(() => undefined);
      return Promise.resolve(job);
    }
    return promise;
  }

  private async syncCourseState(
    courseId: string,
    jobId: string,
    finalJobStatus: Job['status'],
    overrides?: { sources?: Course['sources']; scanWarnings?: ScanPageWarning[] },
  ): Promise<{
    chapterCount: number;
    completedCount: number;
    questionCount: number;
    cardCount: number;
  }> {
    const course = await this.store.loadCourse(courseId);
    if (!course) return { chapterCount: 0, completedCount: 0, questionCount: 0, cardCount: 0 };
    const [allChapters, manualOverrides, questionOverrides] = await Promise.all([
      this.store.loadChapters(courseId),
      this.store.listManualPageOverrides(courseId),
      this.store.loadQuestionOverrides(courseId),
    ]);
    const manualKeys = new Set(
      manualOverrides.filter((m) => m.text.trim().length > 0).map((m) => `${m.sourceId}:${m.page}`),
    );
    const chapterKinds = new Map<string, ChapterKind>(
      allChapters.map((c) => [c.id, c.kind ?? 'lecture']),
    );

    const allNotes: ChapterNotesJSON[] = [];
    const rawQs: Question[] = [];
    for (const ch of allChapters) {
      const [n, q, extraQ] = await Promise.all([
        this.store.loadChapterNotes(courseId, ch.id),
        this.store.loadChapterQuestions(courseId, ch.id),
        this.store.loadChapterExtraQuestions(courseId, ch.id),
      ]);
      if (n) allNotes.push(n);
      if (q) rawQs.push(...q.questions);
      if (extraQ) rawQs.push(...extraQ.questions);
    }
    const dedupedQs = applyQuestionOverrides(
      deduplicateQuestions(rawQs, { chapterKinds }),
      questionOverrides,
    );
    const cards = allNotes.length
      ? buildAnkiCards({ courseId, notesList: allNotes, questions: dedupedQs })
      : [];
    if (allNotes.length) {
      await this.store.saveAnkiCards(courseId, cards);
      if (cards.length) {
        await this.store.saveAnkiCsv(courseId, exportCardsToAnkiCsv(cards, course.title));
      }
    }

    // Preserve manual_override flags even if overrides.sources came from VLM stage
    const mergedSources = (overrides?.sources ?? course.sources).map((s) =>
      !isCoursewareSourceKind(s.kind) || !s.pages
        ? s
        : {
            ...s,
            pages: s.pages.map((p) =>
              manualKeys.has(`${s.id}:${p.page}`)
                ? {
                    ...p,
                    ocrStatus: 'manual_override' as const,
                    manualOverride: true,
                    warning: undefined,
                  }
                : p,
            ),
          },
    );
    const mergedWarnings = (overrides?.scanWarnings ?? course.scanWarnings).filter(
      (w) => !manualKeys.has(`${w.sourceId}:${w.page}`),
    );

    const status: Course['status'] =
      finalJobStatus === 'completed' && allNotes.length >= allChapters.length
        ? 'ready'
        : allNotes.length > 0
          ? 'partial'
          : finalJobStatus === 'cancelled'
            ? 'estimated'
            : 'failed';
    const now = new Date().toISOString();
    await this.store.saveCourse({
      ...course,
      sources: mergedSources,
      scanWarnings: mergedWarnings,
      status,
      latestJobId: jobId,
      updatedAt: now,
      stats: {
        chapterCount: allChapters.length,
        completedChapterCount: allNotes.length,
        questionCount: dedupedQs.length,
        ankiCardCount: cards.length,
      },
    });
    return {
      chapterCount: allChapters.length,
      completedCount: allNotes.length,
      questionCount: dedupedQs.length,
      cardCount: cards.length,
    };
  }

  async cancelJob(jobId: string): Promise<Job> {
    const job = await this.store.loadJob(jobId);
    if (!job) throw new NotFoundError(`任务不存在：${jobId}`);
    if (job.status === 'completed' || job.status === 'cancelled') return job;

    await this.store.writeCancelSignal(job.courseId, job.id);
    const ctrl = this.activeCtrls.get(jobId);
    ctrl?.abort(new JobCancelledError());

    const inflight = this.running.get(jobId);
    if (inflight) {
      return inflight.catch(async () => (await this.store.loadJob(jobId, job.courseId)) ?? job);
    }

    const activeLock = await this.store.getActiveCourseLock(job.courseId);
    if (activeLock && activeLock.jobId === jobId) {
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const cur = await this.store.loadJob(jobId, job.courseId);
        if (cur && cur.status !== 'running' && cur.status !== 'queued') return cur;
      }
      return (await this.store.loadJob(jobId, job.courseId)) ?? job;
    }

    const now = new Date().toISOString();
    const cancelled: Job = { ...job, status: 'cancelled', updatedAt: now, finishedAt: now };
    await this.store.saveJob(cancelled);
    await this.store.appendJobLog(job.courseId, job.id, {
      at: now,
      level: 'warn',
      message: '任务已取消，已完成产物保留。',
    });
    await this.syncCourseState(job.courseId, job.id, 'cancelled');
    return cancelled;
  }

  async resumeInterruptedJobs(
    options: ResumeBuildOptions & { autoResume?: boolean } = {},
  ): Promise<Job[]> {
    const staleMs = options.staleMs ?? 30_000;
    const allJobs = await this.store.rebuildJobsIndex();
    const byCourse = new Map<string, Job[]>();
    for (const job of allJobs) {
      if (job.type !== 'build' && job.type !== 'backfill_answers') continue;
      if (job.status !== 'running' && job.status !== 'queued' && job.status !== 'interrupted') {
        continue;
      }
      const list = byCourse.get(job.courseId) ?? [];
      list.push(job);
      byCourse.set(job.courseId, list);
    }

    const interrupted: Job[] = [];
    for (const [courseId, list] of byCourse.entries()) {
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      if (list.some((j) => this.running.has(j.id))) continue;

      const activeLock = await this.store.getActiveCourseLock(courseId, staleMs);
      if (activeLock) continue;

      const latest = list[0]!;
      const hb = Date.parse(latest.heartbeatAt || latest.updatedAt);
      const staleLock = await this.store.readCourseLock(courseId);
      const ownerDead = latest.pid !== undefined && !isPidAlive(latest.pid);
      const hbExpired = Number.isNaN(hb) || Date.now() - hb > staleMs;
      const isRecoverable =
        latest.status === 'interrupted' ||
        (latest.bootId !== this.bootId && (ownerDead || hbExpired || staleLock !== null));
      if (!isRecoverable) continue;

      const now = new Date().toISOString();
      for (const older of list.slice(1)) {
        const superseded: Job = {
          ...older,
          status: 'cancelled',
          updatedAt: now,
          finishedAt: now,
        };
        await this.store.saveJob(superseded);
        await this.store.appendJobLog(courseId, older.id, {
          at: now,
          level: 'warn',
          message: `同课程存在更新的中断任务 ${latest.id}，自动跳过旧任务。`,
        });
      }

      const marked: Job = { ...latest, status: 'interrupted', updatedAt: now };
      await this.store.saveJob(marked);
      await this.store.appendJobLog(courseId, latest.id, {
        at: now,
        level: 'warn',
        message: `检测到进程中断（原 bootId=${latest.bootId ?? 'unknown'}），准备断点续跑。`,
      });
      interrupted.push(marked);
    }

    if (options.autoResume === false) return interrupted;

    const resumed: Job[] = [];
    for (const j of interrupted) {
      try {
        resumed.push(
          await this.resumeJob(j.id, {
            ...options,
            useMock: options.useMock ?? j.useMock,
            awaitCompletion: options.awaitCompletion ?? false,
          }),
        );
      } catch (err) {
        if (err instanceof CourseLockedError) continue;
        throw err;
      }
    }
    return resumed;
  }

  private async execute(
    jobId: string,
    courseId: string,
    options: ResumeBuildOptions,
  ): Promise<Job> {
    const job = await this.store.loadJob(jobId, courseId);
    if (!job) throw new NotFoundError(`任务不存在：${jobId}`);
    const ctrl = new AbortController();
    this.activeCtrls.set(jobId, ctrl);
    const lockInfo = {
      bootId: this.bootId,
      pid: process.pid,
      jobId,
      acquiredAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
    };

    const log = (level: 'info' | 'warn' | 'error', message: string, stage?: JobStage) =>
      this.store.appendJobLog(courseId, jobId, {
        at: new Date().toISOString(),
        level,
        stage,
        message,
      });

    const isCancelled = async () =>
      ctrl.signal.aborted || (await this.store.hasCancelSignal(courseId, jobId));

    const checkCancel = async () => {
      if (await isCancelled()) {
        if (!ctrl.signal.aborted) ctrl.abort(new JobCancelledError());
        throw new JobCancelledError();
      }
    };

    const save = async (forceFinal = false) => {
      if (!forceFinal && (await isCancelled())) return;
      job.progressPercent = calcProgress(job.stages);
      job.heartbeatAt = new Date().toISOString();
      job.updatedAt = job.heartbeatAt;
      await this.store.saveJob(job);
    };

    const stageOf = (s: JobStage): JobStageState => {
      let st = job.stages.find((x) => x.stage === s);
      if (!st) {
        st = { stage: s, status: 'pending', totalUnits: 0, completedUnits: 0 };
        job.stages.push(st);
      }
      return st;
    };

    let lockAcquired = false;
    let hb: ReturnType<typeof setInterval> | undefined;
    let updatedSources: Course['sources'] | undefined;
    let updatedScanWarnings: ScanPageWarning[] | undefined;

    try {
      await this.store.acquireCourseLock(courseId, lockInfo, options.staleMs);
      lockAcquired = true;
      hb = setInterval(() => {
        this.store.touchCourseLock(courseId, lockInfo).catch(() => undefined);
      }, 5_000);
      hb.unref();

      await checkCancel();
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
      const [allChapters, manualOverrides, config] = await Promise.all([
        this.store.loadChapters(courseId),
        this.store.listManualPageOverrides(courseId),
        this.configStore.load(),
      ]);
      const manualByPageKey = new Map<string, ManualPageOverride>();
      for (const mo of manualOverrides) {
        if (mo.text.trim().length > 0) manualByPageKey.set(`${mo.sourceId}:${mo.page}`, mo);
      }

      const isBackfillOnlyJob = job.type === 'backfill_answers';
      const targetChapters = isBackfillOnlyJob
        ? []
        : allChapters.filter((c) => job.targetChapterIds.includes(c.id));
      const useMock = options.useMock ?? job.useMock;

      let llmProvider: LLMProvider | null = null;
      let vlmProvider: VLMProvider | null = null;
      let llmConcurrency = 1;
      let vlmConcurrency = 1;
      let jsonMode: 'json_object' | 'prompt_only' = 'json_object';
      let maxOutputTokens = 6144;

      if (isBackfillOnlyJob) {
        if (useMock) {
          const mock = new MockProvider(options.mockOptions);
          const enableVlm = options.mockVlm ?? resolveEffectiveVlm(config) !== null;
          llmProvider = mock;
          vlmProvider = enableVlm ? mock : null;
        } else {
          const llmCfg = resolveEffectiveLlm(config);
          const vlmCfg = resolveEffectiveVlm(config);
          if (llmCfg) {
            llmProvider = new OpenAICompatProvider(llmCfg);
            llmConcurrency = llmCfg.concurrency;
            jsonMode = llmCfg.jsonMode;
            maxOutputTokens = llmCfg.maxOutputTokens;
          }
          if (vlmCfg) {
            vlmProvider = new OpenAICompatProvider(vlmCfg);
            vlmConcurrency = Math.min(6, Math.max(1, vlmCfg.concurrency, llmConcurrency));
          }
        }
      } else {
        const providers = createProviders(config, {
          useMock,
          mockVlm: options.mockVlm,
          mockOptions: options.mockOptions,
        });
        llmProvider = providers.llm;
        vlmProvider = providers.vlm;
        llmConcurrency = providers.concurrency;
        vlmConcurrency = providers.vlmConcurrency;
        jsonMode = providers.jsonMode;
        maxOutputTokens = providers.maxOutputTokens;
      }

      const pureTextMode = vlmProvider === null;
      const exerciseBatchSize = resolveEffectiveExerciseBatchSize(
        options.exerciseBatchSize,
        course,
      );

      job.status = 'running';
      job.bootId = this.bootId;
      job.pid = process.pid;
      await save();
      await this.store.saveCourse({
        ...course,
        ...(options.exerciseBatchSize !== undefined ? { exerciseBatchSize } : {}),
        status: isBackfillOnlyJob ? course.status : 'building',
        latestJobId: job.id,
        updatedAt: new Date().toISOString(),
      });

      const segMap = new Map<string, Segment>();
      for (const src of course.sources) {
        for (const s of await this.store.loadParsedSegments(courseId, src.id)) segMap.set(s.id, s);
      }

      // Stage 1: VLM OCR (skips pages with manual override — P0-3; also scans answer_key PDFs and PPTX scanned slides)
      job.currentStage = 'vlm_ocr';
      const vlmSt = stageOf('vlm_ocr');
      const vlmTargets: Array<{
        sourceId: string;
        sourceName: string;
        sourceKind: SourceKind;
        page: number;
        seg: Segment;
        sha256: string;
        pdfPath: string;
        isAnswerKey: boolean;
      }> = [];
      const seenVlmKey = new Set<string>();
      for (const ch of targetChapters) {
        const src = course.sources.find((s) => s.id === ch.pdfSourceId);
        if (!src) continue;
        const pdfPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
        for (const sid of ch.pdfSegmentIds) {
          const seg = segMap.get(sid);
          if (
            seg?.page &&
            seg.pageKind &&
            seg.pageKind !== 'text' &&
            (src.kind !== 'pptx' || (seg.slideImageIds?.length ?? 0) > 0)
          ) {
            const k = `${src.id}:${seg.page}`;
            if (manualByPageKey.has(k)) continue;
            if (!seenVlmKey.has(k)) {
              seenVlmKey.add(k);
              vlmTargets.push({
                sourceId: src.id,
                sourceName: src.name,
                sourceKind: src.kind,
                page: seg.page,
                seg,
                sha256: src.sha256,
                pdfPath,
                isAnswerKey: false,
              });
            }
          }
        }
      }
      // Also enqueue scanned/formula_dense pages from answer_key PDFs/PPTX (reusing permanent artifacts/vlm/ cache)
      const answerKeySourcesInitial = course.sources.filter(
        (s) => isCoursewareSourceKind(s.kind) && s.contentMode === 'answer_key',
      );
      for (const src of answerKeySourcesInitial) {
        const pdfPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
        for (const seg of segMap.values()) {
          if (seg.sourceId !== src.id || seg.kind !== 'pdf_page') continue;
          if (
            seg.page &&
            seg.pageKind &&
            seg.pageKind !== 'text' &&
            (src.kind !== 'pptx' || (seg.slideImageIds?.length ?? 0) > 0)
          ) {
            const k = `${src.id}:${seg.page}`;
            if (manualByPageKey.has(k)) continue;
            if (!seenVlmKey.has(k)) {
              seenVlmKey.add(k);
              vlmTargets.push({
                sourceId: src.id,
                sourceName: src.name,
                sourceKind: src.kind,
                page: seg.page,
                seg,
                sha256: src.sha256,
                pdfPath,
                isAnswerKey: true,
              });
            }
          }
        }
      }

      const vlmVerifiedPages = new Set<string>(manualByPageKey.keys());
      const vlmArtifactByKey = new Map<string, VlmPageArtifact>();
      const vlmWarningsByPage = new Map<string, ScanPageWarning>();
      const sourcesClone = course.sources.map((s) => ({
        ...s,
        pages: s.pages?.map((p) => ({ ...p })),
      }));
      vlmSt.totalUnits = vlmTargets.length;

      if (!vlmProvider || !vlmTargets.length) {
        vlmSt.status = 'skipped';
        vlmSt.completedUnits = 0;
        vlmSt.finishedAt = new Date().toISOString();
        if (!vlmProvider && vlmTargets.length) {
          const scans = vlmTargets
            .filter((t) => t.seg.pageKind === 'scanned')
            .map((t) => `p${t.page}`);
          await log(
            'warn',
            `纯文本模式跳过 ${vlmTargets.length} 页 VLM${scans.length ? `（扫描页 ${scans.join(', ')}：${SCAN_PAGE_WARNING_TEXT}）` : ''}。`,
            'vlm_ocr',
          );
        }
      } else {
        const hashForTag = (t: (typeof vlmTargets)[number], promptTag: 'ex' | 'lec' | 'ak') =>
          computeVlmPageInputHash({
            sha256: t.sha256,
            page: t.page,
            hashModel: vlmProvider.modelName,
            promptTag,
            imageFingerprint:
              t.sourceKind === 'pptx'
                ? computePptxSlideImageFingerprint(t.seg.slideImageIds)
                : undefined,
          });
        const hashFor = (t: (typeof vlmTargets)[number]) => {
          if (t.isAnswerKey) return hashForTag(t, 'ak');
          const srcMeta = sourcesClone.find((s) => s.id === t.sourceId);
          const pageMeta = srcMeta?.pages?.find((p) => p.page === t.page);
          return hashForTag(t, pageMeta?.isExercisePage ? 'ex' : 'lec');
        };

        let cachedCount = 0;
        const pendingVlmTargets: typeof vlmTargets = [];
        for (const t of vlmTargets) {
          const pageKey = `${t.sourceId}:${t.page}`;
          const srcMeta = sourcesClone.find((s) => s.id === t.sourceId);
          const pageMeta = srcMeta?.pages?.find((p) => p.page === t.page);
          const cached = await this.store.loadVlmPage(courseId, t.sourceId, t.page);
          // Unified cache validity: reuses bridge-provided VLM caches & clean v2-strict-ocr lec caches
          const cacheHit = Boolean(
            srcMeta &&
            isVlmPageArtifactValid({
              artifact: cached,
              source: srcMeta,
              page: t.page,
              isExercisePage: pageMeta?.isExercisePage,
              targetModel: vlmProvider.modelName,
              slideImageIds: t.seg.slideImageIds,
            }),
          );
          if (cacheHit && cached) {
            cachedCount++;
            vlmArtifactByKey.set(pageKey, cached);
            vlmVerifiedPages.add(pageKey);
            if (pageMeta) {
              pageMeta.ocrStatus = 'vlm_done';
              pageMeta.warning = undefined;
            }
          } else {
            pendingVlmTargets.push(t);
          }
        }
        vlmSt.status = 'running';
        vlmSt.startedAt = vlmSt.startedAt ?? new Date().toISOString();
        vlmSt.completedUnits = cachedCount;
        await save();

        const vlmWorkerCount = Math.min(
          Math.max(1, vlmConcurrency),
          Math.max(1, pendingVlmTargets.length),
        );
        if (pendingVlmTargets.length > 0) {
          await log(
            'info',
            `开始 VLM 扫描识图：待识别 ${pendingVlmTargets.length} 页${cachedCount ? `（复用缓存 ${cachedCount} 页）` : ''}，并发 ${vlmWorkerCount}。`,
            'vlm_ocr',
          );
        }

        const runVlmTarget = async (t: (typeof vlmTargets)[number]) => {
          await checkCancel();
          const pageKey = `${t.sourceId}:${t.page}`;
          const unitKey = `vlm:${t.sourceId}:p${t.page}`;
          const srcMeta = sourcesClone.find((s) => s.id === t.sourceId);
          const pageMeta = srcMeta?.pages?.find((p) => p.page === t.page);

          try {
            let png: Buffer;
            let extraPngBuffers: Buffer[] | undefined;
            if (t.sourceKind === 'pptx') {
              // PPTX slides read ALL declared slide-media images strictly (never silently cache partial OCR!)
              const imgIds = t.seg.slideImageIds ?? [];
              if (imgIds.length === 0) {
                throw new Error(
                  `PPTX 第 ${t.page} 页未提取到可用位图（可能为矢量/SVG/超限图），无法执行自动 VLM 识图`,
                );
              }
              const loadedBuffers: Buffer[] = [];
              for (const imgId of imgIds) {
                const imgPath = this.store.resolveSlideMediaPath(courseId, t.sourceId, imgId);
                let bytes: Buffer;
                try {
                  bytes = await fs.readFile(imgPath);
                } catch (readErr) {
                  throw new Error(
                    `PPTX 第 ${t.page} 页缺少或无法读取内嵌图片 ${imgId}（${readErr instanceof Error ? readErr.message : String(readErr)}），已中止识图以避免缓存残缺结果`,
                  );
                }
                if (bytes.length === 0) {
                  throw new Error(
                    `PPTX 第 ${t.page} 页内嵌图片 ${imgId} 为空文件，已中止识图以避免缓存残缺结果`,
                  );
                }
                loadedBuffers.push(bytes);
              }
              png = loadedBuffers[0]!;
              if (loadedBuffers.length > 1) extraPngBuffers = loadedBuffers.slice(1);
            } else {
              png = await renderPdfPageToPng(t.pdfPath, t.page, {
                binaryPath: config.pdftoppmPath,
                signal: ctrl.signal,
              });
            }
            const baseOcrPrompt = t.isAnswerKey
              ? VLM_OCR_ANSWER_KEY_PROMPT
              : pageMeta?.isExercisePage
                ? VLM_OCR_EXERCISE_PROMPT
                : VLM_OCR_DEFAULT_PROMPT;
            let ocrPrompt = baseOcrPrompt;
            if (t.sourceKind === 'pptx') {
              const imgCount = 1 + (extraPngBuffers?.length ?? 0);
              const nativeBody = getSlideBodyOnlyText(t.seg).trim();
              const pptxContextLines = [
                baseOcrPrompt,
                `\n【PPTX 嵌入素材图说明】以上共 ${imgCount} 张图片是同一张 PPTX 幻灯片（第 ${t.page} 页${t.seg.slideTitle ? `，标题「${t.seg.slideTitle}」` : ''}）中提取的嵌入原图素材（并非 ${imgCount} 页连续页面）。请按图序分别转录每张图中的文字、公式与图表标注（多图请用 [图1]、[图2] 分段标注），切勿将不同插图内容混淆拼接。`,
              ];
              if (nativeBody) {
                pptxContextLines.push(
                  `【本页已提取的原生幻灯片文字参考（仅作上下文，无需重复整段复抄，重点补充图中信息）】\n${nativeBody.slice(0, 1200)}`,
                );
              }
              ocrPrompt = pptxContextLines.join('\n');
            }
            const ocr = await vlmProvider.ocrPage({
              pngBuffer: png,
              ...(extraPngBuffers ? { extraPngBuffers } : {}),
              page: t.page,
              sourceId: t.sourceId,
              prompt: ocrPrompt,
              signal: ctrl.signal,
            });
            if (ocr.finishReason === 'length') {
              throw new Error(
                `VLM 识图输出触发长度截断 (finish_reason=length，第 ${t.page} 页)，已拒绝落盘半截文本`,
              );
            }
            const savedArt: VlmPageArtifact = {
              schemaVersion: SCHEMA_VERSION,
              inputHash: hashFor(t),
              sourceId: t.sourceId,
              page: t.page,
              providerModel: ocr.model,
              text: ocr.text,
              createdAt: new Date().toISOString(),
            };
            await this.store.saveVlmPage(courseId, savedArt);
            vlmArtifactByKey.set(pageKey, savedArt);
            vlmVerifiedPages.add(pageKey);
            const solveWarn = t.isAnswerKey
              ? null
              : detectSuspiciousVlmSolving(ocr.text, Boolean(pageMeta?.isExercisePage));
            if (pageMeta) {
              pageMeta.ocrStatus = 'vlm_done';
              pageMeta.warning = solveWarn ?? undefined;
            }
            if (solveWarn) {
              await log('warn', `VLM 质检提示 ${unitKey}：${solveWarn}`, 'vlm_ocr');
            }
            vlmSt.completedUnits++;
          } catch (err) {
            if (err instanceof JobCancelledError || (await isCancelled())) {
              throw new JobCancelledError();
            }
            const reason: ScanPageWarning['reason'] =
              err instanceof PdftoppmMissingError ? 'pdftoppm_missing' : 'vlm_failed';
            const msg = err instanceof PdftoppmMissingError ? err.message : String(err);
            const warn: ScanPageWarning = {
              sourceId: t.sourceId,
              sourceName: t.sourceName,
              page: t.page,
              kind: t.seg.pageKind === 'scanned' ? 'scanned' : 'formula_dense',
              reason,
              message: `第 ${t.page} 页：${msg}`,
            };
            vlmWarningsByPage.set(pageKey, warn);
            if (pageMeta) {
              pageMeta.ocrStatus = 'vlm_failed';
              pageMeta.warning = msg;
            }
            job.failedUnits.push({ unitKey, stage: 'vlm_ocr', error: msg });
            await log('warn', `VLM 失败 ${unitKey}（${reason}）：${msg}`, 'vlm_ocr');
          }
          await save();
        };

        let vlmCursor = 0;
        const vlmWorker = async () => {
          while (vlmCursor < pendingVlmTargets.length) {
            await checkCancel();
            const target = pendingVlmTargets[vlmCursor++];
            if (target) await runVlmTarget(target);
          }
        };
        const vlmSettled = await Promise.allSettled(
          Array.from({ length: vlmWorkerCount }, vlmWorker),
        );
        if (
          (await isCancelled()) ||
          vlmSettled.some((r) => r.status === 'rejected' && r.reason instanceof JobCancelledError)
        ) {
          throw new JobCancelledError();
        }

        const vlmFails = job.failedUnits.filter((u) => u.stage === 'vlm_ocr');
        vlmSt.status = vlmFails.length > 0 ? 'failed' : 'completed';
        vlmSt.error = vlmFails.length ? `${vlmFails.length} 页 VLM 识图失败` : undefined;
        vlmSt.finishedAt = new Date().toISOString();

        const keptWarnings = course.scanWarnings.filter((w) => {
          const k = `${w.sourceId}:${w.page}`;
          return !vlmVerifiedPages.has(k) && !vlmWarningsByPage.has(k);
        });
        updatedSources = sourcesClone;
        updatedScanWarnings = [...keptWarnings, ...vlmWarningsByPage.values()];
        for (const ch of allChapters) {
          if (!ch.pdfSourceId || !ch.pageStart || !ch.pageEnd) continue;
          ch.warnings = updatedScanWarnings.filter(
            (w) =>
              w.sourceId === ch.pdfSourceId && w.page >= ch.pageStart! && w.page <= ch.pageEnd!,
          );
        }
        await this.store.saveChapters(courseId, allChapters);
      }

      // Unified segment hydration: Manual Override > VLM OCR > PDF Text Layer (P0-3)
      const effectiveSources = updatedSources ?? sourcesClone;
      const pageMetaIndex = new Map<
        string,
        NonNullable<Course['sources'][number]['pages']>[number]
      >();
      for (const s of effectiveSources) {
        for (const p of s.pages ?? []) {
          pageMetaIndex.set(`${s.id}:${p.page}`, p);
        }
      }
      const effectiveSourceById = new Map(effectiveSources.map((s) => [s.id, s]));
      const vlmHydrateTargetModel = resolveEffectiveVlm(config)?.model ?? null;
      for (const [id, seg] of segMap.entries()) {
        if (seg.kind !== 'pdf_page' || seg.page === undefined) continue;
        const pageKey = `${seg.sourceId}:${seg.page}`;
        const pageMeta = pageMetaIndex.get(pageKey);
        const srcMeta = effectiveSourceById.get(seg.sourceId);
        const manualOverride = manualByPageKey.get(pageKey) ?? null;
        let vlmRaw = vlmArtifactByKey.get(pageKey) ?? null;
        if (!vlmRaw && !manualOverride && pageMeta?.ocrStatus === 'vlm_done') {
          vlmRaw = await this.store.loadVlmPage(courseId, seg.sourceId, seg.page);
        }
        const vlmValid =
          !manualOverride &&
          srcMeta &&
          vlmRaw &&
          isVlmPageArtifactValid({
            artifact: vlmRaw,
            source: srcMeta,
            page: seg.page,
            isExercisePage: pageMeta?.isExercisePage,
            targetModel: vlmHydrateTargetModel,
            slideImageIds: seg.slideImageIds,
          })
            ? vlmRaw
            : null;
        const hyd = hydrateSegmentText({
          segment: seg,
          pageMeta,
          vlmArtifact: vlmValid,
          manualOverride,
          allowVlm: !manualOverride && vlmValid !== null,
        });
        segMap.set(id, hyd.segment);
        if (hyd.verified && (hyd.source === 'manual' || hyd.source === 'vlm')) {
          vlmVerifiedPages.add(pageKey);
        }
      }

      // Post-OCR secondary exercise detection for scanned PDFs whose text layer was empty at ingest
      let newlyDetectedExPages = 0;
      const promotedExerciseChapterIds: string[] = [];
      if (!isBackfillOnlyJob) {
        for (const src of effectiveSources) {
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
            (p) => p.kind !== 'text' && vlmVerifiedPages.has(`${src.id}:${p.page}`),
          );
          if (!hasHydratedScan) continue;

          const srcSegs: Segment[] = [];
          for (const seg of segMap.values()) {
            if (seg.sourceId === src.id && seg.kind === 'pdf_page') srcSegs.push(seg);
          }
          const reClassified = classifySourceExercisePages(src, srcSegs, { useHydratedText: true });
          const byPage = new Map(reClassified.pages.map((p) => [p.page, p]));
          let sourceChanged = false;
          for (const p of src.pages) {
            const next = byPage.get(p.page);
            if (!next) continue;
            if (Boolean(next.isExercisePage) && !p.isExercisePage) {
              newlyDetectedExPages++;
              sourceChanged = true;
            } else if (Boolean(next.isAnswerPage) !== Boolean(p.isAnswerPage)) {
              sourceChanged = true;
            }
            p.isExercisePage = next.isExercisePage;
            p.isAnswerPage = next.isAnswerPage;
            p.exerciseSignalScore = next.exerciseSignalScore;
          }
          if (sourceChanged) {
            updatedSources = effectiveSources;
          }

          for (const ch of targetChapters) {
            if (ch.pdfSourceId !== src.id || !ch.pageStart || !ch.pageEnd) continue;
            if ((ch.kind ?? 'lecture') === 'exercise') continue;
            const chPages = src.pages.filter(
              (p) => p.page >= ch.pageStart! && p.page <= ch.pageEnd!,
            );
            const exCount = chPages.filter((p) => p.isExercisePage).length;
            if (chPages.length > 0 && (exCount >= 2 || exCount * 2 >= chPages.length)) {
              const ansPages = chPages.filter((p) => p.isAnswerPage).map((p) => p.page);
              ch.kind = 'exercise';
              ch.answerPageNumbers = ansPages.length ? ansPages : undefined;
              promotedExerciseChapterIds.push(ch.id);
            }
          }
        }
        if (newlyDetectedExPages > 0 || promotedExerciseChapterIds.length > 0) {
          updatedSources = effectiveSources;
          await this.store.saveChapters(courseId, allChapters);
          await log(
            'info',
            `OCR 后二次探测新增识别 ${newlyDetectedExPages} 页习题页${promotedExerciseChapterIds.length ? `，自动切换 ${promotedExerciseChapterIds.length} 个章节（${promotedExerciseChapterIds.join(', ')}）为习题册无损拆题模式` : ''}。`,
            'vlm_ocr',
          );
        }
      }

      await save();

      const sharedLlm = llmProvider ? withLlmConcurrencyLimit(llmProvider, llmConcurrency) : null;

      // Stage 2: Lecture single-call OR Exercise 2-page batching (product-as-truth resume; skipped for backfill_answers jobs)
      if (!isBackfillOnlyJob && sharedLlm) {
        job.currentStage = 'generate_chapters';
        const genSt = stageOf('generate_chapters');
        const requestedSolveMode = options.exerciseSolveMode ?? job.exerciseSolveMode ?? 'auto';
        const effectiveSolveMode = resolveEffectiveExerciseSolveMode(
          requestedSolveMode,
          effectiveSources,
        );

        type LecturePlan = {
          kind: 'lecture';
          chapter: Chapter;
          inputHash: string;
          cached: boolean;
        };
        type ExercisePlan = {
          kind: 'exercise';
          chapter: Chapter;
          batchSize: number;
          batches: ExerciseBatchSpec[];
          batchHashes: string[];
          cachedBatches: Map<number, ExerciseBatchArtifact>;
          chapterInputHash: string;
          fullyCached: boolean;
        };

        const plans = new Map<string, LecturePlan | ExercisePlan>();
        let totalWorkUnits = 0;
        let preCachedUnits = 0;

        for (const ch of targetChapters) {
          if ((ch.kind ?? 'lecture') === 'exercise') {
            const pdfSegs = ch.pdfSegmentIds
              .map((id) => segMap.get(id))
              .filter((s): s is Segment => Boolean(s));
            const [exN, exQ] = await Promise.all([
              this.store.loadChapterNotes(courseId, ch.id),
              this.store.loadChapterQuestions(courseId, ch.id),
            ]);
            const chBatchSize = resolveEffectiveExerciseBatchSize(
              options.exerciseBatchSize,
              course,
              exN,
            );
            const batches = splitExercisePagesIntoBatches({
              chapter: ch,
              pdfSegments: pdfSegs,
              batchSize: chBatchSize,
            });
            const storedBatches = new Map<number, ExerciseBatchArtifact>();
            for (const b of batches) {
              const stored = await this.store.loadExerciseBatch(courseId, ch.id, b.batchIndex);
              if (stored) storedBatches.set(b.batchIndex, stored);
            }
            const evalRes = evaluateExerciseChapterCache({
              chapter: ch,
              batches,
              batchSize: chBatchSize,
              storedBatches,
              notes: exN,
              questionsArtifact: exQ,
              pureTextMode,
              vlmVerifiedPages,
              effectiveSolveMode,
              requestedSolveMode,
              targetModel: sharedLlm.modelName,
              isDemo: course.isDemo,
            });

            const units = Math.max(1, batches.length);
            totalWorkUnits += units;
            preCachedUnits += evalRes.fullyCached ? units : evalRes.validBatches.size;

            plans.set(ch.id, {
              kind: 'exercise',
              chapter: ch,
              batchSize: chBatchSize,
              batches,
              batchHashes: evalRes.targetBatchHashes,
              cachedBatches: evalRes.validBatches,
              chapterInputHash: evalRes.targetChapterInputHash,
              fullyCached: evalRes.fullyCached,
            });
          } else {
            const segs = [...ch.pdfSegmentIds, ...ch.transcriptSegmentIds]
              .map((id) => segMap.get(id))
              .filter((s): s is Segment => Boolean(s));
            const inputHash = computeChapterInputHash({
              chapter: ch,
              segments: segs,
              providerModel: sharedLlm.modelName,
              pureTextMode,
              vlmVerifiedPages,
            });
            const [exN, exQ] = await Promise.all([
              this.store.loadChapterNotes(courseId, ch.id),
              this.store.loadChapterQuestions(courseId, ch.id),
            ]);
            const cached = isLectureChapterCacheValid({
              chapter: ch,
              segments: segs,
              notes: exN,
              questionsArtifact: exQ,
              pureTextMode,
              vlmVerifiedPages,
              targetModel: sharedLlm.modelName,
              isDemo: course.isDemo,
            });
            totalWorkUnits += 1;
            if (cached) preCachedUnits += 1;
            plans.set(ch.id, { kind: 'lecture', chapter: ch, inputHash, cached });
          }
        }

        genSt.totalUnits = totalWorkUnits;
        genSt.status = 'running';
        genSt.startedAt = genSt.startedAt ?? new Date().toISOString();
        genSt.completedUnits = preCachedUnits;
        await save();

        const runChapter = async (ch: Chapter) => {
          await checkCancel();
          const plan = plans.get(ch.id)!;

          if (plan.kind === 'lecture') {
            if (plan.cached) {
              await log('info', `跳过已完成章节 ${ch.id}（复用已落盘产物）`, 'generate_chapters');
              return;
            }
            try {
              await log('info', `开始章节 ${ch.id}（${ch.title}）…`, 'generate_chapters');
              const res = await generateChapterArtifacts({
                courseId,
                chapter: ch,
                modality: course.modality,
                pureTextMode,
                vlmVerifiedPages,
                sources: effectiveSources,
                segmentMap: segMap,
                llm: sharedLlm,
                jsonMode,
                maxOutputTokens,
                inputHash: plan.inputHash,
                signal: ctrl.signal,
              });
              await this.store.saveChapterNotes(courseId, res.notes);
              await this.store.saveChapterQuestions(courseId, res.questionsArtifact);
              genSt.completedUnits++;
              const retryNote = res.attempts > 1 ? `（重试 ${res.attempts - 1} 次）` : '';
              await log(
                'info',
                `完成章节 ${ch.id}${retryNote}：公式 ${res.notes.formulas.length}，补充 ${res.notes.supplements.length}，题库 ${res.questionsArtifact.questions.length}，Token ${res.notes.usage.inputTokens}/${res.notes.usage.outputTokens}`,
                'generate_chapters',
              );
            } catch (err) {
              if (err instanceof JobCancelledError || (await isCancelled())) {
                throw new JobCancelledError();
              }
              job.failedUnits.push({
                unitKey: `chapter:${ch.id}`,
                stage: 'generate_chapters',
                error: String(err),
              });
              await log('error', `章节 ${ch.id} 失败：${String(err)}`, 'generate_chapters');
            }
            await save();
            return;
          }

          // Exercise chapter: per-batch product-as-truth extraction & resume
          if (plan.fullyCached) {
            await log(
              'info',
              `跳过已完成习题章 ${ch.id}（复用全部 ${plan.batches.length} 批产物）`,
              'generate_chapters',
            );
            return;
          }

          const completedBatches: ExerciseBatchArtifact[] = [];
          const failedBatchIndices: number[] = [];

          for (let i = 0; i < plan.batches.length; i++) {
            await checkCancel();
            const batch = plan.batches[i]!;
            const batchHash = plan.batchHashes[i]!;
            const unitKey = `exercise_batch:${ch.id}:b${String(batch.batchIndex).padStart(2, '0')}`;
            const cached = plan.cachedBatches.get(batch.batchIndex);
            if (cached) {
              completedBatches.push(cached);
              await log(
                'info',
                `跳过已完成习题批 ${unitKey}（p.${batch.pageStart}–p.${batch.pageEnd}，复用落盘）`,
                'generate_chapters',
              );
              continue;
            }

            try {
              await log(
                'info',
                `开始习题批 ${unitKey}（p.${batch.pageStart}–p.${batch.pageEnd}，模式=${effectiveSolveMode}）…`,
                'generate_chapters',
              );
              const art = await extractExerciseBatch({
                courseId,
                chapter: ch,
                batch,
                modality: course.modality,
                pureTextMode,
                vlmVerifiedPages,
                sources: effectiveSources,
                segmentMap: segMap,
                llm: sharedLlm,
                jsonMode,
                maxOutputTokens,
                inputHash: batchHash,
                solveMode: effectiveSolveMode,
                subConcurrency: llmConcurrency,
                onProgress: (msg, level) => log(level ?? 'info', msg, 'generate_chapters'),
                subPageCache: {
                  load: (page) =>
                    this.store.loadExerciseSubPageCache(courseId, ch.id, batch.batchIndex, page),
                  save: (page, entry) =>
                    this.store.saveExerciseSubPageCache(
                      courseId,
                      ch.id,
                      batch.batchIndex,
                      page,
                      entry,
                    ),
                },
                signal: ctrl.signal,
              });
              await this.store.saveExerciseBatch(courseId, art);
              await this.store.clearExerciseSubPageCache(
                courseId,
                ch.id,
                batch.batchIndex,
                batch.segments.map((s) => s.page ?? s.index + 1),
              );
              completedBatches.push(art);
              genSt.completedUnits++;
              await log(
                'info',
                `完成习题批 ${unitKey}（p.${batch.pageStart}–p.${batch.pageEnd}）：提取 ${art.questions.length} 题，答案条目 ${art.answerEntries.length}`,
                'generate_chapters',
              );
            } catch (err) {
              if (err instanceof JobCancelledError || (await isCancelled())) {
                throw new JobCancelledError();
              }
              failedBatchIndices.push(batch.batchIndex);
              job.failedUnits.push({
                unitKey,
                stage: 'generate_chapters',
                error: String(err),
              });
              await log('error', `习题批 ${unitKey} 失败：${String(err)}`, 'generate_chapters');
            }
            await save();
          }

          if (completedBatches.length > 0 || plan.batches.length === 0) {
            const orderedCompleted = [...completedBatches].sort(
              (a, b) => a.batchIndex - b.batchIndex,
            );
            const actualChapterHash =
              failedBatchIndices.length === 0 &&
              orderedCompleted.length === plan.batches.length &&
              plan.batches.length > 0
                ? computeExerciseChapterInputHash(
                    plan.batchSize,
                    orderedCompleted.map((b) => b.inputHash),
                  )
                : plan.chapterInputHash;
            const finalChapterHash =
              failedBatchIndices.length > 0
                ? `${plan.chapterInputHash}:partial`
                : actualChapterHash;
            const assembled = assembleExerciseChapter({
              courseId,
              chapter: ch,
              batches: completedBatches,
              totalBatches: plan.batches.length,
              failedBatchIndices,
              batchSize: plan.batchSize,
              chapterInputHash: finalChapterHash,
              hashModel: sharedLlm.modelName,
              solveMode: effectiveSolveMode,
            });
            await this.store.saveChapterNotes(courseId, assembled.notes);
            await this.store.saveChapterQuestions(courseId, assembled.questionsArtifact);
            if (plan.batches.length === 0) {
              genSt.completedUnits++;
            }
            await log(
              failedBatchIndices.length ? 'warn' : 'info',
              `汇总习题章 ${ch.id}：完成 ${completedBatches.length}/${plan.batches.length} 批，合计提取 ${assembled.questionsArtifact.questions.length} 题`,
              'generate_chapters',
            );
            await save();
          }
        };

        let cursor = 0;
        const worker = async () => {
          while (cursor < targetChapters.length) {
            await checkCancel();
            const ch = targetChapters[cursor++];
            if (ch) await runChapter(ch);
          }
        };
        const workerCount = Math.min(Math.max(1, llmConcurrency), targetChapters.length);
        const settled = await Promise.allSettled(Array.from({ length: workerCount }, worker));
        if (
          (await isCancelled()) ||
          settled.some((r) => r.status === 'rejected' && r.reason instanceof JobCancelledError)
        ) {
          throw new JobCancelledError();
        }

        const chFails = job.failedUnits.filter((u) => u.stage === 'generate_chapters');
        genSt.status = chFails.length ? 'failed' : 'completed';
        genSt.error = chFails.length ? `${chFails.length} 个生成单元失败` : undefined;
        genSt.finishedAt = new Date().toISOString();
        await save();
      }

      // Stage 2.5 (or primary stage for backfill_answers jobs): Non-destructive Answer Key Backfill
      const answerKeySources = effectiveSources.filter(
        (s) => isCoursewareSourceKind(s.kind) && s.contentMode === 'answer_key',
      );
      if (isBackfillOnlyJob || answerKeySources.length > 0) {
        await checkCancel();
        job.currentStage = 'backfill_answers';
        const bfSt = stageOf('backfill_answers');
        bfSt.status = 'running';
        bfSt.totalUnits = Math.max(1, answerKeySources.length);
        bfSt.completedUnits = 0;
        bfSt.startedAt = bfSt.startedAt ?? new Date().toISOString();
        await save();

        try {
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

          await log(
            'info',
            `开始解析配套答案册（共 ${answerKeySources.length} 份，${akPages.length} 页）…`,
            'backfill_answers',
          );

          const extractedEntries = await extractAnswerKeyEntriesFromPages({
            courseId,
            pages: akPages,
            singleAnswerKeySource: answerKeySources.length <= 1,
            llm: sharedLlm ?? undefined,
            jsonMode,
            maxOutputTokens,
            signal: ctrl.signal,
          });

          const questionOverrides = await this.store.loadQuestionOverrides(courseId);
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

          for (const ch of allChapters) {
            const [baseArt, extraArt] = await Promise.all([
              this.store.loadChapterQuestions(courseId, ch.id),
              this.store.loadChapterExtraQuestions(courseId, ch.id),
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

          // Persist updated questions back to chapter artifacts WITHOUT touching inputHash or dedupeHash
          const matchedIds = new Set(bfRes.updatedQuestionsById.keys());
          const matchedDedupeHashes = new Set<string>();
          for (const q of bfRes.updatedQuestionsById.values()) {
            if (q.dedupeHash) matchedDedupeHashes.add(q.dedupeHash);
          }

          for (const ch of allChapters) {
            const baseArt = baseByChapter.get(ch.id);
            if (baseArt && baseArt.questions.some((q) => matchedIds.has(q.id))) {
              const nextQs = baseArt.questions.map(
                (q) => bfRes.updatedQuestionsById.get(q.id) ?? q,
              );
              await this.store.saveChapterQuestions(courseId, {
                ...baseArt,
                questions: nextQs,
              });
            }
            const extraArt = extraByChapter.get(ch.id);
            if (extraArt && extraArt.questions.some((q) => matchedIds.has(q.id))) {
              const nextExtra = extraArt.questions.map(
                (q) => bfRes.updatedQuestionsById.get(q.id) ?? q,
              );
              await this.store.saveChapterExtraQuestions(courseId, {
                ...extraArt,
                questions: nextExtra,
                updatedAt: new Date().toISOString(),
              });
            }
          }

          // Clear superseded `inferred` override answers when official answer key backfills them
          // (NEVER touch `user_edited`, and always preserve userNote / userImageIds / diagram)
          if (matchedIds.size > 0 && Object.keys(questionOverrides).length > 0) {
            await this.store.mutateQuestionOverrides(courseId, (ovMap) => {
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

          bfSt.completedUnits = bfSt.totalUnits;
          bfSt.status = 'completed';
          bfSt.finishedAt = new Date().toISOString();
          await log(
            'info',
            `答案回填完成：解析 ${bfRes.extractedCount} 条答案，精准回填 ${bfRes.matchedCount} 题，保留用户手改 ${bfRes.preservedUserEditedCount} 题，保留已有官方答案 ${bfRes.preservedOfficialCount} 题，未匹配条目 ${bfRes.unmatchedEntryCount} 条，仍待解答 ${bfRes.remainingPendingCount} 题。`,
            'backfill_answers',
          );
          await save();
        } catch (err) {
          if (err instanceof JobCancelledError || (await isCancelled())) {
            throw new JobCancelledError();
          }
          bfSt.status = 'failed';
          bfSt.error = String(err);
          bfSt.finishedAt = new Date().toISOString();
          job.failedUnits.push({
            unitKey: 'backfill_answers',
            stage: 'backfill_answers',
            error: String(err),
          });
          await log('error', `答案回填失败：${String(err)}`, 'backfill_answers');
          await save();
        }
      }

      // Stage 3: Deduplicate Questions & Build Anki CSV
      await checkCancel();
      job.currentStage = 'build_anki';
      const ankiSt = stageOf('build_anki');
      ankiSt.status = 'running';
      ankiSt.totalUnits = 1;
      ankiSt.startedAt = ankiSt.startedAt ?? new Date().toISOString();
      await save();

      const finalStatus: Job['status'] = job.failedUnits.length > 0 ? 'failed' : 'completed';
      const stats = await this.syncCourseState(courseId, job.id, finalStatus, {
        sources: updatedSources,
        scanWarnings: updatedScanWarnings,
      });

      ankiSt.completedUnits = 1;
      ankiSt.status = 'completed';
      ankiSt.finishedAt = new Date().toISOString();
      const now = new Date().toISOString();
      job.status = finalStatus;
      job.finishedAt = now;
      await log(
        finalStatus === 'completed' ? 'info' : 'warn',
        `构建结束（${finalStatus}）：${stats.completedCount}/${stats.chapterCount} 章，${stats.questionCount} 题，${stats.cardCount} 卡${job.failedUnits.length ? `，失败单元 ${job.failedUnits.length}` : ''}。`,
        'build_anki',
      );
      if (hb) {
        clearInterval(hb);
        hb = undefined;
      }
      if (lockAcquired) {
        lockAcquired = false;
        await this.store.releaseCourseLock(courseId, this.bootId);
      }
      await save(true);
      return job;
    } catch (err) {
      const cancelled = err instanceof JobCancelledError || (await isCancelled());
      const now = new Date().toISOString();
      job.status = cancelled ? 'cancelled' : 'failed';
      job.finishedAt = now;
      if (!cancelled) {
        const st = stageOf(job.currentStage);
        st.status = 'failed';
        st.error = String(err);
      }
      await log(
        cancelled ? 'warn' : 'error',
        cancelled ? '任务已取消，已完成产物保留。' : `任务失败：${String(err)}`,
      );
      if (!(err instanceof CourseLockedError)) {
        await this.syncCourseState(courseId, job.id, job.status, {
          sources: updatedSources,
          scanWarnings: updatedScanWarnings,
        });
      }
      if (hb) {
        clearInterval(hb);
        hb = undefined;
      }
      if (lockAcquired) {
        lockAcquired = false;
        await this.store.releaseCourseLock(courseId, this.bootId);
      }
      await save(true);
      return job;
    } finally {
      if (hb) clearInterval(hb);
      this.activeCtrls.delete(jobId);
      if (lockAcquired) await this.store.releaseCourseLock(courseId, this.bootId);
    }
  }
}
