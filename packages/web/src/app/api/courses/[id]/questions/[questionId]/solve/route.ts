import { NextResponse } from 'next/server';
import type { QuestionSolveMode } from '@course-notes/core';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; questionId: string }> };

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id, questionId } = await ctx.params;
    let body: {
      mode?: QuestionSolveMode;
      includeDiagram?: boolean;
      useMock?: boolean;
      mockVlm?: boolean;
    } = {};
    try {
      body = (await req.json()) as typeof body;
    } catch {
      /* allow empty body with default mode='auto' */
    }
    if (
      body.mode &&
      body.mode !== 'auto' &&
      body.mode !== 'text' &&
      body.mode !== 'vision' &&
      body.mode !== 'diagram_only'
    ) {
      return NextResponse.json(
        {
          error: `无效求解模式：${String(body.mode)}（允许值：auto | text | vision | diagram_only）`,
        },
        { status: 400 },
      );
    }
    const result = await getService().solveQuestion(id, questionId, {
      mode: body.mode ?? 'auto',
      includeDiagram: body.includeDiagram ?? true,
      useMock: body.useMock,
      mockVlm: body.mockVlm,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err, 400);
  }
}
