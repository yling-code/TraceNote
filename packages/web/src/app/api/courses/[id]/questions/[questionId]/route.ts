import { NextResponse } from 'next/server';
import type { Diagram } from '@course-notes/core/shared';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; questionId: string }> };

export async function PATCH(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const { id, questionId } = await ctx.params;
    const b = (await req.json()) as {
      answer?: string;
      explanation?: string;
      diagram?: Diagram | null;
      userNote?: string;
      appendUserNote?: string;
      userImageIds?: string[];
      stemImageIds?: string[];
      hidden?: boolean;
    };
    const question = await getService().updateQuestionOverride(id, questionId, {
      answer: b.answer,
      explanation: b.explanation,
      diagram: b.diagram,
      userNote: b.userNote,
      appendUserNote: b.appendUserNote,
      userImageIds: b.userImageIds,
      stemImageIds: b.stemImageIds,
      hidden: b.hidden,
    });
    return NextResponse.json({ question });
  } catch (err) {
    return jsonError(err, 400);
  }
}

export async function DELETE(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id, questionId } = await ctx.params;
    const question = await getService().deleteQuestionOverride(id, questionId);
    return NextResponse.json({ restored: true, question });
  } catch (err) {
    return jsonError(err, 400);
  }
}
