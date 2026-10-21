import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(async () => ({ email: 'customer@example.test' })) },
  campaign: { findUnique: vi.fn(), findMany: vi.fn() },
  suggestedReply: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() }
}));
vi.mock('../db', () => ({ default: db }));
vi.mock('../queue/queue', () => ({ queueJob: vi.fn() }));

import adminRouter from '../routes/admin';
import adminUsersRouter from '../routes/adminUsers';
import campaignsRouter from '../routes/campaigns';
import inboxRouter from '../routes/inbox';
import { JWT_SECRET } from '../routes/auth';

function routes(router: any) {
  return router.stack.filter((layer: any) => layer.route).map((layer: any) => layer.route);
}

function dispatch(router: any, method: string, url: string, body: Record<string, unknown> = {}) {
  return new Promise<{ status: number; body?: any }>((resolve) => {
    const token = jwt.sign({ userId: 'customer-a' }, JWT_SECRET);
    const req = {
      method, url, originalUrl: url, headers: { authorization: `Bearer ${token}` },
      query: {}, cookies: {}, body
    } as any;
    const result = { status: 200, body: undefined as any };
    const res = {
      status(value: number) { result.status = value; return this; },
      json(value: any) { result.body = value; resolve(result); return this; },
      sendStatus(value: number) { result.status = value; resolve(result); return this; }
    } as any;
    router.handle(req, res, () => resolve({ status: 404 }));
  });
}

describe('tenant route boundaries', () => {
  beforeEach(() => vi.clearAllMocks());
  it('requires authentication on every campaign and inbox route', () => {
    for (const [name, router] of [['campaigns', campaignsRouter], ['inbox', inboxRouter]] as const) {
      const registered = routes(router);
      expect(registered.length, name).toBeGreaterThan(0);
      for (const route of registered) {
        expect(route.stack[0].handle.name, `${name} ${route.path}`).toBe('authenticateToken');
      }
    }
  });

  it('places authentication and the admin role check before every account route', () => {
    const stack = (adminRouter as any).stack;
    expect(stack[0].handle.name).toBe('authenticateToken');
    expect(stack[1].handle.name).toBe('requireAdmin');
    expect(routes(adminRouter).some((route: any) => String(route.path).startsWith('/accounts'))).toBe(true);
  });

  it('rejects a customer on every registered admin endpoint', async () => {
    for (const router of [adminRouter, adminUsersRouter]) {
      for (const route of routes(router)) {
        const url = String(route.path).replace(/:[a-zA-Z]+/g, 'foreign-id');
        for (const method of Object.keys(route.methods)) {
          expect((await dispatch(router, method.toUpperCase(), url)).status, `${method} ${url}`).toBe(403);
        }
      }
    }
  });

  it('rejects direct access to a different customer campaign and inbox thread', async () => {
    db.campaign.findUnique.mockResolvedValue({ id: 'foreign-campaign', userId: 'customer-b', prospects: [] });
    for (const [method, url, body] of [
      ['GET', '/foreign-campaign', {}],
      ['PATCH', '/foreign-campaign/status', { status: 'PAUSED' }],
      ['DELETE', '/foreign-campaign', {}],
      ['GET', '/foreign-campaign/status', {}],
      ['GET', '/foreign-campaign/timeline', {}],
      ['GET', '/foreign-campaign/export', {}]
    ] as const) {
      expect((await dispatch(campaignsRouter, method, url, body)).status, `${method} ${url}`).toBe(403);
    }

    db.suggestedReply.findUnique.mockResolvedValue({ id: 'foreign-thread', userId: 'customer-b' });
    expect((await dispatch(inboxRouter, 'PATCH', '/status/foreign-thread', { status: 'APPROVED' })).status).toBe(403);
    expect((await dispatch(inboxRouter, 'POST', '/thread/foreign-thread/summarize')).status).toBe(403);
    expect(db.suggestedReply.update).not.toHaveBeenCalled();

    expect((await dispatch(adminRouter, 'GET', '/accounts')).status).toBe(403);
  });

  it('scopes campaign and inbox collection queries to the caller', async () => {
    db.campaign.findMany.mockResolvedValue([]);
    db.suggestedReply.findMany.mockResolvedValue([]);
    expect((await dispatch(campaignsRouter, 'GET', '/')).status).toBe(200);
    expect(db.campaign.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'customer-a' } }));
    expect((await dispatch(inboxRouter, 'GET', '/history')).status).toBe(200);
    expect(db.suggestedReply.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'customer-a' } }));
  });
});
