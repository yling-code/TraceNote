#!/usr/bin/env node
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const coreSrc = path.join(repoRoot, 'packages', 'core');
const coreDist = path.join(coreSrc, 'dist');
const corePkgPath = path.join(coreSrc, 'package.json');

if (!fs.existsSync(path.join(coreDist, 'index.js'))) {
  throw new Error(
    `未找到 packages/core/dist/index.js，请先执行 pnpm --filter @course-notes/core build`,
  );
}

const corePkg = JSON.parse(fs.readFileSync(corePkgPath, 'utf8'));
const coreRuntimeDeps = Object.keys(corePkg.dependencies ?? {});
const coreOwnNodeModules = path.join(coreSrc, 'node_modules');

function copyTreeDereferenced(src, dest, activeAncestors = new Set()) {
  const lstat = fs.lstatSync(src);
  let stat = lstat;
  if (lstat.isSymbolicLink()) {
    try {
      stat = fs.statSync(src);
    } catch {
      return;
    }
  }
  if (stat.isDirectory()) {
    const realKey = fs.realpathSync(src).toLowerCase();
    if (activeAncestors.has(realKey)) return;
    const nextAncestors = new Set(activeAncestors);
    nextAncestors.add(realKey);
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === '.bin') continue;
      copyTreeDereferenced(path.join(src, entry.name), path.join(dest, entry.name), nextAncestors);
    }
    return;
  }
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function verifyRuntimeDepsResolvable(materializedCoreDir) {
  const req = createRequire(path.join(materializedCoreDir, 'package.json'));
  for (const dep of coreRuntimeDeps) {
    try {
      const resolvedPkg = req.resolve(`${dep}/package.json`);
      if (!fs.existsSync(resolvedPkg)) {
        throw new Error(`解析路径不存在：${resolvedPkg}`);
      }
    } catch (err) {
      throw new Error(
        `物化目录 ${materializedCoreDir} 无法解析 @course-notes/core 依赖 "${dep}"：${String(err)}`,
      );
    }
  }
}

const candidates = [
  path.join(repoRoot, 'node_modules', '@course-notes', 'core'),
  path.join(repoRoot, 'packages', 'web', 'node_modules', '@course-notes', 'core'),
  path.join(repoRoot, 'packages', 'cli', 'node_modules', '@course-notes', 'core'),
];

for (const dest of candidates) {
  let existsOrLink = false;
  try {
    fs.lstatSync(dest);
    existsOrLink = true;
  } catch {
    existsOrLink = false;
  }
  if (!existsOrLink) continue;

  const stat = fs.lstatSync(dest);
  if (stat.isSymbolicLink()) {
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    fs.copyFileSync(corePkgPath, path.join(dest, 'package.json'));
    copyTreeDereferenced(coreDist, path.join(dest, 'dist'));

    // Preserve any non-hoisted core-specific dependencies (e.g., on version conflict) without symlinks
    if (fs.existsSync(coreOwnNodeModules)) {
      const destNm = path.join(dest, 'node_modules');
      for (const dep of coreRuntimeDeps) {
        const depSrc = path.join(coreOwnNodeModules, ...dep.split('/'));
        if (fs.existsSync(depSrc)) {
          const depDest = path.join(destNm, ...dep.split('/'));
          fs.mkdirSync(path.dirname(depDest), { recursive: true });
          copyTreeDereferenced(fs.realpathSync(depSrc), depDest);
        }
      }
    }

    verifyRuntimeDepsResolvable(dest);
    console.log(
      `[materialize] 已将 workspace 软链/Junction 替换为实体目录并校验依赖 (${coreRuntimeDeps.join(', ')})：${dest}`,
    );
  }
}
