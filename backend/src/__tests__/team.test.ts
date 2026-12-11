import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  adminActivity: { create: vi.fn() }
}));
vi.mock('../db', () => ({ default: db }));
process.env.ADMIN_EMAILS = 'admin@example.com';

import teamRouter, { requireHelper } from '../routes/team';

type Row = { id: string; email: string; name: string; disabledAt: Date | null; canImpersonate: boolean; sessionVersion: number };
const rows: Record<string, Row> = {};

function route(method: string, path: string) {
  const layer = (teamRouter as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method.toLowerCase()]);
  return layer.route.stack.at(-1).handle;
}
function call(method: string, path: string, userId: string, params: Record<string, string> = {}, locals: Record<string, unknown> = {}) {
  return new Promise<{ status: number; body: any; cookies: string[] }>((resolve) => {
    const result = { status: 200, body: null as any, cookies: [] as string[] };
    const res: any = {
      locals,
      status(code: number) { result.status = code; return this; },
      json(value: unknown) { result.body = value; resolve(result); return this; },
      cookie(name: string) { result.cookies.push(name); return this; }
    };
    void route(method, path)({ userId, params, body: { reason: 'help' }, query: {} }, res);
  });
}
function guard(req: any) {
  return new Promise<{ status: number; passed: boolean; locals: any }>((resolve) => {
    const res: any = { locals: {}, status(code: number) { resolve({ status: code, passed: false, locals: res.locals }); return this; }, json() { return this; } };
    void requireHelper(req, res, () => resolve({ status: 200, passed: true, locals: res.locals }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(rows, {
    admin: { id: 'admin', email: 'admin@example.com', name: 'Admin', disabledAt: null, canImpersonate: false, sessionVersion: 1 },
    helper: { id: 'helper', email: 'h@example.com', name: 'Helper', disabledAt: null, canImpersonate: true, sessionVersion: 1 },
    peer: { id: 'peer', email: 'p@example.com', name: 'Peer', disabledAt: null, canImpersonate: true, sessionVersion: 1 },
    cust: { id: 'cust', email: 'c@example.com', name: 'Cust', disabledAt: null, canImpersonate: false, sessionVersion: 1 },
    off: { id: 'off', email: 'o@example.com', name: 'Off', disabledAt: new Date(), canImpersonate: false, sessionVersion: 1 },
  });
  db.user.findUnique.mockImplementation(async ({ where }: any) => rows[where.id] ? { ...rows[where.id] } : null);
  db.adminActivity.create.mockResolvedValue({});
});

describe('helper Users page', () => {
  it('only lets in users with the permission (or admins), never a viewed session', async () => {
    expect((await guard({ userId: 'helper' })).passed).toBe(true);
    expect((await guard({ userId: 'helper' })).locals.actorRole).toBe('helper');
    expect((await guard({ userId: 'cust' })).status).toBe(403);
    // Viewing a helper's account: read-only list allowed, starting a session is not.
    expect((await guard({ userId: 'helper', impersonatorId: 'admin', method: 'GET' })).passed).toBe(true);
    expect((await guard({ userId: 'helper', impersonatorId: 'admin', method: 'POST' })).status).toBe(403);
    rows.helper.disabledAt = new Date();
    expect((await guard({ userId: 'helper' })).status).toBe(403);
  });

  it('signs a helper in as a customer and logs who did it', async () => {
    const r = await call('POST', '/users/:userId/impersonate', 'helper', { userId: 'cust' }, { actorRole: 'helper' });
    expect(r.status).toBe(200);
    expect(r.cookies.length).toBe(2);
    const logged = JSON.parse(db.adminActivity.create.mock.calls[0][0].data.metadata);
    expect(logged).toMatchObject({ actorId: 'helper', actorRole: 'helper', targetUserId: 'cust', reason: 'help' });
  });

  it('never starts a session from inside a viewed session', async () => {
    const r = await call('POST', '/users/:userId/impersonate', 'helper', { userId: 'cust' }, { actorRole: 'helper', viewing: true });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('VIEWING_AS');
    expect(db.adminActivity.create).not.toHaveBeenCalled();
  });

  it('refuses admins, other helpers, deactivated users and themself', async () => {
    for (const id of ['admin', 'peer', 'off', 'helper', 'missing']) {
      const r = await call('POST', '/users/:userId/impersonate', 'helper', { userId: id }, { actorRole: 'helper' });
      expect(r.status).toBe(403);
    }
    expect(db.adminActivity.create).not.toHaveBeenCalled();
  });

  it('lists customers only, hiding admin accounts', async () => {
    db.user.findMany.mockResolvedValue([
      { id: 'cust', name: 'Cust', email: 'c@example.com', lastLoginAt: null, createdAt: new Date(), _count: { linkedInAccounts: 1, campaigns: 2 } },
      { id: 'admin', name: 'Admin', email: 'admin@example.com', lastLoginAt: null, createdAt: new Date(), _count: { linkedInAccounts: 0, campaigns: 0 } },
    ]);
    const r = await call('GET', '/users', 'helper');
    expect(r.body.map((u: any) => u.id)).toEqual(['cust']);
    expect(r.body[0]).toMatchObject({ accounts: 1, campaigns: 2 });
    expect(db.user.findMany.mock.calls[0][0].where).toMatchObject({ disabledAt: null, canImpersonate: false, NOT: { id: 'helper' } });
  });
});
