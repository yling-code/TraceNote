import { NextResponse } from 'next/server';
import type { ProviderConfig } from '@course-notes/core/shared';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const raw = (await req.json()) as unknown;
    const b =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : ({} as Record<string, unknown>);
    const target = b.target;
    if (target !== 'llm' && target !== 'vlm') {
      return NextResponse.json(
        { error: '缺少或无效 target（允许值：llm | vlm）', code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }

    const draftRaw =
      b.draft && typeof b.draft === 'object' && !Array.isArray(b.draft)
        ? (b.draft as Record<string, unknown>)
        : undefined;
    const sanitizedDraft: Partial<ProviderConfig> | undefined = draftRaw
      ? {
          ...(typeof draftRaw.baseUrl === 'string' ? { baseUrl: draftRaw.baseUrl } : {}),
          ...(typeof draftRaw.apiKey === 'string' ? { apiKey: draftRaw.apiKey } : {}),
          ...(typeof draftRaw.timeoutMs === 'number' && Number.isFinite(draftRaw.timeoutMs)
            ? { timeoutMs: draftRaw.timeoutMs }
            : {}),
        }
      : undefined;

    const profileId =
      typeof b.profileId === 'string' && b.profileId.trim().length > 0
        ? b.profileId.trim().slice(0, 80)
        : undefined;

    const result = await getService().listProviderModels({
      target,
      ...(sanitizedDraft ? { draft: sanitizedDraft } : {}),
      ...(profileId ? { profileId } : {}),
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return jsonError(err, 400);
  }
}
