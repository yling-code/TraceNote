import { HomeClient } from '@/components/HomeClient';
import { ensureBootstrapped } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const svc = await ensureBootstrapped();
  const [courses, capabilities] = await Promise.all([svc.listCourses(), svc.checkCapabilities()]);
  return <HomeClient initialCourses={courses} capabilities={capabilities} />;
}
