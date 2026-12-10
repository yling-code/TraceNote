import { NextResponse } from 'next/server';
import {
  ensureBootstrapped,
  getService,
  isReadOnlyDemoMode,
  jsonError,
  readonlyDemoForbidden,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ jobId: string }> };

export async function GET(_req: Request, ctx: Ctx): Promise<NextResponse> {
  try {
    const { jobId } = await ctx.params;
    const svc = await ensureBootstrapped();
    const job = await svc.getJob(jobId);
    if (!job) return NextResponse.json({ error: `任务不存在：${jobId}` }, { status: 404 });
    if (isReadOnlyDemoMode()) {
      const course = await svc.getCourse(job.courseId);
      if (!course || !course.isDemo) {
        return NextResponse.json({ error: `任务不存在：${jobId}` }, { status: 404 });
      }
    }
    return NextResponse.json({ job, logs: await svc.getJobLogs(jobId, job.courseId, 100) });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = readonlyDemoForbidden();
  if (blocked) return blocked;
  try {
    const { jobId } = await ctx.params;
    const svc = getService();
    const b = (await req.json()) as {
      action?: 'cancel' | 'retry' | 'resume';
      useMock?: boolean;
      mockVlm?: boolean;
    };
    if (b.action === 'cancel') return NextResponse.json({ job: await svc.cancelJob(jobId) });
    if (b.action === 'retry')
      return NextResponse.json({
        job: await svc.retryJob(jobId, {
          useMock: b.useMock,
          mockVlm: b.mockVlm,
          awaitCompletion: false,
        }),
      });
    if (b.action === 'resume')
      return NextResponse.json({
        job: await svc.resumeJob(jobId, {
          useMock: b.useMock,
          mockVlm: b.mockVlm,
          awaitCompletion: false,
        }),
      });
    return NextResponse.json({ error: '不支持的 action' }, { status: 400 });
  } catch (err) {
    return jsonError(err, 400);
  }
}
