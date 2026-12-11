import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({
  user: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  adminActivity: { create: vi.fn() }
}));
vi.mock('../db', () => ({ default: db }));

process.env.ADMIN_EMAILS = 'admin@example.com';

import authRouter, { JWT_SECRET, authenticateToken, isSessionCurrent, signImpersonationToken, signSessionToken, verifySessionToken } from '../routes/auth';
import { requireAdmin } from '../services/adminAccess';
import { ADMIN_RETURN_COOKIE_NAME, AUTH_COOKIE_NAME } from '../services/authCookies';

type Row = { id: string; email: string; sessionVersion: number; disabledAt: Date | null; name?: string; canImpersonate?: boolean };
const rows: Record<string, Row> = {};

function dispatch(method: string, path: string, cookies: Record<string, string>, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: any; set: Record<string, string>; cleared: string[] }>((resolve) => {
    const result = { status: 200, body: null as any, set: {} as Record<string, string>, cleared: [] as string[] };
    const response = {
      status(code: number) { result.status = code; return this; },
      json(value: unknown) { result.body = value; resolve(result); return this; },
      setHeader() { return this; },
      clearCookie(name: string) { result.cleared.push(name); return this; },
      cookie(name: string, value: string) { result.set[name] = value; return this; }
    };
    (authRouter as any).handle({ method, url: path, body: {}, cookies, headers, query: {} }, response, () => resolve({ ...result, status: 404 }));
  });
}

function runAuth(token: string) {
  return new Promise<{ status: number; req: any }>((resolve) => {
    const req: any = { method: 'GET', headers: {}, cookies: { [AUTH_COOKIE_NAME]: token } };
    const res: any = { status(code: number) { resolve({ status: code, req }); return this; }, json() { return this; } };
    authenticateToken(req, res, () => resolve({ status: 200, req }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  rows.admin = { id: 'admin', email: 'admin@example.com', sessionVersion: 3, disabledAt: null, name: 'Admin' };
  rows.cust = { id: 'cust', email: 'cust@example.com', sessionVersion: 1, disabledAt: null, name: 'Customer' };
  db.user.findUnique.mockImplementation(async ({ where }: any) => rows[where.id] ? { ...rows[where.id] } : null);
  db.adminActivity.create.mockResolvedValue({});
  db.user.updateMany.mockResolvedValue({ count: 1 });
});

describe('admin "log in as user" sessions', () => {
  it('authenticates as the customer and records who is impersonating', async () => {
    const token = signImpersonationToken(rows.cust, rows.admin);
    const claims = verifySessionToken(token)!;
    expect(claims.imp).toEqual({ adminId: 'admin', adminSessionVersion: 3 });
    const { status, req } = await runAuth(token);
    expect(status).toBe(200);
    expect(req.userId).toBe('cust');
    expect(req.impersonatorId).toBe('admin');
  });

  it('expires after an hour, unlike a normal 7-day session', () => {
    const decoded = jwt.decode(signImpersonationToken(rows.cust, rows.admin)) as any;
    expect(decoded.exp - decoded.iat).toBe(3600);
  });

  it('ends when the admin signs out, loses admin rights, or the target is an admin', async () => {
    const token = signImpersonationToken(rows.cust, rows.admin);
    rows.admin.sessionVersion = 4;
    expect((await runAuth(token)).status).toBe(401);
    rows.admin.sessionVersion = 3;
    rows.admin.email = 'demoted@example.com';
    expect((await runAuth(token)).status).toBe(401);
    rows.admin.email = 'admin@example.com';
    expect(await isSessionCurrent({ userId: 'admin', sessionVersion: 3, imp: { adminId: 'admin', adminSessionVersion: 3 } })).toBe(false);
  });

  it('rejects a malformed impersonation claim and legacy-style tokens carrying one', () => {
    expect(verifySessionToken(jwt.sign({ userId: 'cust', sessionVersion: 1, typ: 'session', imp: { adminId: 'admin' } }, JWT_SECRET))).toBeNull();
    expect(verifySessionToken(jwt.sign({ userId: 'cust', sessionVersion: 1, imp: { adminId: 'admin', adminSessionVersion: 3 } }, JWT_SECRET))).toBeNull();
  });

  it('never carries admin rights', async () => {
    const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
    const next = vi.fn();
    await requireAdmin({ userId: 'admin', impersonatorId: 'admin' } as any, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('is not extended by /refresh and blocks password changes', async () => {
    const token = signImpersonationToken(rows.cust, rows.admin);
    const refreshed = await dispatch('POST', '/refresh', { [AUTH_COOKIE_NAME]: token });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.impersonating).toBe(true);
    expect(refreshed.set[AUTH_COOKIE_NAME]).toBeUndefined();
    const pw = await dispatch('POST', '/password-reset', { [AUTH_COOKIE_NAME]: token }, { 'x-requested-with': 'XMLHttpRequest' });
    expect(pw.status).toBe(403);
  });

  it('/me shows the customer with impersonatedBy and no admin flag', async () => {
    rows.cust = { ...rows.cust, aiMemory: null, linkedinAccessToken: null } as any;
    const r = await dispatch('GET', '/me', { [AUTH_COOKIE_NAME]: signImpersonationToken(rows.cust, rows.admin) });
    expect(r.status).toBe(200);
    expect(r.body.id).toBe('cust');
    expect(r.body.isAdmin).toBe(false);
    expect(r.body.impersonatedBy).toMatchObject({ id: 'admin', email: 'admin@example.com' });
  });

  it('signing out revokes the admin session, not the customer’s', async () => {
    await dispatch('POST', '/logout', { [AUTH_COOKIE_NAME]: signImpersonationToken(rows.cust, rows.admin) });
    expect(db.user.updateMany).toHaveBeenCalledWith({ where: { id: 'admin', sessionVersion: 3 }, data: { sessionVersion: { increment: 1 } } });
  });

  it('stop-impersonation restores the saved admin session and logs it', async () => {
    const adminToken = signSessionToken(rows.admin);
    const r = await dispatch('POST', '/stop-impersonation', {
      [AUTH_COOKIE_NAME]: signImpersonationToken(rows.cust, rows.admin), [ADMIN_RETURN_COOKIE_NAME]: adminToken
    }, { 'x-requested-with': 'XMLHttpRequest' });
    expect(r.status).toBe(200);
    expect(r.set[AUTH_COOKIE_NAME]).toBe(adminToken);
    expect(r.cleared).toContain(ADMIN_RETURN_COOKIE_NAME);
    expect(db.adminActivity.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'IMPERSONATION_ENDED' }) }));
  });

  it('stop-impersonation refuses without the CSRF header or a valid admin session', async () => {
    expect((await dispatch('POST', '/stop-impersonation', {})).status).toBe(403);
    const noAdmin = await dispatch('POST', '/stop-impersonation', { [ADMIN_RETURN_COOKIE_NAME]: signSessionToken(rows.cust) }, { 'x-requested-with': 'XMLHttpRequest' });
    expect(noAdmin.status).toBe(401);
    expect(noAdmin.set[AUTH_COOKIE_NAME]).toBeUndefined();
  });
});

describe('helper "log in as" sessions (admin-granted permission)', () => {
  beforeEach(() => {
    rows.helper = { id: 'helper', email: 'helper@example.com', sessionVersion: 2, disabledAt: null, name: 'Helper', canImpersonate: true };
    rows.peer = { id: 'peer', email: 'peer@example.com', sessionVersion: 1, disabledAt: null, name: 'Peer', canImpersonate: true };
  });

  it('lets a helper view a customer while the permission is on', async () => {
    const token = signImpersonationToken(rows.cust, rows.helper);
    const { status, req } = await runAuth(token);
    expect(status).toBe(200);
    expect(req.userId).toBe('cust');
    expect(req.impersonatorId).toBe('helper');
  });

  it('ends at once when the admin turns the permission off or deactivates the helper', async () => {
    const token = signImpersonationToken(rows.cust, rows.helper);
    rows.helper.canImpersonate = false;
    expect((await runAuth(token)).status).toBe(401);
    rows.helper.canImpersonate = true;
    rows.helper.disabledAt = new Date();
    expect((await runAuth(token)).status).toBe(401);
  });

  it('never opens an admin or another helper', async () => {
    expect((await runAuth(signImpersonationToken(rows.admin, rows.helper))).status).toBe(401);
    expect((await runAuth(signImpersonationToken(rows.peer, rows.helper))).status).toBe(401);
  });

  it('a plain customer session cannot be used as an impersonator', async () => {
    expect((await runAuth(signImpersonationToken(rows.helper, rows.cust))).status).toBe(401);
  });

  it('stop-impersonation returns a helper to their own account', async () => {
    const helperToken = signSessionToken(rows.helper);
    const r = await dispatch('POST', '/stop-impersonation', {
      [AUTH_COOKIE_NAME]: signImpersonationToken(rows.cust, rows.helper), [ADMIN_RETURN_COOKIE_NAME]: helperToken
    }, { 'x-requested-with': 'XMLHttpRequest' });
    expect(r.status).toBe(200);
    expect(r.set[AUTH_COOKIE_NAME]).toBe(helperToken);
  });

  it('/me shows the Users page to a helper, and to an admin viewing that helper', async () => {
    rows.helper = { ...rows.helper, aiMemory: null, linkedinAccessToken: null, blockedPages: [] } as any;
    rows.cust = { ...rows.cust, aiMemory: null, linkedinAccessToken: null, blockedPages: [] } as any;
    expect((await dispatch('GET', '/me', { [AUTH_COOKIE_NAME]: signSessionToken(rows.helper) })).body.canImpersonate).toBe(true);
    expect((await dispatch('GET', '/me', { [AUTH_COOKIE_NAME]: signImpersonationToken(rows.helper, rows.admin) })).body.canImpersonate).toBe(true);
    expect((await dispatch('GET', '/me', { [AUTH_COOKIE_NAME]: signImpersonationToken(rows.cust, rows.helper) })).body.canImpersonate).toBe(false);
  });
});
