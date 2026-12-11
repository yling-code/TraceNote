import { NextResponse } from 'next/server';
import type { ProviderConfig } from '@course-notes/core/shared';
import { getService, jsonError, readonlyDemoForbidden } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = readonlyDemoForbidden();
  if (blocked) return blocked;
  try {
    const b = (await req.json()) as {
      target?: 'llm' | 'vlm';
      draft?: Partial<ProviderConfig> & { pdftoppmPath?: string };
      pdftoppmPath?: string;
    };
    if (b.target !== 'llm' && b.target !== 'vlm') {
      return NextResponse.json(
        { error: '缺少或无效 target（允许值：llm | vlm）' },
        { status: 400 },
      );
    }
    const result = await getService().testConnection({
      target: b.target,
      draft: b.draft,
      pdftoppmPath: b.pdftoppmPath,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return jsonError(err, 400);
  }
}
