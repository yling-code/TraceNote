import type { Metadata } from 'next';
import './globals.css';
import { TopNav } from '@/components/TopNav';
import { ensureBootstrapped, isReadOnlyDemoMode } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: '溯记 · TraceNote',
  description:
    '本地学术精读工作台 — 将 PDF 讲义与课堂逐字稿炼成可溯源三层笔记、按章题库与 Anki 闪卡',
  icons: {
    icon: [
      { url: '/icon.png?v=2', type: 'image/png', sizes: '256x256' },
      { url: '/favicon.ico?v=2', sizes: 'any' },
    ],
    shortcut: '/favicon.ico?v=2',
    apple: '/icon.png?v=2',
  },
};

const themeInitScript = `try{const t=localStorage.getItem('cn_theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches))document.documentElement.dataset.theme='dark';}catch{}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const svc = await ensureBootstrapped();
  const capabilities = await svc.checkCapabilities();
  const readOnlyDemo = isReadOnlyDemoMode();

  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <TopNav
          mode={capabilities.mode}
          llmModel={capabilities.llmModel}
          vlmModel={capabilities.vlmModel}
          readOnlyDemo={readOnlyDemo}
        />
        <main>{children}</main>
      </body>
    </html>
  );
}
