import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { SAFE_QUESTION_IMAGE_ID_RE } from '@course-notes/core';
import { ensureBootstrapped, isReadOnlyDemoMode, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; imageId: string }> };

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  try {
    const { id, imageId } = await ctx.params;
    if (!SAFE_QUESTION_IMAGE_ID_RE.test(imageId)) {
      return NextResponse.json({ error: `非法图片 ID：${imageId}` }, { status: 400 });
    }
    const svc = await ensureBootstrapped();
    if (isReadOnlyDemoMode()) {
      const course = await svc.getCourse(id);
      if (!course || !course.isDemo) {
        return NextResponse.json({ error: `图片不存在：${imageId}` }, { status: 404 });
      }
    }
    const found = await svc.getQuestionImagePath(id, imageId);
    if (!found) {
      return NextResponse.json({ error: `图片不存在：${imageId}` }, { status: 404 });
    }
    return new Response(Readable.toWeb(createReadStream(found.filePath)) as ReadableStream, {
      status: 200,
      headers: {
        'Content-Type': found.mimeType,
        'Content-Length': String(found.byteSize),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch (err) {
    return jsonError(err, 400);
  }
}
