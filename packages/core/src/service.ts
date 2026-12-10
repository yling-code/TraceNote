import fs from 'node:fs/promises';
import path from 'node:path';
import { seedDemoCourseIfNeeded } from './demo/seed-demo.js';
import { JobEngine, type ResumeBuildOptions, type StartBuildOptions } from './engine/job-engine.js';
import { parsePdfFile } from './parsers/pdf-parser.js';
import { checkPdftoppmAvailable } from './parsers/pdf-vlm.js';
import { parseTextContent } from './parsers/text-parser.js';
import { alignChaptersWithTranscripts } from './pipeline/aligner.js';
import { exportCardsToAnkiCsv } from './pipeline/anki-builder.js';
import { computeChapterInputHash } from './pipeline/chapter-generator.js';
import { chapterizeCourse } from './pipeline/chapterer.js';
import { estimateCourseCost, type EstimateOptions } from './pipeline/estimator.js';
import { deduplicateQuestions } from './pipeline/question-deduper.js';
import { ConfigStore, resolveEffectiveLlm, resolveEffectiveVlm } from './storage/config-store.js';
import { resolveDefaultDataDir } from './storage/env.js';
import { FSStore, NotFoundError, ValidationError, newId, sha256Hex } from './storage/fs-store.js';
import { PDFTOPPM_MISSING_HINT } from './types/constants.js';
import type {
  AnkiCard,
  AppConfig,
  Capabilities,
  Chapter,
  ChapterNotesJSON,
  CostEstimate,
  Course,
  CourseModality,
  Job,
  JobLogEntry,
  Question,
  ScanPageWarning,
  Segment,
  Source,
  SourceKind,
} from './types/schemas.js';

export interface CourseNotesServiceOptions {
  dataDir?: string;
}
export interface CreateSourceFileInput {
  name: string;
  kind?: SourceKind;
  buffer?: Buffer;
  content?: string;
  filePath?: string;
}
export interface CreateCourseInput {
  title: string;
  description?: string;
  files?: CreateSourceFileInput[];
  pastedText?: string;
  pastedTextName?: string;
}
export interface ChapterSummary extends Chapter {
  notesStatus: 'ready' | 'pending';
}
export interface CourseOverview {
  course: Course;
  chapters: ChapterSummary[];
  questionCount: number;
  ankiCardCount: number;
}
export interface ChapterDetail {
  chapter: Chapter;
  notes: ChapterNotesJSON | null;
  questions: Question[];
  ankiCards: AnkiCard[];
  pdfSegments: Segment[];
  transcriptSegments: Segment[];
}
export interface IngestResult {
  course: Course;
  chapters: Chapter[];
  estimate: CostEstimate;
}
export interface AnkiExportResult {
  filename: string;
  csv: string;
  cardCount: number;
  outputPath?: string;
}

function inferKind(name: string, explicit?: SourceKind): SourceKind {
  if (explicit) return explicit;
  const ext = path.extname(name).toLowerCase();
  return ext === '.pdf'
    ? 'pdf'
    : ext === '.srt'
      ? 'srt'
      : ext === '.vtt'
        ? 'vtt'
        : ext === '.md' || ext === '.markdown'
          ? 'md'
          : 'txt';
}

function modalityOf(sources: Source[]): CourseModality {
  const hasPdf = sources.some((s) => s.kind === 'pdf');
  const hasTxt = sources.some((s) => s.kind !== 'pdf');
  return hasPdf && hasTxt ? 'mixed' : hasPdf ? 'pdf_only' : 'transcript_only';
}

export class CourseNotesService {
  readonly store: FSStore;
  readonly configStore: ConfigStore;
  readonly jobEngine: JobEngine;

  constructor(options: CourseNotesServiceOptions = {}) {
    this.store = new FSStore(resolveDefaultDataDir(options.dataDir));
    this.configStore = new ConfigStore(this.store);
    this.jobEngine = new JobEngine(
      this.store,
      this.configStore,
      async (cid) => (await this.ingestCourse(cid)).course,
    );
  }

  getConfig = (): Promise<AppConfig> => this.configStore.load();
  getMaskedConfig = async (): Promise<AppConfig> =>
    this.configStore.mask(await this.configStore.load());
  saveConfig = async (patch: Partial<AppConfig>): Promise<AppConfig> =>
    this.configStore.mask(await this.configStore.save(patch));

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

  ensureDemoCourse = (): Promise<Course> => seedDemoCourseIfNeeded(this.store);
  listCourses = (): Promise<Course[]> => this.store.listCourses();
  getCourse = (courseId: string): Promise<Course | null> => this.store.loadCourse(courseId);
  deleteCourse = (courseId: string): Promise<boolean> => this.store.deleteCourse(courseId);

  async createCourse(input: CreateCourseInput): Promise<Course> {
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
      throw new ValidationError('请至少上传 1 份 PDF、字幕/文本文件，或粘贴逐字稿文本');
    }

    await this.store.ensureBaseDirs();
    const courseId = newId('crs');
    const now = new Date().toISOString();
    const sources: Source[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const kind = inferKind(f.name, f.kind);
      const buf =
        f.buffer ??
        (f.content !== undefined
          ? Buffer.from(f.content, 'utf8')
          : f.filePath
            ? await fs.readFile(f.filePath)
            : null);
      if (!buf) throw new ValidationError(`输入文件 ${f.name} 缺少内容`);
      const relativePath = await this.store.writeRawFile(
        courseId,
        `${String(i + 1).padStart(2, '0')}_${f.name}`,
        buf,
      );
      sources.push({
        id: newId(kind === 'pdf' ? 'src_pdf' : 'src_txt'),
        courseId,
        order: i,
        kind,
        name: f.name,
        relativePath,
        byteSize: buf.length,
        sha256: sha256Hex(buf),
        charCount: 0,
        createdAt: now,
      });
    }

    const course: Course = {
      id: courseId,
      title,
      description: input.description?.trim() || undefined,
      isDemo: false,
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

  async ingestCourse(courseId: string, options?: EstimateOptions): Promise<IngestResult> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const config = await this.configStore.load();
    const hasVlm = resolveEffectiveVlm(config) !== null;

    const updatedSources: Source[] = [];
    const allWarnings: ScanPageWarning[] = [];
    const segsBySource = new Map<string, Segment[]>();
    for (const src of [...course.sources].sort((a, b) => a.order - b.order)) {
      const fullPath = this.store.resolveCourseSubpath(courseId, src.relativePath);
      if (src.kind === 'pdf') {
        const p = await parsePdfFile(fullPath, src.id, src.name, hasVlm);
        await this.store.saveParsedSegments(courseId, src.id, p.segments);
        segsBySource.set(src.id, p.segments);
        allWarnings.push(...p.warnings);
        updatedSources.push({
          ...src,
          pageCount: p.pageCount,
          pages: p.pages,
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

    const chapters = alignChaptersWithTranscripts({
      chapters: chapterizeCourse({
        courseId,
        sources: updatedSources,
        segmentsBySource: segsBySource,
        scanWarnings: allWarnings,
      }),
      sources: updatedSources,
      segmentsBySource: segsBySource,
    });
    await this.store.saveChapters(courseId, chapters);

    const preservedStatus: Course['status'] =
      course.status === 'ready' || course.status === 'partial' || course.status === 'failed'
        ? course.status
        : 'estimated';

    const pre: Course = {
      ...course,
      modality: modalityOf(updatedSources),
      status: preservedStatus,
      sources: updatedSources,
      scanWarnings: allWarnings,
      stats: { ...course.stats, chapterCount: chapters.length },
      updatedAt: new Date().toISOString(),
    };
    const estimate = estimateCourseCost(pre, chapters, config, options);
    const finalCourse: Course = { ...pre, estimate };
    await this.store.saveCourse(finalCourse);
    return { course: finalCourse, chapters, estimate };
  }

  async estimateCourse(courseId: string, options?: EstimateOptions): Promise<CostEstimate> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const chapters = await this.store.loadChapters(courseId);
    if (!chapters.length) return (await this.ingestCourse(courseId, options)).estimate;
    const estimate = estimateCourseCost(course, chapters, await this.configStore.load(), options);
    await this.store.saveCourse({ ...course, estimate, updatedAt: new Date().toISOString() });
    return estimate;
  }

  async getCourseOverview(courseId: string): Promise<CourseOverview | null> {
    const course = await this.store.loadCourse(courseId);
    if (!course) return null;
    const [rawChapters, config] = await Promise.all([
      this.store.loadChapters(courseId),
      this.configStore.load(),
    ]);

    const segMap = new Map<string, Segment>();
    const vlmVerifiedPages = new Set<string>();
    const pureTextMode = resolveEffectiveVlm(config) === null;
    if (!course.isDemo) {
      for (const src of course.sources) {
        for (const s of await this.store.loadParsedSegments(courseId, src.id)) segMap.set(s.id, s);
        for (const p of src.pages ?? []) {
          if (p.ocrStatus === 'vlm_done') vlmVerifiedPages.add(`${src.id}:${p.page}`);
        }
      }
    }

    const chapters: ChapterSummary[] = await Promise.all(
      rawChapters.map(async (ch) => {
        const notes = await this.store.loadChapterNotes(courseId, ch.id);
        if (!notes) return { ...ch, notesStatus: 'pending' as const };
        if (course.isDemo || notes.providerModel === 'skipped-unreadable-scan') {
          return { ...ch, notesStatus: 'ready' as const };
        }
        const segs = [...ch.pdfSegmentIds, ...ch.transcriptSegmentIds]
          .map((id) => segMap.get(id))
          .filter((s): s is Segment => Boolean(s));
        // Enrich cached VLM text when computing current hash so VLM-backed chapters match cleanly
        const hydrated = await Promise.all(
          segs.map(async (s) => {
            if (
              s.kind === 'pdf_page' &&
              s.page &&
              vlmVerifiedPages.has(`${s.sourceId}:${s.page}`)
            ) {
              const vlm = await this.store.loadVlmPage(courseId, s.sourceId, s.page);
              if (vlm) {
                return {
                  ...s,
                  text: s.text.trim() ? `${s.text}\n\n[VLM 识图]\n${vlm.text}` : vlm.text,
                };
              }
            }
            return s;
          }),
        );
        const expectedHash = computeChapterInputHash({
          chapter: ch,
          segments: hydrated,
          providerModel: notes.providerModel,
          pureTextMode,
          vlmVerifiedPages,
        });
        return {
          ...ch,
          notesStatus: notes.inputHash === expectedHash ? ('ready' as const) : ('pending' as const),
        };
      }),
    );

    const [questions, cards] = await Promise.all([
      this.getCourseQuestions(courseId),
      this.store.loadAnkiCards(courseId),
    ]);
    return { course, chapters, questionCount: questions.length, ankiCardCount: cards.length };
  }

  async getChapterDetail(courseId: string, chapterId: string): Promise<ChapterDetail | null> {
    const [course, chapters] = await Promise.all([
      this.store.loadCourse(courseId),
      this.store.loadChapters(courseId),
    ]);
    const chapter = chapters.find((c) => c.id === chapterId);
    if (!chapter) return null;

    // Load segments from ALL transcript/text sources so multi-source chapters never drop segments
    const textSourceIds = (course?.sources ?? []).filter((s) => s.kind !== 'pdf').map((s) => s.id);
    if (chapter.transcriptSourceId && !textSourceIds.includes(chapter.transcriptSourceId)) {
      textSourceIds.push(chapter.transcriptSourceId);
    }

    const [notes, qArt, allCards, pdfAll, trChunks] = await Promise.all([
      this.store.loadChapterNotes(courseId, chapterId),
      this.store.loadChapterQuestions(courseId, chapterId),
      this.store.loadAnkiCards(courseId),
      chapter.pdfSourceId
        ? this.store.loadParsedSegments(courseId, chapter.pdfSourceId)
        : Promise.resolve([]),
      Promise.all(textSourceIds.map((sid) => this.store.loadParsedSegments(courseId, sid))),
    ]);

    const pdfSet = new Set(chapter.pdfSegmentIds);
    const trSet = new Set(chapter.transcriptSegmentIds);
    return {
      chapter,
      notes,
      questions: qArt?.questions ?? [],
      ankiCards: allCards.filter((c) => c.chapterId === chapterId),
      pdfSegments: pdfAll.filter((s) => pdfSet.has(s.id)),
      transcriptSegments: trChunks.flat().filter((s) => trSet.has(s.id)),
    };
  }

  async getSourceSegments(
    courseId: string,
    sourceId: string,
    opts?: { offset?: number; limit?: number },
  ): Promise<{ total: number; segments: Segment[] }> {
    const all = await this.store.loadParsedSegments(courseId, sourceId);
    const offset = Math.max(0, opts?.offset ?? 0);
    return {
      total: all.length,
      segments: all.slice(
        offset,
        offset + (opts?.limit && opts.limit > 0 ? opts.limit : all.length),
      ),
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

  async getCourseQuestions(courseId: string, chapterId?: string): Promise<Question[]> {
    const chs = (await this.store.loadChapters(courseId)).filter(
      (c) => !chapterId || c.id === chapterId,
    );
    const all: Question[] = [];
    for (const ch of chs) {
      const art = await this.store.loadChapterQuestions(courseId, ch.id);
      if (art) all.push(...art.questions);
    }
    return deduplicateQuestions(all);
  }

  async getCourseAnkiCards(courseId: string, chapterId?: string): Promise<AnkiCard[]> {
    const cards = await this.store.loadAnkiCards(courseId);
    return chapterId ? cards.filter((c) => c.chapterId === chapterId) : cards;
  }

  startBuildJob = (cid: string, opts?: StartBuildOptions): Promise<Job> =>
    this.jobEngine.startBuildJob(cid, opts);
  getJob = (jid: string, cid?: string): Promise<Job | null> => this.store.loadJob(jid, cid);
  getJobLogs = async (jid: string, cid?: string, limit = 100): Promise<JobLogEntry[]> => {
    const job = await this.store.loadJob(jid, cid);
    return job ? this.store.readJobLogs(job.courseId, job.id, limit) : [];
  };
  listJobs = (cid?: string): Promise<Job[]> => this.store.listJobs(cid);
  cancelJob = (jid: string): Promise<Job> => this.jobEngine.cancelJob(jid);
  retryJob = (jid: string, opts?: ResumeBuildOptions): Promise<Job> =>
    this.jobEngine.retryJob(jid, opts);
  resumeJob = (jid: string, opts?: ResumeBuildOptions): Promise<Job> =>
    this.jobEngine.resumeJob(jid, opts);
  resumeInterruptedJobs = (opts?: ResumeBuildOptions & { autoResume?: boolean }): Promise<Job[]> =>
    this.jobEngine.resumeInterruptedJobs(opts);

  async exportAnkiCsv(
    courseId: string,
    opts?: { chapterId?: string; writeFile?: boolean },
  ): Promise<AnkiExportResult> {
    const course = await this.store.loadCourse(courseId);
    if (!course) throw new NotFoundError(`课程不存在：${courseId}`);
    const cards = await this.getCourseAnkiCards(courseId, opts?.chapterId);
    if (!cards.length) {
      throw new ValidationError(`课程 ${courseId} 尚无已生成的 Anki 卡片，请先完成构建。`);
    }

    const csv = exportCardsToAnkiCsv(
      cards,
      opts?.chapterId ? `${course.title}::${opts.chapterId}` : course.title,
    );
    const safe = course.title.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40) || courseId;
    const filename = opts?.chapterId ? `${safe}_${opts.chapterId}_anki.csv` : `${safe}_anki.csv`;
    const outputPath =
      opts?.writeFile !== false && !opts?.chapterId
        ? await this.store.saveAnkiCsv(courseId, csv)
        : undefined;
    return { filename, csv, cardCount: cards.length, outputPath };
  }
}
