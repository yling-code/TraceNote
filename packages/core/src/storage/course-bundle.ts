/**
 * Whole-course shareable bundle (`.tracenote.zip`) exporter & atomic importer.
 *
 * Security & privacy invariants:
 * - Strictly allowlist-based export from `data/courses/<courseId>/` ONLY.
 * - NEVER reads or packages `data/config.json`, `.env`, `jobs/`, `.lock`, or any API key.
 * - `includeUserOverrides` and `includeMastery` both default to `false` for privacy-safe sharing;
 *   only question images actually referenced by exported questions/overrides are packaged.
 * - Export & import share one unified configurable limit contract so an exported bundle can always
 *   be re-imported, and oversized courses fail early before writing the archive.
 * - Import always allocates a brand-new `courseId` (never overwrites existing courses or `crs_demo_calculus`),
 *   forces `isDemo: false`, validates every artifact & raw file integrity (SHA-256 + byteSize),
 *   rejects alias/case-insensitive collisions and mismatched/orphan chapter artifacts, stages into a short
 *   sibling temp directory, atomically renames into `data/courses/<newCourseId>/`, and rolls back on index failure.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  PPTX_MAX_IMAGES_PER_SLIDE,
  PPTX_MAX_IMAGE_BYTES,
  PPTX_MAX_TOTAL_MEDIA_BYTES,
  isImageDimensionWithinLimits,
  readImageDimensions,
  sniffSlideImageFormat,
} from '../parsers/pptx-parser.js';
import { deduplicateQuestions } from '../pipeline/question-deduper.js';
import { APP_VERSION, DEMO_COURSE_ID, MANUAL_OVERRIDE_MAX_CHARS } from '../types/constants.js';
import {
  AnkiCardSchema,
  ChapterExtraQuestionsArtifactSchema,
  ChapterNotesJSONSchema,
  ChapterQuestionsArtifactSchema,
  ChapterSchema,
  CourseBundleManifestSchema,
  CourseSchema,
  ExamLogRecordSchema,
  ExerciseBatchArtifactSchema,
  ManualPageOverrideSchema,
  MasteryLogRecordSchema,
  QuestionOverridesArtifactSchema,
  SegmentSchema,
  StudyActivityEventSchema,
  VlmPageArtifactSchema,
  type ChapterKind,
  type Course,
  type CourseBundleManifest,
  type Question,
  type Segment,
} from '../types/schemas.js';
import {
  DEFAULT_ZIP_MAX_ENTRIES,
  DEFAULT_ZIP_MAX_ENTRY_BYTES,
  DEFAULT_ZIP_MAX_TOTAL_BYTES,
  MAX_ZIP32_ENTRIES,
  openZipArchive,
  writeZipArchiveToFile,
  type ZipReadLimits,
  type ZipWriteEntry,
} from '../utils/zip-archive.js';
import {
  CourseNotesError,
  FSStore,
  NotFoundError,
  SAFE_QUESTION_IMAGE_ID_RE,
  SAFE_SLIDE_IMAGE_ID_RE,
  ValidationError,
  assertSafeQuestionImageId,
  assertSafeSlideImageId,
  newId,
  writeFileAtomic,
  writeJsonAtomic,
} from './fs-store.js';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const SAFE_JSON_BASENAME_RE = /^[a-zA-Z0-9_-]{1,120}\.json$/;
const WINDOWS_RESERVED_SEGMENT_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const ILLEGAL_FILENAME_CHARS_RE = /[<>:"|?*\x00-\x1f]/;
const MAX_STEM_IMAGES_PER_QUESTION_BUNDLE = 4;

export const DEFAULT_MAX_JSON_ENTRY_BYTES = 100 * 1024 * 1024; // 100 MiB per JSON/JSONL artifact

export interface CourseBundleLimits {
  maxEntries: number;
  maxTotalUncompressedBytes: number;
  maxEntryUncompressedBytes: number;
  maxJsonEntryBytes: number;
}

/**
 * Resolve unified export/upload/import bundle limits so export pre-flight checks match
 * import enforcement 1:1 (respecting `COURSE_NOTES_MAX_UPLOAD_BYTES` & `COURSE_NOTES_MAX_BUNDLE_ENTRIES`).
 */
export function resolveCourseBundleLimits(
  overrides?: ZipReadLimits & { maxJsonEntryBytes?: number },
): CourseBundleLimits {
  const envMaxTotalRaw = process.env.COURSE_NOTES_MAX_UPLOAD_BYTES?.trim();
  const envMaxTotal =
    envMaxTotalRaw && Number.isFinite(Number(envMaxTotalRaw)) && Number(envMaxTotalRaw) > 0
      ? Math.floor(Number(envMaxTotalRaw))
      : DEFAULT_ZIP_MAX_TOTAL_BYTES;

  const envMaxEntriesRaw = process.env.COURSE_NOTES_MAX_BUNDLE_ENTRIES?.trim();
  const envMaxEntries =
    envMaxEntriesRaw && Number.isFinite(Number(envMaxEntriesRaw)) && Number(envMaxEntriesRaw) > 0
      ? Math.min(MAX_ZIP32_ENTRIES, Math.floor(Number(envMaxEntriesRaw)))
      : DEFAULT_ZIP_MAX_ENTRIES;

  const maxEntries = Math.min(MAX_ZIP32_ENTRIES, overrides?.maxEntries ?? envMaxEntries);
  const maxTotalUncompressedBytes = overrides?.maxTotalUncompressedBytes ?? envMaxTotal;
  const maxEntryUncompressedBytes = Math.min(
    overrides?.maxEntryUncompressedBytes ?? DEFAULT_ZIP_MAX_ENTRY_BYTES,
    maxTotalUncompressedBytes,
  );
  const maxJsonEntryBytes = Math.min(
    overrides?.maxJsonEntryBytes ?? DEFAULT_MAX_JSON_ENTRY_BYTES,
    maxEntryUncompressedBytes,
  );
  return {
    maxEntries,
    maxTotalUncompressedBytes,
    maxEntryUncompressedBytes,
    maxJsonEntryBytes,
  };
}

export interface ExportCourseBundleOptions {
  includeRawFiles?: boolean;
  includeMastery?: boolean;
  /** Default `false` to protect personal notes, manual edits, and user-uploaded images when sharing. */
  includeUserOverrides?: boolean;
  outputPath?: string;
  limits?: ZipReadLimits & { maxJsonEntryBytes?: number };
}

export interface ExportCourseBundleResult {
  tempZipPath: string;
  filename: string;
  byteSize: number;
  manifest: CourseBundleManifest;
  cleanup: () => Promise<void>;
}

export interface ImportCourseBundleOptions {
  titleOverride?: string;
  zipLimits?: ZipReadLimits & { maxJsonEntryBytes?: number };
}

export interface ImportCourseBundleStats {
  chapterCount: number;
  questionCount: number;
  ankiCardCount: number;
  importedRawFiles: number;
  importedMasteryCount: number;
  importedExamCount: number;
  importedOverrideCount: number;
  importedImageCount: number;
}

export interface ImportCourseBundleResult {
  course: Course;
  manifest: CourseBundleManifest;
  stats: ImportCourseBundleStats;
  warnings?: string[];
}

function assertSafeIdentifier(id: string, label: string): void {
  if (!SAFE_ID_RE.test(id)) {
    throw new ValidationError(`课程包包含非法 ${label}：${id}`);
  }
}

/**
 * Normalize a `raw/...` relative path and reject traversal, illegal NTFS characters,
 * Windows reserved names, and trailing dots/spaces that silently collide on Windows NTFS.
 */
function normalizeSafeRawRelativePath(relPath: string): string {
  const posix = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = posix.split('/');
  if (
    parts.length < 2 ||
    parts[0] !== 'raw' ||
    parts.some(
      (seg) =>
        !seg ||
        seg === '.' ||
        seg === '..' ||
        /[.\s]$/.test(seg) ||
        ILLEGAL_FILENAME_CHARS_RE.test(seg) ||
        WINDOWS_RESERVED_SEGMENT_RE.test(seg),
    )
  ) {
    throw new ValidationError(`课程包包含非法原文路径：${relPath}`);
  }
  return parts.join('/');
}

/**
 * Build a cross-platform collision key (case-folded with trailing dots/spaces stripped per segment)
 * so NTFS case-insensitive and alias collisions are caught before writing to disk.
 */
function canonicalCollisionKey(relPosixPath: string): string {
  return relPosixPath
    .split('/')
    .map((seg) => seg.replace(/[.\s]+$/, '').toLowerCase())
    .join('/');
}

async function listSafeJsonFilesStrict(dirPath: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.json') && SAFE_JSON_BASENAME_RE.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw err;
  }
}

async function renameDirWithRetry(src: string, dest: string): Promise<void> {
  const delays = [20, 40, 80, 140, 200];
  for (let i = 0; i <= delays.length; i++) {
    try {
      await fs.rename(src, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && i < delays.length) {
        await new Promise((r) => setTimeout(r, delays[i]!));
        continue;
      }
      throw err;
    }
  }
}

async function fileExistsStrict(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

async function dirExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

/**
 * Export a single course into a portable, privacy-safe `.tracenote.zip` temporary archive.
 * Strictly allowlists known course artifacts and NEVER touches `config.json`, `.env`, `jobs/`, or `.lock`.
 */
export async function exportCourseBundle(
  store: FSStore,
  courseId: string,
  options: ExportCourseBundleOptions = {},
): Promise<ExportCourseBundleResult> {
  const course = await store.loadCourse(courseId);
  if (!course) throw new NotFoundError(`课程不存在：${courseId}`);

  const limits = resolveCourseBundleLimits(options.limits);
  const includeRawFiles = options.includeRawFiles !== false;
  const includeMastery = options.includeMastery === true;
  // Privacy-safe default: personal notes, edited answers, and user images are opt-in only!
  const includeUserOverrides = options.includeUserOverrides === true;

  const chapters = await store.loadChapters(courseId);
  const chapterKinds = new Map<string, ChapterKind>(
    chapters.map((c) => [c.id, c.kind ?? 'lecture']),
  );

  // Compute accurate deduped question count across all chapters and collect referenced image IDs
  const allQuestions: Question[] = [];
  const referencedImageIds = new Set<string>();
  for (const ch of chapters) {
    const [base, extra] = await Promise.all([
      store.loadChapterQuestions(courseId, ch.id),
      store.loadChapterExtraQuestions(courseId, ch.id),
    ]);
    if (base) allQuestions.push(...base.questions);
    if (extra) allQuestions.push(...extra.questions);
  }
  for (const q of allQuestions) {
    for (const id of q.userImageIds ?? []) referencedImageIds.add(id);
    for (const id of q.stemImageIds ?? []) referencedImageIds.add(id);
  }
  const dedupedQuestionCount = deduplicateQuestions(allQuestions, { chapterKinds }).length;

  const exportedAt = new Date().toISOString();
  const manifest = CourseBundleManifestSchema.parse({
    bundleFormat: 'tracenote-course-bundle',
    formatVersion: 1,
    appVersion: APP_VERSION,
    courseTitle: course.title,
    chapterCount: chapters.length,
    questionCount: dedupedQuestionCount,
    includesRawFiles: includeRawFiles,
    includesMastery: includeMastery,
    includesUserOverrides: includeUserOverrides,
    exportedAt,
  });

  // Strip local runtime-only job reference so jobs/ are never referenced
  const sanitizedCourse: Course = {
    ...course,
    latestJobId: undefined,
  };

  const entries: ZipWriteEntry[] = [
    { name: 'manifest.json', data: `${JSON.stringify(manifest, null, 2)}\n` },
    { name: 'course.json', data: `${JSON.stringify(sanitizedCourse, null, 2)}\n` },
    { name: 'chapters.json', data: `${JSON.stringify(chapters, null, 2)}\n` },
  ];

  const courseDir = store.courseDir(courseId);
  const artifactsDir = path.join(courseDir, 'artifacts');

  // 1. Parsed segments -> segments/<sourceId>.json (also collect referenced slideImageIds so orphan media is never exported!)
  const parsedDir = path.join(artifactsDir, 'parsed');
  const referencedSlideMediaBySource = new Map<string, Set<string>>();
  for (const file of await listSafeJsonFilesStrict(parsedDir)) {
    const filePath = path.join(parsedDir, file);
    entries.push({
      name: `segments/${file}`,
      filePath,
    });
    const sid = file.slice(0, -'.json'.length);
    if (SAFE_ID_RE.test(sid)) {
      const segs = await store.loadParsedSegments(courseId, sid).catch(() => [] as Segment[]);
      if (segs.length > 0) {
        let set = referencedSlideMediaBySource.get(sid);
        for (const seg of segs) {
          for (const imgId of seg.slideImageIds ?? []) {
            if (!set) {
              set = new Set<string>();
              referencedSlideMediaBySource.set(sid, set);
            }
            set.add(imgId);
          }
        }
      }
    }
  }

  // 2. Core generated & OCR artifacts (allowlist subdirectories only)
  const artifactSubdirs = [
    'notes',
    'questions',
    'questions-extra',
    'exercise-batches',
    'vlm',
    'manual-pages',
  ] as const;
  for (const sub of artifactSubdirs) {
    const subDir = path.join(artifactsDir, sub);
    for (const file of await listSafeJsonFilesStrict(subDir)) {
      entries.push({
        name: `artifacts/${sub}/${file}`,
        filePath: path.join(subDir, file),
      });
    }
  }

  // 3. Cached Anki cards artifact
  const ankiPath = path.join(artifactsDir, 'anki-cards.json');
  if (await fileExistsStrict(ankiPath)) {
    entries.push({ name: 'artifacts/anki-cards.json', filePath: ankiPath });
  }

  // 3b. Extracted PPTX slide-media images (`artifacts/slide-media/<sourceId>/<safeImgId>`) — ONLY referenced by current segments!
  for (const src of course.sources) {
    if (!SAFE_ID_RE.test(src.id)) continue;
    const referencedIds = referencedSlideMediaBySource.get(src.id);
    if (!referencedIds || referencedIds.size === 0) continue;
    const mediaDir = path.join(artifactsDir, 'slide-media', src.id);
    let mediaFiles: Array<{ name: string; isFile: () => boolean }> = [];
    try {
      mediaFiles = await fs.readdir(mediaDir, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
    for (const mf of mediaFiles.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!mf.isFile() || !SAFE_SLIDE_IMAGE_ID_RE.test(mf.name)) continue;
      if (!referencedIds.has(mf.name)) continue;
      entries.push({
        name: `artifacts/slide-media/${src.id}/${mf.name}`,
        filePath: path.join(mediaDir, mf.name),
        compress: false,
      });
    }
  }

  // 4. Optional user overrides & referenced question images ONLY (never leak unreferenced orphans)
  if (includeUserOverrides) {
    const overridesPath = store.questionOverridesPath(courseId);
    if (await fileExistsStrict(overridesPath)) {
      entries.push({ name: 'artifacts/question-overrides.json', filePath: overridesPath });
      const ovMap = await store.loadQuestionOverrides(courseId);
      for (const ov of Object.values(ovMap)) {
        for (const id of ov.userImageIds ?? []) referencedImageIds.add(id);
        for (const id of ov.stemImageIds ?? []) referencedImageIds.add(id);
      }
    }
  }

  if (referencedImageIds.size > 0) {
    const imgDir = path.join(artifactsDir, 'question-images');
    let imgFiles: Array<{ name: string; isFile: () => boolean }> = [];
    try {
      imgFiles = await fs.readdir(imgDir, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
    for (const img of imgFiles) {
      if (!img.isFile() || !SAFE_QUESTION_IMAGE_ID_RE.test(img.name)) continue;
      if (!referencedImageIds.has(img.name)) continue;
      entries.push({
        name: `artifacts/question-images/${img.name}`,
        filePath: path.join(imgDir, img.name),
        compress: false,
      });
    }
  }

  // 5. Optional mastery log, study activity & exam history (strictly opt-in via includeMastery for privacy!)
  if (includeMastery) {
    const mPath = store.masteryPath(courseId);
    if (await fileExistsStrict(mPath)) {
      entries.push({ name: 'mastery.jsonl', filePath: mPath });
    }
    const ePath = store.examsPath(courseId);
    if (await fileExistsStrict(ePath)) {
      entries.push({ name: 'exams.jsonl', filePath: ePath });
    }
    const actPath = store.studyActivityPath(courseId);
    if (await fileExistsStrict(actPath)) {
      entries.push({ name: 'study-activity.jsonl', filePath: actPath });
    }
  }

  // 6. Optional raw source files (explicitly resolved via course.sources allowlist)
  if (includeRawFiles) {
    const seenRawKeys = new Set<string>();
    for (const src of course.sources) {
      const safeRel = normalizeSafeRawRelativePath(src.relativePath);
      const colKey = canonicalCollisionKey(safeRel);
      if (seenRawKeys.has(colKey)) continue;
      const fullPath = store.resolveCourseSubpath(courseId, safeRel);
      if (await fileExistsStrict(fullPath)) {
        seenRawKeys.add(colKey);
        entries.push({ name: safeRel, filePath: fullPath });
      }
    }
  }

  // Pre-flight check against the EXACT same limits enforced by importCourseBundle
  if (entries.length > limits.maxEntries) {
    throw new CourseNotesError(
      `课程包条目数（${entries.length}）超过安全上限（${limits.maxEntries}），无法导出可恢复的分享包。`,
      413,
      'BUNDLE_TOO_LARGE',
    );
  }
  let totalPlannedBytes = 0;
  for (const entry of entries) {
    const entryBytes =
      'filePath' in entry
        ? (await fs.stat(entry.filePath)).size
        : typeof entry.data === 'string'
          ? Buffer.byteLength(entry.data, 'utf8')
          : entry.data.byteLength;
    const isJsonOrJsonl = entry.name.endsWith('.json') || entry.name.endsWith('.jsonl');
    if (isJsonOrJsonl && entryBytes > limits.maxJsonEntryBytes) {
      throw new CourseNotesError(
        `课程包结构文件「${entry.name}」超过单文件上限（${Math.round(limits.maxJsonEntryBytes / (1024 * 1024))} MB），无法导出。`,
        413,
        'BUNDLE_TOO_LARGE',
      );
    }
    if (entryBytes > limits.maxEntryUncompressedBytes) {
      throw new CourseNotesError(
        `课程包条目「${entry.name}」超过单文件上限（${Math.round(limits.maxEntryUncompressedBytes / (1024 * 1024))} MB），请取消勾选“包含原书 PDF”后重试。`,
        413,
        'BUNDLE_TOO_LARGE',
      );
    }
    totalPlannedBytes += entryBytes;
    if (totalPlannedBytes > limits.maxTotalUncompressedBytes) {
      throw new CourseNotesError(
        `课程包总体积超过上限（${Math.round(limits.maxTotalUncompressedBytes / (1024 * 1024))} MB），请取消勾选“包含原书 PDF”后导出轻量分享包。`,
        413,
        'BUNDLE_TOO_LARGE',
      );
    }
  }

  const safeTitle = course.title.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 48) || courseId;
  const filename = `${safeTitle}.tracenote.zip`;
  const tempZipPath =
    options.outputPath ??
    path.join(
      os.tmpdir(),
      `tracenote-bundle-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tracenote.zip`,
    );

  const { byteSize } = await writeZipArchiveToFile(tempZipPath, entries);

  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await fs.rm(tempZipPath, { force: true, maxRetries: 5, retryDelay: 30 }).catch(() => undefined);
  };

  return {
    tempZipPath,
    filename,
    byteSize,
    manifest,
    cleanup,
  };
}

function parseJsonStrict(buf: Buffer, label: string): unknown {
  try {
    return JSON.parse(buf.toString('utf8')) as unknown;
  } catch (err) {
    throw new ValidationError(
      `课程包 JSON 解析失败（${label}）：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Safely import a `.tracenote.zip` course bundle:
 * - Validates ZIP integrity, Zip Slip, symlinks, and unified Zip Bomb limits.
 * - Validates `manifest.json` + every course/chapter/note/question/override/mastery schema with Zod.
 * - Rejects duplicate IDs, alias/Windows case collisions, mismatched/orphan chapters, and tampered raw files.
 * - Allocates a fresh unique `courseId` (NEVER overwrites existing courses or `crs_demo_calculus`).
 * - Rewrites all `courseId` references, stages atomically, and rolls back if index rebuild fails.
 */
export async function importCourseBundle(
  store: FSStore,
  zipPath: string,
  options: ImportCourseBundleOptions = {},
): Promise<ImportCourseBundleResult> {
  const titleOverride = options.titleOverride?.trim();
  if (titleOverride && titleOverride.length > 120) {
    throw new ValidationError('课程标题不能超过 120 字');
  }

  const limits = resolveCourseBundleLimits(options.zipLimits);
  const zip = await openZipArchive(zipPath, limits);
  let stagingDir = '';
  let landedCourseDir = '';

  try {
    // 1. Validate manifest.json
    if (!zip.getEntry('manifest.json')) {
      throw new ValidationError('无效的课程分享包：缺少 manifest.json');
    }
    const manifestRaw = parseJsonStrict(
      await zip.readEntryBuffer('manifest.json', Math.min(1024 * 1024, limits.maxJsonEntryBytes)),
      'manifest.json',
    );
    const manifestParsed = CourseBundleManifestSchema.safeParse(manifestRaw);
    if (!manifestParsed.success) {
      throw new ValidationError(
        `无效的课程分享包清单（manifest.json）：${manifestParsed.error.issues[0]?.message ?? '格式错误'}`,
      );
    }
    const manifest = manifestParsed.data;

    // 2. Validate course.json
    if (!zip.getEntry('course.json')) {
      throw new ValidationError('无效的课程分享包：缺少 course.json');
    }
    const courseRaw = parseJsonStrict(
      await zip.readEntryBuffer('course.json', limits.maxJsonEntryBytes),
      'course.json',
    );
    const courseParsed = CourseSchema.safeParse(courseRaw);
    if (!courseParsed.success) {
      throw new ValidationError(
        `课程元数据校验失败（course.json）：${courseParsed.error.issues[0]?.message ?? '格式错误'}`,
      );
    }
    const rawCourse = courseParsed.data;

    // 3. Validate chapters.json (reject having BOTH canonical and fallback simultaneously)
    const hasRootChapters = Boolean(zip.getEntry('chapters.json'));
    const hasArtChapters = Boolean(zip.getEntry('artifacts/chapters.json'));
    if (hasRootChapters && hasArtChapters) {
      throw new ValidationError(
        '无效的课程分享包：同时包含 chapters.json 与 artifacts/chapters.json 冲突条目。',
      );
    }
    const chaptersEntryName = hasRootChapters
      ? 'chapters.json'
      : hasArtChapters
        ? 'artifacts/chapters.json'
        : null;
    if (!chaptersEntryName) {
      throw new ValidationError('无效的课程分享包：缺少 chapters.json');
    }
    const chaptersRaw = parseJsonStrict(
      await zip.readEntryBuffer(chaptersEntryName, limits.maxJsonEntryBytes),
      chaptersEntryName,
    );
    const chaptersParsed = z.array(ChapterSchema).safeParse(chaptersRaw);
    if (!chaptersParsed.success) {
      throw new ValidationError(
        `章节列表校验失败（${chaptersEntryName}）：${chaptersParsed.error.issues[0]?.message ?? '格式错误'}`,
      );
    }
    const rawChapters = chaptersParsed.data;

    // 4. Allocate brand-new unique courseId (strictly never DEMO_COURSE_ID or any existing dir)
    await store.ensureBaseDirs();
    let newCourseId = newId('crs');
    for (let attempt = 0; attempt < 20; attempt++) {
      if (newCourseId !== DEMO_COURSE_ID && !(await dirExists(store.courseDir(newCourseId)))) {
        break;
      }
      newCourseId = newId('crs');
    }
    if (newCourseId === DEMO_COURSE_ID || (await dirExists(store.courseDir(newCourseId)))) {
      throw new Error('无法分配唯一的课程 ID，请重试。');
    }

    // Validate unique source IDs & collision-free raw paths
    const seenSourceIds = new Set<string>();
    const sourceByRawKey = new Map<string, (typeof rawCourse.sources)[number]>();
    const rewrittenSources = rawCourse.sources.map((src) => {
      assertSafeIdentifier(src.id, 'sourceId');
      const srcKey = src.id.toLowerCase();
      if (seenSourceIds.has(srcKey)) {
        throw new ValidationError(`课程包包含重复的来源 ID：${src.id}`);
      }
      seenSourceIds.add(srcKey);
      const safeRel = normalizeSafeRawRelativePath(src.relativePath);
      const rawKey = canonicalCollisionKey(safeRel);
      if (sourceByRawKey.has(rawKey)) {
        throw new ValidationError(`课程包包含冲突或重复的原文路径：${safeRel}`);
      }
      const rewritten = {
        ...src,
        courseId: newCourseId,
        relativePath: safeRel,
      };
      sourceByRawKey.set(rawKey, rewritten);
      return rewritten;
    });
    const validSourceIds = new Set(rewrittenSources.map((s) => s.id));

    // Validate unique chapter IDs
    const seenChapterIds = new Set<string>();
    const rewrittenChapters = rawChapters.map((ch) => {
      assertSafeIdentifier(ch.id, 'chapterId');
      const chKey = ch.id.toLowerCase();
      if (seenChapterIds.has(chKey)) {
        throw new ValidationError(`课程包包含重复的章节 ID：${ch.id}`);
      }
      seenChapterIds.add(chKey);
      return {
        ...ch,
        courseId: newCourseId,
      };
    });
    const validChapterIds = new Set(rewrittenChapters.map((c) => c.id));

    // 5. Stage everything inside a short sibling directory to minimize Windows MAX_PATH risk
    stagingDir = path.join(
      store.dataDir,
      'courses',
      `.imp_${crypto.randomBytes(4).toString('hex')}`,
    );
    await fs.mkdir(stagingDir, { recursive: true });
    const stageArtifacts = path.join(stagingDir, 'artifacts');

    await writeJsonAtomic(path.join(stageArtifacts, 'chapters.json'), rewrittenChapters);

    const chapterKinds = new Map<string, ChapterKind>(
      rewrittenChapters.map((c) => [c.id, c.kind ?? 'lecture']),
    );
    const writtenTargets = new Set<string>();
    const claimDestination = (destRelPosix: string, zipEntryName: string) => {
      const key = canonicalCollisionKey(destRelPosix);
      if (writtenTargets.has(key)) {
        throw new ValidationError(
          `课程包包含路径别名或大小写冲突条目（目标 ${destRelPosix}，来源 ${zipEntryName}）。`,
        );
      }
      writtenTargets.add(key);
    };

    const allImportedQuestions: Question[] = [];
    let ankiCardCount = 0;
    let importedNotesCount = 0;
    let importedRawFiles = 0;
    let importedMasteryCount = 0;
    let importedExamCount = 0;
    let importedOverrideCount = 0;
    let importedImageCount = 0;
    let importedSlideMediaTotalBytes = 0;
    let importedSlideMediaTotalCount = 0;
    const importedSlideMediaBySource = new Map<string, Set<string>>();
    const importedParsedSegmentsBySource = new Map<
      string,
      { destPath: string; segments: Segment[] }
    >();
    const sourceByIdMap = new Map(rewrittenSources.map((s) => [s.id, s]));
    const MAX_BUNDLE_SLIDE_MEDIA_TOTAL_COUNT = 5000;
    const warnings: string[] = [];

    // Strict allowlist pass over ZIP entries (ignores unknown/forbidden entries such as config.json, .env, jobs/, .lock)
    for (const entry of zip.entries) {
      if (entry.isDirectory) continue;
      const name = entry.name;

      // Parsed segments: `segments/<sourceId>.json` or `artifacts/parsed/<sourceId>.json`
      if (name.startsWith('segments/') || name.startsWith('artifacts/parsed/')) {
        const base = name.startsWith('segments/')
          ? name.slice('segments/'.length)
          : name.slice('artifacts/parsed/'.length);
        if (!SAFE_JSON_BASENAME_RE.test(base)) continue;
        const sid = base.slice(0, -'.json'.length);
        assertSafeIdentifier(sid, 'sourceId');
        if (!validSourceIds.has(sid)) {
          throw new ValidationError(`课程包包含未在 course.json 中声明的孤儿分段文件：${name}`);
        }
        claimDestination(`artifacts/parsed/${base}`, name);
        const segs = z
          .array(SegmentSchema)
          .parse(parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name));
        const destPath = path.join(stageArtifacts, 'parsed', base);
        importedParsedSegmentsBySource.set(sid, { destPath, segments: segs });
        await writeJsonAtomic(destPath, segs);
        continue;
      }

      // Notes: `artifacts/notes/<chapterId>.json`
      if (name.startsWith('artifacts/notes/')) {
        const base = name.slice('artifacts/notes/'.length);
        if (!SAFE_JSON_BASENAME_RE.test(base)) continue;
        const chId = base.slice(0, -'.json'.length);
        assertSafeIdentifier(chId, 'chapterId');
        if (!validChapterIds.has(chId)) {
          throw new ValidationError(`课程包包含未在 chapters.json 中声明的孤儿笔记：${name}`);
        }
        claimDestination(`artifacts/notes/${base}`, name);
        const parsed = ChapterNotesJSONSchema.parse(
          parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name),
        );
        if (parsed.chapterId !== chId) {
          throw new ValidationError(
            `课程包笔记文件章节 ID 不匹配（文件名 ${chId}，内容 ${parsed.chapterId}）。`,
          );
        }
        await writeJsonAtomic(path.join(stageArtifacts, 'notes', base), {
          ...parsed,
          courseId: newCourseId,
        });
        importedNotesCount++;
        continue;
      }

      // Chapter base questions: `artifacts/questions/<chapterId>.json`
      if (name.startsWith('artifacts/questions/')) {
        const base = name.slice('artifacts/questions/'.length);
        if (!SAFE_JSON_BASENAME_RE.test(base)) continue;
        const chId = base.slice(0, -'.json'.length);
        assertSafeIdentifier(chId, 'chapterId');
        if (!validChapterIds.has(chId)) {
          throw new ValidationError(`课程包包含未在 chapters.json 中声明的孤儿题库：${name}`);
        }
        claimDestination(`artifacts/questions/${base}`, name);
        const parsed = ChapterQuestionsArtifactSchema.parse(
          parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name),
        );
        if (parsed.chapterId !== chId) {
          throw new ValidationError(
            `课程包题库文件章节 ID 不匹配（文件名 ${chId}，内容 ${parsed.chapterId}）。`,
          );
        }
        for (const q of parsed.questions) {
          if (q.chapterId !== chId) {
            throw new ValidationError(
              `课程包题目（${q.id}）所属章节（${q.chapterId}）与文件章节（${chId}）不一致。`,
            );
          }
        }
        const rewrittenQs = parsed.questions.map((q) => ({ ...q, courseId: newCourseId }));
        allImportedQuestions.push(...rewrittenQs);
        await writeJsonAtomic(path.join(stageArtifacts, 'questions', base), {
          ...parsed,
          courseId: newCourseId,
          questions: rewrittenQs,
        });
        continue;
      }

      // Chapter extra questions: `artifacts/questions-extra/<chapterId>.json`
      if (name.startsWith('artifacts/questions-extra/')) {
        const base = name.slice('artifacts/questions-extra/'.length);
        if (!SAFE_JSON_BASENAME_RE.test(base)) continue;
        const chId = base.slice(0, -'.json'.length);
        assertSafeIdentifier(chId, 'chapterId');
        if (!validChapterIds.has(chId)) {
          throw new ValidationError(`课程包包含未在 chapters.json 中声明的孤儿拓展题库：${name}`);
        }
        claimDestination(`artifacts/questions-extra/${base}`, name);
        const parsed = ChapterExtraQuestionsArtifactSchema.parse(
          parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name),
        );
        if (parsed.chapterId !== chId) {
          throw new ValidationError(
            `课程包拓展题库章节 ID 不匹配（文件名 ${chId}，内容 ${parsed.chapterId}）。`,
          );
        }
        for (const q of parsed.questions) {
          if (q.chapterId !== chId) {
            throw new ValidationError(
              `课程包拓展题目（${q.id}）所属章节（${q.chapterId}）与文件章节（${chId}）不一致。`,
            );
          }
        }
        const rewrittenQs = parsed.questions.map((q) => ({ ...q, courseId: newCourseId }));
        allImportedQuestions.push(...rewrittenQs);
        await writeJsonAtomic(path.join(stageArtifacts, 'questions-extra', base), {
          ...parsed,
          courseId: newCourseId,
          questions: rewrittenQs,
        });
        continue;
      }

      // Exercise batches: `artifacts/exercise-batches/<tag>.json`
      if (name.startsWith('artifacts/exercise-batches/')) {
        const base = name.slice('artifacts/exercise-batches/'.length);
        if (!SAFE_JSON_BASENAME_RE.test(base)) continue;
        claimDestination(`artifacts/exercise-batches/${base}`, name);
        const parsed = ExerciseBatchArtifactSchema.parse(
          parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name),
        );
        if (!validChapterIds.has(parsed.chapterId)) {
          throw new ValidationError(
            `课程包习题批次引用了不存在的章节 ID（${parsed.chapterId}）：${name}`,
          );
        }
        await writeJsonAtomic(path.join(stageArtifacts, 'exercise-batches', base), {
          ...parsed,
          courseId: newCourseId,
          questions: parsed.questions.map((q) => ({ ...q, courseId: newCourseId })),
        });
        continue;
      }

      // VLM OCR page cache: `artifacts/vlm/<file>.json`
      if (name.startsWith('artifacts/vlm/')) {
        const base = name.slice('artifacts/vlm/'.length);
        if (!SAFE_JSON_BASENAME_RE.test(base)) continue;
        claimDestination(`artifacts/vlm/${base}`, name);
        const parsed = VlmPageArtifactSchema.parse(
          parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name),
        );
        if (!validSourceIds.has(parsed.sourceId)) {
          throw new ValidationError(
            `课程包 VLM 缓存引用了不存在的来源 ID（${parsed.sourceId}）：${name}`,
          );
        }
        await writeJsonAtomic(path.join(stageArtifacts, 'vlm', base), parsed);
        continue;
      }

      // Manual page overrides: `artifacts/manual-pages/<file>.json`
      if (name.startsWith('artifacts/manual-pages/')) {
        const base = name.slice('artifacts/manual-pages/'.length);
        if (!SAFE_JSON_BASENAME_RE.test(base)) continue;
        claimDestination(`artifacts/manual-pages/${base}`, name);
        const parsed = ManualPageOverrideSchema.parse(
          parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name),
        );
        if (!validSourceIds.has(parsed.sourceId)) {
          throw new ValidationError(
            `课程包手动补录页引用了不存在的来源 ID（${parsed.sourceId}）：${name}`,
          );
        }
        await writeJsonAtomic(path.join(stageArtifacts, 'manual-pages', base), parsed);
        continue;
      }

      // Anki cards cache: `artifacts/anki-cards.json`
      if (name === 'artifacts/anki-cards.json') {
        claimDestination('artifacts/anki-cards.json', name);
        const cards = z
          .array(AnkiCardSchema)
          .parse(parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name))
          .map((c) => ({ ...c, courseId: newCourseId }));
        ankiCardCount = cards.length;
        await writeJsonAtomic(path.join(stageArtifacts, 'anki-cards.json'), cards);
        continue;
      }

      // Question overrides: `artifacts/question-overrides.json`
      if (name === 'artifacts/question-overrides.json') {
        claimDestination('artifacts/question-overrides.json', name);
        const parsed = QuestionOverridesArtifactSchema.parse(
          parseJsonStrict(await zip.readEntryBuffer(name, limits.maxJsonEntryBytes), name),
        );
        for (const ov of Object.values(parsed.overrides)) {
          if (ov.userNote !== undefined && ov.userNote.length > MANUAL_OVERRIDE_MAX_CHARS) {
            throw new ValidationError(`课程包个人笔记超过长度上限（题目 ${ov.questionId}）。`);
          }
          if (ov.explanation !== undefined && ov.explanation.length > MANUAL_OVERRIDE_MAX_CHARS) {
            throw new ValidationError(`课程包解析覆盖超过长度上限（题目 ${ov.questionId}）。`);
          }
          if (ov.answer !== undefined && ov.answer.length > 8_000) {
            throw new ValidationError(`课程包答案覆盖超过长度上限（题目 ${ov.questionId}）。`);
          }
          const userSet = new Set<string>();
          for (const id of ov.userImageIds ?? []) {
            assertSafeQuestionImageId(id);
            userSet.add(id);
          }
          const stemList = ov.stemImageIds ?? [];
          if (stemList.length > MAX_STEM_IMAGES_PER_QUESTION_BUNDLE) {
            throw new ValidationError(
              `课程包题目（${ov.questionId}）原书题图数量超过上限（${MAX_STEM_IMAGES_PER_QUESTION_BUNDLE}）。`,
            );
          }
          for (const id of stemList) {
            assertSafeQuestionImageId(id);
            if (userSet.has(id)) {
              throw new ValidationError(
                `课程包题目（${ov.questionId}）存在同时归属题图与解析图的冲突图片 ID：${id}`,
              );
            }
          }
        }
        importedOverrideCount = Object.keys(parsed.overrides).length;
        await writeJsonAtomic(path.join(stageArtifacts, 'question-overrides.json'), {
          ...parsed,
          courseId: newCourseId,
        });
        continue;
      }

      // Slide media images: `artifacts/slide-media/<sourceId>/<imageId>`
      if (name.startsWith('artifacts/slide-media/')) {
        const rest = name.slice('artifacts/slide-media/'.length);
        const segs = rest.split('/');
        if (segs.length !== 2) {
          throw new ValidationError(`课程包课件图片路径非法：${name}`);
        }
        const [sid, imageId] = segs as [string, string];
        assertSafeIdentifier(sid, 'sourceId');
        assertSafeSlideImageId(imageId);
        // Unconditionally require sid to be declared in course.json (even when validSourceIds is empty!)
        if (!validSourceIds.has(sid)) {
          throw new ValidationError(`课程包课件图片引用了不存在的来源 ID（${sid}）：${name}`);
        }
        claimDestination(`artifacts/slide-media/${sid}/${imageId}`, name);

        const srcMeta = sourceByIdMap.get(sid);
        const maxPerSource = Math.max(
          PPTX_MAX_IMAGES_PER_SLIDE * Math.max(1, srcMeta?.pageCount ?? 100),
          600,
        );
        const perSourceSet = importedSlideMediaBySource.get(sid) ?? new Set<string>();
        if (
          importedSlideMediaTotalCount + 1 > MAX_BUNDLE_SLIDE_MEDIA_TOTAL_COUNT ||
          perSourceSet.size + 1 > maxPerSource
        ) {
          throw new ValidationError(`课程包课件图片数量超过安全上限：${name}`);
        }
        if (entry.uncompressedSize > PPTX_MAX_IMAGE_BYTES) {
          throw new ValidationError(
            `课程包单张课件图片超过 ${Math.round(PPTX_MAX_IMAGE_BYTES / (1024 * 1024))} MiB 上限：${name}`,
          );
        }
        if (importedSlideMediaTotalBytes + entry.uncompressedSize > PPTX_MAX_TOTAL_MEDIA_BYTES) {
          throw new ValidationError(
            `课程包课件图片总大小超过 ${Math.round(PPTX_MAX_TOTAL_MEDIA_BYTES / (1024 * 1024))} MiB 上限`,
          );
        }

        // Read & validate magic bytes, extension match, and pixel dimensions BEFORE writing to staging disk!
        const imgBytes = await zip.readEntryBuffer(name, PPTX_MAX_IMAGE_BYTES);
        if (importedSlideMediaTotalBytes + imgBytes.length > PPTX_MAX_TOTAL_MEDIA_BYTES) {
          throw new ValidationError(
            `课程包课件图片总大小超过 ${Math.round(PPTX_MAX_TOTAL_MEDIA_BYTES / (1024 * 1024))} MiB 上限`,
          );
        }
        const detected = sniffSlideImageFormat(imgBytes);
        if (!detected) {
          throw new ValidationError(
            `课程包课件图片魔数校验失败（仅支持 PNG/JPEG/WebP/GIF）：${name}`,
          );
        }
        const ext = path.extname(imageId).toLowerCase().slice(1);
        const extMatches =
          detected.ext === ext || (detected.ext === 'jpg' && (ext === 'jpg' || ext === 'jpeg'));
        if (!extMatches) {
          throw new ValidationError(
            `课程包课件图片扩展名（.${ext}）与实际格式（${detected.ext}）不一致：${name}`,
          );
        }
        if (!isImageDimensionWithinLimits(readImageDimensions(imgBytes, detected.ext))) {
          throw new ValidationError(`课程包课件图片像素尺寸非法或超过安全上限：${name}`);
        }

        const dest = path.join(stageArtifacts, 'slide-media', sid, imageId);
        await writeFileAtomic(dest, imgBytes);
        importedSlideMediaTotalBytes += imgBytes.length;
        importedSlideMediaTotalCount++;
        perSourceSet.add(imageId);
        importedSlideMediaBySource.set(sid, perSourceSet);
        importedImageCount++;
        continue;
      }

      // Question images: `artifacts/question-images/<imageId>`
      if (name.startsWith('artifacts/question-images/')) {
        const imageId = name.slice('artifacts/question-images/'.length);
        if (imageId.includes('/')) continue;
        assertSafeQuestionImageId(imageId);
        claimDestination(`artifacts/question-images/${imageId}`, name);
        const dest = path.join(stageArtifacts, 'question-images', imageId);
        await zip.extractEntryToFile(name, dest);
        importedImageCount++;
        continue;
      }

      // Mastery JSONL: `mastery.jsonl` (strict JSON syntax; field-level `.catch(undefined)` degrades unknown future mistakeTag safely)
      if (name === 'mastery.jsonl') {
        claimDestination('mastery.jsonl', name);
        const buf = await zip.readEntryBuffer(name, limits.maxJsonEntryBytes);
        const validLines: string[] = [];
        const rawLines = buf.toString('utf8').split(/\r?\n/);
        for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
          const line = rawLines[lineIdx]!;
          if (!line.trim()) continue;
          let decoded: unknown;
          try {
            decoded = JSON.parse(line) as unknown;
          } catch (err) {
            throw new ValidationError(
              `课程包 mastery.jsonl 第 ${lineIdx + 1} 行 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
            );
          }
          const parsedLine = MasteryLogRecordSchema.parse(decoded);
          validLines.push(JSON.stringify(parsedLine));
        }
        importedMasteryCount = validLines.length;
        if (validLines.length > 0) {
          await writeFileAtomic(
            path.join(stagingDir, 'mastery.jsonl'),
            `${validLines.join('\n')}\n`,
          );
        }
        continue;
      }

      // Exam history JSONL: `exams.jsonl` (fault-tolerant per-line parse matching runtime readJsonl)
      if (name === 'exams.jsonl') {
        claimDestination('exams.jsonl', name);
        const buf = await zip.readEntryBuffer(name, limits.maxJsonEntryBytes);
        const validLines: string[] = [];
        const rawLines = buf.toString('utf8').split(/\r?\n/);
        for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
          const line = rawLines[lineIdx]!;
          if (!line.trim()) continue;
          try {
            const decoded = JSON.parse(line) as unknown;
            const parsedLine = ExamLogRecordSchema.parse(decoded);
            const rewritten = parsedLine.record
              ? {
                  ...parsedLine,
                  record: {
                    ...parsedLine.record,
                    courseId: newCourseId,
                  },
                }
              : parsedLine;
            validLines.push(JSON.stringify(rewritten));
          } catch (err) {
            const msg = `已跳过课程包 exams.jsonl 第 ${lineIdx + 1} 行损坏记录：${err instanceof Error ? err.message : String(err)}`;
            warnings.push(msg);
            console.warn(`[TraceNote] ${msg}`);
          }
        }
        importedExamCount = validLines.length;
        if (validLines.length > 0) {
          await writeFileAtomic(path.join(stagingDir, 'exams.jsonl'), `${validLines.join('\n')}\n`);
        }
        continue;
      }

      // Append-only study activity JSONL: `study-activity.jsonl`
      if (name === 'study-activity.jsonl') {
        claimDestination('study-activity.jsonl', name);
        const buf = await zip.readEntryBuffer(name, limits.maxJsonEntryBytes);
        const validLines: string[] = [];
        const rawLines = buf.toString('utf8').split(/\r?\n/);
        for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
          const line = rawLines[lineIdx]!;
          if (!line.trim()) continue;
          try {
            const decoded = JSON.parse(line) as unknown;
            const parsedEv = StudyActivityEventSchema.parse(decoded);
            validLines.push(JSON.stringify(parsedEv));
          } catch (err) {
            const msg = `已跳过课程包 study-activity.jsonl 第 ${lineIdx + 1} 行损坏记录：${err instanceof Error ? err.message : String(err)}`;
            warnings.push(msg);
            console.warn(`[TraceNote] ${msg}`);
          }
        }
        if (validLines.length > 0) {
          await writeFileAtomic(
            path.join(stagingDir, 'study-activity.jsonl'),
            `${validLines.join('\n')}\n`,
          );
        }
        continue;
      }

      // Raw source files: `raw/<filename>` (O(1) RAM stream extraction + SHA-256 & byteSize check)
      if (name.startsWith('raw/')) {
        const safeRel = normalizeSafeRawRelativePath(name);
        const rawKey = canonicalCollisionKey(safeRel);
        const declaredSource = sourceByRawKey.get(rawKey);
        if (!declaredSource) {
          throw new ValidationError(`课程包包含未在 course.json 中声明的原文文件：${name}`);
        }
        claimDestination(declaredSource.relativePath, name);
        const dest = path.resolve(stagingDir, declaredSource.relativePath);
        const rawRoot = path.resolve(stagingDir, 'raw');
        if (!dest.startsWith(rawRoot + path.sep)) {
          throw new ValidationError(`课程包原文路径越界：${name}`);
        }
        const extracted = await zip.extractEntryToFile(name, dest);
        if (declaredSource.byteSize > 0 && extracted.bytesWritten !== declaredSource.byteSize) {
          throw new ValidationError(
            `课程包原文文件大小与元数据不一致（${safeRel}：期望 ${declaredSource.byteSize} 字节，实际 ${extracted.bytesWritten} 字节）。`,
          );
        }
        if (
          /^[a-f0-9]{64}$/i.test(declaredSource.sha256) &&
          extracted.sha256.toLowerCase() !== declaredSource.sha256.toLowerCase()
        ) {
          throw new ValidationError(
            `课程包原文文件 SHA-256 完整性校验失败（${safeRel}），文件可能损坏或被篡改。`,
          );
        }
        importedRawFiles++;
      }
    }

    // Reconcile imported PPTX segments' `slideImageIds` against actually imported slide-media files to prevent permanent 404s
    for (const [sid, rec] of importedParsedSegmentsBySource.entries()) {
      const presentSet = importedSlideMediaBySource.get(sid) ?? new Set<string>();
      let prunedCount = 0;
      const cleanedSegs = rec.segments.map((seg) => {
        if (!seg.slideImageIds?.length) return seg;
        const kept = seg.slideImageIds.filter((imgId) => presentSet.has(imgId));
        if (kept.length === seg.slideImageIds.length) return seg;
        prunedCount += seg.slideImageIds.length - kept.length;
        const copy: Segment = { ...seg };
        if (kept.length > 0) copy.slideImageIds = kept;
        else delete copy.slideImageIds;
        return copy;
      });
      if (prunedCount > 0) {
        await writeJsonAtomic(rec.destPath, cleanedSegs);
        warnings.push(`来源 ${sid} 的分段中已清理 ${prunedCount} 个课程包缺失的课件图片引用`);
      }
    }

    const dedupedQuestionCount = deduplicateQuestions(allImportedQuestions, {
      chapterKinds,
    }).length;
    const normalizedStatus: Course['status'] =
      rawCourse.status === 'building' || rawCourse.status === 'ingesting'
        ? importedNotesCount > 0
          ? importedNotesCount >= rewrittenChapters.length
            ? 'ready'
            : 'partial'
          : 'estimated'
        : rawCourse.status;
    const now = new Date().toISOString();
    const rewrittenCourse = CourseSchema.parse({
      ...rawCourse,
      id: newCourseId,
      title: titleOverride || rawCourse.title,
      status: normalizedStatus,
      isDemo: false,
      demoSeedVersion: undefined,
      latestJobId: undefined,
      sources: rewrittenSources,
      stats: {
        ...rawCourse.stats,
        chapterCount: rewrittenChapters.length,
        completedChapterCount: importedNotesCount,
        questionCount: dedupedQuestionCount || rawCourse.stats.questionCount,
        ankiCardCount: ankiCardCount || rawCourse.stats.ankiCardCount,
      },
      createdAt: now,
      updatedAt: now,
    });
    await writeJsonAtomic(path.join(stagingDir, 'course.json'), rewrittenCourse);

    // 6. Atomic landing into data/courses/<newCourseId>/ with rollback on index failure
    const finalCourseDir = store.courseDir(newCourseId);
    await renameDirWithRetry(stagingDir, finalCourseDir);
    stagingDir = '';
    landedCourseDir = finalCourseDir;

    await store.rebuildCoursesIndex();
    landedCourseDir = '';

    return {
      course: rewrittenCourse,
      manifest,
      stats: {
        chapterCount: rewrittenChapters.length,
        questionCount: rewrittenCourse.stats.questionCount,
        ankiCardCount: rewrittenCourse.stats.ankiCardCount,
        importedRawFiles,
        importedMasteryCount,
        importedExamCount,
        importedOverrideCount,
        importedImageCount,
      },
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (err) {
    if (stagingDir) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
    if (landedCourseDir) {
      await fs.rm(landedCourseDir, { recursive: true, force: true }).catch(() => undefined);
      await store.rebuildCoursesIndex().catch(() => undefined);
    }
    if (err instanceof z.ZodError) {
      const issue = err.issues[0];
      throw new ValidationError(
        `课程包内容 Schema 校验失败${issue?.path?.length ? `（${issue.path.join('.')}）` : ''}：${issue?.message ?? err.message}`,
      );
    }
    throw err;
  } finally {
    await zip.close();
  }
}
