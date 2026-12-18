import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { DEMO_COURSE_ID } from '@course-notes/core/shared';
import { ensureBootstrapped, isReadOnlyDemoMode, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

function parseBoolParam(val: string | null, defaultValue: boolean): boolean {
  if (val === null) return defaultValue;
  const v = val.trim().toLowerCase();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return defaultValue;
}

function encodeRfc5987(filename: string): string {
  return encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  let cleanup: (() => Promise<void>) | undefined;
  try {
    const { id } = await ctx.params;
    const readOnlyDemo = isReadOnlyDemoMode();
    if (readOnlyDemo && id !== DEMO_COURSE_ID) {
      return NextResponse.json(
        {
          error: '当前为在线只读演示模式，仅允许导出内置示例课。',
          code: 'READONLY_DEMO',
        },
        { status: 403 },
      );
    }

    const svc = await ensureBootstrapped();
    const sp = new URL(req.url).searchParams;
    const includeRawFiles = parseBoolParam(sp.get('includeRawFiles'), true);
    const includeMastery = readOnlyDemo ? false : parseBoolParam(sp.get('includeMastery'), false);
    const includeUserOverrides = parseBoolParam(sp.get('includeUserOverrides'), false);

    const exported = await svc.exportCourseBundle(id, {
      includeRawFiles,
      includeMastery,
      includeUserOverrides,
    });
    cleanup = exported.cleanup;

    const nodeStream = createReadStream(exported.tempZipPath);
    const triggerCleanup = () => {
      void exported.cleanup();
    };
    nodeStream.once('close', triggerCleanup);
    nodeStream.once('error', triggerCleanup);

    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

    // Ownership of cleanup now belongs to the response stream lifecycle
    cleanup = undefined;

    return new Response(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(exported.byteSize),
        'Content-Disposition': `attachment; filename="course.tracenote.zip"; filename*=UTF-8''${encodeRfc5987(exported.filename)}`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    await cleanup?.();
    return jsonError(err, 400);
  }
}
