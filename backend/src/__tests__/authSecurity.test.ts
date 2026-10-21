import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({ user: { findFirst: vi.fn(), create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() } }));
vi.mock('../db', () => ({ default: db }));

import authRouter, { JWT_SECRET } from '../routes/auth';

function dispatch(method: string, path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const result = { status: 200, body: null as any };
    const response = {
      status(code: number) { result.status = code; return this; },
      json(value: unknown) { result.body = value; resolve(result); return this; },
      clearCookie() { return this; },
      cookie() { return this; }
    };
    (authRouter as any).handle({ method, url: path, body, cookies: {}, headers } as any, response as any, () => resolve({ status: 404, body: null }));
  });
}

describe('authentication boundaries', () => {
  const originalAdminEmails = process.env.ADMIN_EMAILS;

  beforeEach(() => {
    process.env.ADMIN_EMAILS = 'owner@example.test';
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (originalAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = originalAdminEmails;
  });

  it('blocks public registration of a configured admin email in any casing', async () => {
    const result = await dispatch('POST', '/signup', {
      email: 'Owner@Example.Test', name: 'Impostor', password: 'a-long-password'
    });
    expect(result.status).toBe(403);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it('does not renew an expired but correctly signed session', async () => {
    const token = jwt.sign({ userId: 'user-1' }, JWT_SECRET, { expiresIn: -1 });
    const result = await dispatch('POST', '/refresh', { token });
    expect(result.status).toBe(401);
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects an old session after its version changes', async () => {
    db.user.findUnique.mockResolvedValue({ sessionVersion: 2, disabledAt: null });
    const token = jwt.sign({ userId: 'user-1', sessionVersion: 1 }, JWT_SECRET);
    const result = await dispatch('GET', '/me', {}, { authorization: `Bearer ${token}` });
    expect(result.status).toBe(401);
  });

  it('rejects a deactivated user even with a current session', async () => {
    db.user.findUnique.mockResolvedValue({ sessionVersion: 1, disabledAt: new Date() });
    const token = jwt.sign({ userId: 'user-1', sessionVersion: 1 }, JWT_SECRET);
    const result = await dispatch('GET', '/me', {}, { authorization: `Bearer ${token}` });
    expect(result.status).toBe(401);
  });

  it('does not accept JWTs in ordinary HTTP URLs', async () => {
    const token = jwt.sign({ userId: 'user-1', sessionVersion: 1 }, JWT_SECRET);
    expect((await dispatch('GET', `/me?token=${token}`, {})).status).toBe(401);
  });

  it('revokes a valid session on logout and reports a failed revocation', async () => {
    const token = jwt.sign({ userId: 'user-1', sessionVersion: 1 }, JWT_SECRET);
    db.user.updateMany.mockResolvedValue({ count: 1 });
    expect((await dispatch('POST', '/logout', {}, { authorization: `Bearer ${token}` })).status).toBe(200);
    expect(db.user.updateMany).toHaveBeenCalledWith({ where: { id: 'user-1', sessionVersion: 1 }, data: { sessionVersion: { increment: 1 } } });
    db.user.updateMany.mockRejectedValueOnce(new Error('Database unavailable'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await dispatch('POST', '/logout', {}, { authorization: `Bearer ${token}` })).status).toBe(503);
      expect(logged).toHaveBeenCalled();
    } finally { logged.mockRestore(); }
  });
});
