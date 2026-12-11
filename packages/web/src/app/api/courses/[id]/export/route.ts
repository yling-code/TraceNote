import { NextResponse } from 'next/server';
import {
  EXCEL_XLSX_MIME,
  type ExportFormat,
  type FlashcardReviewMode,
} from '@course-notes/core/shared';
import { ensureBootstrapped, isReadOnlyDemoMode, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

function parseBoolParam(val: string | null): boolean {
  return val === '1' || val?.toLowerCase() === 'true';
}

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  try {
    const { id } = await ctx.params;
    const svc = await ensureBootstrapped();
    if (isReadOnlyDemoMode()) {
      const course = await svc.getCourse(id);
      if (course && !course.isDemo) {
        return NextResponse.json({ error: `课程不存在：${id}` }, { status: 404 });
      }
    }

    const url = new URL(req.url);
    const sp = url.searchParams;
    const rawFormat = sp.get('format')?.trim();
    if (
      rawFormat &&
      rawFormat !== 'anki-csv' &&
      rawFormat !== 'excel-csv' &&
      rawFormat !== 'excel-xlsx'
    ) {
      return NextResponse.json(
        { error: `不支持的导出格式：${rawFormat}（允许值：anki-csv | excel-csv | excel-xlsx）` },
        { status: 400 },
      );
    }
    const format: ExportFormat = (rawFormat as ExportFormat | undefined) ?? 'anki-csv';

    const rawReviewMode = sp.get('reviewMode')?.trim();
    if (
      rawReviewMode &&
      rawReviewMode !== 'all' &&
      rawReviewMode !== 'needs_review' &&
      rawReviewMode !== 'unmarked' &&
      rawReviewMode !== 'unmastered'
    ) {
      return NextResponse.json(
        {
          error: `不支持的筛选模式：${rawReviewMode}（允许值：all | needs_review | unmarked | unmastered）`,
        },
        { status: 400 },
      );
    }

    const chapterId = sp.get('chapterId')?.trim() || undefined;
    const parentTitle = sp.get('parentTitle')?.trim() || undefined;
    const includeConcepts = parseBoolParam(sp.get('includeConcepts'));
    const onlyUnmastered = parseBoolParam(sp.get('onlyUnmastered'));
    const reviewMode: FlashcardReviewMode =
      (rawReviewMode as FlashcardReviewMode | undefined) ?? (onlyUnmastered ? 'unmastered' : 'all');
    const preview = sp.get('preview') === '1';

    const res = await svc.exportAnkiCsv(id, {
      format,
      chapterId,
      parentTitle,
      includeConcepts,
      reviewMode,
      onlyUnmastered: reviewMode === 'unmastered',
      writeFile: false,
    });

    if (preview) {
      const cards = await svc.getCourseAnkiCards(id, {
        chapterId,
        parentTitle,
        includeConcepts,
        reviewMode,
        onlyUnmastered: reviewMode === 'unmastered',
      });
      return NextResponse.json({
        filename: res.filename,
        format: res.format,
        cardCount: res.cardCount,
        csv: res.csv,
        cards,
      });
    }

    const encoded = encodeURIComponent(res.filename);
    if (format === 'excel-xlsx' && res.buffer) {
      return new Response(new Uint8Array(res.buffer), {
        status: 200,
        headers: {
          'Content-Type': EXCEL_XLSX_MIME,
          'Content-Disposition': `attachment; filename="excel.xlsx"; filename*=UTF-8''${encoded}`,
        },
      });
    }

    const fallbackName = format === 'excel-csv' ? 'excel.csv' : 'anki.csv';
    return new Response(res.csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fallbackName}"; filename*=UTF-8''${encoded}`,
      },
    });
  } catch (err) {
    return jsonError(err, 400);
  }
}
