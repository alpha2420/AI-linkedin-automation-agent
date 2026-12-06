import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(async () => ({ email: 'customer@example.test' })) },
  campaign: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  campaignProspect: { findMany: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn(), count: vi.fn() },
  linkedInAccount: { findFirst: vi.fn() },
  outreachEvent: { create: vi.fn() },
  $transaction: vi.fn()
}));
vi.mock('../db', () => ({ default: db }));
vi.mock('../queue/queue', () => ({ queueJob: vi.fn() }));

import campaignsRouter from '../routes/campaigns';
import { JWT_SECRET } from '../routes/auth';
import { normalizeLinkedinProfileUrl, profileUrlKey } from '../services/linkedinProfileUrl';
import { reconcileInvitation } from '../services/invitationReconciliation';

function dispatch(router: any, method: string, url: string, body: Record<string, unknown> = {}) {
  return new Promise<{ status: number; body?: any }>((resolve) => {
    const token = jwt.sign({ userId: 'customer-a' }, JWT_SECRET);
    const req = { method, url, originalUrl: url, headers: { authorization: `Bearer ${token}` }, query: {}, cookies: {}, body } as any;
    const result = { status: 200, body: undefined as any };
    const res = {
      status(value: number) { result.status = value; return this; },
      json(value: any) { result.body = value; resolve(result); return this; }
    } as any;
    router.handle(req, res, () => resolve({ status: 404 }));
  });
}

describe('engine route and data rules', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects an invalid campaign transition such as restarting a completed campaign', async () => {
    db.campaign.findUnique.mockResolvedValue({ id: 'c1', userId: 'customer-a', status: 'COMPLETED', accountId: null, linkedInAccount: null });
    const response = await dispatch(campaignsRouter, 'PATCH', '/c1/status', { status: 'RUNNING' });
    expect(response.status).toBe(409);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it('pauses with a status guard so a concurrent state change is not overwritten', async () => {
    db.campaign.findUnique.mockResolvedValue({ id: 'c1', userId: 'customer-a', status: 'RUNNING', accountId: null, linkedInAccount: null });
    db.campaign.updateMany.mockResolvedValue({ count: 0 });
    const response = await dispatch(campaignsRouter, 'PATCH', '/c1/status', { status: 'PAUSED' });
    expect(response.status).toBe(409);
    expect(db.campaign.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', status: { in: ['RUNNING', 'WAITING', 'PAUSED'] } }, data: { status: 'PAUSED' } });
  });

  it('dedupes profile URLs regardless of case and percent-encoding', () => {
    expect(normalizeLinkedinProfileUrl('https://linkedin.com/in/jos%c3%a9/')).toBe('https://www.linkedin.com/in/jos%C3%A9/');
    expect(normalizeLinkedinProfileUrl('www.linkedin.com/in/josé?x=1#y')).toBe('https://www.linkedin.com/in/jos%C3%A9/');
    expect(profileUrlKey('https://www.linkedin.com/in/Ada-123')).toBe(profileUrlKey('linkedin.com/in/ada-123/'));
    expect(normalizeLinkedinProfileUrl('https://www.linkedin.com/in/%E0%A4%A/')).toBeNull();
  });

  it('skips prospects already targeted by another campaign on the same account', async () => {
    db.linkedInAccount.findFirst.mockResolvedValue({ id: 'acct-1' });
    db.campaignProspect.findMany.mockResolvedValue([{ linkedinUrl: 'https://www.linkedin.com/in/ADA/' }]);
    const response = await dispatch(campaignsRouter, 'POST', '/', { name: 'Second', prospects: [{ linkedinUrl: 'linkedin.com/in/ada' }] });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/already in another active campaign/);
  });

  it('dates a reconciled invitation at the send attempt, not the review time', async () => {
    db.$transaction.mockImplementation(async (fn: any) => fn(db));
    db.campaignProspect.updateMany.mockResolvedValue({ count: 1 });
    db.campaignProspect.findUniqueOrThrow.mockResolvedValue({});
    const lastAttempt = new Date('2026-12-01T09:00:00Z');
    await reconcileInvitation({ id: 'p1', campaignId: 'c1', sentAt: null, lastAttempt }, 'INVITED');
    expect(db.campaignProspect.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sentAt: lastAttempt }) }));
  });
});
