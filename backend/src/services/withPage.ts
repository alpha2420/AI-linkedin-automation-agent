import type { Browser, Page } from 'puppeteer';

/**
 * Opens a new page on `browser`, runs `fn` with it, and always closes the page afterwards —
 * whether `fn` resolves or throws. Close failures are swallowed (a failure to close the page
 * shouldn't mask the real result/error `fn` produced); whatever `fn` returns or throws is
 * exactly what the caller sees.
 *
 * Extracted because the open-page / try / close-page-in-finally shape was hand-rolled
 * identically at half a dozen call sites across automation.ts and prospecting.ts.
 */
export async function withPage<T>(browser: Browser, fn: (page: Page) => Promise<T>): Promise<T> {
  const page = await browser.newPage();
  try {
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}
