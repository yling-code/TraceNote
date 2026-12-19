import { NextResponse } from 'next/server';
import { CHAPTER_LIMITS, type ExerciseSolveMode } from '@course-notes/core/shared';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';
import { readRequestBufferWithLimit } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

const MAX_BRIDGE_FINALIZE_BODY_BYTES = 64 * 1024;

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const rawBuf = await readRequestBufferWithLimit(
      req,
      MAX_BRIDGE_FINALIZE_BODY_BYTES,
      '桥接收尾请求体',
    );
    let body: { solveMode?: unknown; exerciseBatchSize?: unknown } = {};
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

    const solveMode =
      typeof body.solveMode === 'string' && body.solveMode.trim()
        ? (body.solveMode.trim() as ExerciseSolveMode)
        : undefined;
    let exerciseBatchSize: number | undefined;
    if (body.exerciseBatchSize !== undefined && body.exerciseBatchSize !== null) {
      if (
        typeof body.exerciseBatchSize !== 'number' ||
        !Number.isInteger(body.exerciseBatchSize) ||
        body.exerciseBatchSize < 1 ||
        body.exerciseBatchSize > CHAPTER_LIMITS.maxExerciseBatchPages
      ) {
        return NextResponse.json(
          {
            error: `无效 exerciseBatchSize（必须为 1–${CHAPTER_LIMITS.maxExerciseBatchPages} 之间的正整数）`,
            code: 'VALIDATION_ERROR',
          },
          { status: 400 },
        );
      }
      exerciseBatchSize = body.exerciseBatchSize;
    }

    const result = await getService().finalizeBridgeCourse(id, {
      solveMode,
      exerciseBatchSize,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
