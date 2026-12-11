import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PDFTOPPM_MISSING_HINT } from '../types/constants.js';

const execFileAsync = promisify(execFile);
const NON_ASCII_RE = /[^\x20-\x7e]/;
const ALLOWED_PDFTOPPM_BASENAME_RE = /^pdftoppm(?:\.exe)?$/i;

/**
 * Restricts executable paths to Poppler's `pdftoppm` / `pdftoppm.exe` binary name
 * so arbitrary executables can never be spawned via config or API requests.
 */
export function isAllowedPdftoppmBinary(binaryPath: string): boolean {
  const trimmed = binaryPath.trim();
  if (!trimmed) return false;
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  const base = path.posix.basename(normalized);
  return ALLOWED_PDFTOPPM_BASENAME_RE.test(base);
}

export class PdftoppmMissingError extends Error {
  readonly hint = PDFTOPPM_MISSING_HINT;
  constructor(binaryPath: string) {
    super(`无法执行 ${binaryPath}。${PDFTOPPM_MISSING_HINT}`);
    this.name = 'PdftoppmMissingError';
  }
}

export async function checkPdftoppmAvailable(binaryPath = 'pdftoppm'): Promise<boolean> {
  if (!isAllowedPdftoppmBinary(binaryPath)) return false;
  try {
    await execFileAsync(binaryPath, ['-v'], { timeout: 5_000, windowsHide: true });
    return true;
  } catch (err) {
    // pdftoppm -v prints version to stderr and exits 0 on poppler; ENOENT means missing
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT') return false;
    if (typeof e.stderr === 'string' && /pdftoppm/i.test(e.stderr)) return true;
    return false;
  }
}

async function resolveAsciiSafeTmpDir(asciiTempRoot?: string): Promise<string> {
  const candidates = [
    ...(asciiTempRoot && !NON_ASCII_RE.test(asciiTempRoot) ? [asciiTempRoot] : []),
    ...(!NON_ASCII_RE.test(os.tmpdir()) ? [os.tmpdir()] : []),
    ...(process.platform === 'win32' ? ['C:\\Windows\\Temp'] : ['/tmp']),
  ];
  for (const base of candidates) {
    try {
      await fs.mkdir(base, { recursive: true });
      return await fs.mkdtemp(path.join(base, 'cn-vlm-'));
    } catch {
      /* try next candidate */
    }
  }
  return fs.mkdtemp(path.join(os.tmpdir(), 'cn-vlm-'));
}

/**
 * Render a single 1-based physical PDF page to PNG bytes via poppler-utils (pdftoppm).
 * On Windows, transparently copies non-ASCII PDF paths to an ASCII temp file to avoid Poppler path issues.
 */
export async function renderPdfPageToPng(
  pdfPath: string,
  page: number,
  options?: { binaryPath?: string; dpi?: number; signal?: AbortSignal; asciiTempRoot?: string },
): Promise<Buffer> {
  const binary = options?.binaryPath || 'pdftoppm';
  if (!isAllowedPdftoppmBinary(binary)) {
    throw new PdftoppmMissingError(binary);
  }
  const dpi = options?.dpi ?? 150;
  const needsAsciiBridge =
    process.platform === 'win32' && (NON_ASCII_RE.test(pdfPath) || NON_ASCII_RE.test(os.tmpdir()));
  const tmpDir = needsAsciiBridge
    ? await resolveAsciiSafeTmpDir(options?.asciiTempRoot)
    : await fs.mkdtemp(path.join(os.tmpdir(), 'cn-vlm-'));
  const prefix = path.join(tmpDir, 'page');

  try {
    let targetPdf = pdfPath;
    if (needsAsciiBridge && NON_ASCII_RE.test(pdfPath)) {
      targetPdf = path.join(tmpDir, `in-${crypto.randomBytes(4).toString('hex')}.pdf`);
      await fs.copyFile(pdfPath, targetPdf);
    }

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
        targetPdf,
        prefix,
      ],
      { timeout: 30_000, signal: options?.signal, windowsHide: true },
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
