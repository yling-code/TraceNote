'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Capabilities } from '@course-notes/core/shared';

export function TopNav({
  mode,
  llmModel,
  vlmModel,
}: {
  mode: Capabilities['mode'];
  llmModel?: string;
  vlmModel?: string;
}) {
  const pathname = usePathname();
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  }, []);

  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('cn_theme', next);
    } catch {
      /* ignore */
    }
    setTheme(next);
  };
  const badge =
    mode === 'multimodal'
      ? { cls: 'pill pill-green', text: `多模态 · ${vlmModel || llmModel}` }
      : mode === 'text_only'
        ? { cls: 'pill pill-blue', text: `纯文本 · ${llmModel}` }
        : { cls: 'pill pill-amber', text: '免 Key 体验模式' };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <Link href="/" className="brand">
          <span className="brand-mark">CN</span>
          <span>课程笔记工厂</span>
        </Link>
        <nav className="nav-links" aria-label="主导航">
          <Link href="/" className={`nav-link${pathname === '/' ? ' active' : ''}`}>
            课程库
          </Link>
          <Link
            href="/import"
            className={`nav-link${pathname.startsWith('/import') ? ' active' : ''}`}
          >
            导入新课
          </Link>
          <Link
            href="/settings"
            className={`nav-link${pathname.startsWith('/settings') ? ' active' : ''}`}
          >
            模型设置
          </Link>
        </nav>
      </div>
      <div className="topbar-right">
        <Link href="/settings" className={badge.cls}>
          {badge.text}
        </Link>
        <button type="button" className="btn btn-sm" onClick={toggle} aria-label="切换亮暗主题">
          {theme === 'dark' ? '☀ 亮色' : '☾ 暗色'}
        </button>
      </div>
    </header>
  );
}
