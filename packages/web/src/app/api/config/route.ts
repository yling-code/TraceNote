import { NextResponse } from 'next/server';
import type { AppConfig } from '@course-notes/core/shared';
import { getService, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  try {
    const svc = getService();
    const [config, capabilities] = await Promise.all([
      svc.getMaskedConfig(),
      svc.checkCapabilities(),
    ]);
    return NextResponse.json({ config, capabilities });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(req: Request): Promise<NextResponse> {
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
