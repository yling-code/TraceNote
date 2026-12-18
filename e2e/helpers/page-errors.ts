import { expect, type Page } from '@playwright/test';

export interface PageErrorGuard {
  assertNoErrors: () => void;
}

/**
 * Attach strict zero-console.error / zero-pageerror listeners to a Playwright page.
 */
export function attachErrorGuard(page: Page): PageErrorGuard {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  });

  return {
    assertNoErrors: () => {
      expect(pageErrors, `Unexpected uncaught page errors:\n${pageErrors.join('\n')}`).toEqual([]);
      expect(
        consoleErrors,
        `Unexpected browser console.error messages:\n${consoleErrors.join('\n')}`,
      ).toEqual([]);
    },
  };
}
