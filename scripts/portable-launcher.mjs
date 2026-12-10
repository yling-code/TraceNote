#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const noBrowser = args.has('--no-browser') || process.env.TRACENOTE_NO_BROWSER === '1';
const exitOnStdinClose = args.has('--exit-on-stdin-close');

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return {};
  try {
    // Strip optional UTF-8 BOM written by Windows Notepad / PowerShell 5.1
    const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
    return parseEnv(raw);
  } catch (err) {
    console.warn(`[提示] 读取 .env 失败，将使用默认环境变量：${String(err)}`);
    return {};
  }
}

function checkPortFree(host, port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, host);
  });
}

async function probeRunningTraceNote(url) {
  try {
    const res = await globalThis.fetch(`${url}/api/health`, {
      signal: globalThis.AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.ok === true && typeof data.demoCourseId === 'string' ? data : null;
  } catch {
    return null;
  }
}

function openBrowserOnWindows(url) {
  if (noBrowser || process.platform !== 'win32') return;
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch {
    /* ignore browser launch failure */
  }
}

async function main() {
  const envPath = path.join(rootDir, '.env');
  const fileEnv = loadDotEnv(envPath);
  const mergedEnv = { ...fileEnv, ...process.env };

  const host = (mergedEnv.HOSTNAME || '127.0.0.1').trim();
  const port = Number(mergedEnv.PORT || '3000') || 3000;
  const localUrl = `http://localhost:${port}`;
  const healthBaseUrl = `http://127.0.0.1:${port}`;

  const bundledNode = path.join(rootDir, 'runtime', 'node', 'node.exe');
  const nodeExe = fs.existsSync(bundledNode) ? bundledNode : process.execPath;
  const bundledPdftoppm = path.join(
    rootDir,
    'runtime',
    'poppler',
    'Library',
    'bin',
    'pdftoppm.exe',
  );
  const serverJs = path.join(rootDir, 'app', 'packages', 'web', 'server.js');

  if (!fs.existsSync(serverJs)) {
    console.error(`[错误] 未找到 Web 服务入口文件：${serverJs}`);
    console.error('请确认已完整解压便携版压缩包，不要直接在压缩软件预览窗口中双击运行。');
    process.exit(1);
  }

  const rawDataDir = mergedEnv.COURSE_NOTES_DATA_DIR?.trim();
  const dataDir = rawDataDir ? path.resolve(rootDir, rawDataDir) : path.join(rootDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const existing = await probeRunningTraceNote(healthBaseUrl);
  if (existing) {
    console.log(`[提示] 溯记 · TraceNote 服务已在 ${localUrl} 运行，正在打开浏览器…`);
    openBrowserOnWindows(localUrl);
    process.exit(0);
  }

  const isFree = await checkPortFree(host, port);
  if (!isFree) {
    console.error(
      `[错误] 本地端口 ${port} 已被其他程序占用。请先关闭占用该端口的程序，或在根目录 .env 中设置 PORT=3001 后重试。`,
    );
    process.exit(1);
  }

  const pdftoppmPath =
    mergedEnv.COURSE_NOTES_PDFTOPPM_PATH?.trim() ||
    (fs.existsSync(bundledPdftoppm) ? bundledPdftoppm : 'pdftoppm');

  const childEnv = {
    ...mergedEnv,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    HOSTNAME: host,
    PORT: String(port),
    COURSE_NOTES_DATA_DIR: dataDir,
    COURSE_NOTES_PDFTOPPM_PATH: pdftoppmPath,
  };

  console.log('=== 溯记 · TraceNote 免安装便携版 ===');
  console.log(`正在启动本地离线服务 (${localUrl})，请稍候…`);

  // Also pass --env-file-if-exists when path is pure ASCII; non-ASCII paths are already hydrated via parseEnv above
  const nodeArgs = [];
  if (fs.existsSync(envPath) && /^[\x20-\x7e]+$/.test(envPath)) {
    nodeArgs.push(`--env-file-if-exists=${envPath}`);
  }
  nodeArgs.push(serverJs);

  const child = spawn(nodeExe, nodeArgs, {
    cwd: rootDir,
    env: childEnv,
    stdio: 'inherit',
  });

  let exited = false;
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown || exited) return;
    shuttingDown = true;
    if (process.platform === 'win32' && child.pid) {
      try {
        execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      } catch {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
    } else if (!child.killed) {
      child.kill('SIGTERM');
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (exitOnStdinClose) {
    process.stdin.resume();
    process.stdin.once('end', shutdown);
    process.stdin.once('close', shutdown);
  }

  child.on('exit', (code) => {
    exited = true;
    process.exit(code ?? 0);
  });

  for (let i = 0; i < 90; i++) {
    if (exited) return;
    const ready = await probeRunningTraceNote(healthBaseUrl);
    if (ready) {
      console.log('');
      console.log('============================================================');
      console.log(`  [启动成功] 溯记 · TraceNote 已就绪：${localUrl}`);
      console.log(`  [数据目录] ${dataDir}`);
      console.log(
        `  [扫描渲染] pdftoppm ${ready.capabilities?.hasPdftoppm ? '已内置就绪' : '未就绪'}`,
      );
      console.log('  [停止方式] 请保持本窗口开启；按 Ctrl+C 或关闭本窗口即可停止服务');
      console.log('============================================================');
      console.log('');
      openBrowserOnWindows(localUrl);
      return;
    }
    await delay(500);
  }

  console.error('[错误] 等待本地服务就绪超时（45 秒），请检查上方错误日志。');
  shutdown();
  process.exit(1);
}

void main();
