import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CreateSourceFileInput } from '@course-notes/core';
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

function normalizeContentMode(raw: unknown): SourceContentMode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (raw === 'auto' || raw === 'lecture' || raw === 'exercise' || raw === 'answer_key') {
    return raw;
  }
  throw new Error(
    `无效解析模式："${String(raw)}"（允许值：auto | lecture | exercise | answer_key）`,
  );
}

function normalizePageRanges(raw: unknown): PageRange[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string') {
    const parsed = parsePageRanges(raw);
    return parsed.length ? parsed : undefined;
  }
  if (Array.isArray(raw)) {
    return raw.length ? (raw as PageRange[]) : undefined;
  }
  throw new Error('无效 exercisePageRanges 格式');
}

/**
 * Stream a Web `File` chunk-by-chunk into a temp file while simultaneously computing SHA-256
 * and byteSize in O(1) memory (prevents OOM on 200 MB+ PDFs).
 */
async function streamWebFileToTemp(
  file: File,
): Promise<{ tempFilePath: string; byteSize: number; sha256: string }> {
  const safeExt =
    path
      .extname(file.name)
      .replace(/[^a-zA-Z0-9.]/g, '')
      .slice(0, 12) || '.bin';
  const tempFilePath = path.join(
    os.tmpdir(),
    `tracenote-upload-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`,
  );
  const hash = crypto.createHash('sha256');
  let byteSize = 0;

  const out = createWriteStream(tempFilePath);
  const writeChunk = (chunk: Uint8Array): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (out.write(chunk)) {
        resolve();
      } else {
        out.once('drain', resolve);
        out.once('error', reject);
      }
    });

  try {
    if (typeof file.stream === 'function') {
      const reader = file.stream().getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            byteSize += value.byteLength;
            hash.update(value);
            await writeChunk(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const buf = Buffer.from(await file.arrayBuffer());
      byteSize = buf.byteLength;
      hash.update(buf);
      await writeChunk(buf);
    }

    await new Promise<void>((resolve, reject) => {
      out.once('error', reject);
      out.end(() => resolve());
    });
    return { tempFilePath, byteSize, sha256: hash.digest('hex') };
  } catch (err) {
    out.destroy();
    await fs.rm(tempFilePath, { force: true }).catch(() => undefined);
    throw err;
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
    if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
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
      let fileIdx = 0;
      for (const e of rawFiles) {
        if (e instanceof File && e.size > 0) {
          const cfg =
            fileConfigs.find((c) => c.index === fileIdx) ??
            fileConfigs.find((c) => c.name === e.name);
          const isPdf = e.name.toLowerCase().endsWith('.pdf');
          const streamed = await streamWebFileToTemp(e);
          tempPaths.push(streamed.tempFilePath);
          files.push({
            name: e.name,
            tempFilePath: streamed.tempFilePath,
            byteSize: streamed.byteSize,
            sha256: streamed.sha256,
            contentMode: isPdf
              ? (normalizeContentMode(cfg?.contentMode) ?? defaultMode)
              : undefined,
            exercisePageRanges: isPdf
              ? (normalizePageRanges(cfg?.exercisePageRanges) ?? defaultRanges)
              : undefined,
          });
          fileIdx++;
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
        const isPdf = f.kind === 'pdf' || f.name.toLowerCase().endsWith('.pdf');
        files.push({
          name: f.name,
          kind: f.kind,
          buffer: f.base64 ? Buffer.from(f.base64, 'base64') : undefined,
          content: f.base64 ? undefined : (f.content ?? ''),
          contentMode: isPdf ? (normalizeContentMode(f.contentMode) ?? defaultMode) : undefined,
          exercisePageRanges: isPdf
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
