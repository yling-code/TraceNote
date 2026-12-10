import type { Metadata } from 'next';
import './globals.css';
import { TopNav } from '@/components/TopNav';
import { ensureBootstrapped } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: '课程笔记工厂 · Course Notes',
  description: 'PDF 讲义与网课逐字稿自动转化为可溯源三层笔记、题库与 Anki CSV 卡片',
};

const themeInitScript = `try{const t=localStorage.getItem('cn_theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches))document.documentElement.dataset.theme='dark';}catch{}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const svc = await ensureBootstrapped();
  const capabilities = await svc.checkCapabilities();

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
        />
        <main>{children}</main>
      </body>
    </html>
  );
}
