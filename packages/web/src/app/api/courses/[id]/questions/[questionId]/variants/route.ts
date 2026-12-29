import { NextResponse } from 'next/server';
import type { QuestionVariantCount } from '@course-notes/core';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';
import { readRequestBufferWithLimit } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; questionId: string }> };

const MAX_VARIANT_BODY_BYTES = 64 * 1024;

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id, questionId } = await ctx.params;
    const rawBuf = await readRequestBufferWithLimit(
      req,
      MAX_VARIANT_BODY_BYTES,
      '变式题生成请求体',
    );
    let body: { count?: unknown; useMock?: unknown } = {};
    const text = rawBuf.toString('utf8').trim();
    if (text) {
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        return NextResponse.json(
          { error: '无效的 JSON 请求体', code: 'VALIDATION_ERROR' },
          { status: 400 },
        );
      }
    }

    let count: QuestionVariantCount | undefined;
    if (body.count !== undefined && body.count !== null) {
      if (
        typeof body.count !== 'number' ||
        !Number.isInteger(body.count) ||
        body.count < 1 ||
        body.count > 3
      ) {
        return NextResponse.json(
          { error: '无效 count 参数（仅支持 1–3 之间的整数）', code: 'VALIDATION_ERROR' },
          { status: 400 },
        );
      }
      count = body.count as QuestionVariantCount;
    }

    const result = await getService().generateQuestionVariants(id, questionId, {
      count,
      useMock: body.useMock === true,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err, 400);
  }
}
