import { describe, it, expect, vi } from 'vitest';
import { persistWithRetry } from '../services/persistOutcome';

// Uses small real backoff delays (a few ms) rather than fake timers — mixing vitest's fake
// timers with a retry loop's rejected promises is a known source of noisy (non-fatal) "unhandled
// rejection" warnings from Node's rejection tracking, purely a timing artifact of
// runAllTimersAsync(), not a real bug. Real timers with a tiny backoffMs keep these tests fast
// (well under 100ms total) without that noise.
describe('persistWithRetry', () => {
  it('resolves immediately when fn succeeds on the first try', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    const result = await persistWithRetry(fn, { context: 'test' });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries and succeeds after N-1 transient failures', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      .mockResolvedValueOnce('ok');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await persistWithRetry(fn, { attempts: 3, backoffMs: 5, context: 'test' });

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
    warnSpy.mockRestore();
  });

  it('rethrows the last error after exhausting every attempt, having logged RECONCILIATION NEEDED', async () => {
    const err = new Error('SQLITE_BUSY: database is locked');
    const fn = vi.fn().mockRejectedValue(err);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(persistWithRetry(fn, { attempts: 3, backoffMs: 5, context: 'Widget 123 marked DONE' })).rejects.toThrow(err);

    expect(fn).toHaveBeenCalledTimes(3);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[RECONCILIATION NEEDED]'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Widget 123 marked DONE'));

    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('defaults to 3 attempts when not specified', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('nope'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(persistWithRetry(fn, { backoffMs: 5, context: 'test' })).rejects.toThrow('nope');
    expect(fn).toHaveBeenCalledTimes(3);

    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });
});
