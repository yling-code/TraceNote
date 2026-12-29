import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable, Transform, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import {
  CourseNotesError,
  ValidationError,
  assertNotLegacyPptFile,
  type CreateSourceFileInput,
} from '@course-notes/core';
import {
  parsePageRanges,
  type PageRange,
  type SourceContentMode,
  type SourceKind,
} from '@course-notes/core/shared';

interface RawFileConfig {
  index?: number;
  name?: string;
  contentMode?: SourceContentMode;
  exercisePageRanges?: PageRange[] | string;
}

export interface ParsedCourseUploadPayload {
  title: string;
  description?: string;
  pastedText?: string;
  pastedTextName?: string;
  files: CreateSourceFileInput[];
  /** Remove any unconsumed temporary upload files (safe to call unconditionally in finally). */
  cleanup: () => Promise<void>;
}

const DEFAULT_MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_PART_HEADER_BYTES = 16 * 1024;
const MAX_SMALL_FIELD_BYTES = 1 * 1024 * 1024;
const MAX_PASTED_TEXT_BYTES = 20 * 1024 * 1024;
const UPLOAD_TEMP_FILE_RE = /^tracenote-(?:upload|bundle)-\d+-[a-f0-9]+\.[a-zA-Z0-9.]+$/;

function resolveMaxUploadBytes(): number {
  const raw = process.env.COURSE_NOTES_MAX_UPLOAD_BYTES?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return DEFAULT_MAX_UPLOAD_BYTES;
}

function normalizeContentMode(raw: unknown): SourceContentMode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (raw === 'auto' || raw === 'lecture' || raw === 'exercise' || raw === 'answer_key') {
    return raw;
  }
  throw new ValidationError(
    `无效解析模式："${String(raw)}"（允许值：auto | lecture | exercise | answer_key）`,
  );
}

function normalizePageRanges(raw: unknown): PageRange[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string') {
    try {
      const parsed = parsePageRanges(raw);
      return parsed.length ? parsed : undefined;
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : '无效页码区间格式');
    }
  }
  if (Array.isArray(raw)) {
    return raw.length ? (raw as PageRange[]) : undefined;
  }
  throw new ValidationError('无效 exercisePageRanges 格式');
}

function makeTempUploadPath(filename: string): string {
  const safeExt =
    path
      .extname(filename)
      .replace(/[^a-zA-Z0-9.]/g, '')
      .slice(0, 12) || '.bin';
  return path.join(
    os.tmpdir(),
    `tracenote-upload-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`,
  );
}

/**
 * Sweep orphaned `tracenote-upload-*` temporary files left behind if the process was forcefully
 * killed mid-upload (P3-4). Safe to call on server bootstrap.
 */
export async function cleanupStaleUploadTempFiles(opts?: {
  tempDir?: string;
  maxAgeMs?: number;
}): Promise<number> {
  const dir = opts?.tempDir ?? os.tmpdir();
  const maxAgeMs = opts?.maxAgeMs ?? 6 * 60 * 60 * 1000;
  const now = Date.now();
  let removed = 0;
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !UPLOAD_TEMP_FILE_RE.test(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      try {
        const st = await fs.stat(fullPath);
        if (now - st.mtimeMs >= maxAgeMs) {
          await fs.rm(fullPath, { force: true });
          removed++;
        }
      } catch {
        /* ignore concurrent removal */
      }
    }
  } catch {
    /* ignore unreadable tmp dir */
  }
  return removed;
}

/**
 * Stream any readable stream into a temp file via `stream/promises` `pipeline()`, computing
 * exact byteSize and SHA-256 in O(1) memory while handling backpressure and disk errors safely
 * (never leaks listeners and never leaves unhandled stream `error` events).
 */
export async function streamReadableToTempFile(
  readable: NodeJS.ReadableStream,
  filename: string,
  opts?: { createOutStream?: (tempPath: string) => Writable; maxBytes?: number },
): Promise<{ tempFilePath: string; byteSize: number; sha256: string }> {
  const tempFilePath = makeTempUploadPath(filename);
  const hash = crypto.createHash('sha256');
  let byteSize = 0;
  const maxBytes = opts?.maxBytes;
  const hashTransform = new Transform({
    transform(chunk, _encoding, callback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      byteSize += buf.length;
      if (maxBytes !== undefined && byteSize > maxBytes) {
        callback(
          new CourseNotesError(
            `上传请求体超过大小上限（${Math.round(maxBytes / (1024 * 1024))} MB）`,
            413,
            'FILE_TOO_LARGE',
          ),
        );
        return;
      }
      hash.update(buf);
      callback(null, buf);
    },
  });
  const out = opts?.createOutStream
    ? opts.createOutStream(tempFilePath)
    : createWriteStream(tempFilePath);

  try {
    await pipeline(readable, hashTransform, out);
    return { tempFilePath, byteSize, sha256: hash.digest('hex') };
  } catch (err) {
    await fs.rm(tempFilePath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function streamWebFileToTemp(
  file: File,
): Promise<{ tempFilePath: string; byteSize: number; sha256: string }> {
  if (typeof file.stream === 'function') {
    const nodeReadable = Readable.fromWeb(
      file.stream() as unknown as NodeWebReadableStream<Uint8Array>,
    );
    return streamReadableToTempFile(nodeReadable, file.name);
  }
  const buf = Buffer.from(await file.arrayBuffer());
  return streamReadableToTempFile(Readable.from([buf]), file.name);
}

function extractMultipartBoundary(contentType: string): string | null {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = (m?.[1] ?? m?.[2] ?? '').trim();
  return boundary || null;
}

function parsePartDisposition(headerBlock: string): { name: string; filename?: string } {
  let disposition = '';
  for (const line of headerBlock.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (key === 'content-disposition') {
      disposition = line.slice(colon + 1).trim();
      break;
    }
  }

  const nameMatch = /;\s*name=(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i.exec(disposition);
  const name = (nameMatch?.[1] ?? nameMatch?.[2] ?? '').replace(/\\(["\\])/g, '$1');

  const extFileMatch = /;\s*filename\*\s*=\s*(?:utf-8''|UTF-8'')([^;\r\n]+)/i.exec(disposition);
  if (extFileMatch?.[1]) {
    const rawVal = extFileMatch[1].trim().replace(/^"|"$/g, '');
    try {
      return { name, filename: decodeURIComponent(rawVal) };
    } catch {
      return { name, filename: rawVal };
    }
  }

  const fileMatch = /;\s*filename=(?:"((?:[^"\\]|\\.)*)"|([^;\r\n]+))/i.exec(disposition);
  if (fileMatch) {
    const filename = (fileMatch[1] ?? fileMatch[2] ?? '').trim().replace(/\\(["\\])/g, '$1');
    return { name, filename };
  }

  return { name };
}

interface ActiveFilePart {
  kind: 'file';
  rawFileIdx: number;
  filename: string;
  tempFilePath: string;
  partStream: PassThrough;
  hash: crypto.Hash;
  getByteSize: () => number;
  getPipeError: () => unknown;
  pipeSettled: Promise<void>;
}

interface ActiveFieldPart {
  kind: 'field';
  name: string;
  chunks: Buffer[];
  byteSize: number;
  maxBytes: number;
}

interface ActiveDiscardPart {
  kind: 'discard';
}

type ActivePart = ActiveFilePart | ActiveFieldPart | ActiveDiscardPart;

async function writePassThroughChunk(
  pt: PassThrough,
  chunk: Buffer,
  getPipeError: () => unknown,
): Promise<void> {
  if (chunk.length === 0) return;
  const existingErr = getPipeError();
  if (existingErr) throw existingErr;
  if (pt.destroyed) throw new Error('上传写入流已中断');
  if (pt.write(chunk)) return;

  await new Promise<void>((resolve, reject) => {
    const detach = () => {
      pt.off('drain', onDrain);
      pt.off('error', onError);
      pt.off('close', onClose);
    };
    const onDrain = () => {
      detach();
      const err = getPipeError();
      if (err) reject(err);
      else resolve();
    };
    const onError = (err: Error) => {
      detach();
      reject(err);
    };
    const onClose = () => {
      detach();
      const err = getPipeError();
      if (err) reject(err);
      else resolve();
    };
    pt.once('drain', onDrain);
    pt.once('error', onError);
    pt.once('close', onClose);
  });
}

interface StreamedMultipartFile {
  rawFileIdx: number;
  name: string;
  tempFilePath: string;
  byteSize: number;
  sha256: string;
}

/**
 * True O(1)-RAM RFC 7578 streaming `multipart/form-data` parser operating directly on `req.body`.
 * Never buffers uploaded PDFs in memory: streams each file part directly through `pipeline()`
 * into a temp file while computing SHA-256 and byte size in a single pass.
 */
async function parseMultipartStream(params: {
  body: ReadableStream<Uint8Array>;
  boundary: string;
  maxUploadBytes: number;
  tempPaths: string[];
  acceptedFileFieldNames?: Set<string>;
}): Promise<{ fields: Map<string, string>; streamedFiles: StreamedMultipartFile[] }> {
  const { body, boundary, maxUploadBytes, tempPaths } = params;
  const acceptedFileFieldNames = params.acceptedFileFieldNames ?? new Set(['files']);
  const dashBoundary = Buffer.from(`--${boundary}`, 'latin1');
  const crlfDashBoundary = Buffer.from(`\r\n--${boundary}`, 'latin1');
  const headerEndCrlf = Buffer.from('\r\n\r\n', 'latin1');
  const headerEndLf = Buffer.from('\n\n', 'latin1');

  const fields = new Map<string, string>();
  const streamedFiles: StreamedMultipartFile[] = [];

  type ParserState = 'PREAMBLE' | 'AFTER_BOUNDARY' | 'HEADERS' | 'BODY' | 'DONE';
  let state: ParserState = 'PREAMBLE';
  let buf: Buffer = Buffer.alloc(0);
  let activePart: ActivePart | null = null;
  let rawFileIdx = 0;
  let totalBytes = 0;

  const startPart = (headerBlock: string) => {
    const { name, filename } = parsePartDisposition(headerBlock);
    if (filename !== undefined) {
      if (acceptedFileFieldNames.has(name)) {
        const thisIdx = rawFileIdx++;
        const tempFilePath = makeTempUploadPath(filename || 'upload.bin');
        tempPaths.push(tempFilePath);
        const partStream = new PassThrough();
        const hash = crypto.createHash('sha256');
        let partBytes = 0;
        let pipeError: unknown = null;
        const hashTransform = new Transform({
          transform(chunk, _enc, cb) {
            const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            partBytes += b.length;
            hash.update(b);
            cb(null, b);
          },
        });
        const out = createWriteStream(tempFilePath);
        const pipeSettled = pipeline(partStream, hashTransform, out).catch((err) => {
          pipeError = err;
        });
        activePart = {
          kind: 'file',
          rawFileIdx: thisIdx,
          filename,
          tempFilePath,
          partStream,
          hash,
          getByteSize: () => partBytes,
          getPipeError: () => pipeError,
          pipeSettled,
        };
      } else {
        activePart = { kind: 'discard' };
      }
      return;
    }

    if (!name) {
      activePart = { kind: 'discard' };
      return;
    }

    activePart = {
      kind: 'field',
      name,
      chunks: [],
      byteSize: 0,
      maxBytes: name === 'pastedText' ? MAX_PASTED_TEXT_BYTES : MAX_SMALL_FIELD_BYTES,
    };
  };

  const writeActivePart = async (slice: Buffer) => {
    if (!activePart || slice.length === 0) return;
    if (activePart.kind === 'discard') return;
    if (activePart.kind === 'field') {
      activePart.byteSize += slice.length;
      if (activePart.byteSize > activePart.maxBytes) {
        throw new CourseNotesError(
          `表单字段 ${activePart.name} 超出大小限制`,
          413,
          'FIELD_TOO_LARGE',
        );
      }
      activePart.chunks.push(Buffer.from(slice));
      return;
    }
    await writePassThroughChunk(activePart.partStream, slice, activePart.getPipeError);
  };

  const finishActivePart = async () => {
    if (!activePart) return;
    const part = activePart;
    activePart = null;
    if (part.kind === 'discard') return;
    if (part.kind === 'field') {
      fields.set(part.name, Buffer.concat(part.chunks).toString('utf8'));
      return;
    }
    part.partStream.end();
    await part.pipeSettled;
    const pipeErr = part.getPipeError();
    if (pipeErr) throw pipeErr;

    const byteSize = part.getByteSize();
    if (byteSize > 0 && part.filename) {
      streamedFiles.push({
        rawFileIdx: part.rawFileIdx,
        name: part.filename,
        tempFilePath: part.tempFilePath,
        byteSize,
        sha256: part.hash.digest('hex'),
      });
    } else {
      await fs.rm(part.tempFilePath, { force: true }).catch(() => undefined);
    }
  };

  const abortActivePart = async (err: unknown) => {
    if (!activePart) return;
    const part = activePart;
    activePart = null;
    if (part.kind === 'file') {
      part.partStream.destroy(err instanceof Error ? err : new Error(String(err)));
      await part.pipeSettled;
    }
  };

  const reader = body.getReader();
  try {
    while (state !== 'DONE') {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxUploadBytes) {
        throw new CourseNotesError(
          `上传请求体超过大小上限（${Math.round(maxUploadBytes / (1024 * 1024))} MB）`,
          413,
          'FILE_TOO_LARGE',
        );
      }

      const chunkBuf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      buf = buf.length === 0 ? chunkBuf : Buffer.concat([buf, chunkBuf]);

      while (true) {
        if (state === 'PREAMBLE') {
          if (
            buf.length >= dashBoundary.length &&
            buf.subarray(0, dashBoundary.length).equals(dashBoundary)
          ) {
            buf = buf.subarray(dashBoundary.length);
            state = 'AFTER_BOUNDARY';
            continue;
          }
          const idx = buf.indexOf(crlfDashBoundary);
          if (idx >= 0) {
            buf = buf.subarray(idx + crlfDashBoundary.length);
            state = 'AFTER_BOUNDARY';
            continue;
          }
          if (buf.length > crlfDashBoundary.length) {
            buf = buf.subarray(buf.length - crlfDashBoundary.length);
          }
          break;
        }

        if (state === 'AFTER_BOUNDARY') {
          if (buf.length < 2) break;
          if (buf[0] === 0x2d && buf[1] === 0x2d) {
            // `--` closing boundary
            state = 'DONE';
            buf = Buffer.alloc(0);
            break;
          }
          if (buf[0] === 0x0d && buf[1] === 0x0a) {
            buf = buf.subarray(2);
            state = 'HEADERS';
            continue;
          }
          if (buf[0] === 0x0a) {
            buf = buf.subarray(1);
            state = 'HEADERS';
            continue;
          }
          throw new ValidationError('无效的 multipart/form-data 边界格式');
        }

        if (state === 'HEADERS') {
          let sepIdx = buf.indexOf(headerEndCrlf);
          let sepLen = 4;
          if (sepIdx < 0) {
            const lfIdx = buf.indexOf(headerEndLf);
            if (lfIdx >= 0) {
              sepIdx = lfIdx;
              sepLen = 2;
            }
          }
          if (sepIdx < 0) {
            if (buf.length > MAX_PART_HEADER_BYTES) {
              throw new ValidationError('Multipart 分段头部过大');
            }
            break;
          }
          const headerBlock = buf.subarray(0, sepIdx).toString('utf8');
          buf = buf.subarray(sepIdx + sepLen);
          startPart(headerBlock);
          state = 'BODY';
          continue;
        }

        if (state === 'BODY') {
          const idx = buf.indexOf(crlfDashBoundary);
          if (idx >= 0) {
            if (idx > 0) {
              await writeActivePart(buf.subarray(0, idx));
            }
            await finishActivePart();
            buf = buf.subarray(idx + crlfDashBoundary.length);
            state = 'AFTER_BOUNDARY';
            continue;
          }
          const safeLen = buf.length - (crlfDashBoundary.length - 1);
          if (safeLen > 0) {
            await writeActivePart(buf.subarray(0, safeLen));
            buf = buf.subarray(safeLen);
          }
          break;
        }
      }
    }

    if (state !== 'DONE') {
      throw new ValidationError('上传请求体不完整或连接已中断');
    }
    return { fields, streamedFiles };
  } catch (err) {
    await abortActivePart(err);
    throw err;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function assertNotLegacyPptUpload(
  filename: string,
  opts?: { tempFilePath?: string; buffer?: Buffer },
): Promise<void> {
  assertNotLegacyPptFile(filename);
  if (opts?.buffer && opts.buffer.length >= 4) {
    assertNotLegacyPptFile(filename, opts.buffer.subarray(0, 8));
    return;
  }
  if (opts?.tempFilePath) {
    const fh = await fs.open(opts.tempFilePath, 'r').catch(() => null);
    if (!fh) return;
    try {
      const head = Buffer.allocUnsafe(8);
      const { bytesRead } = await fh.read(head, 0, 8, 0);
      assertNotLegacyPptFile(filename, head.subarray(0, bytesRead));
    } finally {
      await fh.close().catch(() => undefined);
    }
  }
}

export async function parseCourseUploadRequest(req: Request): Promise<ParsedCourseUploadPayload> {
  let title = '';
  let description: string | undefined;
  let pastedText: string | undefined;
  let pastedTextName: string | undefined;
  const files: CreateSourceFileInput[] = [];
  const tempPaths: string[] = [];
  const cleanup = async () => {
    await Promise.all(tempPaths.map((p) => fs.rm(p, { force: true }).catch(() => undefined)));
  };

  try {
    const contentType = req.headers.get('content-type') ?? '';
    const maxUploadBytes = resolveMaxUploadBytes();
    const contentLengthHeader = req.headers.get('content-length')?.trim();
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > maxUploadBytes) {
        throw new CourseNotesError(
          `上传请求体超过大小上限（${Math.round(maxUploadBytes / (1024 * 1024))} MB）`,
          413,
          'FILE_TOO_LARGE',
        );
      }
    }

    if (contentType.toLowerCase().includes('multipart/form-data')) {
      const boundary = extractMultipartBoundary(contentType);
      if (boundary && req.body) {
        // True streaming path: parses multipart directly from req.body without buffering PDFs in RAM
        const { fields, streamedFiles } = await parseMultipartStream({
          body: req.body,
          boundary,
          maxUploadBytes,
          tempPaths,
        });

        title = (fields.get('title') ?? '').trim();
        description = (fields.get('description') ?? '').trim() || undefined;
        pastedText = (fields.get('pastedText') ?? '').trim() || undefined;
        pastedTextName = (fields.get('pastedTextName') ?? '').trim() || undefined;

        const defaultMode = normalizeContentMode(fields.get('contentMode'));
        const defaultRanges = normalizePageRanges(fields.get('exercisePageRanges'));
        let fileConfigs: RawFileConfig[] = [];
        const rawCfg = fields.get('fileConfigs');
        if (rawCfg && rawCfg.trim()) {
          const parsed = JSON.parse(rawCfg) as unknown;
          if (Array.isArray(parsed)) fileConfigs = parsed as RawFileConfig[];
        }

        for (const sf of streamedFiles) {
          await assertNotLegacyPptUpload(sf.name, { tempFilePath: sf.tempFilePath });
          const cfg =
            fileConfigs.find((c) => c.index === sf.rawFileIdx) ??
            fileConfigs.find((c) => c.name === sf.name);
          const lower = sf.name.toLowerCase();
          const isSlide = lower.endsWith('.pdf') || lower.endsWith('.pptx');
          files.push({
            name: sf.name,
            tempFilePath: sf.tempFilePath,
            byteSize: sf.byteSize,
            sha256: sf.sha256,
            contentMode: isSlide
              ? (normalizeContentMode(cfg?.contentMode) ?? defaultMode)
              : undefined,
            exercisePageRanges: isSlide
              ? (normalizePageRanges(cfg?.exercisePageRanges) ?? defaultRanges)
              : undefined,
          });
        }
      } else {
        // Fallback path when synthetic Request lacks req.body stream
        const form = await req.formData();
        title = String(form.get('title') ?? '').trim();
        description = String(form.get('description') ?? '').trim() || undefined;
        pastedText = String(form.get('pastedText') ?? '').trim() || undefined;
        pastedTextName = String(form.get('pastedTextName') ?? '').trim() || undefined;

        const defaultMode = normalizeContentMode(form.get('contentMode'));
        const defaultRanges = normalizePageRanges(form.get('exercisePageRanges'));
        let fileConfigs: RawFileConfig[] = [];
        const rawCfg = form.get('fileConfigs');
        if (typeof rawCfg === 'string' && rawCfg.trim()) {
          const parsed = JSON.parse(rawCfg) as unknown;
          if (Array.isArray(parsed)) fileConfigs = parsed as RawFileConfig[];
        }

        const rawFiles = form.getAll('files');
        let rawFileIdx = 0;
        for (const e of rawFiles) {
          if (!(e instanceof File)) continue;
          const thisIdx = rawFileIdx++;
          if (e.size <= 0) continue;
          const cfg =
            fileConfigs.find((c) => c.index === thisIdx) ??
            fileConfigs.find((c) => c.name === e.name);
          const lower = e.name.toLowerCase();
          const isSlide = lower.endsWith('.pdf') || lower.endsWith('.pptx');
          const streamed = await streamWebFileToTemp(e);
          tempPaths.push(streamed.tempFilePath);
          await assertNotLegacyPptUpload(e.name, { tempFilePath: streamed.tempFilePath });
          files.push({
            name: e.name,
            tempFilePath: streamed.tempFilePath,
            byteSize: streamed.byteSize,
            sha256: streamed.sha256,
            contentMode: isSlide
              ? (normalizeContentMode(cfg?.contentMode) ?? defaultMode)
              : undefined,
            exercisePageRanges: isSlide
              ? (normalizePageRanges(cfg?.exercisePageRanges) ?? defaultRanges)
              : undefined,
          });
        }
      }
    } else {
      const b = (await req.json()) as {
        title?: string;
        description?: string;
        pastedText?: string;
        pastedTextName?: string;
        contentMode?: SourceContentMode;
        exercisePageRanges?: PageRange[] | string;
        files?: Array<{
          name: string;
          kind?: SourceKind;
          content?: string;
          base64?: string;
          contentMode?: SourceContentMode;
          exercisePageRanges?: PageRange[] | string;
        }>;
      };
      title = String(b.title ?? '').trim();
      description = b.description?.trim() || undefined;
      pastedText = b.pastedText?.trim() || undefined;
      pastedTextName = b.pastedTextName?.trim() || undefined;
      const defaultMode = normalizeContentMode(b.contentMode);
      const defaultRanges = normalizePageRanges(b.exercisePageRanges);

      for (const f of b.files ?? []) {
        const buf = f.base64 ? Buffer.from(f.base64, 'base64') : undefined;
        await assertNotLegacyPptUpload(f.name, { buffer: buf });
        const lower = f.name.toLowerCase();
        const isSlide =
          f.kind === 'pdf' ||
          f.kind === 'pptx' ||
          lower.endsWith('.pdf') ||
          lower.endsWith('.pptx');
        files.push({
          name: f.name,
          kind: f.kind,
          buffer: buf,
          content: f.base64 ? undefined : (f.content ?? ''),
          contentMode: isSlide ? (normalizeContentMode(f.contentMode) ?? defaultMode) : undefined,
          exercisePageRanges: isSlide
            ? (normalizePageRanges(f.exercisePageRanges) ?? defaultRanges)
            : undefined,
        });
      }
    }

    return { title, description, pastedText, pastedTextName, files, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export interface ParsedBundleUploadPayload {
  tempZipPath: string;
  filename: string;
  byteSize: number;
  sha256: string;
  titleOverride?: string;
  cleanup: () => Promise<void>;
}

const BUNDLE_FILE_FIELDS = new Set(['file', 'bundle', 'files']);

/**
 * Stream an uploaded `.tracenote.zip` course bundle to a temporary file on disk in O(1) RAM.
 * Supports `multipart/form-data` (streaming RFC 7578 parser or FormData fallback) and raw
 * `application/zip` / `application/octet-stream` binary streams.
 */
export async function readRequestBufferWithLimit(
  req: Request,
  maxBytes: number,
  label = '请求体',
): Promise<Buffer> {
  const contentLengthHeader = req.headers.get('content-length')?.trim();
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new CourseNotesError(
        `${label}超过大小上限（${maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`}）`,
        413,
        'FILE_TOO_LARGE',
      );
    }
  }

  if (!req.body) {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new CourseNotesError(
        `${label}超过大小上限（${maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`}）`,
        413,
        'FILE_TOO_LARGE',
      );
    }
    return buf;
  }

  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new CourseNotesError(
          `${label}超过大小上限（${maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`}）`,
          413,
          'FILE_TOO_LARGE',
        );
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks, total);
  } finally {
    reader.releaseLock();
  }
}

export async function parseBundleUploadRequest(req: Request): Promise<ParsedBundleUploadPayload> {
  const tempPaths: string[] = [];
  const cleanup = async () => {
    await Promise.all(tempPaths.map((p) => fs.rm(p, { force: true }).catch(() => undefined)));
  };

  try {
    const rawContentType = (req.headers.get('content-type') ?? '').trim();
    const mime = rawContentType.toLowerCase().split(';')[0]?.trim() ?? '';
    const maxUploadBytes = resolveMaxUploadBytes();
    const contentLengthHeader = req.headers.get('content-length')?.trim();
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > maxUploadBytes) {
        throw new CourseNotesError(
          `课程包超过大小上限（${Math.round(maxUploadBytes / (1024 * 1024))} MB）`,
          413,
          'FILE_TOO_LARGE',
        );
      }
    }

    const urlTitleOverride =
      new URL(req.url).searchParams.get('titleOverride')?.trim() || undefined;

    if (mime === 'multipart/form-data') {
      const boundary = extractMultipartBoundary(rawContentType);
      if (boundary && req.body) {
        const { fields, streamedFiles } = await parseMultipartStream({
          body: req.body,
          boundary,
          maxUploadBytes,
          tempPaths,
          acceptedFileFieldNames: BUNDLE_FILE_FIELDS,
        });
        const uploaded = streamedFiles[0];
        if (!uploaded) {
          throw new ValidationError('缺少上传的课程分享包文件（字段名 file 或 bundle）');
        }
        const titleOverride = (fields.get('titleOverride') ?? '').trim() || urlTitleOverride;
        return {
          tempZipPath: uploaded.tempFilePath,
          filename: uploaded.name,
          byteSize: uploaded.byteSize,
          sha256: uploaded.sha256,
          titleOverride,
          cleanup,
        };
      }

      const form = await req.formData();
      const entry = form.get('file') ?? form.get('bundle') ?? form.get('files');
      if (!(entry instanceof File) || entry.size <= 0) {
        throw new ValidationError('缺少上传的课程分享包文件（字段名 file 或 bundle）');
      }
      if (entry.size > maxUploadBytes) {
        throw new CourseNotesError(
          `课程包超过大小上限（${Math.round(maxUploadBytes / (1024 * 1024))} MB）`,
          413,
          'FILE_TOO_LARGE',
        );
      }
      const streamed = await streamWebFileToTemp(entry);
      tempPaths.push(streamed.tempFilePath);
      const formTitle = form.get('titleOverride');
      const titleOverride =
        (typeof formTitle === 'string' ? formTitle.trim() : '') || urlTitleOverride;
      return {
        tempZipPath: streamed.tempFilePath,
        filename: entry.name || 'course.tracenote.zip',
        byteSize: streamed.byteSize,
        sha256: streamed.sha256,
        titleOverride,
        cleanup,
      };
    }

    if (mime === 'application/zip' || mime === 'application/octet-stream') {
      if (!req.body) {
        const arrBuf = await req.arrayBuffer();
        if (arrBuf.byteLength <= 0) {
          throw new ValidationError('上传的课程分享包内容为空');
        }
        if (arrBuf.byteLength > maxUploadBytes) {
          throw new CourseNotesError(
            `课程包超过大小上限（${Math.round(maxUploadBytes / (1024 * 1024))} MB）`,
            413,
            'FILE_TOO_LARGE',
          );
        }
        const streamed = await streamReadableToTempFile(
          Readable.from([Buffer.from(arrBuf)]),
          'bundle.tracenote.zip',
        );
        tempPaths.push(streamed.tempFilePath);
        return {
          tempZipPath: streamed.tempFilePath,
          filename: 'course.tracenote.zip',
          byteSize: streamed.byteSize,
          sha256: streamed.sha256,
          titleOverride: urlTitleOverride,
          cleanup,
        };
      }

      const nodeSrc = Readable.fromWeb(req.body as unknown as NodeWebReadableStream<Uint8Array>);
      const streamed = await streamReadableToTempFile(nodeSrc, 'bundle.tracenote.zip', {
        maxBytes: maxUploadBytes,
      });
      tempPaths.push(streamed.tempFilePath);
      if (streamed.byteSize <= 0) {
        throw new ValidationError('上传的课程分享包内容为空');
      }
      return {
        tempZipPath: streamed.tempFilePath,
        filename: 'course.tracenote.zip',
        byteSize: streamed.byteSize,
        sha256: streamed.sha256,
        titleOverride: urlTitleOverride,
        cleanup,
      };
    }

    throw new CourseNotesError(
      '请求 Content-Type 必须为 multipart/form-data 或 application/zip。',
      415,
      'UNSUPPORTED_MEDIA_TYPE',
    );
  } catch (err) {
    await cleanup();
    throw err;
  }
}
