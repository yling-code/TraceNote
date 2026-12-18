import { notFound } from 'next/navigation';
import { CourseWorkspace } from '@/components/CourseWorkspace';
import { ensureBootstrapped, isReadOnlyDemoMode } from '@/lib/core-bridge';
import { extractFormulaIndexFromAnkiCards } from '@/lib/toc-search';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; filter?: string }>;
}

export default async function CourseDetailPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { tab, filter } = await searchParams;
  const svc = await ensureBootstrapped();
  const readOnlyDemo = isReadOnlyDemoMode();
  const overview = await svc.getCourseOverview(id);
  if (!overview || (readOnlyDemo && !overview.course.isDemo)) notFound();

  const firstCh = overview.chapters[0]?.id;
  const [initialDetail, jobs, capabilities, allCards] = await Promise.all([
    firstCh ? svc.getChapterDetail(id, firstCh) : Promise.resolve(null),
    svc.listJobs(id),
    svc.checkCapabilities(),
    svc.getCourseAnkiCards(id),
  ]);
  const initialFormulaIndex = extractFormulaIndexFromAnkiCards(allCards);

  return (
    <CourseWorkspace
      initialOverview={overview}
      initialDetail={initialDetail}
      initialJobs={jobs}
      capabilities={capabilities}
      initialTab={tab}
      initialQuizFilter={filter}
      readOnlyDemo={readOnlyDemo}
      initialFormulaIndex={initialFormulaIndex}
    />
  );
}
