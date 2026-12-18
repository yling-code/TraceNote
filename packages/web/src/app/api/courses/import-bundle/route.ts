import { NextResponse } from 'next/server';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';
import { parseBundleUploadRequest } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'any' });
  if (blocked) return blocked;
  let cleanup: (() => Promise<void>) | undefined;
  try {
    const payload = await parseBundleUploadRequest(req);
    cleanup = payload.cleanup;
    const imported = await getService().importCourseBundle(payload.tempZipPath, {
      titleOverride: payload.titleOverride,
    });
    return NextResponse.json(imported, { status: 201 });
  } catch (err) {
    return jsonError(err, 400);
  } finally {
    await cleanup?.();
  }
}
