import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  campaign: { findMany: vi.fn() },
  campaignProspect: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  linkedInAccount: { findFirst: vi.fn() }
}));
const mocks = vi.hoisted(() => ({ withAccountLock: vi.fn(), executeFollowUpMessage: vi.fn() }));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/linkedinExecutor', () => ({
  executeLinkedinConnection: vi.fn(), verifyProspectRelationship: vi.fn(), verifySentConnectionRequests: vi.fn(),
  verifyProspectConnections: vi.fn(), executeFollowUpMessage: mocks.executeFollowUpMessage,
  emitExecutionLog: vi.fn(), logOutreachEvent: vi.fn()
}));
vi.mock('../services/websocket', () => ({ broadcastToUser: vi.fn() }));
vi.mock('../services/queueManager', () => ({ reserveProspect: vi.fn(() => true), releaseProspect: vi.fn(), recoverInterruptedJobs: vi.fn() }));
vi.mock('../services/notificationCenter', () => ({ sendNotification: vi.fn() }));
vi.mock('../services/accountChatAutomation', () => ({ processAccountChatAutomations: vi.fn() }));
vi.mock('../services/accountLock', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/accountLock')>()),
  withAccountLock: mocks.withAccountLock
}));

import { processFollowUps, followUpBackoffMs, FOLLOWUP_MAX_ATTEMPTS } from '../services/campaignRunner';
import { LockLeaseLostError } from '../services/accountLock';

const campaign = {
  id: 'c1', userId: 'u1', accountId: 'a1', status: 'RUNNING', followUpEnabled: true, followUpDelayDays: 1, randomDelay: 45,
  workingDays: 'Sun,Mon,Tue,Wed,Thu,Fri,Sat', workingHours: '00:00-23:59', timezone: 'UTC',
  linkedInAccount: { companyWorkspaceActive: false, status: 'CONNECTED' }
};
const prospect = { id: 'p1', campaignId: 'c1', firstName: 'Ada', lastName: 'L', linkedinUrl: 'https://www.linkedin.com/in/ada/', followUpAttempts: 0 };

async function run() {
  const pending = processFollowUps();
  await vi.runAllTimersAsync(); // pacing sleep between sends
  await pending;
}

describe('follow-up engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    db.campaign.findMany.mockResolvedValue([campaign]);
    db.campaignProspect.findMany.mockResolvedValue([prospect]);
    db.campaignProspect.findFirst.mockResolvedValue(null);
    db.campaignProspect.updateMany.mockResolvedValue({ count: 1 });
    db.campaignProspect.update.mockResolvedValue({});
    db.linkedInAccount.findFirst.mockResolvedValue({ id: 'a1' });
    mocks.withAccountLock.mockImplementation(async (_key: string, fn: () => Promise<unknown>) => fn());
  });
  afterEach(() => vi.useRealTimers());

  it('selects only due rows under the attempt cap and honours Company mode in the query', async () => {
    mocks.executeFollowUpMessage.mockResolvedValue({ status: 'SENT', message: 'Hi' });
    await run();
    const campaignWhere = db.campaign.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(campaignWhere.OR)).toContain('companyWorkspaceActive');
    const where = db.campaignProspect.findMany.mock.calls[0][0].where;
    expect(where.followUpAttempts).toEqual({ lt: FOLLOWUP_MAX_ATTEMPTS });
    expect(JSON.stringify(where.AND)).toContain('followUpNextAt');
  });

  it('backs off exponentially after a failed send instead of retrying every tick', async () => {
    mocks.executeFollowUpMessage.mockResolvedValue({ status: 'FAILED', errorMessage: 'composer missing' });
    await run();
    expect(db.campaignProspect.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        followUpSentAt: null, followUpAttempts: 1,
        followUpNextAt: new Date(new Date('2026-12-07T10:00:00Z').getTime() + followUpBackoffMs(1)),
        followUpError: 'composer missing'
      })
    });
    expect(followUpBackoffMs(2)).toBe(2 * followUpBackoffMs(1));
  });

  it('gives up after the maximum number of attempts', async () => {
    db.campaignProspect.findMany.mockResolvedValue([{ ...prospect, followUpAttempts: FOLLOWUP_MAX_ATTEMPTS - 1 }]);
    mocks.executeFollowUpMessage.mockResolvedValue({ status: 'FAILED', errorMessage: 'still broken' });
    await run();
    expect(db.campaignProspect.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({ followUpAttempts: FOLLOWUP_MAX_ATTEMPTS, followUpNextAt: null, followUpError: expect.stringMatching(/^FOLLOWUP_FAILED/) })
    });
  });

  it('holds an ambiguous lease-loss outcome for review instead of resending', async () => {
    mocks.withAccountLock.mockRejectedValue(new LockLeaseLostError({ status: 'FAILED' }));
    await run();
    const writes = db.campaignProspect.update.mock.calls.map(call => call[0].data);
    expect(writes).toEqual([{ followUpError: expect.stringMatching(/^FOLLOWUP_REVIEW_REQUIRED/) }]);
  });

  it('treats a lease-loss after a confirmed send as sent', async () => {
    mocks.withAccountLock.mockRejectedValue(new LockLeaseLostError({ status: 'SENT', message: 'Hi' }));
    await run();
    expect(db.campaignProspect.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { followUpMessage: 'Hi', followUpError: null, followUpNextAt: null } });
  });

  it('skips a person another campaign on the same account already followed up', async () => {
    db.campaignProspect.findFirst.mockResolvedValue({ id: 'other-row' });
    await run();
    expect(db.campaignProspect.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ followUpSentAt: { not: null }, linkedinUrl: { equals: prospect.linkedinUrl, mode: 'insensitive' } })
    }));
    expect(db.campaignProspect.updateMany).not.toHaveBeenCalled();
    expect(mocks.executeFollowUpMessage).not.toHaveBeenCalled();
  });

  it('waits outside the campaign working window', async () => {
    db.campaign.findMany.mockResolvedValue([{ ...campaign, workingHours: '01:00-02:00' }]);
    await run();
    expect(db.campaignProspect.findMany).not.toHaveBeenCalled();
  });
});
