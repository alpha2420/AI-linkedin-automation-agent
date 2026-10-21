import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  linkedInAccount: { findFirst: vi.fn(), updateMany: vi.fn() },
  campaign: { findMany: vi.fn(), updateMany: vi.fn() },
  $transaction: vi.fn()
}));
vi.mock('../db', () => ({ default: db }));

import { hasRepeatedOutreachFailures, isImmediateInfrastructureFailure, isProxyFailure, pauseCampaignsForAccount } from '../services/accountCampaignSafety';

describe('account-wide campaign stop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
    db.campaign.findMany.mockResolvedValue([{ id: 'current' }, { id: 'other' }]);
    db.campaign.updateMany.mockResolvedValue({ count: 2 });
    db.linkedInAccount.updateMany.mockResolvedValue({ count: 1 });
  });

  it('marks an expired account disconnected and pauses all campaigns using its browser', async () => {
    db.linkedInAccount.findFirst.mockResolvedValue({ id: 'account-1' });

    expect(await pauseCampaignsForAccount('account-1', 'user-1', true)).toEqual(['current', 'other']);
    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        status: { in: ['RUNNING', 'WAITING'] },
        OR: [{ accountId: 'account-1' }, { accountId: null, userId: 'user-1' }]
      },
      data: { status: 'PAUSED' }
    });
    expect(db.linkedInAccount.updateMany).toHaveBeenCalledWith({
      where: { id: 'account-1', userId: 'user-1', status: { not: 'ARCHIVED' } },
      data: { status: 'DISCONNECTED' }
    });
  });

  it('does not affect the default account or mark a restricted account logged out', async () => {
    db.linkedInAccount.findFirst.mockResolvedValue({ id: 'default-account' });

    await pauseCampaignsForAccount('account-2', 'user-1', false);
    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: { in: ['RUNNING', 'WAITING'] }, OR: [{ accountId: 'account-2' }] },
      data: { status: 'PAUSED' }
    });
    expect(db.linkedInAccount.updateMany).not.toHaveBeenCalled();
  });
});

describe('outreach failure circuit breaker', () => {
  it('stops immediately if the browser cannot start', () => {
    expect(isImmediateInfrastructureFailure('NO_BROWSER_SESSION')).toBe(true);
    expect(isImmediateInfrastructureFailure('CONNECT_BUTTON_MISSING')).toBe(false);
  });
  it('recognizes proxy authentication and tunnel failures for an actionable pause', () => {
    expect(isProxyFailure('HTTP ERROR 407 Proxy Authentication Required')).toBe(true);
    expect(isProxyFailure('net::ERR_TUNNEL_CONNECTION_FAILED')).toBe(true);
    expect(isProxyFailure('Connect button unavailable')).toBe(false);
  });
  it('stops a run of interface or network failures before exhausting the remaining leads', () => {
    expect(hasRepeatedOutreachFailures([
      { status: 'SKIPPED', reason: 'UI_INTERACTION_ERROR' },
      { status: 'FAILED', reason: 'NETWORK_ERROR' },
      { status: 'SKIPPED', reason: 'CONNECT_BUTTON_MISSING' }
    ])).toBe(true);
  });

  it('does not stop a campaign for one bad profile or a confirmed invitation', () => {
    expect(hasRepeatedOutreachFailures([
      { status: 'SKIPPED', reason: 'CONNECT_BUTTON_MISSING' },
      { status: 'INVITED', reason: null },
      { status: 'FAILED', reason: 'TIMEOUT' }
    ])).toBe(false);
    expect(hasRepeatedOutreachFailures([
      { status: 'FAILED', reason: 'TIMEOUT' },
      { status: 'SKIPPED', reason: 'UI_INTERACTION_ERROR' }
    ])).toBe(false);
  });
});
