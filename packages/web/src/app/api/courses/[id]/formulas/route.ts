import { NextResponse } from 'next/server';
import { DEMO_COURSE_ID } from '@course-notes/core/shared';
import {
  assertSafeReadRequest,
  ensureBootstrapped,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

function encodeRfc5987(filename: string): string {
  return encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const blocked = assertSafeReadRequest(req);
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    if (isReadOnlyDemoMode() && id !== DEMO_COURSE_ID) {
      return NextResponse.json(
        {
          error: '当前为在线只读演示模式，仅允许访问内置示例课的公式速查总表。',
          code: 'READONLY_DEMO',
        },
        { status: 403 },
      );
    }

    const sp = new URL(req.url).searchParams;
    const rawFormat = sp.get('format')?.trim().toLowerCase();
    if (rawFormat && rawFormat !== 'json' && rawFormat !== 'md') {
      return NextResponse.json(
        {
          error: `不支持的格式 format："${rawFormat}"（允许值：json | md）`,
          code: 'VALIDATION_ERROR',
        },
        { status: 400 },
      );
    }

    const svc = await ensureBootstrapped();
    if (rawFormat === 'md') {
      const mdRes = await svc.exportCourseFormulaHandbookMarkdown(id);
      if (sp.get('preview') === '1') {
        return NextResponse.json(mdRes);
      }
      return new Response(mdRes.markdown, {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="formulas.md"; filename*=UTF-8''${encodeRfc5987(mdRes.filename)}`,
        },
      });
    }

    const result = await svc.getCourseFormulaHandbook(id);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
