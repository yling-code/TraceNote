import fs from 'node:fs';
import { chromium, type LaunchOptions } from '@playwright/test';

const SYSTEM_BROWSER_CANDIDATES: Record<string, string[]> = {
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ],
};

/**
 * Resolve a Chromium-family executable for Playwright:
 * 1. Explicit `PLAYWRIGHT_BROWSER_EXECUTABLE` env override
 * 2. Playwright's own bundled Chromium (if installed)
 * 3. Pre-installed system Chrome / Edge / Chromium
 */
export function resolveBrowserLaunchOptions(): LaunchOptions {
  const envExe = process.env.PLAYWRIGHT_BROWSER_EXECUTABLE?.trim();
  if (envExe && fs.existsSync(envExe)) {
    return { executablePath: envExe };
  }

  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) {
      return {};
    }
  } catch {
    // Fallback to installed system Chrome / Edge
  }

  const candidates = SYSTEM_BROWSER_CANDIDATES[process.platform] ?? [];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { executablePath: candidate };
    }
  }

  return {};
}
