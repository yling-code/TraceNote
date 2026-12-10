#!/usr/bin/env node
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, '..');

function findDirectoryNamed(root, targetName, maxDepth = 4) {
  if (!fs.existsSync(root)) return null;
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (path.basename(dir).toLowerCase() === targetName.toLowerCase()) return dir;
    if (depth >= maxDepth) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

function findPopplerShareDir(root, maxDepth = 5) {
  if (!fs.existsSync(root)) return null;
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (
      path.basename(dir).toLowerCase() === 'poppler' &&
      path.basename(path.dirname(dir)).toLowerCase() === 'share'
    ) {
      return dir;
    }
    if (depth >= maxDepth) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

function findFileNamed(root, targetFile, maxDepth = 4) {
  if (!fs.existsSync(root)) return null;
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    const candidate = path.join(dir, targetFile);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    if (depth >= maxDepth) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

function copyTreeDereferenced(src, dest, options = {}, activeAncestors = new Set()) {
  const { skipDotBin = false } = options;
  let lstat;
  try {
    lstat = fs.lstatSync(src);
  } catch (err) {
    throw new Error(`无法读取源路径 ${src}：${String(err)}`);
  }

  let stat = lstat;
  if (lstat.isSymbolicLink()) {
    try {
      stat = fs.statSync(src);
    } catch {
      // Skip dangling symlinks inside node_modules
      return;
    }
  }

  if (stat.isDirectory()) {
    const realKey = fs.realpathSync(src).toLowerCase();
    if (activeAncestors.has(realKey)) {
      return;
    }
    const nextAncestors = new Set(activeAncestors);
    nextAncestors.add(realKey);
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (skipDotBin && entry.name === '.bin') continue;
      copyTreeDereferenced(
        path.join(src, entry.name),
        path.join(dest, entry.name),
        options,
        nextAncestors,
      );
    }
    return;
  }

  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function assertNoSymlinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const lstat = fs.lstatSync(full);
    if (lstat.isSymbolicLink()) {
      throw new Error(`检测到残留软链接（便携包严禁含 symlink）：${full}`);
    }
    if (lstat.isDirectory()) {
      assertNoSymlinks(full);
    }
  }
}

function resolvePdfjsDistDir() {
  const candidates = [
    path.join(repoRoot, 'node_modules', 'pdfjs-dist', 'package.json'),
    path.join(repoRoot, 'packages', 'core', 'node_modules', 'pdfjs-dist', 'package.json'),
    path.join(repoRoot, 'packages', 'web', 'node_modules', 'pdfjs-dist', 'package.json'),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return path.dirname(fs.realpathSync(cand));
  }
  return path.dirname(fs.realpathSync(require.resolve('pdfjs-dist/package.json')));
}

function ensureRuntimeDepTree(pkgName, resolverPkgPath, appDir, visited = new Set()) {
  if (visited.has(pkgName)) return;
  visited.add(pkgName);

  const req = createRequire(resolverPkgPath);
  let resolvedPkgJson;
  try {
    resolvedPkgJson = fs.realpathSync(req.resolve(`${pkgName}/package.json`));
  } catch {
    return;
  }
  const pkgDir = path.dirname(resolvedPkgJson);
  const pkgMeta = JSON.parse(fs.readFileSync(resolvedPkgJson, 'utf8'));

  const destAtRoot = path.join(appDir, 'node_modules', ...pkgName.split('/'));
  const destAtWeb = path.join(appDir, 'packages', 'web', 'node_modules', ...pkgName.split('/'));
  if (
    !fs.existsSync(path.join(destAtRoot, 'package.json')) &&
    !fs.existsSync(path.join(destAtWeb, 'package.json'))
  ) {
    copyTreeDereferenced(pkgDir, destAtRoot, { skipDotBin: true });
  }

  for (const dep of Object.keys(pkgMeta.dependencies ?? {})) {
    ensureRuntimeDepTree(dep, resolvedPkgJson, appDir, visited);
  }
}

function verifyStandaloneRuntimeResolution(appDir) {
  const appRealLower = fs.realpathSync(appDir).toLowerCase();
  const assertInApp = (reqFn, specifier, label) => {
    const resolved = fs.realpathSync(reqFn.resolve(specifier));
    if (!resolved.toLowerCase().startsWith(appRealLower)) {
      throw new Error(`便携包依赖逃逸出 app 目录 (${label} -> ${resolved})`);
    }
  };

  const serverReq = createRequire(path.join(appDir, 'packages', 'web', 'server.js'));
  for (const spec of [
    'next/package.json',
    'styled-jsx/package.json',
    'styled-jsx/style',
    'react/package.json',
    'react-dom/package.json',
    'zod/package.json',
    '@course-notes/core',
    '@course-notes/core/shared',
    'pdfjs-dist/legacy/build/pdf.mjs',
  ]) {
    assertInApp(serverReq, spec, `server:${spec}`);
  }

  const nextHookPath = serverReq.resolve('next/dist/server/require-hook.js');
  const nextHookReq = createRequire(nextHookPath);
  for (const spec of ['styled-jsx/package.json', 'styled-jsx/style', '@next/env/package.json']) {
    assertInApp(nextHookReq, spec, `next-hook:${spec}`);
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      'node-dir': { type: 'string' },
      'poppler-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      version: { type: 'string', default: 'v0.2.0' },
    },
  });

  const nodeInputDir = values['node-dir'] ? path.resolve(values['node-dir']) : '';
  const popplerInputDir = values['poppler-dir'] ? path.resolve(values['poppler-dir']) : '';
  const outDir = values['out-dir']
    ? path.resolve(values['out-dir'])
    : path.join(repoRoot, 'dist-portable', 'TraceNote');

  if (!nodeInputDir || !popplerInputDir) {
    console.error(
      '用法: node scripts/build-portable-win.mjs --node-dir <dir> --poppler-dir <dir> [--out-dir <dir>] [--version <tag>]',
    );
    process.exit(2);
  }

  const standaloneDir = path.join(repoRoot, 'packages', 'web', '.next', 'standalone');
  const standaloneServer = path.join(standaloneDir, 'packages', 'web', 'server.js');
  const staticDir = path.join(repoRoot, 'packages', 'web', '.next', 'static');
  const publicDir = path.join(repoRoot, 'packages', 'web', 'public');

  if (!fs.existsSync(standaloneServer)) {
    throw new Error(
      `未找到 Next.js standalone 构建产物 (${standaloneServer})，请先以 TRACENOTE_STANDALONE=1 运行 pnpm build。`,
    );
  }

  const nodeExeSrc = findFileNamed(nodeInputDir, 'node.exe');
  if (!nodeExeSrc) {
    throw new Error(`在 --node-dir (${nodeInputDir}) 中未找到 node.exe`);
  }
  const resolvedNodeRoot = path.dirname(nodeExeSrc);

  const pdftoppmSrc = findFileNamed(popplerInputDir, 'pdftoppm.exe', 5);
  if (!pdftoppmSrc) {
    throw new Error(`在 --poppler-dir (${popplerInputDir}) 中未找到 pdftoppm.exe`);
  }
  const popplerBinSrc = path.dirname(pdftoppmSrc);
  const popplerLibrarySrc =
    findDirectoryNamed(popplerInputDir, 'Library') ?? path.dirname(popplerBinSrc);
  const popplerRootSrc = path.dirname(popplerLibrarySrc);
  const popplerShareSrc = findPopplerShareDir(popplerInputDir, 5);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  console.log('[1/6] 正在复制 Next.js standalone 生产构建产物（纯 JS 安全解引用拷贝）…');
  const appDir = path.join(outDir, 'app');
  copyTreeDereferenced(standaloneDir, appDir, { skipDotBin: true });
  copyTreeDereferenced(staticDir, path.join(appDir, 'packages', 'web', '.next', 'static'));
  copyTreeDereferenced(publicDir, path.join(appDir, 'packages', 'web', 'public'));

  console.log('[2/6] 正在合并单一完整 pdfjs-dist 与实体 @course-notes/core…');
  const coreSrcDir = path.join(repoRoot, 'packages', 'core');
  for (const nestedCore of [
    path.join(appDir, 'packages', 'web', 'node_modules', '@course-notes', 'core'),
    path.join(appDir, 'node_modules', '@course-notes', 'core'),
  ]) {
    fs.rmSync(nestedCore, { recursive: true, force: true });
  }
  const coreDest = path.join(appDir, 'node_modules', '@course-notes', 'core');
  fs.mkdirSync(coreDest, { recursive: true });
  fs.copyFileSync(path.join(coreSrcDir, 'package.json'), path.join(coreDest, 'package.json'));
  copyTreeDereferenced(path.join(coreSrcDir, 'dist'), path.join(coreDest, 'dist'));

  const pdfjsSrc = resolvePdfjsDistDir();
  for (const nested of [
    path.join(appDir, 'packages', 'core', 'node_modules', 'pdfjs-dist'),
    path.join(appDir, 'packages', 'web', 'node_modules', 'pdfjs-dist'),
  ]) {
    fs.rmSync(nested, { recursive: true, force: true });
  }
  const pdfjsDest = path.join(appDir, 'node_modules', 'pdfjs-dist');
  fs.rmSync(pdfjsDest, { recursive: true, force: true });
  copyTreeDereferenced(pdfjsSrc, pdfjsDest);
  for (const reqSub of ['legacy/build/pdf.mjs', 'cmaps', 'standard_fonts']) {
    if (!fs.existsSync(path.join(pdfjsDest, reqSub))) {
      throw new Error(`pdfjs-dist 缺失关键资源：${reqSub}`);
    }
  }

  // Ensure Next.js dynamic runtime closure (styled-jsx, client-only, @swc/helpers, postcss, zod, etc.) is bundled
  const webPkgPath = path.join(repoRoot, 'packages', 'web', 'package.json');
  const corePkgPath = path.join(repoRoot, 'packages', 'core', 'package.json');
  const webReq = createRequire(webPkgPath);
  const nextPkgPath = fs.realpathSync(webReq.resolve('next/package.json'));
  const nextPkg = JSON.parse(fs.readFileSync(nextPkgPath, 'utf8'));
  const visitedDeps = new Set(['@course-notes/core', 'pdfjs-dist']);
  for (const dep of Object.keys(nextPkg.dependencies ?? {})) {
    ensureRuntimeDepTree(dep, nextPkgPath, appDir, visitedDeps);
  }
  const webPkg = JSON.parse(fs.readFileSync(webPkgPath, 'utf8'));
  for (const dep of Object.keys(webPkg.dependencies ?? {})) {
    if (dep === 'next' || dep === '@course-notes/core') continue;
    ensureRuntimeDepTree(dep, webPkgPath, appDir, visitedDeps);
  }
  const corePkg = JSON.parse(fs.readFileSync(corePkgPath, 'utf8'));
  for (const dep of Object.keys(corePkg.dependencies ?? {})) {
    ensureRuntimeDepTree(dep, corePkgPath, appDir, visitedDeps);
  }
  verifyStandaloneRuntimeResolution(appDir);

  console.log('[3/6] 正在嵌入 Node.js 22 运行时…');
  const runtimeNodeDir = path.join(outDir, 'runtime', 'node');
  copyTreeDereferenced(resolvedNodeRoot, runtimeNodeDir);
  if (!fs.existsSync(path.join(runtimeNodeDir, 'node.exe'))) {
    throw new Error('runtime/node/node.exe 拷贝失败');
  }

  console.log('[4/6] 正在嵌入完整 Poppler 运行时（含 pdftoppm.exe 与 poppler-data 编码表）…');
  const runtimePopplerRoot = path.join(outDir, 'runtime', 'poppler');
  const runtimePopplerLib = path.join(runtimePopplerRoot, 'Library');
  copyTreeDereferenced(popplerLibrarySrc, runtimePopplerLib);

  // Copy sibling share/ and etc/ (oschwartz10612/poppler-windows puts share/poppler beside Library/)
  for (const extraDir of ['share', 'etc']) {
    const siblingSrc = path.join(popplerRootSrc, extraDir);
    if (fs.existsSync(siblingSrc) && fs.statSync(siblingSrc).isDirectory()) {
      copyTreeDereferenced(siblingSrc, path.join(runtimePopplerRoot, extraDir));
    }
  }

  const pdftoppmDest = path.join(runtimePopplerLib, 'bin', 'pdftoppm.exe');
  if (!fs.existsSync(pdftoppmDest)) {
    throw new Error(`Poppler 缺少核心可执行文件：${pdftoppmDest}`);
  }
  const popplerLibShareDest = path.join(runtimePopplerLib, 'share', 'poppler');
  if (popplerShareSrc && !fs.existsSync(popplerLibShareDest)) {
    copyTreeDereferenced(popplerShareSrc, popplerLibShareDest);
  }
  if (
    !fs.existsSync(popplerLibShareDest) &&
    !fs.existsSync(path.join(runtimePopplerRoot, 'share', 'poppler'))
  ) {
    console.warn(
      `[提示] Poppler 包中未检测到独立 share/poppler 目录（将以随附 bin/DLLs 继续冒烟校验）。`,
    );
  }

  console.log('[5/6] 正在写入纯 ASCII CRLF 启动器「启动溯记.bat」、launcher.mjs 与配置模板…');
  const batTemplate = fs.readFileSync(
    path.join(repoRoot, 'scripts', 'portable-launcher.bat'),
    'utf8',
  );
  const batCrlf = batTemplate.replace(/\r?\n/g, '\r\n');
  const batBuf = Buffer.from(batCrlf, 'utf8');
  if (!batBuf.every((b) => b < 128)) {
    throw new Error('启动溯记.bat 必须仅包含纯 ASCII 字符以杜绝 Windows cmd 代码页偏移问题');
  }
  fs.writeFileSync(path.join(outDir, '启动溯记.bat'), batBuf);
  fs.copyFileSync(
    path.join(repoRoot, 'scripts', 'portable-launcher.mjs'),
    path.join(outDir, 'launcher.mjs'),
  );
  fs.copyFileSync(path.join(repoRoot, '.env.example'), path.join(outDir, '.env.example'));
  fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });

  const readmeTxt = [
    `溯记 · TraceNote (${values.version}) Windows 免安装便携版`,
    '====================================================',
    '',
    '1. 启动方法：',
    '   请先将整个压缩包完整解压到任意目录（支持中文与带空格路径），然后双击「启动溯记.bat」。',
    '   无需安装 Node.js、无需安装 Python 或 Poppler，内置示例课免 API Key 直接打开体验。',
    '',
    '2. 配置模型 Key：',
    '   启动后点击网页右上角「设置」（http://localhost:3000/settings）填入一个 DeepSeek 等模型 Key 即可；',
    '   也可复制本目录下的 .env.example 为 .env 进行配置。',
    '',
    '3. 数据备份与版本升级：',
    '   您的所有课程 PDF、三层笔记、错题进度（mastery.jsonl）与配置均保存在本目录的 data/ 文件夹中。',
    '   升级新版便携包时，只需将旧版 data/ 文件夹整体复制到新版目录即可 100% 无损继承。',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(outDir, '使用说明-README.txt'), `\uFEFF${readmeTxt}`, 'utf8');

  console.log('[6/6] 正在递归扫描校验便携目录零软链接…');
  assertNoSymlinks(outDir);
  console.log(`[完成] 便携包目录构建就绪：${outDir}`);
}

main();
