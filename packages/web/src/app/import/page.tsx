import Link from 'next/link';
import { DEMO_COURSE_ID } from '@course-notes/core/shared';
import { ImportClient } from '@/components/ImportClient';
import { ensureBootstrapped, isReadOnlyDemoMode } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

interface Props {
  searchParams: Promise<{ mode?: string; courseId?: string }>;
}

export default async function ImportPage({ searchParams }: Props) {
  const svc = await ensureBootstrapped();
  if (isReadOnlyDemoMode()) {
    return (
      <div className="page-wrap stack" style={{ maxWidth: 680 }}>
        <div className="surface-sheet stack" style={{ gap: 14 }}>
          <h1 className="page-title" style={{ fontSize: 20 }}>
            当前为在线只读演示模式
          </h1>
          <p className="muted" style={{ margin: 0, lineHeight: 1.7 }}>
            为保障公共演示环境安全，在线版暂不开放上传个人 PDF
            或消耗服务器任务。你可以直接体验内置高数示例课，或前往 GitHub 下载本地运行完整版。
          </p>
          <div className="row" style={{ gap: 10 }}>
            <Link href={`/courses/${DEMO_COURSE_ID}`} className="btn btn-primary">
              打开示例课体验
            </Link>
            <a
              href="https://github.com/yling-code/TraceNote"
              target="_blank"
              rel="noreferrer"
              className="btn"
            >
              前往 GitHub 本地部署
            </a>
          </div>
        </div>
      </div>
    );
  }

  const [{ mode, courseId }, capabilities, allCourses] = await Promise.all([
    searchParams,
    svc.checkCapabilities(),
    svc.listCourses(),
  ]);
  const existingCourses = allCourses.filter((c) => !c.isDemo);
  const initialMode =
    mode === 'bundle' ? 'bundle' : mode === 'append' || Boolean(courseId) ? 'append' : 'create';
  return (
    <ImportClient
      initialCapabilities={capabilities}
      existingCourses={existingCourses}
      initialMode={initialMode}
      initialCourseId={courseId}
    />
  );
}
