import { NextResponse } from 'next/server';
import { DEMO_COURSE_ID, type CourseSearchEntityKind } from '@course-notes/core/shared';
import {
  assertSafeReadRequest,
  ensureBootstrapped,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

const VALID_SEARCH_KINDS = new Set<string>(['formula', 'concept', 'pitfall', 'question']);

function parseKinds(rawList: string[]): CourseSearchEntityKind[] | NextResponse | undefined {
  const out: CourseSearchEntityKind[] = [];
  for (const item of rawList) {
    for (const part of item.split(',')) {
      const k = part.trim();
      if (!k) continue;
      if (!VALID_SEARCH_KINDS.has(k)) {
        return NextResponse.json(
          {
            error: `无效检索类型 kind："${k}"（允许值：formula | concept | pitfall | question）`,
            code: 'VALIDATION_ERROR',
          },
          { status: 400 },
        );
      }
      if (!out.includes(k as CourseSearchEntityKind)) {
        out.push(k as CourseSearchEntityKind);
      }
    }
  }
  return out.length ? out : undefined;
}

export async function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = assertSafeReadRequest(req);
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    if (isReadOnlyDemoMode() && id !== DEMO_COURSE_ID) {
      return NextResponse.json(
        {
          error: '当前为在线只读演示模式，仅允许检索内置示例课内容。',
          code: 'READONLY_DEMO',
        },
        { status: 403 },
      );
    }

    const sp = new URL(req.url).searchParams;
    const rawQuery = (sp.get('q') ?? '').trim().slice(0, 200);
    const kinds = parseKinds(sp.getAll('kind'));
    if (kinds instanceof NextResponse) return kinds;

    const rawLimit = sp.get('limit');
    let limit = 30;
    if (rawLimit !== null && rawLimit.trim() !== '') {
      if (!/^\d+$/.test(rawLimit.trim())) {
        return NextResponse.json(
          {
            error: `无效 limit："${rawLimit}"（必须为 1–100 之间的整数）`,
            code: 'VALIDATION_ERROR',
          },
          { status: 400 },
        );
      }
      limit = Number.parseInt(rawLimit.trim(), 10);
      if (limit < 1 || limit > 100) {
        return NextResponse.json(
          {
            error: `无效 limit："${rawLimit}"（必须为 1–100 之间的整数）`,
            code: 'VALIDATION_ERROR',
          },
          { status: 400 },
        );
      }
    }

    const svc = await ensureBootstrapped();
    const res = await svc.searchCourse(id, rawQuery, { kinds, limit });
    return NextResponse.json(res);
  } catch (err) {
    return jsonError(err);
  }
}
