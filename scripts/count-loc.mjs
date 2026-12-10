#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const HARD_LIMIT = 7000;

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
  'fixtures',
  'pdfjs',
]);
const EXCLUDED_FILES = new Set(['demo-data.ts', 'eslint.config.mjs', 'next-env.d.ts']);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) walk(full, out);
    } else if (entry.isFile()) {
      if (EXCLUDED_FILES.has(entry.name)) continue;
      if (INCLUDE_EXTS.has(path.extname(entry.name))) out.push(full);
    }
  }
  return out;
}

const files = [
  ...walk(path.join(ROOT, 'packages')),
  ...walk(path.join(ROOT, 'scripts')),
  ...ROOT_FILES.map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f)),
];

const buckets = new Map();
let total = 0;

for (const file of files) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).length;
  total += lines;
  const parts = rel.split('/');
  const bucket =
    parts[0] === 'packages' && parts.length >= 3 ? `${parts[0]}/${parts[1]}/${parts[2]}` : parts[0];
  buckets.set(bucket, (buckets.get(bucket) ?? 0) + lines);
}

console.log('=== course-notes 源码行数统计 ===');
for (const [bucket, count] of [...buckets.entries()].sort()) {
  console.log(`  ${bucket.padEnd(26)} ${String(count).padStart(6)} 行`);
}
console.log('----------------------------------');
console.log(`  合计                       ${String(total).padStart(6)} / ${HARD_LIMIT} 行`);
if (total > HARD_LIMIT) {
  console.error(`超出 7000 行预算 (${total} > ${HARD_LIMIT})！`);
  process.exit(1);
}
