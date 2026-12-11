import Link from 'next/link';
import { APP_VERSION, DEMO_COURSE_ID } from '@course-notes/core/shared';
import { SettingsClient } from '@/components/SettingsClient';
import {
  detectRuntimeMode,
  ensureBootstrapped,
  getShutdownToken,
  isLocalShutdownEnabled,
  isReadOnlyDemoMode,
} from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const svc = await ensureBootstrapped();
  if (isReadOnlyDemoMode()) {
    return (
      <div className="page-wrap stack" style={{ maxWidth: 680 }}>
        <div className="surface-sheet stack" style={{ gap: 14 }}>
          <h1 className="page-title" style={{ fontSize: 20 }}>
            在线只读演示模式不保存 API Key
          </h1>
          <p className="muted" style={{ margin: 0, lineHeight: 1.7 }}>
            TraceNote 坚持本地优先、密钥不出本机。如需配置 DeepSeek / 通义千问 / Gemini 等个人模型
            Key 处理自己的课程，请前往 GitHub 下载本地运行。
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
  const [config, capabilities] = await Promise.all([
    svc.getMaskedConfig(),
    svc.checkCapabilities(),
  ]);
  const canShutdown = isLocalShutdownEnabled();
  const shutdownToken = canShutdown ? (getShutdownToken() ?? undefined) : undefined;
  const runtimeMode = detectRuntimeMode();
  return (
    <SettingsClient
      initialConfig={config}
      initialCapabilities={capabilities}
      readOnlyDemo={false}
      canShutdown={canShutdown}
      shutdownToken={shutdownToken}
      appVersion={APP_VERSION}
      runtimeMode={runtimeMode}
    />
  );
}
