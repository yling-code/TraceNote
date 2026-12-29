import { NextResponse } from 'next/server';
import type { AppConfig } from '@course-notes/core/shared';
import {
  ensureBootstrapped,
  getService,
  guardMutationRequest,
  isReadOnlyDemoMode,
  jsonError,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  try {
    const svc = await ensureBootstrapped();
    const readOnlyDemo = isReadOnlyDemoMode();
    const [rawConfig, capabilities] = await Promise.all([
      svc.getMaskedConfig(),
      svc.checkCapabilities(),
    ]);
    const config = readOnlyDemo ? { ...rawConfig, demoDismissed: false } : rawConfig;
    return NextResponse.json({ config, capabilities, readOnlyDemo });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(req: Request): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const svc = getService();
    const patch = (await req.json()) as Partial<AppConfig>;
    const config = await svc.saveConfig(patch);
    const capabilities = await svc.checkCapabilities();
    return NextResponse.json({ config, capabilities });
  } catch (err) {
    return jsonError(err, 400);
  }
}
