#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const noBrowser = args.has('--no-browser') || process.env.TRACENOTE_NO_BROWSER === '1';
const exitOnStdinClose = args.has('--exit-on-stdin-close');
const silentBg = args.has('--silent-bg') || args.has('--background');
const stopMode = args.has('--stop');

const STARTUP_TIMEOUT_MS = 120_000;
const LOCK_STALE_MS = 135_000;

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
    /* ignore dialog failure */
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
      /* fallback to default browser */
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
    /* ignore browser launch failure */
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
      if (Number.isInteger(parsed?.pid) && parsed.pid > 0) {
        return parsed;
      }
      return null;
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

/**
 * Verify that `record.pid` actually belongs to TraceNote's Node server process (prevents PID-reuse mis-kill).
 */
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
        ? cmdLine.includes(expectedServer) || cmdLine.includes('server.js')
        : cmdLine.includes('server.js');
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
    return cmdline.includes('server.js');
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
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.pid === process.pid) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    /* ignore */
  }
}

async function handleStop(dataDir, defaultPort, logPath) {
  const pidFile = path.join(dataDir, 'server.pid');
  const record = readPidRecord(pidFile);
  const targetPort = record?.port || defaultPort;
  const healthBaseUrl = `http://127.0.0.1:${targetPort}`;
  let stopped = false;

  // 1. Prefer verified graceful shutdown over HTTP with the ephemeral per-boot token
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

  // 2. If server did not exit via HTTP (e.g., hung startup), verify PID identity before killing
  if (!stopped && record?.pid) {
    const verifiedHealthPid =
      runningHealth && runningHealth.serverPid && runningHealth.serverPid === record.pid;
    if (verifiedHealthPid || verifyPidIsTraceNoteProcess(record)) {
      killPidTree(record.pid);
      stopped = true;
      appendLog(logPath, `Stopped verified TraceNote server process tree (PID=${record.pid}).`);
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
  const envPath = path.join(rootDir, '.env');
  const fileEnv = loadDotEnv(envPath);
  const mergedEnv = { ...fileEnv, ...process.env };

  const host = (mergedEnv.HOSTNAME || '127.0.0.1').trim();
  const port = Number(mergedEnv.PORT || '3000') || 3000;
  const localUrl = `http://localhost:${port}`;
  const healthBaseUrl = `http://127.0.0.1:${port}`;

  const rawDataDir = mergedEnv.COURSE_NOTES_DATA_DIR?.trim();
  const dataDir = rawDataDir ? path.resolve(rootDir, rawDataDir) : path.join(rootDir, 'data');
  const logsDir = path.join(dataDir, 'logs');
  const logPath = path.join(logsDir, 'server.log');
  const pidFile = path.join(dataDir, 'server.pid');
  const lockPath = path.join(dataDir, 'launcher.lock');
  fs.mkdirSync(logsDir, { recursive: true });

  if (stopMode) {
    await handleStop(dataDir, port, logPath);
    return;
  }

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
    const msg = `未找到便携服务入口文件：${serverJs}\n请确认已将压缩包完整解压后再启动。`;
    appendLog(logPath, `[ERROR] Missing Web server entry: ${serverJs}`);
    console.error(`[ERROR] Missing Web server entry: ${serverJs}`);
    showSilentErrorDialog('溯记 · TraceNote 启动失败', msg);
    process.exit(1);
  }

  // Fast path: if already running, raise window immediately without starting a second server
  const existing = await probeRunningTraceNote(healthBaseUrl);
  if (existing) {
    appendLog(logPath, `TraceNote already running at ${localUrl}; opening window.`);
    console.log(`[提示] 溯记 · TraceNote 服务已在 ${localUrl} 运行，正在打开窗口…`);
    openBrowserOnWindows(localUrl);
    process.exit(0);
  }

  // Acquire startup mutex lock so rapid double-clicks never spawn two competing Node servers
  const lockRes = tryAcquireLauncherLock(lockPath, port);
  if (!lockRes.acquired) {
    appendLog(
      logPath,
      `Another launcher instance (PID=${lockRes.holder?.pid ?? 'unknown'}) is starting TraceNote; waiting for readiness without duplicating server.`,
    );
    const waitDeadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < waitDeadline) {
      const ready = await probeRunningTraceNote(healthBaseUrl);
      if (ready) {
        // First launcher opens the window on cold start; exit cleanly without duplicating windows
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

  // Re-check /api/health after acquiring lock (in case the previous launcher just finished)
  const existingAfterLock = await probeRunningTraceNote(healthBaseUrl);
  if (existingAfterLock) {
    releaseLockOnce();
    appendLog(
      logPath,
      `TraceNote became ready at ${localUrl} while acquiring lock; opening window.`,
    );
    openBrowserOnWindows(localUrl);
    process.exit(0);
  }

  const isFree = await checkPortFree(host, port);
  if (!isFree) {
    releaseLockOnce();
    const msg = `端口 ${port} 已被其他程序占用，无法启动溯记。\n请关闭占用程序，或在目录的 .env 中设置 PORT=3001 后重试。\n日志文件：${logPath}`;
    appendLog(logPath, `[ERROR] Port ${port} is occupied by another program.`);
    console.error(`[ERROR] Port ${port} is already occupied by another program.`);
    showSilentErrorDialog('溯记 · TraceNote 端口冲突', msg);
    process.exit(1);
  }

  const pdftoppmPath =
    mergedEnv.COURSE_NOTES_PDFTOPPM_PATH?.trim() ||
    (fs.existsSync(bundledPdftoppm) ? bundledPdftoppm : 'pdftoppm');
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
    COURSE_NOTES_PDFTOPPM_PATH: pdftoppmPath,
    TRACENOTE_PORTABLE: '1',
    TRACENOTE_SHUTDOWN_TOKEN: shutdownToken,
  };

  // Pass --env-file-if-exists when path is pure ASCII; non-ASCII paths are hydrated via parseEnv above
  const nodeArgs = [];
  if (fs.existsSync(envPath) && /^[\x20-\x7e]+$/.test(envPath)) {
    nodeArgs.push(`--env-file-if-exists=${envPath}`);
  }
  nodeArgs.push(serverJs);

  const maxPolls = Math.ceil(STARTUP_TIMEOUT_MS / 500);

  if (silentBg) {
    appendLog(logPath, `Starting TraceNote portable background server on ${localUrl} ...`);
    const logFd = fs.openSync(logPath, 'a');
    const child = spawn(nodeExe, nodeArgs, {
      cwd: rootDir,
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
      appendLog(logPath, `Background server exited early with code ${String(code)}.`);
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
            exePath: nodeExe,
            serverJs,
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
      ? `溯记后台服务在启动阶段异常退出（退出码：${String(earlyExitCode ?? '未知')}）。\n请检查日志文件排查原因：\n${logPath}`
      : `等待溯记本地服务就绪超时（${Math.round(STARTUP_TIMEOUT_MS / 1000)} 秒）。\n如首次运行被安全软件扫描较慢，请稍后重试或查看日志：\n${logPath}`;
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

  console.log('=== 溯记 · TraceNote 免安装便携版 ===');
  console.log(`正在启动本地离线服务 (${localUrl})，请稍候…`);
  appendLog(logPath, `Starting TraceNote portable foreground server on ${localUrl} ...`);

  const child = spawn(nodeExe, nodeArgs, {
    cwd: rootDir,
    env: childEnv,
    stdio: 'inherit',
  });

  let exited = false;
  let exitCode = null;
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown || exited) return;
    shuttingDown = true;
    clearPidFile(pidFile, child.pid);
    releaseLockOnce();
    if (child.pid) killPidTree(child.pid);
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
    exitCode = code;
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
          exePath: nodeExe,
          serverJs,
          token: shutdownToken,
        });
      }
      releaseLockOnce();
      console.log('');
      console.log('============================================================');
      console.log(`  [启动成功] 溯记 · TraceNote 已就绪：${localUrl}`);
      console.log(`  [数据目录] ${dataDir}`);
      console.log(
        `  [扫描渲染] pdftoppm ${ready.capabilities?.hasPdftoppm ? '已内置就绪' : '未就绪'}`,
      );
      console.log('  [停止方式] 可在设置页点「停止本地服务」或双击「停止溯记.bat」');
      console.log('============================================================');
      console.log('');
      openBrowserOnWindows(localUrl);
      return;
    }
    await delay(500);
  }

  console.error(
    exited
      ? `[错误] 本地服务启动后异常退出（退出码 ${String(exitCode ?? '未知')}）。`
      : `[错误] 等待本地服务就绪超时（${Math.round(STARTUP_TIMEOUT_MS / 1000)} 秒），请检查上方错误日志。`,
  );
  shutdown();
  process.exit(1);
}

void main();
