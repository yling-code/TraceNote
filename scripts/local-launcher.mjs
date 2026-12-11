#!/usr/bin/env node
/**
 * Silent zero-black-window launcher & graceful stopper for local source checkout of TraceNote.
 * - Uses exclusive data/launcher.lock to prevent double-click race conditions
 * - Writes structured JSON data/server.pid ({ pid, port, startedAt, exePath, serverJs, token })
 * - Logs to data/logs/server.log, shows native Windows error dialog on silent failure
 * - Opens Chrome/Edge in standalone --app= window mode (falls back to default browser)
 * - Verifies server identity via /api/health or Win32_Process before stopping (prevents PID reuse mis-kill)
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const noBrowser =
  args.has('--no-browser') || args.has('--no-open') || process.env.TRACENOTE_NO_BROWSER === '1';
const silentBg = args.has('--silent-bg') || args.has('--background');
const stopMode = args.has('--stop');
const checkOnly = args.has('--check-only');

const STARTUP_TIMEOUT_MS = 120_000;
const LOCK_STALE_MS = 240_000;

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return {};
  try {
    const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
    return parseEnv(raw);
  } catch {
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

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function killPidTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      return;
    } catch {
      /* fall through */
    }
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    /* ignore */
  }
}

function encodeVbsUnicodeExpr(text) {
  const parts = [];
  let asciiBuf = '';
  const flushAscii = () => {
    if (!asciiBuf) return;
    parts.push(`"${asciiBuf.replace(/"/g, '""')}"`);
    asciiBuf = '';
  };
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      flushAscii();
      parts.push('vbCrLf');
    } else if (code === 13) {
      continue;
    } else if (code >= 32 && code <= 126) {
      asciiBuf += text[i];
    } else {
      flushAscii();
      parts.push(`ChrW(${code})`);
    }
  }
  flushAscii();
  return parts.length ? parts.join(' & ') : '""';
}

function showSilentErrorDialog(title, message) {
  if (noBrowser || !silentBg || process.platform !== 'win32') return;
  try {
    const tmpVbs = path.join(
      os.tmpdir(),
      `tracenote-err-${process.pid}-${Date.now().toString(36)}.vbs`,
    );
    const vbsBody = [
      'Option Explicit',
      `MsgBox ${encodeVbsUnicodeExpr(message)}, 16, ${encodeVbsUnicodeExpr(title)}`,
      'On Error Resume Next',
      'CreateObject("Scripting.FileSystemObject").DeleteFile WScript.ScriptFullName, True',
      '',
    ].join('\r\n');
    fs.writeFileSync(tmpVbs, vbsBody, 'ascii');
    const child = spawn('wscript.exe', ['//nologo', tmpVbs], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
  } catch {
    /* ignore */
  }
}

function findChromiumAppBrowser() {
  if (process.platform !== 'win32') return null;
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    local ? path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
  ].filter(Boolean);
  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

function openBrowserOnWindows(url) {
  if (noBrowser || process.platform !== 'win32') return;
  const appBrowser = findChromiumAppBrowser();
  if (appBrowser) {
    try {
      const child = spawn(appBrowser, [`--app=${url}`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return;
    } catch {
      /* fallback */
    }
  }
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch {
    /* ignore */
  }
}

function writePidRecord(pidFile, record) {
  if (!record?.pid) return;
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  const tmp = `${pidFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, pidFile);
}

function readPidRecord(pidFile) {
  if (!fs.existsSync(pidFile)) return null;
  try {
    const raw = fs.readFileSync(pidFile, 'utf8').trim();
    if (!raw) return null;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw);
      return Number.isInteger(parsed?.pid) && parsed.pid > 0 ? parsed : null;
    }
    const pid = Number(raw.split(/\s+/)[0]);
    return Number.isInteger(pid) && pid > 0 ? { pid, legacy: true } : null;
  } catch {
    return null;
  }
}

function clearPidFile(pidFile, expectedPid) {
  try {
    if (expectedPid !== undefined) {
      const cur = readPidRecord(pidFile);
      if (cur && cur.pid !== expectedPid) return;
    }
    fs.rmSync(pidFile, { force: true });
  } catch {
    /* ignore */
  }
}

function appendLog(logPath, msg) {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
  } catch {
    /* ignore */
  }
}

function parseWindowsCimDate(raw) {
  if (typeof raw !== 'string') return null;
  const msMatch = /\/Date\((\d+)\)\//.exec(raw);
  if (msMatch) return Number(msMatch[1]);
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function verifyPidIsTraceNoteProcess(record) {
  if (!record?.pid || !isPidAlive(record.pid)) return false;
  if (process.platform === 'win32') {
    try {
      const psCmd =
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${record.pid}" -ErrorAction SilentlyContinue; ` +
        `if ($p) { [PSCustomObject]@{ ExecutablePath=$p.ExecutablePath; CommandLine=$p.CommandLine; CreationDate=$p.CreationDate } | ConvertTo-Json -Compress }`;
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psCmd],
        { encoding: 'utf8', windowsHide: true, timeout: 6000 },
      );
      if (res.status !== 0 || !res.stdout?.trim()) return false;
      const info = JSON.parse(res.stdout.trim());
      const cmdLine = String(info.CommandLine || '').toLowerCase();
      const exePath = String(info.ExecutablePath || '').toLowerCase();
      const expectedExe = record.exePath ? String(record.exePath).toLowerCase() : '';
      const expectedServer = record.serverJs ? String(record.serverJs).toLowerCase() : '';

      const exeMatches = expectedExe ? exePath === expectedExe : exePath.endsWith('node.exe');
      const cmdMatches = expectedServer
        ? cmdLine.includes(expectedServer) ||
          (cmdLine.includes('next') && cmdLine.includes('start'))
        : cmdLine.includes('next') && cmdLine.includes('start');
      if (!exeMatches || !cmdMatches) return false;

      if (typeof record.startedAtMs === 'number') {
        const createdMs = parseWindowsCimDate(info.CreationDate);
        if (createdMs !== null && Math.abs(createdMs - record.startedAtMs) > 120_000) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }
  try {
    const cmdline = fs.readFileSync(`/proc/${record.pid}/cmdline`, 'utf8').toLowerCase();
    return cmdline.includes('next') && cmdline.includes('start');
  } catch {
    return false;
  }
}

function tryAcquireLauncherLock(lockPath, port) {
  const payload = JSON.stringify({ pid: process.pid, startedAtMs: Date.now(), port });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${payload}\n`, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return { acquired: true, holder: null };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let holder = null;
      try {
        holder = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      } catch {
        holder = null;
      }
      const holderAlive = holder?.pid ? isPidAlive(holder.pid) : false;
      const ageMs =
        typeof holder?.startedAtMs === 'number' ? Date.now() - holder.startedAtMs : Infinity;
      if (holderAlive && ageMs < LOCK_STALE_MS) {
        return { acquired: false, holder };
      }
      fs.rmSync(lockPath, { force: true });
    }
  }
  return { acquired: false, holder: null };
}

function releaseLauncherLock(lockPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (parsed?.pid === process.pid) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    /* ignore */
  }
}

function isDirNewerThan(dir, thresholdMs) {
  if (!fs.existsSync(dir)) return false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (isDirNewerThan(full, thresholdMs)) return true;
    } else if (fs.statSync(full).mtimeMs > thresholdMs) {
      return true;
    }
  }
  return false;
}

function needsBuild() {
  const coreDist = path.join(repoRoot, 'packages', 'core', 'dist', 'index.js');
  const buildId = path.join(repoRoot, 'packages', 'web', '.next', 'BUILD_ID');
  if (!fs.existsSync(coreDist) || !fs.existsSync(buildId)) return true;
  const builtMs = fs.statSync(buildId).mtimeMs;
  return [
    path.join(repoRoot, 'packages', 'core', 'src'),
    path.join(repoRoot, 'packages', 'cli', 'src'),
    path.join(repoRoot, 'packages', 'web', 'src'),
  ].some((d) => isDirNewerThan(d, builtMs));
}

function runPnpmStep(pnpmArgs, logPath) {
  appendLog(logPath, `Running: pnpm ${pnpmArgs.join(' ')}`);
  const logFd = fs.openSync(logPath, 'a');
  try {
    const res =
      process.platform === 'win32'
        ? spawnSync('cmd.exe', ['/c', 'pnpm', ...pnpmArgs], {
            cwd: repoRoot,
            stdio: ['ignore', logFd, logFd],
            windowsHide: true,
          })
        : spawnSync('pnpm', pnpmArgs, {
            cwd: repoRoot,
            stdio: ['ignore', logFd, logFd],
          });
    if (res.status !== 0) {
      throw new Error(`pnpm ${pnpmArgs.join(' ')} failed with exit code ${String(res.status)}`);
    }
  } finally {
    try {
      fs.closeSync(logFd);
    } catch {
      /* ignore */
    }
  }
}

function resolveNextBin() {
  const candidates = [
    path.join(repoRoot, 'packages', 'web', 'node_modules', 'next', 'dist', 'bin', 'next'),
    path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

async function handleStop(dataDir, defaultPort, logPath) {
  const pidFile = path.join(dataDir, 'server.pid');
  const record = readPidRecord(pidFile);
  const targetPort = record?.port || defaultPort;
  const healthBaseUrl = `http://127.0.0.1:${targetPort}`;
  let stopped = false;

  const runningHealth = await probeRunningTraceNote(healthBaseUrl);
  if (runningHealth && record?.token) {
    const pidMatches =
      !record.pid ||
      !runningHealth.serverPid ||
      runningHealth.serverPid === record.pid ||
      runningHealth.serverPid === record.serverPid;
    if (pidMatches) {
      try {
        const res = await globalThis.fetch(`${healthBaseUrl}/api/server/shutdown`, {
          method: 'POST',
          headers: { 'X-TraceNote-Shutdown-Token': record.token },
          signal: globalThis.AbortSignal.timeout(4000),
        });
        if (res.status === 409) {
          const body = await res.json().catch(() => ({}));
          const msg =
            body?.error ||
            '当前仍有正在进行的构建任务，已取消停服以免中断生成；请等待完成或先在网页取消任务。';
          appendLog(logPath, `[WARN] Refused stop due to active job: ${msg}`);
          console.error(`[提示] ${msg}`);
          process.exit(1);
        }
        if (res.ok) {
          stopped = true;
          appendLog(
            logPath,
            `Requested graceful shutdown via ${healthBaseUrl}/api/server/shutdown.`,
          );
          for (let i = 0; i < 16; i++) {
            await delay(250);
            if (!(await probeRunningTraceNote(healthBaseUrl))) break;
          }
        }
      } catch {
        /* fall through to verified OS process check */
      }
    }
  }

  if (!stopped && record?.pid) {
    const verifiedHealthPid =
      runningHealth && runningHealth.serverPid && runningHealth.serverPid === record.pid;
    if (verifiedHealthPid || verifyPidIsTraceNoteProcess(record)) {
      killPidTree(record.pid);
      stopped = true;
      appendLog(
        logPath,
        `Stopped verified local TraceNote server process tree (PID=${record.pid}).`,
      );
    } else {
      appendLog(
        logPath,
        `[WARN] PID=${record.pid} in data/server.pid did not match a TraceNote Node process (possible PID reuse); cleaning stale pid file without killing.`,
      );
      console.log(
        `[INFO] Stale data/server.pid (PID=${record.pid} is not a TraceNote process) cleaned safely without killing.`,
      );
    }
  }

  clearPidFile(pidFile);
  console.log(
    stopped
      ? '[OK] TraceNote local server stopped and data/server.pid cleaned.'
      : '[INFO] No running TraceNote server found (data/server.pid cleaned).',
  );
  process.exit(0);
}

async function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(major) || major < 22) {
    const msg = `需要 Node.js >= 22（当前为 v${process.versions.node}），请先升级 Node.js。`;
    console.error(`[ERROR] Node.js >= 22 is required (current: v${process.versions.node}).`);
    showSilentErrorDialog('溯记 · TraceNote 环境不满足', msg);
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`[OK] Node v${process.versions.node} ready.`);
    process.exit(0);
  }

  const envPath = path.join(repoRoot, '.env');
  const fileEnv = loadDotEnv(envPath);
  const mergedEnv = { ...fileEnv, ...process.env };

  const host = (mergedEnv.HOSTNAME || '127.0.0.1').trim();
  const port = Number(mergedEnv.PORT || '3000') || 3000;
  const localUrl = `http://localhost:${port}`;
  const healthBaseUrl = `http://127.0.0.1:${port}`;

  const rawDataDir = mergedEnv.COURSE_NOTES_DATA_DIR?.trim();
  const dataDir = rawDataDir ? path.resolve(repoRoot, rawDataDir) : path.join(repoRoot, 'data');
  const logsDir = path.join(dataDir, 'logs');
  const logPath = path.join(logsDir, 'server.log');
  const pidFile = path.join(dataDir, 'server.pid');
  const lockPath = path.join(dataDir, 'launcher.lock');
  fs.mkdirSync(logsDir, { recursive: true });

  if (stopMode) {
    await handleStop(dataDir, port, logPath);
    return;
  }

  const existing = await probeRunningTraceNote(healthBaseUrl);
  if (existing) {
    appendLog(logPath, `TraceNote already running at ${localUrl}; opening window.`);
    console.log(`[OK] TraceNote is already running at ${localUrl}; opening window...`);
    openBrowserOnWindows(localUrl);
    process.exit(0);
  }

  const lockRes = tryAcquireLauncherLock(lockPath, port);
  if (!lockRes.acquired) {
    appendLog(
      logPath,
      `Another launcher instance (PID=${lockRes.holder?.pid ?? 'unknown'}) is starting TraceNote; waiting without duplicating server.`,
    );
    const waitDeadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < waitDeadline) {
      if (await probeRunningTraceNote(healthBaseUrl)) {
        process.exit(0);
      }
      if (!fs.existsSync(lockPath)) break;
      await delay(500);
    }
    process.exit(0);
  }

  let shouldReleaseLock = true;
  const releaseLockOnce = () => {
    if (!shouldReleaseLock) return;
    shouldReleaseLock = false;
    releaseLauncherLock(lockPath);
  };
  process.on('exit', releaseLockOnce);

  const existingAfterLock = await probeRunningTraceNote(healthBaseUrl);
  if (existingAfterLock) {
    releaseLockOnce();
    openBrowserOnWindows(localUrl);
    process.exit(0);
  }

  const isFree = await checkPortFree(host, port);
  if (!isFree) {
    releaseLockOnce();
    const msg = `端口 ${port} 已被其他程序占用，无法启动溯记。\n请关闭占用程序或在 .env 中修改 PORT 后重试。\n日志文件：${logPath}`;
    appendLog(logPath, `[ERROR] Port ${port} is occupied by another program.`);
    console.error(`[ERROR] Port ${port} is occupied by another program.`);
    showSilentErrorDialog('溯记 · TraceNote 端口冲突', msg);
    process.exit(1);
  }

  try {
    if (!fs.existsSync(path.join(repoRoot, 'node_modules'))) {
      runPnpmStep(['install'], logPath);
    }
    if (needsBuild()) {
      runPnpmStep(['build'], logPath);
    }
  } catch (err) {
    releaseLockOnce();
    const msg = `依赖安装或构建失败：${String(err)}\n请查看日志：\n${logPath}`;
    appendLog(logPath, `[ERROR] ${msg.replace(/\n/g, ' ')}`);
    console.error(msg);
    showSilentErrorDialog('溯记 · TraceNote 构建失败', msg);
    process.exit(1);
  }

  const nextBin = resolveNextBin();
  if (!nextBin) {
    releaseLockOnce();
    const msg = `未找到 Next.js 启动入口，请先运行 pnpm install 后重试。\n日志文件：${logPath}`;
    appendLog(logPath, '[ERROR] Unable to locate Next.js CLI binary.');
    console.error('[ERROR] Unable to locate Next.js CLI binary.');
    showSilentErrorDialog('溯记 · TraceNote 启动失败', msg);
    process.exit(1);
  }

  const shutdownToken = crypto.randomBytes(32).toString('hex');
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  const childEnv = {
    ...mergedEnv,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    HOSTNAME: host,
    PORT: String(port),
    COURSE_NOTES_DATA_DIR: dataDir,
    TRACENOTE_LOCAL_LAUNCHER: '1',
    TRACENOTE_SHUTDOWN_TOKEN: shutdownToken,
  };
  const webCwd = path.join(repoRoot, 'packages', 'web');
  const serverArgs = [nextBin, 'start', '-H', host, '-p', String(port)];
  const maxPolls = Math.ceil(STARTUP_TIMEOUT_MS / 500);

  if (silentBg) {
    appendLog(logPath, `Starting TraceNote local background server on ${localUrl} ...`);
    const logFd = fs.openSync(logPath, 'a');
    const child = spawn(process.execPath, serverArgs, {
      cwd: webCwd,
      env: childEnv,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });

    let exitedEarly = false;
    let earlyExitCode = null;
    child.once('exit', (code) => {
      exitedEarly = true;
      earlyExitCode = code;
      clearPidFile(pidFile, child.pid);
      appendLog(logPath, `Local server exited early with code ${String(code)}.`);
    });

    for (let i = 0; i < maxPolls; i++) {
      if (exitedEarly) break;
      const ready = await probeRunningTraceNote(healthBaseUrl);
      if (ready && !exitedEarly) {
        if (child.pid) {
          writePidRecord(pidFile, {
            pid: child.pid,
            serverPid: ready.serverPid ?? child.pid,
            port,
            startedAt,
            startedAtMs,
            exePath: process.execPath,
            serverJs: nextBin,
            token: shutdownToken,
          });
        }
        releaseLockOnce();
        appendLog(logPath, `TraceNote ready at ${localUrl} (PID=${child.pid}). Opening window.`);
        openBrowserOnWindows(localUrl);
        child.unref();
        try {
          fs.closeSync(logFd);
        } catch {
          /* ignore */
        }
        process.exit(0);
      }
      await delay(500);
    }

    const failReason = exitedEarly
      ? `溯记本地服务在启动阶段异常退出（退出码：${String(earlyExitCode ?? '未知')}）。\n请检查日志文件：\n${logPath}`
      : `等待溯记本地服务就绪超时（${Math.round(STARTUP_TIMEOUT_MS / 1000)} 秒）。\n请稍后重试或查看日志：\n${logPath}`;
    appendLog(logPath, `[ERROR] ${failReason.replace(/\n/g, ' ')}`);
    if (!exitedEarly && child.pid && isPidAlive(child.pid)) killPidTree(child.pid);
    clearPidFile(pidFile, child.pid);
    releaseLockOnce();
    try {
      fs.closeSync(logFd);
    } catch {
      /* ignore */
    }
    showSilentErrorDialog('溯记 · TraceNote 启动失败', failReason);
    process.exit(1);
  }

  console.log(`Starting TraceNote local server on ${localUrl} ...`);
  const child = spawn(process.execPath, serverArgs, {
    cwd: webCwd,
    env: childEnv,
    stdio: 'inherit',
  });

  let exited = false;
  const shutdown = () => {
    if (exited) return;
    clearPidFile(pidFile, child.pid);
    releaseLockOnce();
    if (child.pid) killPidTree(child.pid);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  child.on('exit', (code) => {
    exited = true;
    clearPidFile(pidFile, child.pid);
    releaseLockOnce();
    process.exit(code ?? 0);
  });

  for (let i = 0; i < maxPolls; i++) {
    if (exited) return;
    const ready = await probeRunningTraceNote(healthBaseUrl);
    if (ready && !exited) {
      if (child.pid) {
        writePidRecord(pidFile, {
          pid: child.pid,
          serverPid: ready.serverPid ?? child.pid,
          port,
          startedAt,
          startedAtMs,
          exePath: process.execPath,
          serverJs: nextBin,
          token: shutdownToken,
        });
      }
      releaseLockOnce();
      openBrowserOnWindows(localUrl);
      return;
    }
    await delay(500);
  }
  console.error('[ERROR] Timed out waiting for TraceNote server.');
  shutdown();
  process.exit(1);
}

void main();
