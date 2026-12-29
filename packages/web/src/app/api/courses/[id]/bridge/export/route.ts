import { NextResponse } from 'next/server';
import type { QuestionVariantCount } from '@course-notes/core';
import {
  CHAPTER_LIMITS,
  type BridgeQuestionSolveMode,
  type ExerciseSolveMode,
} from '@course-notes/core/shared';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';
import { readRequestBufferWithLimit } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

const MAX_BRIDGE_EXPORT_BODY_BYTES = 64 * 1024; // 64 KiB streaming cap

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const rawBuf = await readRequestBufferWithLimit(
      req,
      MAX_BRIDGE_EXPORT_BODY_BYTES,
      '桥接任务导出请求体',
    );
    let body: {
      taskId?: unknown;
      solveMode?: unknown;
      questionMode?: unknown;
      variantCount?: unknown;
      exerciseBatchSize?: unknown;
    };
    try {
      body = JSON.parse(rawBuf.toString('utf8')) as typeof body;
    } catch {
      return NextResponse.json(
        { error: '无效的 JSON 请求体', code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }

    const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
    if (!taskId) {
      return NextResponse.json(
        { error: '缺少必填字段 taskId', code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }

    const solveMode =
      typeof body.solveMode === 'string' && body.solveMode.trim()
        ? (body.solveMode.trim() as ExerciseSolveMode)
        : undefined;
    const questionMode =
      typeof body.questionMode === 'string' && body.questionMode.trim()
        ? (body.questionMode.trim() as BridgeQuestionSolveMode)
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

    let variantCount: QuestionVariantCount | undefined;
    if (body.variantCount !== undefined && body.variantCount !== null) {
      if (
        typeof body.variantCount !== 'number' ||
        !Number.isInteger(body.variantCount) ||
        body.variantCount < 1 ||
        body.variantCount > 3
      ) {
        return NextResponse.json(
          { error: '无效 variantCount（必须为 1–3 之间的整数）', code: 'VALIDATION_ERROR' },
          { status: 400 },
        );
      }
      variantCount = body.variantCount as QuestionVariantCount;
    }

    // Web route never accepts host filesystem `outDir` or renders local host PNG paths
    const exported = await getService().exportBridgeTask(id, taskId, {
      renderPng: false,
      solveMode,
      questionMode,
      variantCount,
      exerciseBatchSize,
    });
    return NextResponse.json(exported);
  } catch (err) {
    return jsonError(err);
  }
}
