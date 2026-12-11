import { NextResponse } from 'next/server';
import {
  ensureBootstrapped,
  getService,
  guardMutationRequest,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';
import { parseCourseUploadRequest } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';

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
  const blocked = guardMutationRequest(req, { contentType: 'json-or-multipart' });
  if (blocked) return blocked;
  let cleanup: (() => Promise<void>) | undefined;
  try {
    const svc = getService();
    const payload = await parseCourseUploadRequest(req);
    cleanup = payload.cleanup;
    const created = await svc.createCourse({
      title: payload.title,
      description: payload.description,
      files: payload.files,
      pastedText: payload.pastedText,
      pastedTextName: payload.pastedTextName,
    });
    return NextResponse.json(await svc.ingestCourse(created.id), { status: 201 });
  } catch (err) {
    return jsonError(err, 400);
  } finally {
    await cleanup?.();
  }
}
