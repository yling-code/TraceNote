import { NextResponse } from 'next/server';
import { APP_VERSION, checkForUpdates } from '@course-notes/core';
import { detectRuntimeMode, guardMutationRequest, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const result = await checkForUpdates({
      currentVersion: APP_VERSION,
      runtimeMode: detectRuntimeMode(),
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return jsonError(err, 500);
  }
}
