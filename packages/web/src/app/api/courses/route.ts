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
    const svc = await ensureBootstrapped();
    const readOnly = isReadOnlyDemoMode();
    const all = await svc.listCourses();
    const courses = readOnly ? all.filter((c) => c.isDemo) : all;
    const dueCounts: Record<string, number> = readOnly
      ? {}
      : await svc.getCoursesDueReviewCounts(courses.map((c) => c.id));
    return NextResponse.json({ courses, dueCounts });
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
