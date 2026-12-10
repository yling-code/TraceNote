#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PLAN_BUDGET = 7000;

const INCLUDE_EXTS = new Set(['.ts', '.tsx', '.css', '.mjs', '.bat']);
const ROOT_FILES = ['一键启动.bat', 'Dockerfile', 'docker-compose.yml'];
const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  'data',
  'docs',
  'coverage',
  '.git',
  'pdfjs',
]);
const GENERATED_FILES = new Set(['eslint.config.mjs', 'next-env.d.ts']);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) walk(full, out);
    } else if (entry.isFile()) {
      if (GENERATED_FILES.has(entry.name)) continue;
      if (INCLUDE_EXTS.has(path.extname(entry.name))) out.push(full);
    }
  }
  return out;
}

function countLines(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const loc = lines.length;
  const sloc = lines.filter((line) => {
    const t = line.trim();
    return (
      t.length > 0 &&
      !t.startsWith('//') &&
      !t.startsWith('*') &&
      !t.startsWith('/*') &&
      !t.startsWith('#') &&
      !/^rem\b/i.test(t)
    );
  }).length;
  return { loc, sloc };
}

const files = [
  ...walk(path.join(ROOT, 'packages')),
  ...walk(path.join(ROOT, 'scripts')),
  ...ROOT_FILES.map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f)),
];

const buckets = new Map();
let prodLoc = 0;
let prodSloc = 0;
let dataLoc = 0;
let dataSloc = 0;
let testLoc = 0;
let testSloc = 0;

for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const { loc, sloc } = countLines(file);
  const parts = rel.split('/');
  let bucket;
  if (rel.endsWith('/demo-data.ts')) {
    bucket = 'packages/core/demo-data.ts (静态数据)';
    dataLoc += loc;
    dataSloc += sloc;
  } else if (rel.includes('/fixtures/')) {
    bucket = 'packages/core/tests/fixtures';
    testLoc += loc;
    testSloc += sloc;
  } else if (parts[0] === 'packages' && parts[2] === 'tests') {
    bucket = `${parts[0]}/${parts[1]}/tests`;
    testLoc += loc;
    testSloc += sloc;
  } else {
    bucket =
      parts[0] === 'packages' && parts.length >= 3
        ? `${parts[0]}/${parts[1]}/${parts[2]}`
        : parts[0];
    if (rel.endsWith('vitest.config.ts')) {
      testLoc += loc;
      testSloc += sloc;
    } else {
      prodLoc += loc;
      prodSloc += sloc;
    }
  }
  const prev = buckets.get(bucket) ?? { loc: 0, sloc: 0 };
  buckets.set(bucket, { loc: prev.loc + loc, sloc: prev.sloc + sloc });
}

const totalLoc = prodLoc + dataLoc + testLoc;
const totalSloc = prodSloc + dataSloc + testSloc;

console.log('=== course-notes 真实源码行数统计（Prettier 正常格式化口径，无隐藏排除）===');
for (const [bucket, { loc, sloc }] of [...buckets.entries()].sort()) {
  console.log(
    `  ${bucket.padEnd(38)} ${String(loc).padStart(6)} LOC  (${String(sloc).padStart(6)} SLOC)`,
  );
}
console.log('-----------------------------------------------------------------------');
console.log(
  `  生产源码（src + scripts + 部署脚本）   ${String(prodLoc).padStart(6)} LOC  (${String(prodSloc).padStart(6)} SLOC)`,
);
console.log(
  `  内置示例静态数据（demo-data.ts）       ${String(dataLoc).padStart(6)} LOC  (${String(dataSloc).padStart(6)} SLOC)`,
);
console.log(
  `  测试与夹具（tests + fixtures + vitest）${String(testLoc).padStart(6)} LOC  (${String(testSloc).padStart(6)} SLOC)`,
);
console.log(
  `  全量有效源码合计                       ${String(totalLoc).padStart(6)} LOC  (${String(totalSloc).padStart(6)} SLOC)`,
);
if (prodLoc > PLAN_BUDGET) {
  console.log(
    `[说明] 恢复标准 Prettier（printWidth=100）并完成全部终审修复后，生产源码为 ${prodLoc} 物理行（${prodSloc} SLOC），超过最初压缩口径预算 ${PLAN_BUDGET} 行；为确保可读性与 format:check 全绿，不再通过单行挤压或隐藏文件压低数字。`,
  );
}
