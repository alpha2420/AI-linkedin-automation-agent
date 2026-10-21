import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ locks: new Map<string, string>(), keys: [] as string[] }));
vi.mock('../db', () => ({ default: { linkedInAccount: { findUnique: vi.fn(async ({ where }: any) => where.id === 'account-a' ? { userId: 'owner-a' } : null) } } }));
vi.mock('ioredis', () => ({ default: class {
  status = 'ready';
  on() { return this; }
  async set(key: string, token: string) {
    state.keys.push(key);
    if (state.locks.has(key)) return null;
    state.locks.set(key, token);
    return 'OK';
  }
  async eval(script: string, _keys: number, key: string, token: string) {
    if (state.locks.get(key) !== token) return 0;
    if (script.includes("redis.call('DEL'")) state.locks.delete(key);
    return 1;
  }
} }));

import { withAccountLock } from '../services/accountLock';

const priorNodeEnv = process.env.NODE_ENV;
afterEach(() => {
  process.env.NODE_ENV = priorNodeEnv;
  state.locks.clear(); state.keys.length = 0;
});

describe('cross-process browser lock', () => {
  it('uses the same Redis lease for account and legacy owner jobs', async () => {
    process.env.NODE_ENV = 'production';
    let releaseFirst!: () => void;
    let secondEntered = false;
    const first = withAccountLock('account-a', () => new Promise<void>(resolve => { releaseFirst = resolve; }));
    while (!releaseFirst) await new Promise(resolve => setTimeout(resolve, 1));
    const second = withAccountLock('owner-a', async () => { secondEntered = true; });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(secondEntered).toBe(false);
    releaseFirst();
    await Promise.all([first, second]);
    expect(state.keys.length).toBeGreaterThanOrEqual(2);
    expect(new Set(state.keys)).toEqual(new Set(['linkedin:browser-lock:owner-a']));
  });
});
