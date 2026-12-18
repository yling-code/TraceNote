import { NextResponse } from 'next/server';
import type { MasteryStatus } from '@course-notes/core/shared';
import {
  ensureBootstrapped,
  getService,
  guardMutationRequest,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  try {
    const { id } = await ctx.params;
    const svc = await ensureBootstrapped();
    if (isReadOnlyDemoMode()) {
      const course = await svc.getCourse(id);
      if (course && !course.isDemo) {
        return NextResponse.json({ error: `课程不存在：${id}` }, { status: 404 });
      }
    }
    const sp = new URL(req.url).searchParams;
    const chapterId = sp.get('chapterId')?.trim() || undefined;
    const parentTitle = sp.get('parentTitle')?.trim() || undefined;
    return NextResponse.json(await svc.getCourseMastery(id, { chapterId, parentTitle }));
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const svc = getService();
    const b = (await req.json()) as {
      questionId?: string;
      status?: MasteryStatus | null;
      lastAnswer?: string;
      incrementAttempt?: boolean;
      idempotencyKey?: string;
    };
    const questionId = b.questionId?.trim();
    if (!questionId) {
      return NextResponse.json({ error: '缺少 questionId' }, { status: 400 });
    }
    if (!('status' in b) || b.status === undefined) {
      return NextResponse.json(
        { error: '缺少 status 字段（允许值：mastered | review | wrong | null）' },
        { status: 400 },
      );
    }
    if (
      b.status !== null &&
      b.status !== 'mastered' &&
      b.status !== 'review' &&
      b.status !== 'wrong'
    ) {
      return NextResponse.json(
        {
          error: `无效的 status 值：${String(b.status)}（允许值：mastered | review | wrong | null）`,
        },
        { status: 400 },
      );
    }
    const idempotencyKey =
      typeof b.idempotencyKey === 'string' && b.idempotencyKey.trim().length > 0
        ? b.idempotencyKey.trim().slice(0, 128)
        : undefined;
    const res = await svc.setQuestionMastery(id, {
      questionId,
      status: b.status,
      lastAnswer: b.lastAnswer,
      incrementAttempt: b.incrementAttempt,
      idempotencyKey,
    });
    return NextResponse.json(res);
  } catch (err) {
    return jsonError(err, 400);
  }
}

export async function DELETE(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const svc = getService();
    const sp = new URL(req.url).searchParams;
    let chapterId = sp.get('chapterId')?.trim() || undefined;
    let parentTitle = sp.get('parentTitle')?.trim() || undefined;
    if (!chapterId && !parentTitle) {
      try {
        const body = (await req.json()) as { chapterId?: string; parentTitle?: string };
        chapterId = body.chapterId?.trim() || undefined;
        parentTitle = body.parentTitle?.trim() || undefined;
      } catch {
        /* optional body */
      }
    }
    await svc.resetCourseMastery(id, { chapterId, parentTitle });
    const latest = await svc.getCourseMastery(id, { chapterId, parentTitle });
    return NextResponse.json({ reset: true, ...latest });
  } catch (err) {
    return jsonError(err, 400);
  }
}
