import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ZodType, ZodTypeDef } from 'zod';
import {
  AnkiCardSchema,
  ChapterExtraQuestionsArtifactSchema,
  ChapterNotesJSONSchema,
  ChapterQuestionsArtifactSchema,
  ChapterSchema,
  CourseSchema,
  ExerciseBatchArtifactSchema,
  JobLogEntrySchema,
  JobSchema,
  ManualPageOverrideSchema,
  MasteryLogRecordSchema,
  SegmentSchema,
  VlmPageArtifactSchema,
  type AnkiCard,
  type Chapter,
  type ChapterExtraQuestionsArtifact,
  type ChapterNotesJSON,
  type ChapterQuestionsArtifact,
  type Course,
  type ExerciseBatchArtifact,
  type ExportFormat,
  type Job,
  type JobLogEntry,
  type ManualPageOverride,
  type MasteryLogRecord,
  type QuestionMasteryEntry,
  type Segment,
  type VlmPageArtifact,
} from '../types/schemas.js';

export const sha256Hex = (input: string | Buffer, len = 64): string =>
  crypto.createHash('sha256').update(input).digest('hex').slice(0, len);

export const newId = (prefix: string): string =>
  `${prefix}_${crypto.randomBytes(6).toString('hex')}`;

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function writeFileAtomic(filePath: string, content: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, content);
  const delays = [20, 40, 80, 140, 200];
  for (let i = 0; i <= delays.length; i++) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && i < delays.length) {
        await new Promise((r) => setTimeout(r, delays[i]!));
        continue;
      }
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}

export const writeJsonAtomic = (filePath: string, data: unknown): Promise<void> =>
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`);

export async function readJsonIfExists<T>(
  filePath: string,
  schema?: ZodType<T, ZodTypeDef, unknown>,
): Promise<T | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
    return schema ? schema.parse(parsed) : (parsed as T);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function appendJsonl(filePath: string, entry: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export async function readJsonl<T>(
  filePath: string,
  schema?: ZodType<T, ZodTypeDef, unknown>,
): Promise<T[]> {
  const raw = await fs.readFile(filePath, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return '';
    throw e;
  });
  const items: T[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      items.push(schema ? schema.parse(parsed) : (parsed as T));
    } catch {
      /* ignore torn line */
    }
  }
  return items;
}

export interface CourseLockInfo {
  bootId: string;
  pid: number;
  jobId: string;
  acquiredAt: string;
  heartbeatAt: string;
}

export class CourseNotesError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'CourseNotesError';
  }
}

export class NotFoundError extends CourseNotesError {
  constructor(message: string) {
    super(message, 404, 'NOT_FOUND');
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends CourseNotesError {
  constructor(message: string) {
    super(message, 400, 'VALIDATION_ERROR');
    this.name = 'ValidationError';
  }
}

export class ReadOnlyCourseError extends CourseNotesError {
  constructor(message: string) {
    super(message, 400, 'READ_ONLY_COURSE');
    this.name = 'ReadOnlyCourseError';
  }
}

export class ReadOnlyDemoError extends CourseNotesError {
  constructor(
    message = '当前为在线只读演示模式，如需导入自己的 PDF 与配置模型 Key，请在本地运行 TraceNote。',
  ) {
    super(message, 403, 'READONLY_DEMO');
    this.name = 'ReadOnlyDemoError';
  }
}

export class CourseLockedError extends CourseNotesError {
  constructor(
    courseId: string,
    readonly existing: CourseLockInfo,
  ) {
    super(
      `课程 ${courseId} 正被任务 ${existing.jobId} 占用（进程 ${existing.pid}）`,
      409,
      'COURSE_LOCKED',
    );
    this.name = 'CourseLockedError';
  }
}

export function isCourseLockStale(
  existing: CourseLockInfo | null,
  callerBootId?: string,
  staleMs = 30_000,
): boolean {
  if (!existing) return true;
  if (callerBootId && existing.bootId === callerBootId) return false;
  const hb = Date.parse(existing.heartbeatAt || existing.acquiredAt);
  return !isPidAlive(existing.pid) || Number.isNaN(hb) || Date.now() - hb > staleMs;
}

const assertSafeId = (id: string, label: string) => {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new ValidationError(`Invalid ${label}: ${id}`);
};

export class FSStore {
  readonly dataDir: string;
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
  }

  ensureBaseDirs = () =>
    fs.mkdir(path.join(this.dataDir, 'courses'), { recursive: true }).then(() => undefined);
  configPath = () => path.join(this.dataDir, 'config.json');
  coursesIndexPath = () => path.join(this.dataDir, 'courses.jsonl');
  jobsIndexPath = () => path.join(this.dataDir, 'jobs.jsonl');

  courseDir(courseId: string): string {
    assertSafeId(courseId, 'courseId');
    return path.join(this.dataDir, 'courses', courseId);
  }

  resolveCourseSubpath(courseId: string, relativePath: string): string {
    const base = this.courseDir(courseId);
    const resolved = path.resolve(base, relativePath);
    if (resolved !== base && !resolved.startsWith(base + path.sep)) {
      throw new ValidationError(`Path traversal blocked: ${relativePath}`);
    }
    return resolved;
  }

  private enqueueWrite<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.writeQueues.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private artifactPath(courseId: string, ...parts: string[]): string {
    return path.join(this.courseDir(courseId), 'artifacts', ...parts);
  }

  async saveCourse(course: Course): Promise<void> {
    const valid = CourseSchema.parse(course);
    await this.enqueueWrite(`course:${valid.id}`, async () => {
      await writeJsonAtomic(path.join(this.courseDir(valid.id), 'course.json'), valid);
    });
    await this.rebuildCoursesIndex();
  }

  loadCourse = (id: string) =>
    readJsonIfExists(path.join(this.courseDir(id), 'course.json'), CourseSchema);

  async deleteCourse(courseId: string): Promise<boolean> {
    const activeLock = await this.getActiveCourseLock(courseId);
    if (activeLock) throw new CourseLockedError(courseId, activeLock);
    const dir = this.courseDir(courseId);
    const exists = await fs.access(dir).then(
      () => true,
      () => false,
    );
    if (!exists) return false;
    await fs.rm(dir, { recursive: true, force: true });
    await Promise.all([this.rebuildCoursesIndex(), this.rebuildJobsIndex()]);
    return true;
  }

  async listCourses(): Promise<Course[]> {
    const hasIndex = await fs.access(this.coursesIndexPath()).then(
      () => true,
      () => false,
    );
    if (!hasIndex) return this.rebuildCoursesIndex();
    const indexed = await readJsonl(this.coursesIndexPath(), CourseSchema);
    return indexed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  rebuildCoursesIndex(): Promise<Course[]> {
    return this.enqueueWrite('index:courses', async () => {
      await this.ensureBaseDirs();
      const root = path.join(this.dataDir, 'courses');
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      const courses: Course[] = [];
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const c = await readJsonIfExists(
          path.join(root, e.name, 'course.json'),
          CourseSchema,
        ).catch(() => null);
        if (c) courses.push(c);
      }
      courses.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      await writeFileAtomic(
        this.coursesIndexPath(),
        courses.map((c) => JSON.stringify(c)).join('\n') + (courses.length ? '\n' : ''),
      );
      return courses;
    });
  }

  async writeRawFile(
    courseId: string,
    filename: string,
    content: Buffer | string,
  ): Promise<string> {
    const rel = path.posix.join('raw', filename.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_'));
    await writeFileAtomic(this.resolveCourseSubpath(courseId, rel), content);
    return rel;
  }

  saveParsedSegments = (cid: string, sid: string, segs: Segment[]) => {
    assertSafeId(sid, 'sourceId');
    return writeJsonAtomic(this.artifactPath(cid, 'parsed', `${sid}.json`), segs);
  };
  loadParsedSegments = async (cid: string, sid: string): Promise<Segment[]> => {
    assertSafeId(sid, 'sourceId');
    return (
      (await readJsonIfExists<Segment[]>(this.artifactPath(cid, 'parsed', `${sid}.json`))) ?? []
    ).map((s) => SegmentSchema.parse(s));
  };
  saveVlmPage = (cid: string, art: VlmPageArtifact) => {
    assertSafeId(art.sourceId, 'sourceId');
    return writeJsonAtomic(
      this.artifactPath(cid, 'vlm', `${art.sourceId}-p${art.page}.json`),
      VlmPageArtifactSchema.parse(art),
    );
  };
  loadVlmPage = (cid: string, sid: string, page: number) => {
    assertSafeId(sid, 'sourceId');
    return readJsonIfExists(
      this.artifactPath(cid, 'vlm', `${sid}-p${page}.json`),
      VlmPageArtifactSchema,
    );
  };
  saveChapters = (cid: string, chs: Chapter[]) =>
    writeJsonAtomic(this.artifactPath(cid, 'chapters.json'), chs);
  loadChapters = async (cid: string): Promise<Chapter[]> =>
    ((await readJsonIfExists<Chapter[]>(this.artifactPath(cid, 'chapters.json'))) ?? []).map((c) =>
      ChapterSchema.parse(c),
    );
  saveChapterNotes = (cid: string, n: ChapterNotesJSON) => {
    assertSafeId(n.chapterId, 'chapterId');
    return writeJsonAtomic(
      this.artifactPath(cid, 'notes', `${n.chapterId}.json`),
      ChapterNotesJSONSchema.parse(n),
    );
  };
  loadChapterNotes = (cid: string, chId: string) => {
    assertSafeId(chId, 'chapterId');
    return readJsonIfExists(
      this.artifactPath(cid, 'notes', `${chId}.json`),
      ChapterNotesJSONSchema,
    );
  };
  saveChapterQuestions = (cid: string, art: ChapterQuestionsArtifact) => {
    assertSafeId(art.chapterId, 'chapterId');
    return writeJsonAtomic(
      this.artifactPath(cid, 'questions', `${art.chapterId}.json`),
      ChapterQuestionsArtifactSchema.parse(art),
    );
  };
  loadChapterQuestions = (cid: string, chId: string) => {
    assertSafeId(chId, 'chapterId');
    return readJsonIfExists(
      this.artifactPath(cid, 'questions', `${chId}.json`),
      ChapterQuestionsArtifactSchema,
    );
  };
  saveChapterExtraQuestions = (cid: string, art: ChapterExtraQuestionsArtifact) => {
    assertSafeId(art.chapterId, 'chapterId');
    return writeJsonAtomic(
      this.artifactPath(cid, 'questions-extra', `${art.chapterId}.json`),
      ChapterExtraQuestionsArtifactSchema.parse(art),
    );
  };
  loadChapterExtraQuestions = (cid: string, chId: string) => {
    assertSafeId(chId, 'chapterId');
    return readJsonIfExists(
      this.artifactPath(cid, 'questions-extra', `${chId}.json`),
      ChapterExtraQuestionsArtifactSchema,
    );
  };
  saveExerciseBatch = (cid: string, art: ExerciseBatchArtifact) => {
    assertSafeId(art.chapterId, 'chapterId');
    const tag = `${art.chapterId}_b${String(art.batchIndex).padStart(2, '0')}`;
    return writeJsonAtomic(
      this.artifactPath(cid, 'exercise-batches', `${tag}.json`),
      ExerciseBatchArtifactSchema.parse(art),
    );
  };
  loadExerciseBatch = (cid: string, chId: string, batchIndex: number) => {
    assertSafeId(chId, 'chapterId');
    const tag = `${chId}_b${String(batchIndex).padStart(2, '0')}`;
    return readJsonIfExists(
      this.artifactPath(cid, 'exercise-batches', `${tag}.json`),
      ExerciseBatchArtifactSchema,
    );
  };
  private exercisePageCachePath = (cid: string, chId: string, batchIndex: number, page: number) => {
    assertSafeId(chId, 'chapterId');
    const tag = `${chId}_b${String(batchIndex).padStart(2, '0')}_p${page}.partial.json`;
    return this.artifactPath(cid, 'exercise-batches', tag);
  };
  saveExerciseSubPageCache = (
    cid: string,
    chId: string,
    batchIndex: number,
    page: number,
    payload: {
      inputHash: string;
      parsed: unknown;
      model: string;
      inputTokens: number;
      outputTokens: number;
      estimatedCost: number;
      currency: string;
      attempts: number;
    },
  ) => writeJsonAtomic(this.exercisePageCachePath(cid, chId, batchIndex, page), payload);
  loadExerciseSubPageCache = <T>(cid: string, chId: string, batchIndex: number, page: number) =>
    readJsonIfExists<T>(this.exercisePageCachePath(cid, chId, batchIndex, page));
  clearExerciseSubPageCache = async (
    cid: string,
    chId: string,
    batchIndex: number,
    pages: number[],
  ) => {
    await Promise.all(
      pages.map((p) =>
        fs
          .rm(this.exercisePageCachePath(cid, chId, batchIndex, p), { force: true })
          .catch(() => {}),
      ),
    );
  };
  saveManualPageOverride = (cid: string, art: ManualPageOverride) => {
    assertSafeId(art.sourceId, 'sourceId');
    return writeJsonAtomic(
      this.artifactPath(cid, 'manual-pages', `${art.sourceId}-p${art.page}.json`),
      ManualPageOverrideSchema.parse(art),
    );
  };
  loadManualPageOverride = (cid: string, sid: string, page: number) => {
    assertSafeId(sid, 'sourceId');
    return readJsonIfExists(
      this.artifactPath(cid, 'manual-pages', `${sid}-p${page}.json`),
      ManualPageOverrideSchema,
    );
  };
  deleteManualPageOverride = (cid: string, sid: string, page: number) => {
    assertSafeId(sid, 'sourceId');
    return fs
      .rm(this.artifactPath(cid, 'manual-pages', `${sid}-p${page}.json`), { force: true })
      .catch(() => undefined);
  };
  async listManualPageOverrides(cid: string, sourceId?: string): Promise<ManualPageOverride[]> {
    if (sourceId) assertSafeId(sourceId, 'sourceId');
    const dir = this.artifactPath(cid, 'manual-pages');
    const files = await fs.readdir(dir).catch(() => []);
    const out: ManualPageOverride[] = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      if (sourceId && !f.startsWith(`${sourceId}-p`)) continue;
      const item = await readJsonIfExists(path.join(dir, f), ManualPageOverrideSchema).catch(
        () => null,
      );
      if (item) out.push(item);
    }
    return out.sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.page - b.page);
  }
  async clearDerivedCourseArtifacts(cid: string): Promise<void> {
    await Promise.all([
      fs
        .rm(this.artifactPath(cid, 'notes'), { recursive: true, force: true })
        .catch(() => undefined),
      fs
        .rm(this.artifactPath(cid, 'questions'), { recursive: true, force: true })
        .catch(() => undefined),
      fs
        .rm(this.artifactPath(cid, 'exercise-batches'), { recursive: true, force: true })
        .catch(() => undefined),
      fs.rm(this.artifactPath(cid, 'anki-cards.json'), { force: true }).catch(() => undefined),
    ]);
  }
  saveAnkiCards = (cid: string, cards: AnkiCard[]) =>
    writeJsonAtomic(
      this.artifactPath(cid, 'anki-cards.json'),
      cards.map((c) => AnkiCardSchema.parse(c)),
    );
  loadAnkiCards = async (cid: string): Promise<AnkiCard[]> =>
    ((await readJsonIfExists<AnkiCard[]>(this.artifactPath(cid, 'anki-cards.json'))) ?? []).map(
      (c) => AnkiCardSchema.parse(c),
    );
  async saveExportFile(
    cid: string,
    format: ExportFormat,
    content: string | Buffer,
  ): Promise<string> {
    const filename =
      format === 'excel-xlsx' ? 'excel.xlsx' : format === 'excel-csv' ? 'excel.csv' : 'anki.csv';
    const p = path.join(this.courseDir(cid), 'exports', filename);
    await writeFileAtomic(p, content);
    return p;
  }
  async saveExportCsv(cid: string, format: ExportFormat, csv: string): Promise<string> {
    return this.saveExportFile(cid, format, csv);
  }
  saveAnkiCsv = (cid: string, csv: string): Promise<string> =>
    this.saveExportFile(cid, 'anki-csv', csv);

  masteryPath = (cid: string) => path.join(this.courseDir(cid), 'mastery.jsonl');

  appendMasteryRecord = (cid: string, record: MasteryLogRecord) =>
    this.enqueueWrite(`mastery:${cid}`, () =>
      appendJsonl(this.masteryPath(cid), MasteryLogRecordSchema.parse(record)),
    );

  async loadCourseMasteryMap(
    cid: string,
    chapterParentMap?: Map<string, string | Set<string> | undefined>,
  ): Promise<{ items: Record<string, QuestionMasteryEntry>; recordCount: number }> {
    const records = await readJsonl(this.masteryPath(cid), MasteryLogRecordSchema);
    const items: Record<string, QuestionMasteryEntry> = {};
    const matchesParent = (chapterId: string, targetParent: string): boolean => {
      const val = chapterParentMap?.get(chapterId);
      if (!val) return false;
      return typeof val === 'string' ? val === targetParent : val.has(targetParent);
    };
    for (const rec of records) {
      if (rec.op === 'set' && rec.entry) {
        items[rec.entry.questionId] = rec.entry;
      } else if (rec.op === 'delete' && rec.questionId) {
        delete items[rec.questionId];
      } else if (rec.op === 'reset_scope') {
        const snapshotIds = rec.chapterIds?.length ? new Set(rec.chapterIds) : null;
        if (!rec.chapterId && !rec.parentTitle && !snapshotIds) {
          for (const k of Object.keys(items)) delete items[k];
        } else {
          for (const [qid, entry] of Object.entries(items)) {
            if (rec.chapterId && entry.chapterId === rec.chapterId) {
              delete items[qid];
            } else if (snapshotIds?.has(entry.chapterId)) {
              delete items[qid];
            } else if (rec.parentTitle && matchesParent(entry.chapterId, rec.parentTitle)) {
              delete items[qid];
            }
          }
        }
      }
    }
    return { items, recordCount: records.length };
  }

  async mutateCourseMastery<T>(
    cid: string,
    fn: (ctx: {
      readRawMap: (chapterParentMap?: Map<string, string | Set<string> | undefined>) => Promise<{
        items: Record<string, QuestionMasteryEntry>;
        recordCount: number;
      }>;
      appendRecord: (record: MasteryLogRecord) => Promise<void>;
      writeCompacted: (items: Record<string, QuestionMasteryEntry>) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    return this.enqueueWrite(`mastery:${cid}`, async () => {
      const readRawMap = (chapterParentMap?: Map<string, string | Set<string> | undefined>) =>
        this.loadCourseMasteryMap(cid, chapterParentMap);
      const appendRecord = (record: MasteryLogRecord) =>
        appendJsonl(this.masteryPath(cid), MasteryLogRecordSchema.parse(record));
      const writeCompacted = async (items: Record<string, QuestionMasteryEntry>) => {
        const lines = Object.values(items).map((entry) =>
          JSON.stringify(
            MasteryLogRecordSchema.parse({
              op: 'set',
              questionId: entry.questionId,
              chapterId: entry.chapterId,
              entry,
              at: entry.updatedAt,
            }),
          ),
        );
        await writeFileAtomic(this.masteryPath(cid), lines.length ? `${lines.join('\n')}\n` : '');
      };
      return fn({ readRawMap, appendRecord, writeCompacted });
    });
  }

  async compactCourseMastery(
    cid: string,
    items: Record<string, QuestionMasteryEntry>,
  ): Promise<void> {
    await this.mutateCourseMastery(cid, async ({ writeCompacted }) => {
      await writeCompacted(items);
    });
  }

  private jobFile = (cid: string, jid: string, ext: string) => {
    assertSafeId(jid, 'jobId');
    return path.join(this.courseDir(cid), 'jobs', `${jid}${ext}`);
  };

  async saveJob(job: Job): Promise<void> {
    const valid = JobSchema.parse(job);
    await this.enqueueWrite(`job:${valid.id}`, async () => {
      await writeJsonAtomic(this.jobFile(valid.courseId, valid.id, '.json'), valid);
    });
    await this.rebuildJobsIndex();
  }

  async loadJob(jobId: string, courseId?: string): Promise<Job | null> {
    if (courseId) return readJsonIfExists(this.jobFile(courseId, jobId, '.json'), JobSchema);
    const indexed = await this.listJobs();
    const hit = indexed.find((j) => j.id === jobId);
    if (hit) return readJsonIfExists(this.jobFile(hit.courseId, jobId, '.json'), JobSchema);
    const scanned = await this.rebuildJobsIndex();
    return scanned.find((j) => j.id === jobId) ?? null;
  }

  async listJobs(courseId?: string): Promise<Job[]> {
    const hasIndex = await fs.access(this.jobsIndexPath()).then(
      () => true,
      () => false,
    );
    const all = hasIndex
      ? (await readJsonl(this.jobsIndexPath(), JobSchema)).sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt),
        )
      : await this.rebuildJobsIndex();
    return courseId ? all.filter((j) => j.courseId === courseId) : all;
  }

  rebuildJobsIndex(): Promise<Job[]> {
    return this.enqueueWrite('index:jobs', async () => {
      await this.ensureBaseDirs();
      const root = path.join(this.dataDir, 'courses');
      const cDirs = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      const jobs: Job[] = [];
      for (const d of cDirs) {
        if (!d.isDirectory()) continue;
        const jDir = path.join(root, d.name, 'jobs');
        for (const f of await fs.readdir(jDir).catch(() => [])) {
          if (!f.endsWith('.json')) continue;
          const j = await readJsonIfExists(path.join(jDir, f), JobSchema).catch(() => null);
          if (j) jobs.push(j);
        }
      }
      jobs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      await writeFileAtomic(
        this.jobsIndexPath(),
        jobs.map((j) => JSON.stringify(j)).join('\n') + (jobs.length ? '\n' : ''),
      );
      return jobs;
    });
  }

  appendJobLog = (cid: string, jid: string, entry: JobLogEntry) =>
    appendJsonl(this.jobFile(cid, jid, '.log.jsonl'), JobLogEntrySchema.parse(entry));
  readJobLogs = async (cid: string, jid: string, limit = 100): Promise<JobLogEntry[]> => {
    const logs = await readJsonl(this.jobFile(cid, jid, '.log.jsonl'), JobLogEntrySchema);
    return limit > 0 ? logs.slice(-limit) : logs;
  };
  writeCancelSignal = (cid: string, jid: string) =>
    writeFileAtomic(this.jobFile(cid, jid, '.cancel'), new Date().toISOString());
  hasCancelSignal = (cid: string, jid: string) =>
    fs.access(this.jobFile(cid, jid, '.cancel')).then(
      () => true,
      () => false,
    );
  clearCancelSignal = (cid: string, jid: string) =>
    fs.rm(this.jobFile(cid, jid, '.cancel'), { force: true }).catch(() => undefined);

  readCourseLock = (courseId: string): Promise<CourseLockInfo | null> =>
    readJsonIfExists<CourseLockInfo>(path.join(this.courseDir(courseId), '.lock')).catch(
      () => null,
    );

  async getActiveCourseLock(courseId: string, staleMs = 30_000): Promise<CourseLockInfo | null> {
    const ex = await this.readCourseLock(courseId);
    return ex && !isCourseLockStale(ex, undefined, staleMs) ? ex : null;
  }

  async acquireCourseLock(courseId: string, info: CourseLockInfo, staleMs = 30_000): Promise<void> {
    const lp = path.join(this.courseDir(courseId), '.lock');
    await fs.mkdir(path.dirname(lp), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const h = await fs.open(lp, 'wx');
        try {
          await h.writeFile(JSON.stringify(info), 'utf8');
        } finally {
          await h.close();
        }
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        const ex = await this.readCourseLock(courseId);
        if (ex && !isCourseLockStale(ex, info.bootId, staleMs)) {
          throw new CourseLockedError(courseId, ex);
        }
        await fs.rm(lp, { force: true }).catch(() => undefined);
      }
    }
    const existing = await this.readCourseLock(courseId);
    if (existing) throw new CourseLockedError(courseId, existing);
    throw new Error(`Unable to acquire lock for course ${courseId}`);
  }

  touchCourseLock = (cid: string, info: CourseLockInfo) =>
    writeJsonAtomic(path.join(this.courseDir(cid), '.lock'), {
      ...info,
      heartbeatAt: new Date().toISOString(),
    });

  async releaseCourseLock(cid: string, bootId: string): Promise<void> {
    const lp = path.join(this.courseDir(cid), '.lock');
    const ex = await this.readCourseLock(cid);
    if (ex?.bootId === bootId) await fs.rm(lp, { force: true }).catch(() => undefined);
  }

  /** Acquire exclusive course lock with automatic 5s heartbeat renewal; always released in finally. */
  async withCourseLock<T>(
    cid: string,
    opTag: string,
    fn: () => Promise<T>,
    staleMs = 30_000,
  ): Promise<T> {
    const bootId = crypto.randomUUID();
    const now = new Date().toISOString();
    const info: CourseLockInfo = {
      bootId,
      pid: process.pid,
      jobId: opTag,
      acquiredAt: now,
      heartbeatAt: now,
    };
    await this.acquireCourseLock(cid, info, staleMs);
    const hb = setInterval(() => {
      this.touchCourseLock(cid, info).catch(() => undefined);
    }, 5_000);
    hb.unref();
    try {
      return await fn();
    } finally {
      clearInterval(hb);
      await this.releaseCourseLock(cid, bootId);
    }
  }
}
