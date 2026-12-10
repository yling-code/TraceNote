'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { Capabilities } from '@course-notes/core/shared';
import { ThemeToggleButton, TraceNoteMark } from './BrandIcons';

export function TopNav({
  mode,
  llmModel,
  vlmModel,
  readOnlyDemo = false,
}: {
  mode: Capabilities['mode'];
  llmModel?: string;
  vlmModel?: string;
  readOnlyDemo?: boolean;
}) {
  const pathname = usePathname();
  if (pathname.startsWith('/courses/')) return null;

  const statusMeta = readOnlyDemo
    ? { dot: 'brand', label: '在线只读演示' }
    : mode === 'multimodal'
      ? { dot: 'green', label: vlmModel || llmModel || '多模态就绪' }
      : mode === 'text_only'
        ? { dot: 'brand', label: llmModel || '文本模型就绪' }
        : { dot: 'amber', label: '体验模式' };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <Link href="/" className="brand">
          <TraceNoteMark size={21} />
          <span className="brand-cn">溯记</span>
          <span className="brand-en">TraceNote</span>
        </Link>
        <span className="topbar-divider" aria-hidden="true" />
        <nav className="nav-links" aria-label="主导航">
          <Link href="/" className={`nav-link${pathname === '/' ? ' active' : ''}`}>
            工作台
          </Link>
          {!readOnlyDemo && (
            <>
              <Link
                href="/import"
                className={`nav-link${pathname.startsWith('/import') ? ' active' : ''}`}
              >
                导入课程
              </Link>
              <Link
                href="/settings"
                className={`nav-link${pathname.startsWith('/settings') ? ' active' : ''}`}
              >
                模型设置
              </Link>
            </>
          )}
        </nav>
      </div>
      <div className="topbar-right">
        {readOnlyDemo ? (
          <a
            href="https://github.com/yling-code/TraceNote"
            target="_blank"
            rel="noreferrer"
            className="status-dot-link"
            title="前往 GitHub 本地部署完整版"
          >
            <span className={`status-dot ${statusMeta.dot}`} />
            <span className="mono">{statusMeta.label} · GitHub</span>
          </a>
        ) : (
          <Link href="/settings" className="status-dot-link" title="查看或修改模型配置">
            <span className={`status-dot ${statusMeta.dot}`} />
            <span className="mono">{statusMeta.label}</span>
          </Link>
        )}
        <ThemeToggleButton />
      </div>
    </header>
  );
}
