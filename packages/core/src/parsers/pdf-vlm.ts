import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PDFTOPPM_MISSING_HINT } from '../types/constants.js';

const execFileAsync = promisify(execFile);

export class PdftoppmMissingError extends Error {
  readonly hint = PDFTOPPM_MISSING_HINT;
  constructor(binaryPath: string) {
    super(`无法执行 ${binaryPath}。${PDFTOPPM_MISSING_HINT}`);
    this.name = 'PdftoppmMissingError';
  }
}

export async function checkPdftoppmAvailable(binaryPath = 'pdftoppm'): Promise<boolean> {
  try {
    await execFileAsync(binaryPath, ['-v'], { timeout: 5_000 });
    return true;
  } catch (err) {
    // pdftoppm -v prints version to stderr and exits 0 on poppler; ENOENT means missing
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT') return false;
    if (typeof e.stderr === 'string' && /pdftoppm/i.test(e.stderr)) return true;
    return false;
  }
}

/**
 * Render a single 1-based physical PDF page to PNG bytes via poppler-utils (pdftoppm).
 */
export async function renderPdfPageToPng(
  pdfPath: string,
  page: number,
  options?: { binaryPath?: string; dpi?: number; signal?: AbortSignal },
): Promise<Buffer> {
  const binary = options?.binaryPath || 'pdftoppm';
  const dpi = options?.dpi ?? 150;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-vlm-'));
  const prefix = path.join(tmpDir, 'page');

  try {
    await execFileAsync(
      binary,
      [
        '-png',
        '-singlefile',
        '-r',
        String(dpi),
        '-f',
        String(page),
        '-l',
        String(page),
        pdfPath,
        prefix,
      ],
      { timeout: 30_000, signal: options?.signal },
    );
    return await fs.readFile(`${prefix}.png`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new PdftoppmMissingError(binary);
    }
    throw err;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
