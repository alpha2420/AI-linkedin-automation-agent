import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  campaignProspect: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  outreachEvent: { create: vi.fn() },
  adminActivity: { create: vi.fn() },
  $transaction: vi.fn()
}));
vi.mock('../db', () => ({ default: db }));

import { reconcileInvitation } from '../services/invitationReconciliation';

describe('manual invitation reconciliation', () => {
  const prospect = { id: 'lead-1', campaignId: 'campaign-1', sentAt: null };

  beforeEach(() => {
    vi.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
    db.campaignProspect.updateMany.mockResolvedValue({ count: 1 });
    db.campaignProspect.findUniqueOrThrow.mockResolvedValue({ id: prospect.id, status: 'PENDING' });
  });

  it('allows retry only after an operator confirms LinkedIn shows no invitation', async () => {
    await reconcileInvitation(prospect, 'NOT_SENT', { accountId: 'account-1', message: 'Admin reviewed invitation.' });

    expect(db.campaignProspect.updateMany).toHaveBeenCalledWith({
      where: { id: prospect.id, status: 'REVIEW_REQUIRED' },
      data: { status: 'PENDING', reason: 'MANUAL_RECONCILIATION', errorMessage: null, sentAt: null, acceptedAt: null }
    });
    expect(db.outreachEvent.create).toHaveBeenCalledOnce();
    expect(db.adminActivity.create).toHaveBeenCalledOnce();
  });

  it('records a confirmed invitation without putting it back in the send queue', async () => {
    await reconcileInvitation(prospect, 'INVITED');

    expect(db.campaignProspect.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'INVITED', sentAt: expect.any(Date) })
    }));
  });

  it('does not create audit or outreach events if another operator already resolved it', async () => {
    db.campaignProspect.updateMany.mockResolvedValue({ count: 0 });

    expect(await reconcileInvitation(prospect, 'ACCEPTED', { accountId: 'account-1', message: 'Admin reviewed invitation.' })).toBeNull();
    expect(db.outreachEvent.create).not.toHaveBeenCalled();
    expect(db.adminActivity.create).not.toHaveBeenCalled();
    expect(db.campaignProspect.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});
