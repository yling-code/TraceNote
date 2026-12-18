import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const SYNTHETIC_WORKBOOK_TITLE = '高等数学进阶：极限讲义与同步习题册';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WEB_DIR = path.join(REPO_ROOT, 'packages', 'web');

const SENSITIVE_ENV_KEYS = [
  'COURSE_NOTES_LLM_API_KEY',
  'COURSE_NOTES_LLM_BASE_URL',
  'COURSE_NOTES_LLM_MODEL',
  'COURSE_NOTES_LLM_PRESET',
  'COURSE_NOTES_LLM_CURRENCY',
  'COURSE_NOTES_VLM_MODE',
  'COURSE_NOTES_VLM_API_KEY',
  'COURSE_NOTES_VLM_BASE_URL',
  'COURSE_NOTES_VLM_MODEL',
  'COURSE_NOTES_VLM_PRESET',
  'COURSE_NOTES_VLM_CURRENCY',
  'COURSE_NOTES_PDFTOPPM_PATH',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY',
  'DASHSCOPE_API_KEY',
  'TRACENOTE_PORTABLE',
  'TRACENOTE_LOCAL_LAUNCHER',
  'TRACENOTE_SHUTDOWN_TOKEN',
  'VERCEL',
];

export interface IsolatedServerHandle {
  url: string;
  port: number;
  dataDir: string;
  workbookCourseId: string | null;
  stop: () => Promise<void>;
}

function buildSanitizedEnv(dataDir: string, readOnlyDemo: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SENSITIVE_ENV_KEYS) {
    env[key] = '';
  }
  env.COURSE_NOTES_DATA_DIR = dataDir;
  env.COURSE_NOTES_READONLY_DEMO = readOnlyDemo ? '1' : '0';
  env.NEXT_TELEMETRY_DISABLED = '1';
  env.NODE_ENV = 'production';
  return env;
}

function tryListenPort(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(null));
    srv.listen(port, '127.0.0.1', () => {
      const addr = srv.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      srv.close(() => resolve(boundPort));
    });
  });
}

async function findFreePort(preferredPort: number): Promise<number> {
  const first = await tryListenPort(preferredPort);
  if (first !== null) return first;
  const ephemeral = await tryListenPort(0);
  if (ephemeral === null) {
    throw new Error('Failed to allocate a free localhost port for E2E server.');
  }
  return ephemeral;
}

function assertProductionBuildReady(): string {
  const buildIdPath = path.join(WEB_DIR, '.next', 'BUILD_ID');
  const coreEntryPath = path.join(REPO_ROOT, 'packages', 'core', 'dist', 'index.js');
  const pdfWorkerPath = path.join(WEB_DIR, 'public', 'pdfjs', 'pdf.worker.min.mjs');
  const nextBinPath = path.join(WEB_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');

  for (const [label, target] of [
    ['packages/core build', coreEntryPath],
    ['packages/web production build', buildIdPath],
    ['pdf.js static worker', pdfWorkerPath],
    ['Next.js binary', nextBinPath],
  ] as const) {
    if (!fs.existsSync(target)) {
      throw new Error(
        `Missing ${label} (${target}). Run "pnpm build" before executing "pnpm test:e2e".`,
      );
    }
  }
  return nextBinPath;
}

function assertPathInsideTmpDir(dir: string): void {
  const resolved = path.resolve(dir);
  const tmpRoot = path.resolve(os.tmpdir());
  const repoData = path.resolve(REPO_ROOT, 'data');
  if (resolved.toLowerCase().startsWith(repoData.toLowerCase())) {
    throw new Error(`Refusing to run E2E against repository data directory: ${resolved}`);
  }
  if (!resolved.toLowerCase().startsWith(tmpRoot.toLowerCase())) {
    throw new Error(`E2E data directory must reside under os.tmpdir(): ${resolved}`);
  }
}

async function waitForHealth(
  url: string,
  expectedReadOnly: boolean,
  child: ChildProcess,
  getLogs: () => string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `E2E web server exited prematurely (code ${child.exitCode}). Logs:\n${getLogs()}`,
      );
    }
    try {
      const res = await fetch(`${url}/api/health`, { cache: 'no-store' });
      if (res.ok) {
        const body = (await res.json()) as {
          ok?: boolean;
          readOnlyDemo?: boolean;
          capabilities?: { mode?: string };
        };
        if (body.ok) {
          if (body.readOnlyDemo !== expectedReadOnly) {
            throw new Error(
              `Expected readOnlyDemo=${expectedReadOnly}, got ${String(body.readOnlyDemo)}`,
            );
          }
          if (body.capabilities?.mode !== 'unconfigured') {
            throw new Error(
              `Privacy guard failed: expected keyless unconfigured mode, got ${String(body.capabilities?.mode)}`,
            );
          }
          return;
        }
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  throw new Error(
    `Timed out waiting for E2E web server at ${url}/api/health (${lastError}). Logs:\n${getLogs()}`,
  );
}

async function removeDirWithRetry(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

export async function startIsolatedWebServer(options: {
  preferredPort: number;
  readOnlyDemo: boolean;
  seedSyntheticWorkbook?: boolean;
}): Promise<IsolatedServerHandle> {
  const nextBinPath = assertProductionBuildReady();
  const dataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), options.readOnlyDemo ? 'tracenote-e2e-ro-' : 'tracenote-e2e-local-'),
  );
  assertPathInsideTmpDir(dataDir);

  let workbookCourseId: string | null = null;
  if (options.seedSyntheticWorkbook && !options.readOnlyDemo) {
    try {
      const seedScript = path.join(__dirname, 'seed-workbook.mjs');
      const rawOut = execFileSync(process.execPath, [seedScript, dataDir], {
        cwd: REPO_ROOT,
        env: buildSanitizedEnv(dataDir, false),
        encoding: 'utf8',
      });
      const lastLine = rawOut
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
      const parsed = JSON.parse(lastLine ?? '{}') as { courseId?: string };
      if (!parsed.courseId) {
        throw new Error(`Failed to seed synthetic workbook course: ${rawOut}`);
      }
      workbookCourseId = parsed.courseId;
    } catch (err) {
      await removeDirWithRetry(dataDir);
      throw err;
    }
  }

  const port = await findFreePort(options.preferredPort);
  const url = `http://127.0.0.1:${port}`;
  const logs: string[] = [];

  const child = spawn(
    process.execPath,
    [nextBinPath, 'start', '-H', '127.0.0.1', '-p', String(port)],
    {
      cwd: WEB_DIR,
      env: buildSanitizedEnv(dataDir, options.readOnlyDemo),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

  child.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));

  const stop = async (): Promise<void> => {
    if (child.exitCode === null) {
      const exitPromise = new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
      });
      child.kill('SIGTERM');
      await Promise.race([exitPromise, new Promise<void>((resolve) => setTimeout(resolve, 4_000))]);
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await Promise.race([
          exitPromise,
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
    }
    await removeDirWithRetry(dataDir);
  };

  try {
    await waitForHealth(url, options.readOnlyDemo, child, () => logs.join(''));
  } catch (err) {
    await stop();
    throw err;
  }

  return {
    url,
    port,
    dataDir,
    workbookCourseId,
    stop,
  };
}
