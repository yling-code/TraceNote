import { NextResponse } from 'next/server';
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
    const [missingScanPages, manualOverrides] = await Promise.all([
      svc.getMissingScanPages(id, chapterId),
      svc.store.listManualPageOverrides(id),
    ]);
    return NextResponse.json({ missingScanPages, manualOverrides });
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
      sourceId?: string;
      page?: number;
      text?: string;
      regenerate?: boolean;
      chapterId?: string;
      useMock?: boolean;
      mockVlm?: boolean;
    };
    const sourceId = b.sourceId?.trim() ?? '';
    if (!sourceId) {
      return NextResponse.json({ error: '缺少 sourceId' }, { status: 400 });
    }
    const saved = await svc.saveManualPageText(id, {
      sourceId,
      page: Number(b.page),
      text: String(b.text ?? ''),
    });
    let job = null;
    if (b.regenerate) {
      const targetCh = b.chapterId?.trim() || saved.affectedChapterIds[0];
      if (targetCh) {
        job = await svc.regenerateChapter(id, targetCh, {
          useMock: b.useMock,
          mockVlm: b.mockVlm,
          awaitCompletion: false,
        });
      }
    }
    return NextResponse.json({ ...saved, job });
  } catch (err) {
    return jsonError(err, 400);
  }
}
