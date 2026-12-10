import { NextResponse } from 'next/server';
import {
  ensureBootstrapped,
  getService,
  jsonError,
  readonlyDemoForbidden,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  try {
    const { id } = await ctx.params;
    const svc = await ensureBootstrapped();
    const sp = new URL(req.url).searchParams;
    const view = sp.get('view');
    if (view === 'chapter') {
      const cid = sp.get('chapterId')?.trim() ?? '';
      const detail = await svc.getChapterDetail(id, cid);
      return detail
        ? NextResponse.json(detail)
        : NextResponse.json({ error: `章节不存在：${cid}` }, { status: 404 });
    }
    if (view === 'segments') {
      const sid = sp.get('sourceId')?.trim();
      if (!sid) return NextResponse.json({ error: '缺少 sourceId' }, { status: 400 });
      return NextResponse.json(
        await svc.getSourceSegments(id, sid, {
          offset: Number(sp.get('offset') ?? 0) || 0,
          limit: Number(sp.get('limit') ?? 0) || undefined,
        }),
      );
    }
    if (view === 'questions') {
      return NextResponse.json({
        questions: await svc.getCourseQuestions(id, sp.get('chapterId')?.trim() || undefined),
      });
    }
    const overview = await svc.getCourseOverview(id);
    if (!overview) return NextResponse.json({ error: `课程不存在：${id}` }, { status: 404 });
    return NextResponse.json({ ...overview, jobs: await svc.listJobs(id) });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(_req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = readonlyDemoForbidden();
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    return (await getService().deleteCourse(id))
      ? NextResponse.json({ deleted: true })
      : NextResponse.json({ error: `课程不存在：${id}` }, { status: 404 });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = readonlyDemoForbidden();
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const svc = getService();
    const b = (await req.json()) as {
      action?: string;
      mode?: 'trial' | 'full';
      maxChapters?: number;
      maxPages?: number;
      useMock?: boolean;
      mockVlm?: boolean;
    };
    if (b.action === 'ingest')
      return NextResponse.json(
        await svc.ingestCourse(id, { trialMaxChapters: b.maxChapters, trialMaxPages: b.maxPages }),
      );
    if (b.action === 'estimate')
      return NextResponse.json({
        estimate: await svc.estimateCourse(id, {
          trialMaxChapters: b.maxChapters,
          trialMaxPages: b.maxPages,
        }),
      });
    if (b.action === 'build') {
      const job = await svc.startBuildJob(id, {
        mode: b.mode ?? 'full',
        maxChapters: b.maxChapters,
        maxPages: b.maxPages,
        useMock: b.useMock,
        mockVlm: b.mockVlm,
        awaitCompletion: false,
      });
      return NextResponse.json({ job }, { status: 202 });
    }
    return NextResponse.json({ error: '不支持的 action' }, { status: 400 });
  } catch (err) {
    return jsonError(err, 400);
  }
}
