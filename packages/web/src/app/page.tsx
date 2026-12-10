import { HomeClient } from '@/components/HomeClient';
import { ensureBootstrapped, isReadOnlyDemoMode } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const svc = await ensureBootstrapped();
  const readOnlyDemo = isReadOnlyDemoMode();
  const [allCourses, capabilities] = await Promise.all([
    svc.listCourses(),
    svc.checkCapabilities(),
  ]);
  const courses = readOnlyDemo ? allCourses.filter((c) => c.isDemo) : allCourses;
  return (
    <HomeClient initialCourses={courses} capabilities={capabilities} readOnlyDemo={readOnlyDemo} />
  );
}
