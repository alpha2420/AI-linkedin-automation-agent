import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  user: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  adminActivity: { create: vi.fn() }
}));
vi.mock('../db', () => ({ default: db }));
process.env.ADMIN_EMAILS = 'admin@example.com';

import authRouter, { signSessionToken } from '../routes/auth';
import { __setCounterStoreForTests } from '../services/authRateLimit';
import { AUTH_COOKIE_NAME } from '../services/authCookies';

const counts = new Map<string, number>();
__setCounterStoreForTests({
  async incr(key) { counts.set(key, (counts.get(key) || 0) + 1); return counts.get(key)!; },
  async get(key) { return counts.get(key) || 0; },
  async del(key) { counts.delete(key); }
});

function dispatch(method: string, path: string, body: Record<string, unknown>, cookies: Record<string, string> = {}) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const result = { status: 200, body: null as any };
    const response = {
      status(code: number) { result.status = code; return this; },
      json(value: unknown) { result.body = value; resolve(result); return this; },
      setHeader() { return this; }, clearCookie() { return this; }, cookie() { return this; }
    };
    (authRouter as any).handle({ method, url: path, body, cookies, headers: { 'x-requested-with': 'XMLHttpRequest' }, query: {}, ip: '1.2.3.4', socket: {} }, response, () => resolve({ ...result, status: 404 }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  counts.clear();
  db.user.update.mockImplementation(async ({ data }: any) => ({ id: 'u1', email: 'u@example.com', ...data }));
  db.adminActivity.create.mockResolvedValue({});
  db.user.findUnique.mockResolvedValue({ id: 'u1', email: 'u@example.com', sessionVersion: 0, disabledAt: null });
});

describe('forgot password request', () => {
  it('flags the account for the admin and answers generically', async () => {
    db.user.findFirst.mockResolvedValue({ id: 'u1', email: 'u@example.com', disabledAt: null, passwordResetRequestedAt: null });
    const r = await dispatch('POST', '/forgot-password', { email: 'U@example.com' });
    expect(r.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { passwordResetRequestedAt: expect.any(Date) } });
    expect(db.adminActivity.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'PASSWORD_RESET_REQUESTED' }) }));
  });

  it('gives the same answer for unknown, admin and recently-flagged emails without changing anything', async () => {
    const generic = (await (async () => { db.user.findFirst.mockResolvedValue(null); return dispatch('POST', '/forgot-password', { email: 'nobody@example.com' }); })()).body;
    db.user.findFirst.mockResolvedValue({ id: 'a', email: 'admin@example.com', disabledAt: null, passwordResetRequestedAt: null });
    expect((await dispatch('POST', '/forgot-password', { email: 'admin@example.com' })).body).toEqual(generic);
    db.user.findFirst.mockResolvedValue({ id: 'u1', email: 'u@example.com', disabledAt: null, passwordResetRequestedAt: new Date() });
    expect((await dispatch('POST', '/forgot-password', { email: 'u@example.com' })).body).toEqual(generic);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('rejects a missing email', async () => {
    expect((await dispatch('POST', '/forgot-password', {})).status).toBe(400);
  });
});

describe('change your own name', () => {
  it('saves a trimmed name for the signed-in user only', async () => {
    const token = signSessionToken({ id: 'u1', sessionVersion: 0 });
    const r = await dispatch('PATCH', '/profile', { name: '  New Name  ' }, { [AUTH_COOKIE_NAME]: token });
    expect(r.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u1' }, data: { name: 'New Name' } }));
  });

  it('refuses an empty name and anonymous callers', async () => {
    const token = signSessionToken({ id: 'u1', sessionVersion: 0 });
    expect((await dispatch('PATCH', '/profile', { name: '   ' }, { [AUTH_COOKIE_NAME]: token })).status).toBe(400);
    expect((await dispatch('PATCH', '/profile', { name: 'X' })).status).toBe(401);
  });
});
