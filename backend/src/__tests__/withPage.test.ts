import { describe, it, expect, vi } from 'vitest';
import { withPage } from '../services/withPage';

function makeMockBrowser(closeImpl?: () => Promise<void>) {
  const page = { close: closeImpl ? vi.fn(closeImpl) : vi.fn().mockResolvedValue(undefined) };
  const browser = { newPage: vi.fn().mockResolvedValue(page) } as any;
  return { browser, page };
}

describe('withPage', () => {
  it('opens a page, runs fn, and closes the page on success', async () => {
    const { browser, page } = makeMockBrowser();
    const fn = vi.fn().mockResolvedValue('result');

    const result = await withPage(browser, fn);

    expect(browser.newPage).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(page);
    expect(page.close).toHaveBeenCalledTimes(1);
    expect(result).toBe('result');
  });

  it('still closes the page when fn throws, and rethrows fn\'s error', async () => {
    const { browser, page } = makeMockBrowser();
    const fnError = new Error('page action failed');
    const fn = vi.fn().mockRejectedValue(fnError);

    await expect(withPage(browser, fn)).rejects.toThrow(fnError);
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it('does not let a close() failure mask a successful result from fn', async () => {
    const { browser, page } = makeMockBrowser(() => Promise.reject(new Error('close failed')));
    const fn = vi.fn().mockResolvedValue('the real result');

    const result = await withPage(browser, fn);

    expect(result).toBe('the real result');
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it('does not let a close() failure mask the real error from fn', async () => {
    const { browser, page } = makeMockBrowser(() => Promise.reject(new Error('close failed')));
    const realError = new Error('the real error');
    const fn = vi.fn().mockRejectedValue(realError);

    await expect(withPage(browser, fn)).rejects.toThrow(realError);
    expect(page.close).toHaveBeenCalledTimes(1);
  });
});
