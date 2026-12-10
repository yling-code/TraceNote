import { NextResponse } from 'next/server';
import { ensureBootstrapped, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  try {
    const { id } = await ctx.params;
    const url = new URL(req.url);
    const chapterId = url.searchParams.get('chapterId')?.trim() || undefined;
    const preview = url.searchParams.get('preview') === '1';
    const svc = await ensureBootstrapped();
    const res = await svc.exportAnkiCsv(id, { chapterId, writeFile: false });
    if (preview) {
      const cards = await svc.getCourseAnkiCards(id, chapterId);
      return NextResponse.json({
        filename: res.filename,
        cardCount: res.cardCount,
        csv: res.csv,
        cards,
      });
    }
    const encoded = encodeURIComponent(res.filename);
    return new Response(res.csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="anki.csv"; filename*=UTF-8''${encoded}`,
      },
    });
  } catch (err) {
    return jsonError(err, 400);
  }
}
