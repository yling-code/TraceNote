import { NextResponse } from 'next/server';
import type { CreateSourceFileInput } from '@course-notes/core';
import {
  parsePageRanges,
  type PageRange,
  type SourceContentMode,
  type SourceKind,
} from '@course-notes/core/shared';
import {
  ensureBootstrapped,
  getService,
  isReadOnlyDemoMode,
  jsonError,
  readonlyDemoForbidden,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

interface RawFileConfig {
  index?: number;
  name?: string;
  contentMode?: SourceContentMode;
  exercisePageRanges?: PageRange[] | string;
}

function normalizeContentMode(raw: unknown): SourceContentMode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (raw === 'auto' || raw === 'lecture' || raw === 'exercise') return raw;
  throw new Error(`无效解析模式："${String(raw)}"（允许值：auto | lecture | exercise）`);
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

export async function GET(): Promise<NextResponse> {
  try {
    const all = await (await ensureBootstrapped()).listCourses();
    const courses = isReadOnlyDemoMode() ? all.filter((c) => c.isDemo) : all;
    return NextResponse.json({ courses });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = readonlyDemoForbidden();
  if (blocked) return blocked;
  try {
    const svc = getService();
    let title = '',
      description: string | undefined,
      pastedText: string | undefined,
      pastedTextName: string | undefined;
    const files: CreateSourceFileInput[] = [];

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
          files.push({
            name: e.name,
            buffer: Buffer.from(await e.arrayBuffer()),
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

    const created = await svc.createCourse({
      title,
      description,
      files,
      pastedText,
      pastedTextName,
    });
    return NextResponse.json(await svc.ingestCourse(created.id), { status: 201 });
  } catch (err) {
    return jsonError(err, 400);
  }
}
