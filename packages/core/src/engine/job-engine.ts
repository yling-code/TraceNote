import crypto from 'node:crypto';
import { PdftoppmMissingError, renderPdfPageToPng } from '../parsers/pdf-vlm.js';
import { buildAnkiCards, exportCardsToAnkiCsv } from '../pipeline/anki-builder.js';
import {
  computeChapterInputHash,
  generateChapterArtifacts,
} from '../pipeline/chapter-generator.js';
import { selectTrialChapters } from '../pipeline/estimator.js';
import { classifySourceExercisePages } from '../pipeline/exercise-detector.js';
import {
  assembleExerciseChapter,
  computeExerciseBatchInputHash,
  computeExerciseChapterInputHash,
  extractExerciseBatch,
  normalizeExerciseBatchSize,
  splitExercisePagesIntoBatches,
  type ExerciseBatchSpec,
} from '../pipeline/exercise-extractor.js';
import { deduplicateQuestions } from '../pipeline/question-deduper.js';
import { hydrateSegmentText } from '../pipeline/segment-hydrator.js';
import { createProviders } from '../providers/factory.js';
import type { MockProviderOptions } from '../providers/mock-provider.js';
import { ConfigStore } from '../storage/config-store.js';
import {
  CourseLockedError,
  FSStore,
  NotFoundError,
  ReadOnlyCourseError,
  ValidationError,
  isPidAlive,
  newId,
  sha256Hex,
} from '../storage/fs-store.js';
import {
  CURRENT_CHAPTERIZER_VERSION,
  SCAN_PAGE_WARNING_TEXT,
  SCHEMA_VERSION,
  VLM_OCR_DEFAULT_PROMPT,
  VLM_OCR_EXERCISE_PROMPT,
  VLM_OCR_PROMPT_VERSION,
} from '../types/constants.js';
import type {
  BuildMode,
  Chapter,
  ChapterKind,
  ChapterNotesJSON,
  Course,
  ExerciseBatchArtifact,
  Job,
  JobStage,
  JobStageState,
  ManualPageOverride,
  Question,
  ScanPageWarning,
  Segment,
  VlmPageArtifact,
} from '../types/schemas.js';

function detectSuspiciousVlmSolving(text: string, isExerciseHint: boolean): string | null {
  const trimmed = text.trim();
  if (trimmed.length < 900) return null;
  const hasProblemCue = isExerciseHint || /(?:习题|练习题?)\s*\d+(?:[-–—.]\d+)?/.test(trimmed);
  if (!hasProblemCue) return null;
  if (/(?:参考答案|答案解析|习题解答|答案与提示|【解】|【解析】)/.test(trimmed)) return null;
  const solvingSignals = [
    /(?:^|\n)\s*(?:解|解答|证明)\s*[:：]/m,
    /(?:前向通路|单独回路|互不接触回路|梅森增益公式|由梅森)/,
    /(?:代入得|整理得|解得|综上所述|因此可得)/,
    /\\begin\{aligned\}/,
  ].filter((re) => re.test(trimmed)).length;
  if (solvingSignals >= 2) {
    return '疑似视觉模型在习题留白区自行补写了解答，请核对原书该页内容';
  }
  return null;
}

export interface StartBuildOptions {
  mode?: BuildMode;
  maxChapters?: number;
  maxPages?: number;
  /** Optional explicit chapter subset (e.g. single-chapter regeneration after manual scan override). */
  chapterIds?: string[];
  /** Number of pages per batch for `kind='exercise'` chapters (1..4, default 2). */
  exerciseBatchSize?: number;
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  awaitCompletion?: boolean;
}

export interface ResumeBuildOptions {
  exerciseBatchSize?: number;
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  awaitCompletion?: boolean;
  staleMs?: number;
}

class JobCancelledError extends Error {
  constructor() {
    super('任务已被取消');
    this.name = 'JobCancelledError';
  }
}

const STAGE_WEIGHTS: Record<string, number> = {
  vlm_ocr: 20,
  generate_chapters: 70,
  build_anki: 10,
};

function calcProgress(stages: JobStageState[]): number {
  let pct = 0;
  for (const s of stages) {
    const w = STAGE_WEIGHTS[s.stage] ?? 0;
    if (s.status === 'completed' || s.status === 'skipped') pct += w;
    else if ((s.status === 'running' || s.status === 'failed') && s.totalUnits > 0) {
      pct += (w * Math.min(s.completedUnits, s.totalUnits)) / s.totalUnits;
    }
  }
  return Math.min(100, Math.round(pct));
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

    const now = new Date().toISOString();
    const job: Job = {
      id: newId('job'),
      courseId,
      type: 'build',
      mode,
      useMock: Boolean(options.useMock),
      trialConfig:
        mode === 'trial' && !options.chapterIds?.length
          ? { maxChapters: options.maxChapters ?? 1, maxPages: options.maxPages }
          : undefined,
      targetChapterIds: targets.map((c) => c.id),
      status: 'queued',
      currentStage: 'vlm_ocr',
      progressPercent: 0,
      stages: [
        { stage: 'vlm_ocr', status: 'pending', totalUnits: 0, completedUnits: 0 },
        { stage: 'generate_chapters', status: 'pending', totalUnits: 0, completedUnits: 0 },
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
    const [allChapters, manualOverrides] = await Promise.all([
      this.store.loadChapters(courseId),
      this.store.listManualPageOverrides(courseId),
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
    const dedupedQs = deduplicateQuestions(rawQs, { chapterKinds });
    const cards = allNotes.length
      ? buildAnkiCards({ courseId, notesList: allNotes, questions: dedupedQs })
      : [];
    if (cards.length) {
      await this.store.saveAnkiCards(courseId, cards);
      await this.store.saveAnkiCsv(courseId, exportCardsToAnkiCsv(cards, course.title));
    }

    // Preserve manual_override flags even if overrides.sources came from VLM stage
    const mergedSources = (overrides?.sources ?? course.sources).map((s) =>
      s.kind !== 'pdf' || !s.pages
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
      if (job.type !== 'build') continue;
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

      const targetChapters = allChapters.filter((c) => job.targetChapterIds.includes(c.id));
      const providers = createProviders(config, {
        useMock: options.useMock ?? job.useMock,
        mockVlm: options.mockVlm,
        mockOptions: options.mockOptions,
      });
      const pureTextMode = providers.vlm === null;
      const exerciseBatchSize = normalizeExerciseBatchSize(options.exerciseBatchSize);

      job.status = 'running';
      job.bootId = this.bootId;
      job.pid = process.pid;
      await save();
      await this.store.saveCourse({
        ...course,
        status: 'building',
        latestJobId: job.id,
        updatedAt: new Date().toISOString(),
      });

      const segMap = new Map<string, Segment>();
      for (const src of course.sources) {
        for (const s of await this.store.loadParsedSegments(courseId, src.id)) segMap.set(s.id, s);
      }

      // Stage 1: VLM OCR (skips pages with manual override — P0-3)
      job.currentStage = 'vlm_ocr';
      const vlmSt = stageOf('vlm_ocr');
      const vlmTargets: Array<{
        sourceId: string;
        sourceName: string;
        page: number;
        seg: Segment;
        sha256: string;
        pdfPath: string;
      }> = [];
      const seenVlmKey = new Set<string>();
      for (const ch of targetChapters) {
        const src = course.sources.find((s) => s.id === ch.pdfSourceId);
        if (!src) continue;
        const pdfPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
        for (const sid of ch.pdfSegmentIds) {
          const seg = segMap.get(sid);
          if (seg?.page && seg.pageKind && seg.pageKind !== 'text') {
            const k = `${src.id}:${seg.page}`;
            if (manualByPageKey.has(k)) continue;
            if (!seenVlmKey.has(k)) {
              seenVlmKey.add(k);
              vlmTargets.push({
                sourceId: src.id,
                sourceName: src.name,
                page: seg.page,
                seg,
                sha256: src.sha256,
                pdfPath,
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

      if (!providers.vlm || !vlmTargets.length) {
        vlmSt.status = 'skipped';
        vlmSt.completedUnits = 0;
        vlmSt.finishedAt = new Date().toISOString();
        if (!providers.vlm && vlmTargets.length) {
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
        const hashForTag = (t: (typeof vlmTargets)[number], promptTag: 'ex' | 'lec') =>
          sha256Hex(
            `${t.sha256}:p${t.page}:${providers.vlm!.modelName}:${SCHEMA_VERSION}:${VLM_OCR_PROMPT_VERSION}:${promptTag}`,
            16,
          );
        const hashFor = (t: (typeof vlmTargets)[number]) => {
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
          // Reuse clean v2-strict-ocr cache even after a page is later promoted lec -> ex
          const cacheHit =
            cached &&
            (cached.inputHash === hashFor(t) || cached.inputHash === hashForTag(t, 'lec'));
          if (cacheHit) {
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
        vlmSt.completedUnits = Math.max(vlmSt.completedUnits, cachedCount);
        await save();

        const vlmWorkerCount = Math.min(
          Math.max(1, providers.vlmConcurrency),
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
            const png = await renderPdfPageToPng(t.pdfPath, t.page, {
              binaryPath: config.pdftoppmPath,
              signal: ctrl.signal,
            });
            const ocr = await providers.vlm!.ocrPage({
              pngBuffer: png,
              page: t.page,
              sourceId: t.sourceId,
              prompt: pageMeta?.isExercisePage ? VLM_OCR_EXERCISE_PROMPT : VLM_OCR_DEFAULT_PROMPT,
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
            const solveWarn = detectSuspiciousVlmSolving(
              ocr.text,
              Boolean(pageMeta?.isExercisePage),
            );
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
      for (const [id, seg] of segMap.entries()) {
        if (seg.kind !== 'pdf_page' || seg.page === undefined) continue;
        const pageKey = `${seg.sourceId}:${seg.page}`;
        const pageMeta = pageMetaIndex.get(pageKey);
        const manualOverride = manualByPageKey.get(pageKey) ?? null;
        let vlmArt = vlmArtifactByKey.get(pageKey) ?? null;
        if (!vlmArt && !manualOverride && pageMeta?.ocrStatus === 'vlm_done') {
          vlmArt = await this.store.loadVlmPage(courseId, seg.sourceId, seg.page);
        }
        const hyd = hydrateSegmentText({
          segment: seg,
          pageMeta,
          vlmArtifact: vlmArt,
          manualOverride,
          allowVlm:
            !manualOverride &&
            (vlmArtifactByKey.has(pageKey) || pageMeta?.ocrStatus === 'vlm_done'),
        });
        segMap.set(id, hyd.segment);
        if (hyd.verified && (hyd.source === 'manual' || hyd.source === 'vlm')) {
          vlmVerifiedPages.add(pageKey);
        }
      }

      // Post-OCR secondary exercise detection for scanned PDFs whose text layer was empty at ingest
      let newlyDetectedExPages = 0;
      const promotedExerciseChapterIds: string[] = [];
      for (const src of effectiveSources) {
        if (src.kind !== 'pdf' || src.contentMode === 'lecture' || !src.pages?.length) continue;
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
          const chPages = src.pages.filter((p) => p.page >= ch.pageStart! && p.page <= ch.pageEnd!);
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

      await save();

      // Stage 2: Lecture single-call OR Exercise 2-page batching (product-as-truth resume)
      job.currentStage = 'generate_chapters';
      const genSt = stageOf('generate_chapters');

      type LecturePlan = {
        kind: 'lecture';
        chapter: Chapter;
        inputHash: string;
        cached: boolean;
      };
      type ExercisePlan = {
        kind: 'exercise';
        chapter: Chapter;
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
          const batches = splitExercisePagesIntoBatches({
            chapter: ch,
            pdfSegments: pdfSegs,
            batchSize: exerciseBatchSize,
          });
          const batchHashes = batches.map((batch) =>
            computeExerciseBatchInputHash({
              chapter: ch,
              batch,
              providerModel: providers.llm.modelName,
              pureTextMode,
              vlmVerifiedPages,
            }),
          );
          const chapterInputHash = computeExerciseChapterInputHash(exerciseBatchSize, batchHashes);
          const cachedBatches = new Map<number, ExerciseBatchArtifact>();
          for (let i = 0; i < batches.length; i++) {
            const b = batches[i]!;
            const cached = await this.store.loadExerciseBatch(courseId, ch.id, b.batchIndex);
            if (cached && cached.inputHash === batchHashes[i]) {
              cachedBatches.set(b.batchIndex, cached);
            }
          }
          const [exN, exQ] = await Promise.all([
            this.store.loadChapterNotes(courseId, ch.id),
            this.store.loadChapterQuestions(courseId, ch.id),
          ]);
          const fullyCached =
            cachedBatches.size === batches.length &&
            exN?.inputHash === chapterInputHash &&
            exQ?.inputHash === chapterInputHash;

          const units = Math.max(1, batches.length);
          totalWorkUnits += units;
          preCachedUnits += fullyCached ? units : cachedBatches.size;

          plans.set(ch.id, {
            kind: 'exercise',
            chapter: ch,
            batches,
            batchHashes,
            cachedBatches,
            chapterInputHash,
            fullyCached,
          });
        } else {
          const segs = [...ch.pdfSegmentIds, ...ch.transcriptSegmentIds]
            .map((id) => segMap.get(id))
            .filter((s): s is Segment => Boolean(s));
          const inputHash = computeChapterInputHash({
            chapter: ch,
            segments: segs,
            providerModel: providers.llm.modelName,
            pureTextMode,
            vlmVerifiedPages,
          });
          const [exN, exQ] = await Promise.all([
            this.store.loadChapterNotes(courseId, ch.id),
            this.store.loadChapterQuestions(courseId, ch.id),
          ]);
          const cached = exN?.inputHash === inputHash && exQ?.inputHash === inputHash;
          totalWorkUnits += 1;
          if (cached) preCachedUnits += 1;
          plans.set(ch.id, { kind: 'lecture', chapter: ch, inputHash, cached });
        }
      }

      genSt.totalUnits = totalWorkUnits;
      genSt.status = 'running';
      genSt.startedAt = genSt.startedAt ?? new Date().toISOString();
      genSt.completedUnits = Math.max(genSt.completedUnits, preCachedUnits);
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
            const res = await generateChapterArtifacts({
              courseId,
              chapter: ch,
              modality: course.modality,
              pureTextMode,
              vlmVerifiedPages,
              sources: effectiveSources,
              segmentMap: segMap,
              llm: providers.llm,
              jsonMode: providers.jsonMode,
              maxOutputTokens: providers.maxOutputTokens,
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
            const art = await extractExerciseBatch({
              courseId,
              chapter: ch,
              batch,
              modality: course.modality,
              pureTextMode,
              vlmVerifiedPages,
              sources: effectiveSources,
              segmentMap: segMap,
              llm: providers.llm,
              jsonMode: providers.jsonMode,
              maxOutputTokens: providers.maxOutputTokens,
              inputHash: batchHash,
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
          const finalChapterHash =
            failedBatchIndices.length > 0
              ? `${plan.chapterInputHash}:partial`
              : plan.chapterInputHash;
          const assembled = assembleExerciseChapter({
            courseId,
            chapter: ch,
            batches: completedBatches,
            totalBatches: plan.batches.length,
            failedBatchIndices,
            batchSize: exerciseBatchSize,
            chapterInputHash: finalChapterHash,
            hashModel: providers.llm.modelName,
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
      const workerCount = Math.min(Math.max(1, providers.concurrency), targetChapters.length);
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
