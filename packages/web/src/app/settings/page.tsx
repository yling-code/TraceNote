import { SettingsClient } from '@/components/SettingsClient';
import { ensureBootstrapped } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const svc = await ensureBootstrapped();
  const [config, capabilities] = await Promise.all([
    svc.getMaskedConfig(),
    svc.checkCapabilities(),
  ]);
  return <SettingsClient initialConfig={config} initialCapabilities={capabilities} />;
}
