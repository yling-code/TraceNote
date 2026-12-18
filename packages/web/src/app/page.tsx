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
  const initialDueCounts: Record<string, number> = readOnlyDemo
    ? {}
    : await svc.getCoursesDueReviewCounts(courses.map((c) => c.id));
  return (
    <HomeClient
      initialCourses={courses}
      initialDueCounts={initialDueCounts}
      capabilities={capabilities}
      readOnlyDemo={readOnlyDemo}
    />
  );
}
