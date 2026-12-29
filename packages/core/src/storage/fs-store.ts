import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ZodType, ZodTypeDef } from 'zod';
import { SCHEMA_VERSION } from '../types/constants.js';
import {
  AnkiCardSchema,
  ChapterExtraQuestionsArtifactSchema,
  ChapterNotesJSONSchema,
  ChapterQuestionsArtifactSchema,
  ChapterSchema,
  CourseSchema,
  ExamLogRecordSchema,
  ExamPaperSchema,
  ExamSessionRecordSchema,
  ExerciseBatchArtifactSchema,
  JobLogEntrySchema,
  JobSchema,
  ManualPageOverrideSchema,
  MasteryLogRecordSchema,
  QuestionOverridesArtifactSchema,
  SegmentSchema,
  StudyActivityEventSchema,
  VlmPageArtifactSchema,
  type AnkiCard,
  type Chapter,
  type ChapterExtraQuestionsArtifact,
  type ChapterNotesJSON,
  type ChapterQuestionsArtifact,
  type Course,
  type ExamLogRecord,
  type ExamPaper,
  type ExamSessionRecord,
  type ExerciseBatchArtifact,
  type ExportFormat,
  type Job,
  type JobLogEntry,
  type ManualPageOverride,
  type MasteryLogRecord,
  type Question,
  type QuestionMasteryEntry,
  type QuestionOverrideEntry,
  type Segment,
  type StudyActivityEvent,
  type VlmPageArtifact,
} from '../types/schemas.js';
import type { LenientMasteryLogRecord } from '../utils/study-analytics.js';
import { parseStrictIsoTimestampMs } from '../utils/spaced-repetition.js';
import { resolveQuestionAnswerStatus } from '../utils/diagram-utils.js';

export const sha256Hex = (input: string | Buffer, len = 64): string =>
  crypto.createHash('sha256').update(input).digest('hex').slice(0, len);

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(
    `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00.000Z`,
  );
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Normalize legacy ISO-like timestamps into strict offset-bearing ISO strings accepted by activity schema. */
function normalizeLegacyActivityIso(raw?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})(?=$|[T\s])/.exec(trimmed);
  if (dateMatch) {
    if (!isRealCalendarDate(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]))) {
      return null;
    }
  }

  const shapeCheck = (iso: string): string | null =>
    StudyActivityEventSchema.shape.at.safeParse(iso).success ? iso : null;

  const strictMs = parseStrictIsoTimestampMs(trimmed);
  if (strictMs !== null) {
    return shapeCheck(new Date(strictMs).toISOString());
  }

  if (dateMatch && trimmed.length === 10) {
    const ms = Date.parse(`${trimmed}T12:00:00.000Z`);
    return Number.isFinite(ms) ? shapeCheck(new Date(ms).toISOString()) : null;
  }

  const localLike = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(trimmed);
  if (localLike) {
    const ms = Date.parse(`${localLike[1]}T${localLike[2]}Z`);
    return Number.isFinite(ms) ? shapeCheck(new Date(ms).toISOString()) : null;
  }

  if (dateMatch && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const withT = trimmed.replace(/^(\d{4}-\d{2}-\d{2})[T\s]/, '$1T');
    const ms = Date.parse(withT);
    return Number.isFinite(ms) ? shapeCheck(new Date(ms).toISOString()) : null;
  }

  return null;
}

export function buildExamStudyActivityEvent(exam: ExamSessionRecord): StudyActivityEvent | null {
  if (!(exam.answeredCount > 0 || exam.masterySynced)) return null;
  const at =
    normalizeLegacyActivityIso(exam.submittedAt) ?? normalizeLegacyActivityIso(exam.startedAt);
  if (!at) return null;

  const rawId = `act_exam_${exam.id}`;
  const id = rawId.length <= 160 ? rawId : `act_exam_${sha256Hex(exam.id, 24)}`;
  const answeredQIds = exam.results
    .filter((r) => r.outcome !== 'unanswered' && r.outcome !== 'pending_review')
    .map((r) => r.questionId)
    .slice(0, 200);
  const qIds = answeredQIds.length ? answeredQIds : (exam.syncedQuestionIds ?? []).slice(0, 200);

  const checked = StudyActivityEventSchema.safeParse({
    id,
    kind: 'exam',
    at,
    examId: exam.id,
    count: Math.max(0, Math.floor(exam.answeredCount ?? 0)),
    ...(qIds.length > 0 ? { questionIds: qIds } : {}),
  });
  return checked.success ? checked.data : null;
}

/** Compute SHA-256 hex digest and exact byte size of a file via streaming (O(1) RAM for 200MB+ PDFs). */
export async function sha256File(filePath: string): Promise<{ sha256: string; byteSize: number }> {
  const hash = crypto.createHash('sha256');
  let byteSize = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      byteSize += buf.length;
      hash.update(buf);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return { sha256: hash.digest('hex'), byteSize };
}

export const SAFE_QUESTION_IMAGE_ID_RE =
  /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,80}\.(?:png|jpg|jpeg|webp|gif)$/;

export const SAFE_SLIDE_IMAGE_ID_RE = SAFE_QUESTION_IMAGE_ID_RE;

export function assertSafeQuestionImageId(imageId: string): void {
  if (!SAFE_QUESTION_IMAGE_ID_RE.test(imageId)) {
    throw new ValidationError(`非法图片 ID：${imageId}`);
  }
}

export function assertSafeSlideImageId(imageId: string): void {
  if (!SAFE_SLIDE_IMAGE_ID_RE.test(imageId)) {
    throw new ValidationError(`非法课件图片 ID：${imageId}`);
  }
}

/** Deterministic course list comparator: active before archived, pinned before unpinned, newest first. */
export function compareCoursesForList(a: Course, b: Course): number {
  const archDiff = (a.archived ? 1 : 0) - (b.archived ? 1 : 0);
  if (archDiff !== 0) return archDiff;
  const pinDiff = (a.pinned ? 0 : 1) - (b.pinned ? 0 : 1);
  if (pinDiff !== 0) return pinDiff;
  return b.updatedAt.localeCompare(a.updatedAt);
}

export function buildQuestionOverrideHashIndex(
  overrides: Record<string, QuestionOverrideEntry>,
): Map<string, QuestionOverrideEntry> {
  const map = new Map<string, QuestionOverrideEntry>();
  for (const ov of Object.values(overrides)) {
    if (!ov.dedupeHash) continue;
    const prev = map.get(ov.dedupeHash);
    if (!prev || ov.updatedAt > prev.updatedAt) {
      map.set(ov.dedupeHash, ov);
    }
  }
  return map;
}

/** Merge persistent question override onto a base question while preserving `id` & `dedupeHash` untouched. */
export function applyQuestionOverride(
  q: Question,
  overrides: Record<string, QuestionOverrideEntry>,
  hashIndex?: Map<string, QuestionOverrideEntry>,
): Question {
  const direct = overrides[q.id];
  const directMatches =
    direct && (!direct.dedupeHash || !q.dedupeHash || direct.dedupeHash === q.dedupeHash);
  const ov = directMatches
    ? direct
    : q.dedupeHash
      ? (hashIndex ?? buildQuestionOverrideHashIndex(overrides)).get(q.dedupeHash)
      : undefined;
  if (!ov) {
    const status = resolveQuestionAnswerStatus(q);
    return q.answerStatus === status ? q : { ...q, answerStatus: status };
  }
  const mergedAnswer = ov.answer !== undefined ? ov.answer : q.answer;
  const mergedExplanation = ov.explanation !== undefined ? ov.explanation : q.explanation;
  const mergedDiagram =
    ov.diagram === null ? undefined : ov.diagram !== undefined ? ov.diagram : q.diagram;
  const mergedAnswerInferred =
    ov.answerInferred !== undefined ? ov.answerInferred : q.answerInferred;
  const mergedStatus =
    ov.answerStatus ??
    resolveQuestionAnswerStatus({
      answerStatus: q.answerStatus,
      answerInferred: mergedAnswerInferred,
      answer: mergedAnswer,
    });
  const mergedHidden = ov.hidden !== undefined ? ov.hidden : q.hidden;
  return {
    ...q,
    answer: mergedAnswer,
    explanation: mergedExplanation,
    diagram: mergedDiagram,
    answerInferred: mergedAnswerInferred,
    answerStatus: mergedStatus,
    confidence: ov.confidence ?? q.confidence,
    solvedBy: ov.solvedBy ?? q.solvedBy,
    userNote: ov.userNote !== undefined ? ov.userNote : q.userNote,
    userImageIds: ov.userImageIds !== undefined ? ov.userImageIds : q.userImageIds,
    stemImageIds: ov.stemImageIds !== undefined ? ov.stemImageIds : q.stemImageIds,
    ...(mergedHidden !== undefined ? { hidden: mergedHidden } : {}),
  };
}

export function applyQuestionOverrides(
  questions: Question[],
  overrides: Record<string, QuestionOverrideEntry>,
): Question[] {
  const hashIndex = buildQuestionOverrideHashIndex(overrides);
  return questions.map((q) => applyQuestionOverride(q, overrides, hashIndex));
}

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

async function ensureTrailingNewlineBeforeAppend(filePath: string): Promise<string> {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile() || st.size === 0) return '';
    const fh = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(1);
      const { bytesRead } = await fh.read(buf, 0, 1, st.size - 1);
      if (bytesRead === 1 && buf[0] !== 0x0a) {
        return '\n';
      }
    } finally {
      await fh.close();
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
  return '';
}

export async function appendJsonl(filePath: string, entry: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const prefix = await ensureTrailingNewlineBeforeAppend(filePath);
  await fs.appendFile(filePath, `${prefix}${JSON.stringify(entry)}\n`, 'utf8');
}

export async function appendJsonlBatch(filePath: string, entries: unknown[]): Promise<void> {
  if (entries.length === 0) return;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const prefix = await ensureTrailingNewlineBeforeAppend(filePath);
  const payload = entries.map((e) => JSON.stringify(e)).join('\n');
  await fs.appendFile(filePath, `${prefix}${payload}\n`, 'utf8');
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
  let skipped = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      items.push(schema ? schema.parse(parsed) : (parsed as T));
    } catch {
      skipped++;
    }
  }
  if (skipped > 0) {
    console.warn(
      `[TraceNote] readJsonl skipped ${skipped} corrupted line(s) in ${path.basename(filePath)}`,
    );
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

export class UpstreamProviderError extends CourseNotesError {
  constructor(
    message: string,
    readonly retryable = false,
    readonly upstreamStatus?: number,
  ) {
    super(message, 502, 'UPSTREAM_PROVIDER_ERROR');
    this.name = 'UpstreamProviderError';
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

const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

/**
 * Sanitize an uploaded filename safely across Windows/macOS/Linux (P3-5):
 * - Strips any directory path components and illegal characters
 * - Neutralizes leading/trailing dots & spaces
 * - Prefixes Windows reserved device names (`CON`, `NUL`, `PRN`, `AUX`, `COM1`-`COM9`, `LPT1`-`LPT9`)
 */
export function sanitizeRawFilename(filename: string): string {
  const base = (filename.replace(/\\/g, '/').split('/').pop() ?? '').trim().replace(/[. ]+$/, '');
  let cleaned = base
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_')
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/, '');
  if (!cleaned) cleaned = 'file';

  const dotIdx = cleaned.indexOf('.');
  const firstSegment = dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned;
  if (WINDOWS_RESERVED_NAME_RE.test(firstSegment)) {
    cleaned = `_${cleaned}`;
  }

  if (cleaned.length > 160) {
    const ext = path.posix.extname(cleaned).slice(0, 16);
    const stem = cleaned.slice(0, Math.max(1, 160 - ext.length));
    cleaned = `${stem}${ext}`;
  }
  return cleaned;
}

interface ShortFileLockInfo {
  token: string;
  pid: number;
  acquiredAt: string;
}

async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  opts?: { staleMs?: number; timeoutMs?: number },
): Promise<T> {
  const staleMs = opts?.staleMs ?? 15_000;
  const timeoutMs = opts?.timeoutMs ?? 10_000;
  const token = crypto.randomUUID();
  const deadline = Date.now() + timeoutMs;
  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  let acquired = false;
  let attempt = 0;
  while (!acquired) {
    try {
      const h = await fs.open(lockPath, 'wx');
      try {
        const info: ShortFileLockInfo = {
          token,
          pid: process.pid,
          acquiredAt: new Date().toISOString(),
        };
        await h.writeFile(JSON.stringify(info), 'utf8');
      } finally {
        await h.close();
      }
      acquired = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const existing = await readJsonIfExists<ShortFileLockInfo>(lockPath).catch(() => null);
      const acquiredMs = existing ? Date.parse(existing.acquiredAt) : Number.NaN;
      const isStale =
        !existing ||
        !isPidAlive(existing.pid) ||
        Number.isNaN(acquiredMs) ||
        Date.now() - acquiredMs > staleMs;
      if (isStale) {
        await fs.rm(lockPath, { force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`等待文件锁超时：${path.basename(lockPath)}`);
      }
      attempt++;
      const backoff = Math.min(80, 15 * attempt) + Math.floor(Math.random() * 15);
      await new Promise((r) => setTimeout(r, backoff));
    }
  }

  try {
    return await fn();
  } finally {
    const current = await readJsonIfExists<ShortFileLockInfo>(lockPath).catch(() => null);
    if (!current || current.token === token) {
      await fs.rm(lockPath, { force: true }).catch(() => undefined);
    }
  }
}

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
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.writeQueues.set(key, settled);
    void settled.finally(() => {
      if (this.writeQueues.get(key) === settled) {
        this.writeQueues.delete(key);
      }
    });
    return run;
  }

  /**
   * Serialize all config & demo-course lifecycle mutations across both in-process async tasks
   * (`enqueueWrite('config')`) and cross-process writers (`config.json.lock`).
   */
  withConfigLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueueWrite('config', () => withFileLock(`${this.configPath()}.lock`, fn));
  }

  /** Exposed for tests verifying writeQueues cleans up idle keys without unbounded growth (P3-2). */
  getActiveWriteQueueSize(): number {
    return this.writeQueues.size;
  }

  private artifactPath(courseId: string, ...parts: string[]): string {
    return path.join(this.courseDir(courseId), 'artifacts', ...parts);
  }

  courseFilePath = (cid: string) => path.join(this.courseDir(cid), 'course.json');
  chaptersPath = (cid: string) => this.artifactPath(cid, 'chapters.json');
  vlmPagePath = (cid: string, sid: string, page: number) => {
    assertSafeId(sid, 'sourceId');
    return this.artifactPath(cid, 'vlm', `${sid}-p${page}.json`);
  };
  chapterNotesPath = (cid: string, chId: string) => {
    assertSafeId(chId, 'chapterId');
    return this.artifactPath(cid, 'notes', `${chId}.json`);
  };
  chapterQuestionsPath = (cid: string, chId: string) => {
    assertSafeId(chId, 'chapterId');
    return this.artifactPath(cid, 'questions', `${chId}.json`);
  };
  chapterExtraQuestionsPath = (cid: string, chId: string) => {
    assertSafeId(chId, 'chapterId');
    return this.artifactPath(cid, 'questions-extra', `${chId}.json`);
  };
  exerciseBatchPath = (cid: string, chId: string, batchIndex: number) => {
    assertSafeId(chId, 'chapterId');
    const tag = `${chId}_b${String(batchIndex).padStart(2, '0')}`;
    return this.artifactPath(cid, 'exercise-batches', `${tag}.json`);
  };
  ankiCardsPath = (cid: string) => this.artifactPath(cid, 'anki-cards.json');
  ankiCsvPath = (cid: string) => path.join(this.courseDir(cid), 'exports', 'anki.csv');
  bridgePartsDir = (cid: string) => this.artifactPath(cid, 'bridge-parts');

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
    return indexed.sort(compareCoursesForList);
  }

  rebuildCoursesIndex(): Promise<Course[]> {
    return this.enqueueWrite('index:courses', async () => {
      await this.ensureBaseDirs();
      const root = path.join(this.dataDir, 'courses');
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      const courses: Course[] = [];
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;
        const c = await readJsonIfExists(
          path.join(root, e.name, 'course.json'),
          CourseSchema,
        ).catch(() => null);
        if (c) courses.push(c);
      }
      courses.sort(compareCoursesForList);
      await writeFileAtomic(
        this.coursesIndexPath(),
        courses.map((c) => JSON.stringify(c)).join('\n') + (courses.length ? '\n' : ''),
      );
      return courses;
    });
  }

  /** Sweep orphaned `.importing_*` / `.imp_*` bundle staging directories left behind by abrupt crashes. */
  async cleanupStaleImportingDirs(maxAgeMs = 6 * 60 * 60 * 1000): Promise<number> {
    const root = path.join(this.dataDir, 'courses');
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const now = Date.now();
    let removed = 0;
    for (const e of entries) {
      if (!e.isDirectory() || (!e.name.startsWith('.importing_') && !e.name.startsWith('.imp_'))) {
        continue;
      }
      const fullPath = path.join(root, e.name);
      try {
        const st = await fs.stat(fullPath);
        if (now - st.mtimeMs >= maxAgeMs) {
          await fs.rm(fullPath, { recursive: true, force: true });
          removed++;
        }
      } catch {
        /* ignore concurrent removal */
      }
    }
    return removed;
  }

  private async allocateRawRelativePath(
    courseId: string,
    filename: string,
    allowOverwrite = false,
  ): Promise<{ rel: string; destPath: string }> {
    const safeName = sanitizeRawFilename(filename);
    const baseRel = path.posix.join('raw', safeName);
    const baseDest = this.resolveCourseSubpath(courseId, baseRel);
    if (allowOverwrite) {
      return { rel: baseRel, destPath: baseDest };
    }
    const exists = async (p: string) =>
      fs.access(p).then(
        () => true,
        () => false,
      );
    if (!(await exists(baseDest))) {
      return { rel: baseRel, destPath: baseDest };
    }
    const ext = path.posix.extname(safeName);
    const stem = ext ? safeName.slice(0, -ext.length) : safeName;
    for (let seq = 2; seq <= 1000; seq++) {
      const candidateName = `${stem}_${seq}${ext}`;
      const rel = path.posix.join('raw', candidateName);
      const destPath = this.resolveCourseSubpath(courseId, rel);
      if (!(await exists(destPath))) {
        return { rel, destPath };
      }
    }
    const fallbackName = `${stem}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const rel = path.posix.join('raw', fallbackName);
    return { rel, destPath: this.resolveCourseSubpath(courseId, rel) };
  }

  async writeRawFile(
    courseId: string,
    filename: string,
    content: Buffer | string,
    opts?: { allowOverwrite?: boolean },
  ): Promise<string> {
    return this.enqueueWrite(`raw:${courseId}`, async () => {
      const { rel, destPath } = await this.allocateRawRelativePath(
        courseId,
        filename,
        opts?.allowOverwrite ?? false,
      );
      await writeFileAtomic(destPath, content);
      return rel;
    });
  }

  /**
   * Stream-import a file on disk into `raw/` without buffering it in memory.
   * When `opts.move` is true, moves via O(1) rename on the same drive and transparently
   * falls back to streaming copy + unlink on cross-device (EXDEV) volumes.
   * Prevents collisions across distinct filenames that sanitize identically and avoids Windows reserved names (P3-5).
   */
  async importRawFileFromPath(
    courseId: string,
    filename: string,
    srcPath: string,
    opts?: { move?: boolean; byteSize?: number; sha256?: string; allowOverwrite?: boolean },
  ): Promise<{ relativePath: string; byteSize: number; sha256: string }> {
    return this.enqueueWrite(`raw:${courseId}`, async () => {
      const { rel, destPath } = await this.allocateRawRelativePath(
        courseId,
        filename,
        opts?.allowOverwrite ?? false,
      );
      await fs.mkdir(path.dirname(destPath), { recursive: true });

      let byteSize = opts?.byteSize;
      let sha256 = opts?.sha256;
      if (byteSize === undefined || !sha256) {
        const stats = await sha256File(srcPath);
        byteSize = stats.byteSize;
        sha256 = stats.sha256;
      }

      if (opts?.move) {
        try {
          await fs.rename(srcPath, destPath);
          return { relativePath: rel, byteSize, sha256 };
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES') {
            throw err;
          }
        }
      }

      const tmpDest = `${destPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      try {
        await pipeline(createReadStream(srcPath), createWriteStream(tmpDest));
        await fs.rename(tmpDest, destPath);
      } catch (err) {
        await fs.rm(tmpDest, { force: true }).catch(() => undefined);
        throw err;
      }
      if (opts?.move) {
        await fs.rm(srcPath, { force: true }).catch(() => undefined);
      }
      return { relativePath: rel, byteSize, sha256 };
    });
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
  questionOverridesPath = (cid: string) => this.artifactPath(cid, 'question-overrides.json');

  async loadQuestionOverrides(cid: string): Promise<Record<string, QuestionOverrideEntry>> {
    const art = await readJsonIfExists(
      this.questionOverridesPath(cid),
      QuestionOverridesArtifactSchema,
    );
    return art?.overrides ?? {};
  }

  async mutateQuestionOverrides<T>(
    cid: string,
    fn: (overrides: Record<string, QuestionOverrideEntry>) => Promise<T> | T,
    opts?: { afterCommit?: () => Promise<void> },
  ): Promise<T> {
    const targetPath = this.questionOverridesPath(cid);
    const lockPath = `${targetPath}.lock`;
    return this.enqueueWrite(`question-overrides:${cid}`, () =>
      withFileLock(lockPath, async () => {
        const existing = await this.loadQuestionOverrides(cid);
        const copy: Record<string, QuestionOverrideEntry> = { ...existing };
        const result = await fn(copy);
        const art = QuestionOverridesArtifactSchema.parse({
          schemaVersion: SCHEMA_VERSION,
          courseId: cid,
          updatedAt: new Date().toISOString(),
          overrides: copy,
        });
        await writeJsonAtomic(targetPath, art);
        // Runs while still holding the overrides write queue + file lock (after the new overrides are durable on disk).
        if (opts?.afterCommit) await opts.afterCommit();
        return result;
      }),
    );
  }

  resolveQuestionImagePath(cid: string, imageId: string): string {
    assertSafeQuestionImageId(imageId);
    return this.resolveCourseSubpath(cid, path.posix.join('artifacts', 'question-images', imageId));
  }

  slideMediaDir(cid: string, sourceId: string): string {
    assertSafeId(sourceId, 'sourceId');
    return this.resolveCourseSubpath(cid, path.posix.join('artifacts', 'slide-media', sourceId));
  }

  resolveSlideMediaPath(cid: string, sourceId: string, imageId: string): string {
    assertSafeId(sourceId, 'sourceId');
    assertSafeSlideImageId(imageId);
    return this.resolveCourseSubpath(
      cid,
      path.posix.join('artifacts', 'slide-media', sourceId, imageId),
    );
  }

  async saveQuestionImage(cid: string, imageId: string, bytes: Buffer): Promise<string> {
    const fullPath = this.resolveQuestionImagePath(cid, imageId);
    await writeFileAtomic(fullPath, bytes);
    return fullPath;
  }

  async deleteQuestionImage(cid: string, imageId: string): Promise<void> {
    const fullPath = this.resolveQuestionImagePath(cid, imageId);
    await fs.rm(fullPath, { force: true });
  }

  async saveExportFile(
    cid: string,
    format: ExportFormat,
    content: string | Buffer,
  ): Promise<string> {
    const filename =
      format === 'excel-xlsx'
        ? 'excel.xlsx'
        : format === 'excel-csv'
          ? 'excel.csv'
          : format === 'notes_md'
            ? 'notes.md'
            : format === 'mistakes_md'
              ? 'mistakes.md'
              : 'anki.csv';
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
  examsPath = (cid: string) => path.join(this.courseDir(cid), 'exams.jsonl');
  studyActivityPath = (cid: string) => path.join(this.courseDir(cid), 'study-activity.jsonl');
  examPapersPath = (cid: string) => path.join(this.courseDir(cid), 'exam-papers.json');

  appendMasteryRecord = (cid: string, record: MasteryLogRecord) =>
    this.enqueueWrite(`mastery:${cid}`, () =>
      appendJsonl(this.masteryPath(cid), MasteryLogRecordSchema.parse(record)),
    );

  loadMasteryLogRecords = (cid: string): Promise<MasteryLogRecord[]> =>
    readJsonl(this.masteryPath(cid), MasteryLogRecordSchema);

  /**
   * Lenient raw reader for legacy `mastery.jsonl` rows where `at` or `entry.updatedAt`
   * may be missing or non-offset, allowing study-analytics fallback chains to recover dates.
   */
  loadRawMasteryLogRecordsLenient = async (cid: string): Promise<LenientMasteryLogRecord[]> => {
    const raw = await fs
      .readFile(this.masteryPath(cid), 'utf8')
      .catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return '';
        throw e;
      });
    const out: LenientMasteryLogRecord[] = [];
    let skipped = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line) as unknown;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          out.push(obj as LenientMasteryLogRecord);
        } else {
          skipped++;
        }
      } catch {
        skipped++;
      }
    }
    if (skipped > 0) {
      console.warn(
        `[TraceNote] loadRawMasteryLogRecordsLenient skipped ${skipped} corrupted line(s) in mastery.jsonl`,
      );
    }
    return out;
  };

  loadStudyActivityEvents = (cid: string): Promise<StudyActivityEvent[]> =>
    readJsonl(this.studyActivityPath(cid), StudyActivityEventSchema);

  appendStudyActivityEvent = (cid: string, event: StudyActivityEvent): Promise<void> =>
    this.appendStudyActivityEvents(cid, [event]);

  async appendStudyActivityEvents(cid: string, events: StudyActivityEvent[]): Promise<void> {
    if (events.length === 0) return;
    const validated = events.map((ev) => StudyActivityEventSchema.parse(ev));
    const targetPath = this.studyActivityPath(cid);
    const lockPath = `${targetPath}.lock`;
    await this.enqueueWrite(`activity:${cid}`, () =>
      withFileLock(lockPath, async () => {
        await appendJsonlBatch(targetPath, validated);
      }),
    );
  }

  /**
   * Ensure historical `mastery.jsonl` practice events are preserved in `study-activity.jsonl`
   * before first activity write or before `mastery.jsonl` compaction overwrites old lines.
   */
  async ensureStudyActivityBackfilledFromMastery(cid: string): Promise<void> {
    const actPath = this.studyActivityPath(cid);
    const exists = await fs
      .stat(actPath)
      .then((s) => s.isFile() && s.size > 0)
      .catch(() => false);
    if (exists) return;

    const [rawMastery, examRecords] = await Promise.all([
      this.loadRawMasteryLogRecordsLenient(cid),
      this.loadCourseExamRecords(cid),
    ]);
    const migrated: StudyActivityEvent[] = [];

    for (const exam of examRecords) {
      const ev = buildExamStudyActivityEvent(exam);
      if (ev) migrated.push(ev);
    }

    const syncedExamRefsByQid = new Map<string, Array<{ examId: string; submittedMs: number }>>();
    for (const exam of examRecords) {
      if (!exam.masterySynced) continue;
      const submittedMs = parseStrictIsoTimestampMs(exam.submittedAt);
      if (submittedMs === null) continue;
      const qids = exam.syncedQuestionIds?.length
        ? exam.syncedQuestionIds
        : exam.results
            .filter((r) => r.outcome !== 'unanswered' && r.outcome !== 'pending_review')
            .map((r) => r.questionId);
      for (const qid of new Set(qids)) {
        const list = syncedExamRefsByQid.get(qid) ?? [];
        list.push({ examId: exam.id, submittedMs });
        syncedExamRefsByQid.set(qid, list);
      }
    }

    let idx = 0;
    for (const rec of rawMastery) {
      if (rec.op !== 'set' && rec.op !== undefined) continue;
      if (rec.metaOnly) continue;
      let atIso: string | null = null;
      for (const cand of [rec.at, rec.entry?.lastReviewedAt, rec.entry?.updatedAt]) {
        atIso = normalizeLegacyActivityIso(cand);
        if (atIso) break;
      }
      if (!atIso) continue;
      const atMs = Date.parse(atIso);
      const questionId = rec.questionId ?? rec.entry?.questionId;

      let linkedExamId =
        typeof rec.sourceExamId === 'string' && rec.sourceExamId.trim()
          ? rec.sourceExamId.trim()
          : undefined;
      if (!linkedExamId && questionId) {
        const candidates = syncedExamRefsByQid.get(questionId) ?? [];
        let best: { examId: string; submittedMs: number } | null = null;
        for (const cand of candidates) {
          if (Math.abs(cand.submittedMs - atMs) > 10_000) continue;
          if (!best || Math.abs(cand.submittedMs - atMs) < Math.abs(best.submittedMs - atMs)) {
            best = cand;
          }
        }
        if (best) linkedExamId = best.examId;
      }

      const seq = ++idx;
      const parsed = StudyActivityEventSchema.safeParse({
        id: `act_mig_${seq}_${sha256Hex(`${questionId ?? ''}:${atIso}:${seq}`, 10)}`,
        kind: 'practice',
        at: atIso,
        ...(questionId ? { questionId } : {}),
        ...(rec.chapterId || rec.entry?.chapterId
          ? { chapterId: rec.chapterId ?? rec.entry?.chapterId }
          : {}),
        count: 1,
        ...(linkedExamId ? { sourceExamId: linkedExamId } : {}),
        ...(rec.entry?.status === 'mastered' ||
        rec.entry?.status === 'review' ||
        rec.entry?.status === 'wrong'
          ? { status: rec.entry.status }
          : {}),
      });
      if (parsed.success) migrated.push(parsed.data);
    }
    if (migrated.length > 0) {
      await this.appendStudyActivityEvents(cid, migrated);
    }
  }

  async saveIssuedExamPaper(cid: string, paper: ExamPaper): Promise<void> {
    const valid = ExamPaperSchema.parse(paper);
    const targetPath = this.examPapersPath(cid);
    const lockPath = `${targetPath}.lock`;
    await this.enqueueWrite(`exam-papers:${cid}`, () =>
      withFileLock(lockPath, async () => {
        const existing = await this.loadIssuedExamPaperMapUnlocked(targetPath);
        existing[valid.id] = valid;
        // Keep bounded ring buffer of 100 most recent issued papers
        const entries = Object.values(existing)
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
          .slice(0, 100);
        const trimmed: Record<string, ExamPaper> = {};
        for (const p of entries) trimmed[p.id] = p;
        await writeJsonAtomic(targetPath, trimmed);
      }),
    );
  }

  private async loadIssuedExamPaperMapUnlocked(
    targetPath: string,
  ): Promise<Record<string, ExamPaper>> {
    try {
      const raw = await fs.readFile(targetPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Record<string, ExamPaper> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        const checked = ExamPaperSchema.safeParse(v);
        if (checked.success) out[k] = checked.data;
      }
      return out;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      return {};
    }
  }

  async loadIssuedExamPaper(cid: string, paperId: string): Promise<ExamPaper | null> {
    if (!paperId?.trim()) return null;
    const map = await this.loadIssuedExamPaperMapUnlocked(this.examPapersPath(cid));
    return map[paperId.trim()] ?? null;
  }

  loadExamLogRecords = (cid: string): Promise<ExamLogRecord[]> =>
    readJsonl(this.examsPath(cid), ExamLogRecordSchema);

  async loadCourseExamRecords(cid: string): Promise<ExamSessionRecord[]> {
    const logs = await this.loadExamLogRecords(cid);
    const active = new Map<string, ExamSessionRecord>();
    for (const rec of logs) {
      if (rec.op === 'add' && rec.record) {
        active.set(rec.record.id, rec.record);
      } else if (rec.op === 'delete' && rec.examId) {
        active.delete(rec.examId);
      }
    }
    return [...active.values()].sort(
      (a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt) || b.id.localeCompare(a.id),
    );
  }

  async appendExamRecord(cid: string, record: ExamSessionRecord): Promise<ExamSessionRecord> {
    const valid = ExamSessionRecordSchema.parse(record);
    const targetPath = this.examsPath(cid);
    const lockPath = `${targetPath}.lock`;
    await this.enqueueWrite(`exams:${cid}`, () =>
      withFileLock(lockPath, async () => {
        await appendJsonl(
          targetPath,
          ExamLogRecordSchema.parse({
            op: 'add',
            examId: valid.id,
            record: valid,
            at: valid.submittedAt,
          }),
        );
      }),
    );
    return valid;
  }

  async deleteExamRecord(cid: string, examId: string): Promise<boolean> {
    assertSafeId(examId, 'examId');
    const targetPath = this.examsPath(cid);
    const lockPath = `${targetPath}.lock`;
    return this.enqueueWrite(`exams:${cid}`, () =>
      withFileLock(lockPath, async () => {
        const logs = await this.loadExamLogRecords(cid);
        const active = new Map<string, ExamSessionRecord>();
        for (const rec of logs) {
          if (rec.op === 'add' && rec.record) active.set(rec.record.id, rec.record);
          else if (rec.op === 'delete' && rec.examId) active.delete(rec.examId);
        }
        if (!active.has(examId)) return false;
        active.delete(examId);
        const now = new Date().toISOString();
        const deletedCount = logs.filter((l) => l.op === 'delete').length + 1;
        if (active.size === 0 || deletedCount >= 50) {
          const lines = [...active.values()].map((r) =>
            JSON.stringify(
              ExamLogRecordSchema.parse({
                op: 'add',
                examId: r.id,
                record: r,
                at: r.submittedAt,
              }),
            ),
          );
          await writeFileAtomic(targetPath, lines.length ? `${lines.join('\n')}\n` : '');
        } else {
          await appendJsonl(
            targetPath,
            ExamLogRecordSchema.parse({
              op: 'delete',
              examId,
              at: now,
            }),
          );
        }
        return true;
      }),
    );
  }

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
      appendRecordsAtomic: (records: MasteryLogRecord[]) => Promise<void>;
      writeCompacted: (items: Record<string, QuestionMasteryEntry>) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    return this.enqueueWrite(`mastery:${cid}`, async () => {
      const mPath = this.masteryPath(cid);
      const readRawMap = (chapterParentMap?: Map<string, string | Set<string> | undefined>) =>
        this.loadCourseMasteryMap(cid, chapterParentMap);
      const appendRecord = (record: MasteryLogRecord) =>
        appendJsonl(mPath, MasteryLogRecordSchema.parse(record));
      const appendRecordsAtomic = async (records: MasteryLogRecord[]) => {
        if (records.length === 0) return;
        const serialized = records
          .map((r) => JSON.stringify(MasteryLogRecordSchema.parse(r)))
          .join('\n');
        const prev = await fs.readFile(mPath, 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return '';
          throw e;
        });
        const sep = prev.length > 0 && !prev.endsWith('\n') ? '\n' : '';
        await writeFileAtomic(mPath, `${prev}${sep}${serialized}\n`);
      };
      const writeCompacted = async (items: Record<string, QuestionMasteryEntry>) => {
        // Never lose historical heatmap/streak days when compacting mastery state snapshots!
        await this.ensureStudyActivityBackfilledFromMastery(cid);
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
        await writeFileAtomic(mPath, lines.length ? `${lines.join('\n')}\n` : '');
      };
      return fn({ readRawMap, appendRecord, appendRecordsAtomic, writeCompacted });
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
        if (!d.isDirectory() || d.name.startsWith('.')) continue;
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

  async touchCourseLock(cid: string, info: CourseLockInfo): Promise<void> {
    const lp = path.join(this.courseDir(cid), '.lock');
    const ex = await this.readCourseLock(cid);
    if (ex?.bootId !== info.bootId) return;
    await writeJsonAtomic(lp, {
      ...info,
      heartbeatAt: new Date().toISOString(),
    });
  }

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
    let released = false;
    let inFlightTouch: Promise<void> | null = null;
    const hb = setInterval(() => {
      if (released || inFlightTouch) return;
      inFlightTouch = (async () => {
        if (!released) await this.touchCourseLock(cid, info);
      })()
        .catch(() => undefined)
        .finally(() => {
          inFlightTouch = null;
        });
    }, 5_000);
    hb.unref();
    try {
      return await fn();
    } finally {
      released = true;
      clearInterval(hb);
      if (inFlightTouch) {
        await inFlightTouch;
      }
      await this.releaseCourseLock(cid, bootId);
    }
  }
}
