import crypto from 'node:crypto';
import { PdftoppmMissingError, renderPdfPageToPng } from '../parsers/pdf-vlm.js';
import { buildAnkiCards, exportCardsToAnkiCsv } from '../pipeline/anki-builder.js';
import { computeChapterInputHash, generateChapterArtifacts } from '../pipeline/chapter-generator.js';
import { selectTrialChapters } from '../pipeline/estimator.js';
import { deduplicateQuestions } from '../pipeline/question-deduper.js';
import { createProviders } from '../providers/factory.js';
import type { MockProviderOptions } from '../providers/mock-provider.js';
import { ConfigStore } from '../storage/config-store.js';
import { FSStore, newId, sha256Hex } from '../storage/fs-store.js';
import { SCAN_PAGE_WARNING_TEXT, SCHEMA_VERSION } from '../types/constants.js';
import type { BuildMode, Chapter, ChapterNotesJSON, Course, Job, JobStage, JobStageState, Question, Segment } from '../types/schemas.js';

export interface StartBuildOptions {
  mode?: BuildMode; maxChapters?: number; maxPages?: number;
  useMock?: boolean; mockVlm?: boolean; mockOptions?: MockProviderOptions;
  awaitCompletion?: boolean;
}

export interface ResumeBuildOptions {
  useMock?: boolean; mockVlm?: boolean; mockOptions?: MockProviderOptions; awaitCompletion?: boolean;
}

class JobCancelledError extends Error {
  constructor() { super('任务已被取消'); this.name = 'JobCancelledError'; }
}

const STAGE_WEIGHTS: Record<string, number> = { vlm_ocr: 20, generate_chapters: 70, build_anki: 10 };

function calcProgress(stages: JobStageState[]): number {
  let pct = 0;
  for (const s of stages) {
    const w = STAGE_WEIGHTS[s.stage] ?? 0;
    if (s.status === 'completed' || s.status === 'skipped') pct += w;
    else if (s.status === 'running' && s.totalUnits > 0) pct += (w * s.completedUnits) / s.totalUnits;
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
    if (!course) throw new Error(`课程不存在：${courseId}`);
    if (course.isDemo) throw new Error('内置示例课为只读体验课程，不可发起重新构建。请新建课程导入你的资料。');

    let chapters = await this.store.loadChapters(courseId);
    if (!chapters.length) {
      course = await this.onNeedIngest(courseId);
      chapters = await this.store.loadChapters(courseId);
    }
    if (!chapters.length) throw new Error(`课程 ${courseId} 未解析出任何章节。`);

    const mode: BuildMode = options.mode ?? 'full';
    const targets = mode === 'trial'
      ? selectTrialChapters(chapters, { maxChapters: options.maxChapters ?? 1, maxPages: options.maxPages })
      : chapters;

    const now = new Date().toISOString();
    const job: Job = {
      id: newId('job'), courseId, type: 'build', mode, useMock: Boolean(options.useMock),
      trialConfig: mode === 'trial' ? { maxChapters: options.maxChapters ?? 1, maxPages: options.maxPages } : undefined,
      targetChapterIds: targets.map((c) => c.id),
      status: 'queued', currentStage: 'vlm_ocr', progressPercent: 0,
      stages: [
        { stage: 'vlm_ocr', status: 'pending', totalUnits: 0, completedUnits: 0 },
        { stage: 'generate_chapters', status: 'pending', totalUnits: 0, completedUnits: 0 },
        { stage: 'build_anki', status: 'pending', totalUnits: 1, completedUnits: 0 },
      ],
      failedUnits: [], bootId: this.bootId, heartbeatAt: now, createdAt: now, updatedAt: now,
    };

    await this.store.clearCancelSignal(courseId, job.id);
    await this.store.saveJob(job);
    await this.store.saveCourse({ ...course, latestJobId: job.id, updatedAt: now });
    return this.launch(job, options);
  }

  async resumeJob(jobId: string, options: ResumeBuildOptions = {}): Promise<Job> {
    const job = await this.store.loadJob(jobId);
    if (!job) throw new Error(`任务不存在：${jobId}`);
    if (job.status === 'completed') return job;
    const inflight = this.running.get(jobId);
    if (inflight) return options.awaitCompletion === false ? job : inflight;

    await this.store.clearCancelSignal(job.courseId, job.id);
    const now = new Date().toISOString();
    const updated: Job = { ...job, status: 'queued', failedUnits: [], bootId: this.bootId, heartbeatAt: now, updatedAt: now, finishedAt: undefined };
    await this.store.saveJob(updated);
    return this.launch(updated, { ...options, useMock: options.useMock ?? job.useMock });
  }

  retryJob = (jobId: string, options?: ResumeBuildOptions) => this.resumeJob(jobId, options);

  private launch(job: Job, options: ResumeBuildOptions): Promise<Job> {
    const promise = this.execute(job.id, job.courseId, options);
    this.running.set(job.id, promise);
    promise.finally(() => this.running.delete(job.id));
    return options.awaitCompletion === false ? Promise.resolve(job) : promise;
  }

  async cancelJob(jobId: string): Promise<Job> {
    const job = await this.store.loadJob(jobId);
    if (!job) throw new Error(`任务不存在：${jobId}`);
    await this.store.writeCancelSignal(job.courseId, job.id);
    const ctrl = this.activeCtrls.get(jobId);
    ctrl?.abort(new JobCancelledError());

    if (!ctrl || job.status === 'queued' || job.status === 'interrupted') {
      const now = new Date().toISOString();
      const cancelled: Job = { ...job, status: 'cancelled', updatedAt: now, finishedAt: now };
      await this.store.saveJob(cancelled);
      await this.store.appendJobLog(job.courseId, job.id, { at: now, level: 'warn', message: '任务已取消，已完成产物保留。' });
      return cancelled;
    }
    return this.running.get(jobId)!.catch(async () => (await this.store.loadJob(jobId, job.courseId)) ?? job);
  }

  async resumeInterruptedJobs(options: ResumeBuildOptions & { autoResume?: boolean } = {}): Promise<Job[]> {
    const interrupted: Job[] = [];
    for (const job of await this.store.listJobs()) {
      if (job.type !== 'build' || (job.status !== 'running' && job.status !== 'interrupted')) continue;
      if (job.status === 'running' && job.bootId === this.bootId) continue;
      const now = new Date().toISOString();
      const marked: Job = { ...job, status: 'interrupted', updatedAt: now };
      await this.store.saveJob(marked);
      await this.store.appendJobLog(job.courseId, job.id, { at: now, level: 'warn', message: `检测到进程中断（原 bootId=${job.bootId ?? 'unknown'}），准备断点续跑。` });
      interrupted.push(marked);
    }
    if (options.autoResume === false) return interrupted;

    const resumed: Job[] = [];
    for (const j of interrupted) {
      resumed.push(await this.resumeJob(j.id, { ...options, useMock: options.useMock ?? j.useMock, awaitCompletion: options.awaitCompletion ?? false }));
    }
    return resumed;
  }

  private async execute(jobId: string, courseId: string, options: ResumeBuildOptions): Promise<Job> {
    const job = await this.store.loadJob(jobId, courseId);
    if (!job) throw new Error(`任务不存在：${jobId}`);
    const ctrl = new AbortController();
    this.activeCtrls.set(jobId, ctrl);
    const lockInfo = { bootId: this.bootId, pid: process.pid, jobId, acquiredAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() };

    const log = (level: 'info' | 'warn' | 'error', message: string, stage?: JobStage) =>
      this.store.appendJobLog(courseId, jobId, { at: new Date().toISOString(), level, stage, message });
    const checkCancel = async () => {
      if (ctrl.signal.aborted || (await this.store.hasCancelSignal(courseId, jobId))) throw new JobCancelledError();
    };
    const save = async () => {
      job.progressPercent = calcProgress(job.stages);
      job.heartbeatAt = new Date().toISOString();
      job.updatedAt = job.heartbeatAt;
      await this.store.saveJob(job);
    };
    const stageOf = (s: JobStage): JobStageState => {
      let st = job.stages.find((x) => x.stage === s);
      if (!st) { st = { stage: s, status: 'pending', totalUnits: 0, completedUnits: 0 }; job.stages.push(st); }
      return st;
    };

    await this.store.acquireCourseLock(courseId, lockInfo);
    const hb = setInterval(() => { this.store.touchCourseLock(courseId, lockInfo).catch(() => undefined); }, 5_000);
    hb.unref();

    try {
      const course = await this.store.loadCourse(courseId);
      if (!course) throw new Error(`课程不存在：${courseId}`);
      const allChapters = await this.store.loadChapters(courseId);
      const targetChapters = allChapters.filter((c) => job.targetChapterIds.includes(c.id));
      const config = await this.configStore.load();
      const providers = createProviders(config, { useMock: options.useMock ?? job.useMock, mockVlm: options.mockVlm, mockOptions: options.mockOptions });
      const pureTextMode = providers.vlm === null;

      job.status = 'running';
      job.bootId = this.bootId;
      await save();
      await this.store.saveCourse({ ...course, status: 'building', latestJobId: job.id, updatedAt: new Date().toISOString() });

      const segMap = new Map<string, Segment>();
      for (const src of course.sources) {
        for (const s of await this.store.loadParsedSegments(courseId, src.id)) segMap.set(s.id, s);
      }

      // Stage 1: VLM OCR
      job.currentStage = 'vlm_ocr';
      const vlmSt = stageOf('vlm_ocr');
      const vlmTargets: Array<{ sourceId: string; page: number; seg: Segment; sha256: string; pdfPath: string }> = [];
      for (const ch of targetChapters) {
        const src = course.sources.find((s) => s.id === ch.pdfSourceId);
        if (!src) continue;
        const pdfPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
        for (const sid of ch.pdfSegmentIds) {
          const seg = segMap.get(sid);
          if (seg?.page && seg.pageKind && seg.pageKind !== 'text') vlmTargets.push({ sourceId: src.id, page: seg.page, seg, sha256: src.sha256, pdfPath });
        }
      }
      vlmSt.totalUnits = vlmTargets.length;
      if (!providers.vlm || !vlmTargets.length) {
        vlmSt.status = 'skipped'; vlmSt.completedUnits = 0; vlmSt.finishedAt = new Date().toISOString();
        if (!providers.vlm && vlmTargets.length) {
          const scans = vlmTargets.filter((t) => t.seg.pageKind === 'scanned').map((t) => `p${t.page}`);
          await log('warn', `纯文本模式跳过 ${vlmTargets.length} 页 VLM${scans.length ? `（扫描页 ${scans.join(', ')}：${SCAN_PAGE_WARNING_TEXT}）` : ''}。`, 'vlm_ocr');
        }
      } else {
        vlmSt.status = 'running'; vlmSt.startedAt = new Date().toISOString(); vlmSt.completedUnits = 0;
        await save();
        for (const t of vlmTargets) {
          await checkCancel();
          const unitKey = `vlm:${t.sourceId}:p${t.page}`;
          const hash = sha256Hex(`${t.sha256}:p${t.page}:${providers.vlm.modelName}:${SCHEMA_VERSION}`, 16);
          const cached = await this.store.loadVlmPage(courseId, t.sourceId, t.page);
          if (cached?.inputHash === hash) {
            t.seg.text = t.seg.text.trim() ? `${t.seg.text}\n\n[VLM 识图]\n${cached.text}` : cached.text;
            vlmSt.completedUnits++; await save(); continue;
          }
          try {
            const png = await renderPdfPageToPng(t.pdfPath, t.page, { binaryPath: config.pdftoppmPath, signal: ctrl.signal });
            const ocr = await providers.vlm.ocrPage({ pngBuffer: png, page: t.page, sourceId: t.sourceId, signal: ctrl.signal });
            await this.store.saveVlmPage(courseId, { schemaVersion: SCHEMA_VERSION, inputHash: hash, sourceId: t.sourceId, page: t.page, providerModel: ocr.model, text: ocr.text, createdAt: new Date().toISOString() });
            t.seg.text = t.seg.text.trim() ? `${t.seg.text}\n\n[VLM 识图]\n${ocr.text}` : ocr.text;
            vlmSt.completedUnits++;
          } catch (err) {
            if (err instanceof JobCancelledError || ctrl.signal.aborted) throw new JobCancelledError();
            const msg = err instanceof PdftoppmMissingError ? err.message : String(err);
            job.failedUnits.push({ unitKey, stage: 'vlm_ocr', error: msg });
            await log('warn', `VLM 跳过 ${unitKey}：${msg}`, 'vlm_ocr');
          }
          await save();
        }
        vlmSt.status = 'completed'; vlmSt.finishedAt = new Date().toISOString();
      }
      await save();

      // Stage 2: Single-call Chapter Notes + Questions (product-as-truth resume)
      job.currentStage = 'generate_chapters';
      const genSt = stageOf('generate_chapters');
      genSt.status = 'running'; genSt.totalUnits = targetChapters.length; genSt.completedUnits = 0; genSt.startedAt = new Date().toISOString();
      await save();

      const runChapter = async (ch: Chapter) => {
        await checkCancel();
        const segs = [...ch.pdfSegmentIds, ...ch.transcriptSegmentIds].map((id) => segMap.get(id)).filter((s): s is Segment => Boolean(s));
        const inputHash = computeChapterInputHash({ chapter: ch, segments: segs, providerModel: providers.llm.modelName, pureTextMode });
        const [exN, exQ] = await Promise.all([this.store.loadChapterNotes(courseId, ch.id), this.store.loadChapterQuestions(courseId, ch.id)]);
        if (exN?.inputHash === inputHash && exQ?.inputHash === inputHash) {
          genSt.completedUnits++;
          await log('info', `跳过已完成章节 ${ch.id}（复用已落盘产物）`, 'generate_chapters');
          await save(); return;
        }
        try {
          const res = await generateChapterArtifacts({
            courseId, chapter: ch, modality: course.modality, pureTextMode, sources: course.sources,
            segmentMap: segMap, llm: providers.llm, jsonMode: providers.jsonMode,
            maxOutputTokens: providers.maxOutputTokens, inputHash, signal: ctrl.signal,
          });
          await this.store.saveChapterNotes(courseId, res.notes);
          await this.store.saveChapterQuestions(courseId, res.questionsArtifact);
          genSt.completedUnits++;
          await log('info', `完成章节 ${ch.id}：公式 ${res.notes.formulas.length}，补充 ${res.notes.supplements.length}，题库 ${res.questionsArtifact.questions.length}`, 'generate_chapters');
        } catch (err) {
          if (err instanceof JobCancelledError || ctrl.signal.aborted) throw new JobCancelledError();
          job.failedUnits.push({ unitKey: `chapter:${ch.id}`, stage: 'generate_chapters', error: String(err) });
          await log('error', `章节 ${ch.id} 失败：${String(err)}`, 'generate_chapters');
        }
        await save();
      };

      let cursor = 0;
      const worker = async () => {
        while (cursor < targetChapters.length) {
          await checkCancel();
          const ch = targetChapters[cursor++];
          if (ch) await runChapter(ch);
        }
      };
      await Promise.all(Array.from({ length: Math.min(Math.max(1, providers.concurrency), targetChapters.length) }, worker));

      const chFails = job.failedUnits.filter((u) => u.stage === 'generate_chapters');
      genSt.status = chFails.length ? 'failed' : 'completed'; genSt.finishedAt = new Date().toISOString();
      await save();

      // Stage 3: Deduplicate Questions & Build Anki CSV
      await checkCancel();
      job.currentStage = 'build_anki';
      const ankiSt = stageOf('build_anki');
      ankiSt.status = 'running'; ankiSt.totalUnits = 1; ankiSt.startedAt = new Date().toISOString();
      await save();

      const allNotes: ChapterNotesJSON[] = [], rawQs: Question[] = [];
      for (const ch of allChapters) {
        const n = await this.store.loadChapterNotes(courseId, ch.id); if (n) allNotes.push(n);
        const q = await this.store.loadChapterQuestions(courseId, ch.id); if (q) rawQs.push(...q.questions);
      }
      const dedupedQs = deduplicateQuestions(rawQs);
      const cards = buildAnkiCards({ courseId, notesList: allNotes, questions: dedupedQs });
      await this.store.saveAnkiCards(courseId, cards);
      await this.store.saveAnkiCsv(courseId, exportCardsToAnkiCsv(cards, course.title));

      ankiSt.completedUnits = 1; ankiSt.status = 'completed'; ankiSt.finishedAt = new Date().toISOString();
      const now = new Date().toISOString();
      job.status = chFails.length ? 'failed' : 'completed';
      job.finishedAt = now;
      await save();

      const status: Course['status'] = allNotes.length >= allChapters.length && !chFails.length ? 'ready' : allNotes.length ? 'partial' : 'failed';
      await this.store.saveCourse({
        ...course, status, latestJobId: job.id, updatedAt: now,
        stats: { chapterCount: allChapters.length, completedChapterCount: allNotes.length, questionCount: dedupedQs.length, ankiCardCount: cards.length },
      });
      await log('info', `构建结束：${allNotes.length}/${allChapters.length} 章，${dedupedQs.length} 题，${cards.length} 卡。`, 'build_anki');
      return job;
    } catch (err) {
      const now = new Date().toISOString();
      job.status = err instanceof JobCancelledError || ctrl.signal.aborted ? 'cancelled' : 'failed';
      job.finishedAt = now;
      if (job.status === 'failed') { const st = stageOf(job.currentStage); st.status = 'failed'; st.error = String(err); }
      await save();
      await log(job.status === 'cancelled' ? 'warn' : 'error', job.status === 'cancelled' ? '任务已取消，已完成产物保留。' : `任务失败：${String(err)}`);
      return job;
    } finally {
      clearInterval(hb);
      this.activeCtrls.delete(jobId);
      await this.store.releaseCourseLock(courseId, this.bootId);
    }
  }
}
