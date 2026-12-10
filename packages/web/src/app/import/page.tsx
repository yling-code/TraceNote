import { ImportClient } from '@/components/ImportClient';
import { ensureBootstrapped } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export default async function ImportPage() {
  const svc = await ensureBootstrapped();
  const capabilities = await svc.checkCapabilities();
  return <ImportClient initialCapabilities={capabilities} />;
}
