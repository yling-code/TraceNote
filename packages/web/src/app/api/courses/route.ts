import { NextResponse } from 'next/server';
import type { CreateSourceFileInput } from '@course-notes/core';
import { ensureBootstrapped, getService, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  try {
    return NextResponse.json({ courses: await (await ensureBootstrapped()).listCourses() });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request): Promise<NextResponse> {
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
      for (const e of form.getAll('files')) {
        if (e instanceof File && e.size > 0)
          files.push({ name: e.name, buffer: Buffer.from(await e.arrayBuffer()) });
      }
    } else {
      const b = (await req.json()) as {
        title?: string;
        description?: string;
        pastedText?: string;
        pastedTextName?: string;
        files?: Array<{ name: string; content?: string }>;
      };
      title = String(b.title ?? '').trim();
      description = b.description?.trim() || undefined;
      pastedText = b.pastedText?.trim() || undefined;
      pastedTextName = b.pastedTextName?.trim() || undefined;
      for (const f of b.files ?? []) files.push({ name: f.name, content: f.content ?? '' });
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
