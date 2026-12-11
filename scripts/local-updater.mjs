#!/usr/bin/env node
/**
 * Safe lossless updater for local source checkouts of TraceNote.
 * - Never touches ./data or ./.env
 * - Refuses to interrupt active build jobs or dirty tracked working trees
 * - Stops local TraceNote server cleanly via scripts/local-launcher.mjs --stop
 * - Runs git pull --ff-only -> pnpm install -> pnpm build -> silent restart
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check-only');
const noRestart = args.has('--no-restart');
const forceRebuild = args.has('--force');

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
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

function findActiveCourseLocks() {
  const coursesDir = path.join(repoRoot, 'data', 'courses');
  if (!fs.existsSync(coursesDir)) return [];
  const active = [];
  for (const entry of fs.readdirSync(coursesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const lockFile = path.join(coursesDir, entry.name, '.lock');
    if (!fs.existsSync(lockFile)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      const pid = typeof parsed?.pid === 'number' ? parsed.pid : null;
      const hb = Date.parse(parsed?.heartbeatAt || parsed?.createdAt || '');
      const recent = Number.isFinite(hb) && Date.now() - hb < 20 * 60 * 1000;
      if ((pid && isPidAlive(pid)) || recent) {
        active.push(entry.name);
      }
    } catch {
      active.push(entry.name);
    }
  }
  return active;
}

function runCapture(cmd, cmdArgs) {
  return spawnSync(cmd, cmdArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function runInherit(cmd, cmdArgs) {
  const res =
    process.platform === 'win32' && cmd === 'pnpm'
      ? spawnSync('cmd.exe', ['/c', 'pnpm', ...cmdArgs], {
          cwd: repoRoot,
          stdio: 'inherit',
        })
      : spawnSync(cmd, cmdArgs, {
          cwd: repoRoot,
          stdio: 'inherit',
        });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

function restartSilentServer() {
  if (process.platform === 'win32') {
    const vbsPath = path.join(repoRoot, 'scripts', 'local-silent.vbs');
    if (fs.existsSync(vbsPath)) {
      const child = spawn('wscript.exe', ['//nologo', vbsPath], {
        cwd: repoRoot,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return;
    }
  }
  const launcherPath = path.join(repoRoot, 'scripts', 'local-launcher.mjs');
  const child = spawn(process.execPath, [launcherPath, '--silent-bg'], {
    cwd: repoRoot,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(major) || major < 22) {
    console.error(`[ERROR] 需要 Node.js >= 22（当前 v${process.versions.node}）。`);
    process.exit(1);
  }

  if (!fs.existsSync(path.join(repoRoot, '.git'))) {
    console.error(
      '[ERROR] 当前目录不是 Git 源码仓库（便携版用户请直接下载新版 ZIP 解压并复制 data/ 文件夹即可无损升级）。',
    );
    process.exit(1);
  }

  const gitCheck = runCapture('git', ['--version']);
  if (gitCheck.status !== 0) {
    console.error('[ERROR] 未检测到 git，请先安装 Git 后重试。');
    process.exit(1);
  }

  const beforeVersion = readPackageVersion();
  const beforeShaRes = runCapture('git', ['rev-parse', '--short', 'HEAD']);
  const beforeSha = beforeShaRes.status === 0 ? beforeShaRes.stdout.trim() : '';
  const dirtyRes = runCapture('git', ['status', '--porcelain', '--untracked-files=no']);
  const hasDirtyTracked = Boolean(dirtyRes.stdout && dirtyRes.stdout.trim().length > 0);
  const activeLocks = findActiveCourseLocks();

  if (checkOnly) {
    console.log(`[INFO] 当前版本：v${beforeVersion} (${beforeSha || 'unknown'})`);
    console.log(`[INFO] 活动课程锁：${activeLocks.length}`);
    console.log(
      `[INFO] 本地追踪文件修改：${hasDirtyTracked ? '有（更新前需先提交或 stash）' : '无'}`,
    );
    process.exit(0);
  }

  if (activeLocks.length > 0) {
    console.error(
      `[ERROR] 检测到正在进行的课程构建任务（${activeLocks.join(', ')}），已取消更新以免中断任务；请等构建完成后再运行更新。`,
    );
    process.exit(1);
  }

  if (hasDirtyTracked) {
    console.error(
      '[ERROR] 检测到仓库中有未提交的本地代码改动，已停止自动拉取以避免覆盖你的修改。\n' +
        '       如需强制保留改动后再更新，请先运行 git stash，再重新运行更新脚本。',
    );
    process.exit(1);
  }

  console.log(`[1/4] 当前版本 v${beforeVersion} (${beforeSha})，正在安全停止本地服务…`);
  const launcherPath = path.join(repoRoot, 'scripts', 'local-launcher.mjs');
  if (fs.existsSync(launcherPath)) {
    const stopCode = runInherit(process.execPath, [launcherPath, '--stop']);
    if (stopCode !== 0) {
      console.error('[ERROR] 无法安全停止本地服务（可能仍有构建任务正在运行），已终止更新。');
      process.exit(stopCode);
    }
  }

  console.log('[2/4] 正在从远端拉取最新代码（git pull --ff-only）…');
  const pullCode = runInherit('git', ['pull', '--ff-only']);
  if (pullCode !== 0) {
    console.error(
      '[ERROR] git pull --ff-only 失败（可能是网络问题或本地分支已偏离远端）。\n' +
        '       所有课程与错题数据（data/）均未受影响。',
    );
    process.exit(pullCode);
  }

  const afterVersion = readPackageVersion();
  const afterShaRes = runCapture('git', ['rev-parse', '--short', 'HEAD']);
  const afterSha = afterShaRes.status === 0 ? afterShaRes.stdout.trim() : '';
  const hasBuiltArtifacts =
    fs.existsSync(path.join(repoRoot, 'packages', 'core', 'dist', 'index.js')) &&
    fs.existsSync(path.join(repoRoot, 'packages', 'web', '.next', 'BUILD_ID'));

  if (!forceRebuild && beforeSha && afterSha && beforeSha === afterSha && hasBuiltArtifacts) {
    console.log(`[3/4] 源码已是最新版本（v${afterVersion} · ${afterSha}），跳过重新编译。`);
  } else {
    console.log(`[3/4] 正在安装依赖并重新构建（v${beforeVersion} -> v${afterVersion}）…`);
    const installCode = runInherit('pnpm', ['install']);
    if (installCode !== 0) {
      console.error('[ERROR] pnpm install 失败，请检查网络或 pnpm 环境。');
      process.exit(installCode);
    }
    const buildCode = runInherit('pnpm', ['build']);
    if (buildCode !== 0) {
      console.error('[ERROR] pnpm build 失败，请查看上方构建输出。');
      process.exit(buildCode);
    }
  }

  if (noRestart) {
    console.log(`[4/4] 更新完成（v${afterVersion} · ${afterSha}），data/ 数据完整保留。`);
    process.exit(0);
  }

  console.log(`[4/4] 更新完成（v${afterVersion} · ${afterSha}），正在静默启动溯记…`);
  restartSilentServer();
  console.log(
    '[OK] 已触发后台启动，独立窗口将在几秒内自动打开（所有 data/ 课程与错题均完整保留）。',
  );
}

main();
