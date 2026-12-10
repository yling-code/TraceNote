import fsSync from 'node:fs';
import path from 'node:path';

let envLoaded = false;

export function findWorkspaceRoot(startDir = process.cwd()): string | null {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (fsSync.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function loadRootEnvOnce(): void {
  if (envLoaded) return;
  envLoaded = true;
  const root = findWorkspaceRoot();
  const candidates = [
    ...(root ? [path.join(root, '.env')] : []),
    path.resolve(process.cwd(), '.env'),
  ];
  const seen = new Set<string>();
  const loadFn = (process as { loadEnvFile?: (p?: string) => void }).loadEnvFile;
  if (typeof loadFn !== 'function') return;
  for (const envPath of candidates) {
    if (seen.has(envPath)) continue;
    seen.add(envPath);
    if (!fsSync.existsSync(envPath)) continue;
    try {
      loadFn(envPath);
    } catch {
      /* ignore unreadable .env */
    }
  }
}

export function resolveDefaultDataDir(explicitDir?: string): string {
  loadRootEnvOnce();
  if (explicitDir?.trim()) return path.resolve(explicitDir.trim());
  const root = findWorkspaceRoot();
  const envDir = process.env.COURSE_NOTES_DATA_DIR?.trim();
  if (envDir) {
    return path.isAbsolute(envDir) ? envDir : path.resolve(root ?? process.cwd(), envDir);
  }
  return path.join(root ?? process.cwd(), 'data');
}
