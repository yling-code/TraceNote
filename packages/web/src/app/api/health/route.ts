import { NextResponse } from 'next/server';
import { DEMO_COURSE_ID } from '@course-notes/core/shared';
import {
  ensureBootstrapped,
  isLocalShutdownEnabled,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  try {
    const svc = await ensureBootstrapped();
    const capabilities = await svc.checkCapabilities();
    const canShutdown = isLocalShutdownEnabled();
    return NextResponse.json({
      ok: true,
      demoCourseId: DEMO_COURSE_ID,
      readOnlyDemo: isReadOnlyDemoMode(),
      ...(canShutdown ? { serverPid: process.pid, canShutdown: true } : {}),
      capabilities,
      time: new Date().toISOString(),
    });
  } catch (err) {
    return jsonError(err);
  }
}
