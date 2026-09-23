import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  campaignProspect: { findMany: vi.fn(), updateMany: vi.fn() },
  campaign: { updateMany: vi.fn() },
  $transaction: vi.fn()
}));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/campaignRunner', () => ({ addCampaignLog: vi.fn(), broadcastCampaignUpdates: vi.fn() }));
vi.mock('../services/linkedinExecutor', () => ({ emitExecutionLog: vi.fn() }));
vi.mock('../services/notificationCenter', () => ({ sendNotification: vi.fn().mockResolvedValue(undefined) }));

import { recoverInterruptedJobs } from '../services/queueManager';

describe('campaign restart recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
    db.campaignProspect.updateMany.mockResolvedValue({ count: 1 });
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
  });

  it('holds an interrupted invitation for review and pauses its campaign', async () => {
    db.campaignProspect.findMany.mockResolvedValue([{
      id: 'prospect-1', campaignId: 'campaign-1', firstName: 'Ada', lastName: 'Lovelace',
      campaign: { userId: 'user-1', name: 'Outreach' }
    }]);

    await recoverInterruptedJobs();

    expect(db.campaignProspect.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'prospect-1', status: 'PROCESSING' },
      data: expect.objectContaining({ status: 'REVIEW_REQUIRED' })
    }));
    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: 'campaign-1', status: { in: ['RUNNING', 'WAITING'] } },
      data: { status: 'PAUSED' }
    });
  });
});
