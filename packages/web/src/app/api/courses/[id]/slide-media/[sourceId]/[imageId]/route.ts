import fs from 'node:fs/promises';
import { NextResponse } from 'next/server';
import { DEMO_COURSE_ID, SAFE_SLIDE_IMAGE_ID_RE } from '@course-notes/core';
import {
  assertSafeReadRequest,
  ensureBootstrapped,
  isReadOnlyDemoMode,
  jsonError,
  readonlyDemoForbidden,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

const SAFE_ROUTE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

type Ctx = { params: Promise<{ id: string; sourceId: string; imageId: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const readBlocked = assertSafeReadRequest(req);
  if (readBlocked) return readBlocked;
  try {
    const { id, sourceId, imageId } = await ctx.params;
    if (!SAFE_ROUTE_ID_RE.test(id)) {
      return NextResponse.json(
        { error: `非法课程 ID：${id}`, code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }
    if (!SAFE_ROUTE_ID_RE.test(sourceId)) {
      return NextResponse.json(
        { error: `非法来源 ID：${sourceId}`, code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }
    if (!SAFE_SLIDE_IMAGE_ID_RE.test(imageId)) {
      return NextResponse.json(
        { error: `非法课件图片 ID：${imageId}`, code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }
    if (isReadOnlyDemoMode() && id !== DEMO_COURSE_ID) {
      return readonlyDemoForbidden()!;
    }
    const svc = await ensureBootstrapped();
    const found = await svc.getSlideMediaPath(id, sourceId, imageId);
    if (!found) {
      return NextResponse.json(
        { error: `课件图片不存在：${imageId}`, code: 'NOT_FOUND' },
        { status: 404 },
      );
    }
    // Atomic single buffer read (images are already capped at 10 MiB) guarantees exact Content-Length parity
    const bytes = await fs.readFile(found.filePath);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': found.mimeType,
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'private, no-cache',
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return NextResponse.json({ error: '课件图片不存在', code: 'NOT_FOUND' }, { status: 404 });
    }
    return jsonError(err, 400);
  }
}
