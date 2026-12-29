import { NextResponse } from 'next/server';
import {
  DEMO_COURSE_ID,
  type ExamOriginFilter,
  type ExamPaper,
  type ExamPointsByType,
  type ExamPoolFilter,
  type ExamQuestionResponseInput,
  type ExamTypeMix,
} from '@course-notes/core/shared';
import {
  assertSafeReadRequest,
  ensureBootstrapped,
  getService,
  guardMutationRequest,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';
import { readRequestBufferWithLimit } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

const MAX_EXAM_REQUEST_BODY_BYTES = 1 * 1024 * 1024; // 1 MiB hard streaming cap

export async function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = assertSafeReadRequest(req);
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    if (isReadOnlyDemoMode() && id !== DEMO_COURSE_ID) {
      return NextResponse.json(
        {
          error: '当前为在线只读演示模式，仅允许查询内置示例课的模考记录。',
          code: 'READONLY_DEMO',
        },
        { status: 403 },
      );
    }
    const svc = await ensureBootstrapped();
    const exams = await svc.listExamSessions(id);
    return NextResponse.json({ exams });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const rawBuf = await readRequestBufferWithLimit(req, MAX_EXAM_REQUEST_BODY_BYTES, '模考请求体');
    let body: {
      action?: unknown;
      title?: unknown;
      chapterIds?: unknown;
      origin?: unknown;
      pool?: unknown;
      count?: unknown;
      typeMix?: unknown;
      pointsByType?: unknown;
      durationMinutes?: unknown;
      seed?: unknown;
      paperId?: unknown;
      paper?: unknown;
      submissionId?: unknown;
      responses?: unknown;
      record?: unknown;
      startedAt?: unknown;
      submittedAt?: unknown;
      elapsedSec?: unknown;
      syncMastery?: unknown;
    };
    try {
      body = JSON.parse(rawBuf.toString('utf8')) as typeof body;
    } catch {
      return NextResponse.json(
        { error: '无效的 JSON 请求体', code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }

    const svc = getService();
    if (body.action === 'generate') {
      const chapterIds = Array.isArray(body.chapterIds)
        ? body.chapterIds
            .filter((x): x is string => typeof x === 'string')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const paper = await svc.generateMockExam(id, {
        title: typeof body.title === 'string' ? body.title : undefined,
        chapterIds: chapterIds?.length ? chapterIds : undefined,
        origin: typeof body.origin === 'string' ? (body.origin as ExamOriginFilter) : undefined,
        pool: typeof body.pool === 'string' ? (body.pool as ExamPoolFilter) : undefined,
        count: typeof body.count === 'number' ? body.count : undefined,
        typeMix:
          body.typeMix && typeof body.typeMix === 'object' && !Array.isArray(body.typeMix)
            ? (body.typeMix as ExamTypeMix)
            : undefined,
        pointsByType:
          body.pointsByType &&
          typeof body.pointsByType === 'object' &&
          !Array.isArray(body.pointsByType)
            ? (body.pointsByType as ExamPointsByType)
            : undefined,
        durationMinutes:
          typeof body.durationMinutes === 'number' ? body.durationMinutes : undefined,
        seed:
          typeof body.seed === 'string' || typeof body.seed === 'number' ? body.seed : undefined,
      });
      return NextResponse.json({ paper });
    }

    if (body.action !== undefined && body.action !== 'submit') {
      return NextResponse.json(
        {
          error: `不支持的模考 action："${String(body.action)}"（允许值：generate | submit）`,
          code: 'VALIDATION_ERROR',
        },
        { status: 400 },
      );
    }

    // Security: NEVER accept pre-graded client `record` over Web API (prevents score/mastery spoofing)
    if (body.record !== undefined) {
      return NextResponse.json(
        {
          error:
            'Web 接口禁止直接提交客户端计分记录 record，请提交服务端签发的 paperId 与作答 responses',
          code: 'VALIDATION_ERROR',
        },
        { status: 400 },
      );
    }

    const paperId =
      typeof body.paperId === 'string' && body.paperId.trim()
        ? body.paperId.trim()
        : body.paper &&
            typeof body.paper === 'object' &&
            typeof (body.paper as { id?: unknown }).id === 'string'
          ? (body.paper as { id: string }).id.trim() || undefined
          : undefined;

    const result = await svc.submitExamSession(id, {
      paperId,
      paper: body.paper as ExamPaper | undefined,
      submissionId: typeof body.submissionId === 'string' ? body.submissionId : undefined,
      responses: body.responses as
        | ExamQuestionResponseInput[]
        | Record<string, ExamQuestionResponseInput | string | undefined>
        | undefined,
      requireIssuedPaper: true,
      allowTrustedRecord: false,
      startedAt: typeof body.startedAt === 'string' ? body.startedAt : undefined,
      submittedAt: typeof body.submittedAt === 'string' ? body.submittedAt : undefined,
      elapsedSec: typeof body.elapsedSec === 'number' ? body.elapsedSec : undefined,
      syncMastery: body.syncMastery === true,
    });
    return NextResponse.json(result, { status: result.idempotentReplay ? 200 : 201 });
  } catch (err) {
    return jsonError(err, 400);
  }
}

export async function DELETE(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const sp = new URL(req.url).searchParams;
    let examId = sp.get('examId')?.trim() || '';
    if (!examId) {
      try {
        const rawBuf = await readRequestBufferWithLimit(req, 32 * 1024, '删除模考请求体');
        const text = rawBuf.toString('utf8').trim();
        if (text) {
          const parsed = JSON.parse(text) as { examId?: unknown };
          if (typeof parsed.examId === 'string') examId = parsed.examId.trim();
        }
      } catch {
        /* optional body */
      }
    }
    if (!examId) {
      return NextResponse.json(
        { error: '缺少必填参数 examId', code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }
    const deleted = await getService().deleteExamSession(id, examId);
    if (!deleted) {
      return NextResponse.json(
        { error: `模考记录不存在：${examId}`, code: 'NOT_FOUND' },
        { status: 404 },
      );
    }
    return NextResponse.json({ deleted: true, examId });
  } catch (err) {
    return jsonError(err, 400);
  }
}
