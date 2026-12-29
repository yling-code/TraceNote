import { NextResponse } from 'next/server';
import { DEMO_COURSE_ID, isValidIanaTimeZone } from '@course-notes/core/shared';
import {
  assertSafeReadRequest,
  ensureBootstrapped,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

function parseBoundedIntParam(
  raw: string | null,
  label: string,
  min: number,
  max: number,
): number | NextResponse | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  if (!/^-?\d+$/.test(raw.trim())) {
    return NextResponse.json(
      {
        error: `无效 ${label}："${raw}"（必须为 ${min}–${max} 之间的整数）`,
        code: 'VALIDATION_ERROR',
      },
      { status: 400 },
    );
  }
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(n) || n < min || n > max) {
    return NextResponse.json(
      {
        error: `无效 ${label}："${raw}"（必须为 ${min}–${max} 之间的整数）`,
        code: 'VALIDATION_ERROR',
      },
      { status: 400 },
    );
  }
  return n;
}

function parseTimeZoneParam(raw: string | null): string | NextResponse | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (!isValidIanaTimeZone(trimmed)) {
    return NextResponse.json(
      {
        error: `无效时区参数 timeZone："${trimmed}"`,
        code: 'VALIDATION_ERROR',
      },
      { status: 400 },
    );
  }
  return trimmed;
}

export async function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = assertSafeReadRequest(req);
  if (blocked) return blocked;
  try {
    const { id } = await ctx.params;
    if (isReadOnlyDemoMode() && id !== DEMO_COURSE_ID) {
      return NextResponse.json(
        {
          error: '当前为在线只读演示模式，仅允许查看内置示例课的学习诊断统计。',
          code: 'READONLY_DEMO',
        },
        { status: 403 },
      );
    }

    const sp = new URL(req.url).searchParams;
    const days = parseBoundedIntParam(sp.get('days'), 'days', 7, 366);
    if (days instanceof NextResponse) return days;
    const tzOffsetMinutes = parseBoundedIntParam(
      sp.get('tzOffsetMinutes'),
      'tzOffsetMinutes',
      -840,
      840,
    );
    if (tzOffsetMinutes instanceof NextResponse) return tzOffsetMinutes;
    const timeZone = parseTimeZoneParam(sp.get('timeZone'));
    if (timeZone instanceof NextResponse) return timeZone;

    const svc = await ensureBootstrapped();
    const analytics = await svc.getCourseStudyAnalytics(id, { days, timeZone, tzOffsetMinutes });
    return NextResponse.json(analytics);
  } catch (err) {
    return jsonError(err);
  }
}
