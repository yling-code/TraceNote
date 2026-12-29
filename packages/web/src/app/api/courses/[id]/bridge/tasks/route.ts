import { NextResponse } from 'next/server';
import {
  CHAPTER_LIMITS,
  type BridgeQuestionSolveMode,
  type BridgeTaskKind,
  type ExerciseSolveMode,
} from '@course-notes/core/shared';
import {
  assertSafeReadRequest,
  getService,
  guardMutationRequest,
  jsonError,
  readonlyDemoForbidden,
} from '@/lib/core-bridge';
import { readRequestBufferWithLimit } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

const MAX_TASKS_QUERY_BODY_BYTES = 64 * 1024;
const VALID_KINDS = new Set<string>([
  'vlm_page',
  'lecture_chapter',
  'exercise_batch',
  'question_solve',
  'question_variant',
]);
const VALID_SOLVE_MODES = new Set<string>(['auto', 'extract_only', 'solve_all']);
const VALID_QUESTION_MODES = new Set<string>(['solve', 'diagram_only']);

function parseKinds(rawList: string[]): BridgeTaskKind[] | NextResponse | undefined {
  const out: BridgeTaskKind[] = [];
  for (const item of rawList) {
    for (const part of item.split(',')) {
      const k = part.trim();
      if (!k) continue;
      if (!VALID_KINDS.has(k)) {
        return NextResponse.json(
          {
            error: `无效任务类型 kind："${k}"（允许值：vlm_page | lecture_chapter | exercise_batch | question_solve | question_variant）`,
            code: 'VALIDATION_ERROR',
          },
          { status: 400 },
        );
      }
      if (!out.includes(k as BridgeTaskKind)) out.push(k as BridgeTaskKind);
    }
  }
  return out.length ? out : undefined;
}

function parseSolveModeParam(raw: unknown): ExerciseSolveMode | NextResponse | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !VALID_SOLVE_MODES.has(raw.trim())) {
    return NextResponse.json(
      {
        error: `无效 solveMode："${String(raw)}"（允许值：auto | extract_only | solve_all）`,
        code: 'VALIDATION_ERROR',
      },
      { status: 400 },
    );
  }
  return raw.trim() as ExerciseSolveMode;
}

function parseQuestionModeParam(raw: unknown): BridgeQuestionSolveMode | NextResponse | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !VALID_QUESTION_MODES.has(raw.trim())) {
    return NextResponse.json(
      {
        error: `无效 questionMode："${String(raw)}"（允许值：solve | diagram_only）`,
        code: 'VALIDATION_ERROR',
      },
      { status: 400 },
    );
  }
  return raw.trim() as BridgeQuestionSolveMode;
}

function parseBatchSizeParam(raw: unknown): number | NextResponse | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d+$/.test(raw.trim())
        ? Number.parseInt(raw.trim(), 10)
        : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > CHAPTER_LIMITS.maxExerciseBatchPages) {
    return NextResponse.json(
      {
        error: `无效 exerciseBatchSize："${String(raw)}"（必须为 1–${CHAPTER_LIMITS.maxExerciseBatchPages} 之间的正整数）`,
        code: 'VALIDATION_ERROR',
      },
      { status: 400 },
    );
  }
  return n;
}

export async function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  const demoBlocked = readonlyDemoForbidden();
  if (demoBlocked) return demoBlocked;
  const readBlocked = assertSafeReadRequest(req);
  if (readBlocked) return readBlocked;
  try {
    const { id } = await ctx.params;
    const sp = new URL(req.url).searchParams;
    const rawKinds = sp.getAll('kind');
    const kinds = parseKinds(rawKinds);
    if (kinds instanceof NextResponse) return kinds;

    const rawChapters = sp
      .getAll('chapterId')
      .flatMap((v) => v.split(','))
      .map((s) => s.trim())
      .filter(Boolean);
    const solveMode = parseSolveModeParam(sp.get('solveMode'));
    if (solveMode instanceof NextResponse) return solveMode;

    const questionMode = parseQuestionModeParam(sp.get('questionMode'));
    if (questionMode instanceof NextResponse) return questionMode;

    const includeCompletedRaw = sp.get('includeCompleted')?.trim().toLowerCase();
    const includeCompleted = includeCompletedRaw === '1' || includeCompletedRaw === 'true';
    const exerciseBatchSize = parseBatchSizeParam(sp.get('exerciseBatchSize'));
    if (exerciseBatchSize instanceof NextResponse) return exerciseBatchSize;

    const result = await getService().listBridgeTasks(id, {
      chapterIds: rawChapters.length ? rawChapters : undefined,
      kinds,
      includeCompleted,
      solveMode,
      questionMode,
      exerciseBatchSize,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const rawBuf = await readRequestBufferWithLimit(
      req,
      MAX_TASKS_QUERY_BODY_BYTES,
      '桥接任务查询请求体',
    );
    let body: {
      chapterIds?: unknown;
      kinds?: unknown;
      includeCompleted?: unknown;
      solveMode?: unknown;
      questionMode?: unknown;
      exerciseBatchSize?: unknown;
    } = {};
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

    const kinds = Array.isArray(body.kinds)
      ? parseKinds(body.kinds.filter((x): x is string => typeof x === 'string'))
      : undefined;
    if (kinds instanceof NextResponse) return kinds;

    const solveMode = parseSolveModeParam(body.solveMode);
    if (solveMode instanceof NextResponse) return solveMode;

    const questionMode = parseQuestionModeParam(body.questionMode);
    if (questionMode instanceof NextResponse) return questionMode;

    const chapterIds = Array.isArray(body.chapterIds)
      ? body.chapterIds
          .filter((x): x is string => typeof x === 'string')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const exerciseBatchSize = parseBatchSizeParam(body.exerciseBatchSize);
    if (exerciseBatchSize instanceof NextResponse) return exerciseBatchSize;

    const result = await getService().listBridgeTasks(id, {
      chapterIds: chapterIds?.length ? chapterIds : undefined,
      kinds,
      includeCompleted: body.includeCompleted === true,
      solveMode,
      questionMode,
      exerciseBatchSize,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
