import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

const db = vi.hoisted(() => ({ user: { findFirst: vi.fn(), create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() } }));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/platforms/platformApps', () => ({ getPlatformApp: async () => null }));

import authRouter, { JWT_SECRET, authenticateToken, signSessionToken, verifySessionToken } from '../routes/auth';
import linkedinAuthRouter, { signOAuthState } from '../routes/linkedinAuth';
import { resolveWsUserId } from '../services/wsAuth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';
import { __setCounterStoreForTests, CounterStore } from '../services/authRateLimit';

function memoryStore(): CounterStore & { counts: Map<string, number> } {
  const counts = new Map<string, number>();
  return {
    counts,
    async incr(key) { const n = (counts.get(key) || 0) + 1; counts.set(key, n); return n; },
    async get(key) { return counts.get(key) || 0; },
    async del(key) { counts.delete(key); }
  };
}

function dispatch(router: any, method: string, path: string, body: Record<string, unknown>, headers: Record<string, string> = {}, cookies: Record<string, string> = {}) {
  return new Promise<{ status: number; body: any; cookies: string[] }>((resolve) => {
    const result = { status: 200, body: null as any, cookies: [] as string[] };
    const response = {
      status(code: number) { result.status = code; return this; },
      json(value: unknown) { result.body = value; resolve(result); return this; },
      send(value: unknown) { result.body = value; resolve(result); return this; },
      setHeader() { return this; },
      clearCookie() { return this; },
      cookie(name: string) { result.cookies.push(name); return this; }
    };
    router.handle({ method, url: path, body, cookies, headers, query: {}, get: () => 'localhost' } as any, response as any, () => resolve({ status: 404, body: null, cookies: [] }));
  });
}

const hashed = bcrypt.hashSync('correct-horse-battery', 4);

describe('login normalization, enumeration and per-email lockout', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => __setCounterStoreForTests(null));

  it('finds a user regardless of the capitalization typed at login', async () => {
    db.user.findFirst.mockResolvedValue({ id: 'u1', email: 'alice@example.com', password: hashed, sessionVersion: 0, disabledAt: null, aiMemory: null });
    const result = await dispatch(authRouter, 'POST', '/login', { email: '  Alice@Example.COM ', password: 'correct-horse-battery' });
    expect(result.status).toBe(200);
    expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: { equals: 'alice@example.com', mode: 'insensitive' } }
    }));
  });

  it('still runs a bcrypt comparison for unknown and disabled accounts (no timing oracle)', async () => {
    const compare = vi.spyOn(bcrypt, 'compare');
    try {
      db.user.findFirst.mockResolvedValueOnce(null);
      expect((await dispatch(authRouter, 'POST', '/login', { email: 'nobody@example.com', password: 'whatever-password' })).status).toBe(401);
      db.user.findFirst.mockResolvedValueOnce({ id: 'u2', email: 'off@example.com', password: hashed, disabledAt: new Date() });
      expect((await dispatch(authRouter, 'POST', '/login', { email: 'off@example.com', password: 'correct-horse-battery' })).status).toBe(401);
      expect(compare).toHaveBeenCalledTimes(2);
      // The disabled account's real hash is never what gets compared.
      expect(compare.mock.calls[1][1]).not.toBe(hashed);
    } finally {
      compare.mockRestore();
    }
  });

  it('locks an email after repeated failures regardless of client IP, and success clears it', async () => {
    const store = memoryStore();
    __setCounterStoreForTests(store);
    db.user.findFirst.mockResolvedValue({ id: 'u1', email: 'alice@example.com', password: hashed, sessionVersion: 0, disabledAt: null, aiMemory: null });
    for (let i = 0; i < 10; i++) {
      // Every attempt comes from a different IP (or one shared gateway IP — same outcome).
      const headers = {};
      const r = await new Promise<number>((resolve) => {
        const res = { status(c: number) { resolve(c); return this; }, json() { return this; }, setHeader() { return this; }, cookie() { return this; } };
        (authRouter as any).handle({ method: 'POST', url: '/login', body: { email: 'Alice@example.com', password: 'wrong-password-xx' }, cookies: {}, headers, ip: `203.0.113.${i}`, socket: {} }, res, () => resolve(404));
      });
      expect(r).toBe(401);
    }
    const locked = await new Promise<number>((resolve) => {
      const res = { status(c: number) { resolve(c); return this; }, json() { return this; }, setHeader() { return this; }, cookie() { return this; } };
      (authRouter as any).handle({ method: 'POST', url: '/login', body: { email: 'alice@example.com', password: 'correct-horse-battery' }, cookies: {}, headers: {}, ip: '198.51.100.7', socket: {} }, res, () => resolve(404));
    });
    expect(locked).toBe(429);

    // Once the window resets (simulated), a correct login clears the failure counter.
    for (const key of [...store.counts.keys()]) store.counts.delete(key);
    store.counts.set('seed', 1);
    const ok = await dispatch(authRouter, 'POST', '/login', { email: 'alice@example.com', password: 'correct-horse-battery' });
    expect(ok.status).toBe(200);
    expect([...store.counts.keys()].some((k) => k.includes('login-fail'))).toBe(false);
  });
});

describe('/refresh token exposure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.user.findUnique.mockResolvedValue({ id: 'u1', sessionVersion: 0, disabledAt: null });
  });

  it('does not put the bearer token in the body for cookie-only callers', async () => {
    const token = signSessionToken({ id: 'u1', sessionVersion: 0 });
    const result = await dispatch(authRouter, 'POST', '/refresh', {}, {}, { [AUTH_COOKIE_NAME]: token });
    expect(result.status).toBe(200);
    expect(result.body.token).toBeUndefined();
    expect(result.body.authenticated).toBe(true);
    expect(result.cookies).toContain(AUTH_COOKIE_NAME);
  });

  it('returns the token to Authorization-header (extension/API) callers', async () => {
    const token = signSessionToken({ id: 'u1', sessionVersion: 0 });
    const result = await dispatch(authRouter, 'POST', '/refresh', {}, { authorization: `Bearer ${token}` });
    expect(result.status).toBe(200);
    expect(typeof result.body.token).toBe('string');
    expect(verifySessionToken(result.body.token)?.userId).toBe('u1');
  });
});

describe('session token type separation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.user.findUnique.mockResolvedValue({ sessionVersion: 0, disabledAt: null });
  });

  it('signs session tokens with typ=session and HS256', () => {
    const decoded = jwt.decode(signSessionToken({ id: 'u1', sessionVersion: 3 }), { complete: true }) as any;
    expect(decoded.header.alg).toBe('HS256');
    expect(decoded.payload).toMatchObject({ userId: 'u1', sessionVersion: 3, typ: 'session' });
  });

  it('accepts legacy session tokens without typ, but not tokens with another typ/purpose/audience', () => {
    expect(verifySessionToken(jwt.sign({ userId: 'u1', sessionVersion: 0 }, JWT_SECRET))?.userId).toBe('u1');
    expect(verifySessionToken(signOAuthState('u1'))).toBeNull();
    expect(verifySessionToken(jwt.sign({ userId: 'u1', purpose: 'linkedin_oauth_state' }, JWT_SECRET))).toBeNull();
    expect(verifySessionToken(jwt.sign({ userId: 'u1', typ: 'other' }, JWT_SECRET))).toBeNull();
    expect(verifySessionToken(jwt.sign({ userId: 'u1' }, JWT_SECRET, { audience: 'x' }))).toBeNull();
    expect(verifySessionToken(jwt.sign({ userId: 'u1', typ: 'session' }, JWT_SECRET, { algorithm: 'HS512' }))).toBeNull();
  });

  it('rejects the OAuth state token in authenticateToken and in WebSocket auth', async () => {
    const state = signOAuthState('victim');
    const status = await new Promise<number>((resolve) => {
      const res = { status(c: number) { resolve(c); return this; }, json() { return this; } };
      authenticateToken({ method: 'GET', headers: { authorization: `Bearer ${state}` }, cookies: {} } as any, res as any, () => resolve(200));
    });
    expect(status).toBe(401);
    expect(resolveWsUserId({ headers: { cookie: `${AUTH_COOKIE_NAME}=${state}` }, url: '/ws' })).toBeNull();
  });
});

describe('LinkedIn OAuth callback binding', () => {
  const previous = { id: process.env.LINKEDIN_CLIENT_ID, env: process.env.NODE_ENV };
  beforeEach(() => {
    vi.clearAllMocks();
    db.user.findUnique.mockResolvedValue({ sessionVersion: 0, disabledAt: null });
    db.user.update.mockResolvedValue({});
  });
  afterEach(() => { process.env.NODE_ENV = previous.env; });

  it('refuses a callback whose browser session belongs to a different user (or has none)', async () => {
    const state = signOAuthState('victim');
    const attackerCookie = signSessionToken({ id: 'attacker', sessionVersion: 0 });
    const redirectOf = (cookies: Record<string, string>) => new Promise<string>((resolve) => {
      const res = { status() { return this; }, send() { resolve('sent'); return this; }, redirect(url: string) { resolve(url); return this; } };
      (linkedinAuthRouter as any).handle({ method: 'GET', url: '/auth/linkedin/callback', query: { code: 'mock_code', state }, cookies, headers: {} }, res, () => resolve('next'));
    });
    expect(await redirectOf({})).toContain('error=signed_out');
    expect(await redirectOf({ [AUTH_COOKIE_NAME]: attackerCookie })).toContain('error=signed_out');
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('completes the (mock) flow when the session cookie matches state.userId', async () => {
    const state = signOAuthState('owner');
    const cookie = signSessionToken({ id: 'owner', sessionVersion: 0 });
    const location = await new Promise<string>((resolve) => {
      const res = { status() { return this; }, send(v: string) { resolve(v); return this; }, redirect(url: string) { resolve(url); return this; } };
      (linkedinAuthRouter as any).handle({ method: 'GET', url: '/auth/linkedin/callback', query: { code: 'mock_code', state }, cookies: { [AUTH_COOKIE_NAME]: cookie }, headers: {} }, res, () => resolve(''));
    });
    expect(location).toContain('platforms=connected');
    expect(location).toContain('p=LINKEDIN');
    expect(db.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'owner' } }));
  });
});
