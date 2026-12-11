import { NextResponse } from 'next/server';
import type { ProviderConfig } from '@course-notes/core/shared';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const b = (await req.json()) as {
      target?: 'llm' | 'vlm';
      draft?: Partial<ProviderConfig> & Record<string, unknown>;
    };
    if (b.target !== 'llm' && b.target !== 'vlm') {
      return NextResponse.json(
        { error: '缺少或无效 target（允许值：llm | vlm）' },
        { status: 400 },
      );
    }
    // Never accept caller-supplied binary paths (pdftoppmPath is read strictly from saved config)
    const sanitizedDraft: Partial<ProviderConfig> | undefined = b.draft
      ? {
          preset: b.draft.preset,
          baseUrl: b.draft.baseUrl,
          apiKey: b.draft.apiKey,
          model: b.draft.model,
          supportsVision: b.draft.supportsVision,
          jsonMode: b.draft.jsonMode,
          maxOutputTokens: b.draft.maxOutputTokens,
          timeoutMs: b.draft.timeoutMs,
          concurrency: b.draft.concurrency,
          pricing: b.draft.pricing,
        }
      : undefined;
    const result = await getService().testConnection({
      target: b.target,
      draft: sanitizedDraft,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return jsonError(err, 400);
  }
}
