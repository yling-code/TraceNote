import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
const outDir = path.resolve(import.meta.dirname, '..', 'public', 'pdfjs');
const workerSrc = path.join(pdfjsRoot, 'build', 'pdf.worker.min.mjs');
const cmapsSrc = path.join(pdfjsRoot, 'cmaps');

fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(workerSrc, path.join(outDir, 'pdf.worker.min.mjs'));
fs.cpSync(cmapsSrc, path.join(outDir, 'cmaps'), { recursive: true, force: true });
