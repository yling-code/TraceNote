import { NextResponse } from 'next/server';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';
import { parseCourseUploadRequest } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json-or-multipart' });
  if (blocked) return blocked;
  let cleanup: (() => Promise<void>) | undefined;
  try {
    const { id } = await ctx.params;
    const svc = getService();
    const payload = await parseCourseUploadRequest(req);
    cleanup = payload.cleanup;
    const result = await svc.appendSourcesToCourse(id, {
      files: payload.files,
      pastedText: payload.pastedText,
      pastedTextName: payload.pastedTextName,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return jsonError(err, 400);
  } finally {
    await cleanup?.();
  }
}
