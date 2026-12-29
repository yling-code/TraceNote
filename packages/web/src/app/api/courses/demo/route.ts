import { NextResponse } from 'next/server';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const b = (await req.json()) as { action?: string };
    const action = typeof b.action === 'string' ? b.action.trim() : '';
    const svc = getService();
    if (action === 'dismiss') {
      const res = await svc.dismissDemoCourse();
      return NextResponse.json({ ...res, demoDismissed: true });
    }
    if (action === 'restore') {
      const course = await svc.restoreDemoCourse();
      return NextResponse.json({ restored: true, course, demoDismissed: false });
    }
    return NextResponse.json(
      {
        error: `无效的 action：${String(b.action)}（允许值：dismiss | restore）`,
        code: 'VALIDATION_ERROR',
      },
      { status: 400 },
    );
  } catch (err) {
    return jsonError(err, 400);
  }
}
