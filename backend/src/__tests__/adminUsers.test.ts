import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  job: { count: vi.fn(), deleteMany: vi.fn() },
  campaignProspect: { count: vi.fn() },
  campaign: { updateMany: vi.fn() },
  autopilotConfig: { updateMany: vi.fn() },
  accountChatAutomation: { updateMany: vi.fn() },
  adminActivity: { create: vi.fn(), deleteMany: vi.fn() },
  $transaction: vi.fn()
}));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/displayPool', () => ({ readVncSidecar: vi.fn(() => null) }));
vi.mock('../services/autopilot', () => ({ stopAutopilotLoop: vi.fn() }));

import adminUsersRouter from '../routes/adminUsers';

function handler(method: string, path: string) {
  const layer = (adminUsersRouter as any).stack.find((item: any) => item.route?.path === path && item.route.methods[method.toLowerCase()]);
  return layer.route.stack.at(-1).handle;
}

function invoke(method: string, path: string, userId: string, body: Record<string, unknown> = {}) {
  return new Promise<{ status: number; body: any }>(resolve => {
    const result = { status: 200, body: null as any };
    const res = {
      status(value: number) { result.status = value; return this; },
      json(value: unknown) { result.body = value; resolve(result); return this; }
    };
    void handler(method, path)({ userId: 'admin-a', params: { userId }, body }, res);
  });
}

describe('admin user lifecycle safeguards', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.ADMIN_EMAILS = 'admin@example.test';
    const password = await bcrypt.hash('correct-password', 4);
    db.user.findUnique.mockImplementation(async ({ where }: any) => where.id === 'admin-a'
      ? { id: 'admin-a', email: 'admin@example.test', password, linkedInAccounts: [] }
      : { id: where.id, email: 'customer@example.test', disabledAt: null, linkedInAccounts: [{ id: 'account-a' }] });
    db.job.count.mockResolvedValue(0);
    db.user.findFirst.mockResolvedValue(null);
    db.user.create.mockResolvedValue({ id: 'new-customer', email: 'new@example.test', name: 'New Customer' });
    db.campaignProspect.count.mockResolvedValue(0);
    for (const operation of [db.user.update, db.campaign.updateMany, db.autopilotConfig.updateMany, db.accountChatAutomation.updateMany, db.adminActivity.create]) operation.mockResolvedValue({});
    db.$transaction.mockImplementation(async (fn: any) => fn(db));
  });

  it('never changes the actor or another configured admin', async () => {
    expect((await invoke('POST', '/:userId/deactivate', 'admin-a', { adminPassword: 'correct-password' })).status).toBe(403);
    db.user.findUnique.mockResolvedValueOnce({ id: 'other-admin', email: 'admin@example.test', linkedInAccounts: [] });
    expect((await invoke('POST', '/:userId/deactivate', 'other-admin', { adminPassword: 'correct-password' })).status).toBe(403);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('requires deactivation and explicit backup confirmation before deletion', async () => {
    expect((await invoke('DELETE', '/:userId', 'customer-a', { adminPassword: 'correct-password', confirmEmail: 'customer@example.test', backupConfirmed: true })).status).toBe(409);
    db.user.findUnique.mockImplementation(async ({ where }: any) => where.id === 'admin-a'
      ? { id: 'admin-a', email: 'admin@example.test', password: await bcrypt.hash('correct-password', 4) }
      : { id: 'customer-a', email: 'customer@example.test', disabledAt: new Date(), linkedInAccounts: [] });
    expect((await invoke('DELETE', '/:userId', 'customer-a', { adminPassword: 'correct-password', confirmEmail: 'customer@example.test' })).status).toBe(400);
    expect(db.user.delete).not.toHaveBeenCalled();
  });

  it('revokes sessions and pauses automation when deactivating', async () => {
    const result = await invoke('POST', '/:userId/deactivate', 'customer-a', { adminPassword: 'correct-password' });
    expect(result.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 'customer-a' }, data: { disabledAt: expect.any(Date), sessionVersion: { increment: 1 } } });
    expect(db.campaign.updateMany).toHaveBeenCalled();
    expect(db.autopilotConfig.updateMany).toHaveBeenCalled();
    expect(db.accountChatAutomation.updateMany).toHaveBeenCalled();
  });

  it('creates a customer with a one-time password and no admin privilege', async () => {
    const result = await invoke('POST', '/', 'unused', { name: 'New Customer', email: 'NEW@example.test', adminPassword: 'correct-password' });
    expect(result.status).toBe(201);
    expect(result.body.temporaryPassword.length).toBeGreaterThanOrEqual(24);
    expect(db.user.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ email: 'new@example.test', name: 'New Customer', aiMemory: { create: {} } })
    }));
    expect((await invoke('POST', '/', 'unused', { name: 'Impostor', email: 'ADMIN@example.test', adminPassword: 'correct-password' })).status).toBe(403);
  });
});

describe('admin "log in as user"', () => {
  function impersonate(userId: string) {
    return new Promise<{ status: number; body: any; cookies: Record<string, string> }>(resolve => {
      const result = { status: 200, body: null as any, cookies: {} as Record<string, string> };
      const res = {
        status(value: number) { result.status = value; return this; },
        json(value: unknown) { result.body = value; resolve(result); return this; },
        cookie(name: string, value: string) { result.cookies[name] = value; return this; }
      };
      void handler('POST', '/:userId/impersonate')({ userId: 'admin-a', params: { userId }, body: { reason: 'support ticket' } }, res);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_EMAILS = 'admin@example.test';
    db.adminActivity.create.mockResolvedValue({});
  });

  it('opens a customer session, keeps the admin session for return, and audits it', async () => {
    db.user.findUnique.mockImplementation(async ({ where }: any) => where.id === 'admin-a'
      ? { id: 'admin-a', email: 'admin@example.test', sessionVersion: 2, linkedInAccounts: [] }
      : { id: where.id, email: 'customer@example.test', name: 'C', sessionVersion: 5, disabledAt: null, linkedInAccounts: [] });
    const r = await impersonate('customer-a');
    expect(r.status).toBe(200);
    expect(Object.keys(r.cookies).sort()).toEqual(['li_assistant_admin_return', 'li_assistant_session']);
    expect(db.adminActivity.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'IMPERSONATION_STARTED' }) }));
  });

  it('refuses administrators, the caller and deactivated users', async () => {
    db.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, email: 'admin@example.test', linkedInAccounts: [] }));
    expect((await impersonate('other-admin')).status).toBe(403);
    expect((await impersonate('admin-a')).status).toBe(403);
    db.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, email: 'off@example.test', disabledAt: new Date(), linkedInAccounts: [] }));
    expect((await impersonate('customer-b')).status).toBe(409);
    expect(db.adminActivity.create).not.toHaveBeenCalled();
  });

});
