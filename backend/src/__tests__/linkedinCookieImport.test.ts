import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const redisState = vi.hoisted(() => new Map<string, string>());
vi.mock('../queue/connection', () => ({ createSecretRedisConnection: () => ({
  connect: vi.fn().mockResolvedValue(undefined),
  set: vi.fn(async (key: string, value: string) => { redisState.set(key, value); }),
  getdel: vi.fn(async (key: string) => { const value = redisState.get(key) || null; redisState.delete(key); return value; }),
  del: vi.fn(async (key: string) => { redisState.delete(key); }),
  disconnect: vi.fn()
}) }));
vi.mock('../services/automation', () => ({ launchBrowser: vi.fn() }));

import { parseLinkedinCookies, storeLinkedinCookies, importLinkedinCookies } from '../services/linkedinCookieImport';
import { launchBrowser } from '../services/automation';

describe('one-time LinkedIn session import', () => {
  const original = process.env.LINKEDIN_COOKIE_IMPORT_KEY;
  beforeEach(() => { redisState.clear(); process.env.LINKEDIN_COOKIE_IMPORT_KEY = Buffer.alloc(32, 7).toString('base64'); vi.clearAllMocks(); });
  afterEach(() => { if (original === undefined) delete process.env.LINKEDIN_COOKIE_IMPORT_KEY; else process.env.LINKEDIN_COOKIE_IMPORT_KEY = original; });

  it('accepts only a LinkedIn export containing li_at', () => {
    expect(parseLinkedinCookies(JSON.stringify([{ name: 'li_at', value: 'secret', domain: '.linkedin.com', path: '/' }]))).toHaveLength(1);
    expect(() => parseLinkedinCookies(JSON.stringify([{ name: 'li_at', value: 'secret', domain: '.example.com' }]))).toThrow('outside linkedin.com');
    expect(() => parseLinkedinCookies(JSON.stringify([{ name: 'JSESSIONID', value: 'x', domain: '.linkedin.com' }]))).toThrow('li_at');
  });

  it('stores ciphertext only and consumes it once for the selected account', async () => {
    const cookies = parseLinkedinCookies(JSON.stringify([{ name: 'li_at', value: 'private-session', domain: '.linkedin.com' }]));
    const token = await storeLinkedinCookies(cookies, 'account-1');
    expect([...redisState.values()][0]).not.toContain('private-session');
    const page = { setCookie: vi.fn().mockResolvedValue(undefined), goto: vi.fn().mockResolvedValue(undefined), waitForSelector: vi.fn().mockResolvedValue({}), url: vi.fn().mockReturnValue('https://www.linkedin.com/feed/'), $: vi.fn().mockResolvedValue({}) };
    vi.mocked(launchBrowser).mockResolvedValue({ pages: async () => [page] } as any);
    await importLinkedinCookies('user-1', 'account-1', token);
    expect(page.setCookie).toHaveBeenCalledWith(expect.objectContaining({ value: 'private-session' }));
    await expect(importLinkedinCookies('user-1', 'account-1', token)).rejects.toThrow('expired');
  });

  it('binds the encrypted import to its intended account', async () => {
    const cookies = parseLinkedinCookies(JSON.stringify([{ name: 'li_at', value: 'private-session', domain: '.linkedin.com' }]));
    const token = await storeLinkedinCookies(cookies, 'account-1');
    await expect(importLinkedinCookies('user-2', 'account-2', token)).rejects.toThrow('could not be decrypted');
    expect(launchBrowser).not.toHaveBeenCalled();
  });
});
