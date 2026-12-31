import { NextResponse } from 'next/server';
import {
  ValidationError,
  type MoreQuestionsFocus,
  type SourceModeUpdateInput,
} from '@course-notes/core';
import {
  ExerciseSolveModeSchema,
  parsePageRanges,
  type ExerciseSolveMode,
  type PageRange,
  type SourceContentMode,
} from '@course-notes/core/shared';
import {
  ensureBootstrapped,
  getService,
  guardMutationRequest,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  try {
    const { id } = await ctx.params;
    const svc = await ensureBootstrapped();
    if (isReadOnlyDemoMode()) {
      const course = await svc.getCourse(id);
      if (course && !course.isDemo) {
        return NextResponse.json({ error: `课程不存在：${id}` }, { status: 404 });
      }
    }

    const sp = new URL(req.url).searchParams;
    const view = sp.get('view');
    if (view === 'chapter') {
      const cid = sp.get('chapterId')?.trim() ?? '';
      const detail = await svc.getChapterDetail(id, cid);
      return detail
        ? NextResponse.json(detail)
        : NextResponse.json({ error: `章节不存在：${cid}` }, { status: 404 });
    }
    if (view === 'segments') {
      const sid = sp.get('sourceId')?.trim();
      if (!sid) return NextResponse.json({ error: '缺少 sourceId' }, { status: 400 });
      return NextResponse.json(
        await svc.getSourceSegments(id, sid, {
          offset: Number(sp.get('offset') ?? 0) || 0,
          limit: Number(sp.get('limit') ?? 0) || undefined,
        }),
      );
    }
    if (view === 'questions') {
      const chapterId = sp.get('chapterId')?.trim() || undefined;
      const parentTitle = sp.get('parentTitle')?.trim() || undefined;
      const includeHiddenRaw = sp.get('includeHidden')?.trim().toLowerCase() ?? '';
      const includeHidden = includeHiddenRaw === '1' || includeHiddenRaw === 'true';
      const [questions, baselineQuestions, masteryRes] = await Promise.all([
        svc.getCourseQuestions(id, { chapterId, parentTitle, includeHidden }),
        svc.getCourseQuestions(id, { chapterId, parentTitle, includeHidden: !includeHidden }),
        svc.getCourseMastery(id, { chapterId, parentTitle }),
      ]);
      const hiddenCount = includeHidden
        ? questions.length - baselineQuestions.length
        : baselineQuestions.length - questions.length;
      return NextResponse.json({
        questions,
        hiddenCount,
        mastery: masteryRes.items,
        summary: masteryRes.summary,
        dueSummary: masteryRes.dueSummary,
      });
    }
    const overview = await svc.getCourseOverview(id);
    if (!overview) return NextResponse.json({ error: `课程不存在：${id}` }, { status: 404 });
    return NextResponse.json({ ...overview, jobs: await svc.listJobs(id) });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const b = (await req.json()) as {
      title?: string;
      description?: string | null;
      pinned?: boolean;
      archived?: boolean;
      category?: string | null;
    };
    const course = await getService().updateCourseMeta(id, {
      ...(b.title !== undefined ? { title: b.title } : {}),
      ...(b.description !== undefined ? { description: b.description } : {}),
      ...(b.pinned !== undefined ? { pinned: b.pinned } : {}),
      ...(b.archived !== undefined ? { archived: b.archived } : {}),
      ...(b.category !== undefined ? { category: b.category } : {}),
    });
    return NextResponse.json({ course });
  } catch (err) {
    return jsonError(err, 400);
  }
}

export async function DELETE(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    return (await getService().deleteCourse(id))
      ? NextResponse.json({ deleted: true })
      : NextResponse.json({ error: `课程不存在：${id}` }, { status: 404 });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    const svc = getService();
    const b = (await req.json()) as {
      action?: string;
      mode?: 'trial' | 'full';
      maxChapters?: number;
      maxPages?: number;
      chapterId?: string;
      chapterIds?: string[];
      exerciseBatchSize?: number;
      exerciseSolveMode?: ExerciseSolveMode;
      useMock?: boolean;
      mockVlm?: boolean;
      updates?: Array<{
        sourceId: string;
        contentMode?: SourceContentMode;
        exercisePageRanges?: PageRange[] | string;
      }>;
      allowRechapterize?: boolean;
      resetDerivedArtifacts?: boolean;
      count?: number;
      focus?: MoreQuestionsFocus;
    };

    if (b.action === 'ingest') {
      return NextResponse.json(
        await svc.ingestCourse(id, {
          trialMaxChapters: b.maxChapters,
          trialMaxPages: b.maxPages,
          exerciseBatchSize: b.exerciseBatchSize,
        }),
      );
    }
    if (b.action === 'rechapterize_keep_vlm') {
      return NextResponse.json(await svc.rechapterizeCourseKeepingVlm(id));
    }
    if (b.action === 'estimate') {
      return NextResponse.json({
        estimate: await svc.estimateCourse(id, {
          trialMaxChapters: b.maxChapters,
          trialMaxPages: b.maxPages,
          exerciseBatchSize: b.exerciseBatchSize,
        }),
      });
    }
    if (b.action === 'configure_sources') {
      if (!Array.isArray(b.updates) || !b.updates.length) {
        return NextResponse.json({ error: '缺少来源习题模式配置 updates' }, { status: 400 });
      }
      const updates: SourceModeUpdateInput[] = b.updates.map((u) => {
        let exercisePageRanges: SourceModeUpdateInput['exercisePageRanges'];
        if (typeof u.exercisePageRanges === 'string') {
          try {
            exercisePageRanges = parsePageRanges(u.exercisePageRanges);
          } catch (err) {
            throw new ValidationError(err instanceof Error ? err.message : '无效页码区间格式');
          }
        } else {
          exercisePageRanges = u.exercisePageRanges;
        }
        return {
          sourceId: String(u.sourceId ?? '').trim(),
          contentMode: u.contentMode,
          exercisePageRanges,
        };
      });
      return NextResponse.json(
        await svc.updateCourseSourceModes(id, updates, {
          allowRechapterize: b.allowRechapterize,
          resetDerivedArtifacts: b.resetDerivedArtifacts,
          estimateOptions: {
            trialMaxChapters: b.maxChapters,
            trialMaxPages: b.maxPages,
            exerciseBatchSize: b.exerciseBatchSize,
          },
        }),
      );
    }
    if (b.action === 'build') {
      const exerciseSolveMode = b.exerciseSolveMode
        ? ExerciseSolveModeSchema.parse(b.exerciseSolveMode)
        : undefined;
      const chapterIds =
        b.chapterIds !== undefined
          ? Array.isArray(b.chapterIds)
            ? b.chapterIds.map((c) => String(c).trim()).filter(Boolean)
            : (() => {
                throw new Error('chapterIds 必须为章节 ID 字符串数组');
              })()
          : undefined;
      const job = await svc.startBuildJob(id, {
        mode: b.mode ?? 'full',
        maxChapters: b.maxChapters,
        maxPages: b.maxPages,
        chapterIds: chapterIds?.length ? chapterIds : undefined,
        exerciseBatchSize: b.exerciseBatchSize,
        exerciseSolveMode,
        useMock: b.useMock,
        mockVlm: b.mockVlm,
        awaitCompletion: false,
      });
      return NextResponse.json({ job }, { status: 202 });
    }
    if (b.action === 'backfill_answers') {
      const job = await svc.startBackfillAnswersJob(id, {
        useMock: b.useMock,
        mockVlm: b.mockVlm,
        awaitCompletion: false,
      });
      return NextResponse.json({ job }, { status: 202 });
    }
    if (b.action === 'regenerate_chapter') {
      const chId = b.chapterId?.trim();
      if (!chId) return NextResponse.json({ error: '缺少 chapterId' }, { status: 400 });
      const exerciseSolveMode = b.exerciseSolveMode
        ? ExerciseSolveModeSchema.parse(b.exerciseSolveMode)
        : undefined;
      const job = await svc.regenerateChapter(id, chId, {
        exerciseBatchSize: b.exerciseBatchSize,
        exerciseSolveMode,
        useMock: b.useMock,
        mockVlm: b.mockVlm,
        awaitCompletion: false,
      });
      return NextResponse.json({ job }, { status: 202 });
    }
    if (b.action === 'generate_more_questions') {
      const chId = b.chapterId?.trim();
      if (!chId) return NextResponse.json({ error: '缺少 chapterId' }, { status: 400 });
      const res = await svc.generateMoreQuestions(id, chId, {
        count: b.count,
        focus: b.focus,
        useMock: b.useMock,
      });
      return NextResponse.json(res);
    }
    return NextResponse.json({ error: '不支持的 action' }, { status: 400 });
  } catch (err) {
    return jsonError(err, 400);
  }
}
