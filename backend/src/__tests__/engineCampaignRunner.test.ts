import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  campaign: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  campaignProspect: { count: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  linkedInAccount: { findUnique: vi.fn(), findFirst: vi.fn() },
  // Shared like budget (engagement/budget.ts): feed likes + autopilot settings.
  engagedPost: { count: vi.fn(async () => 0) },
  engagementSettings: { findUnique: vi.fn(async () => null) }
}));
const mocks = vi.hoisted(() => ({
  withAccountLock: vi.fn(),
  executeLinkedinConnection: vi.fn(),
  pauseCampaignsForAccount: vi.fn(),
  warmUpProspect: vi.fn()
}));
const warmUpModule = vi.hoisted(() => {
  class WarmUpBlockedError extends Error {
    constructor(public code: string, message: string) { super(message); }
  }
  return { WarmUpBlockedError };
});
vi.mock('../services/warmUp', () => ({ warmUpProspect: mocks.warmUpProspect, WarmUpBlockedError: warmUpModule.WarmUpBlockedError }));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/inviteBudget', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/inviteBudget')>()),
  inviteActivity: async () => ({ today: 0, week: 0, firstSentAt: new Date('2020-01-01'), sampleSent: 0, sampleAccepted: 0 }),
  userInviteBlocked: async () => null,
}));
vi.mock('../services/linkedinExecutor', () => ({
  executeLinkedinConnection: mocks.executeLinkedinConnection,
  verifyProspectRelationship: vi.fn(), verifySentConnectionRequests: vi.fn().mockResolvedValue(undefined),
  verifyProspectConnections: vi.fn().mockResolvedValue(undefined), executeFollowUpMessage: vi.fn(),
  emitExecutionLog: vi.fn(), logOutreachEvent: vi.fn().mockResolvedValue(undefined)
}));
vi.mock('../services/websocket', () => ({ broadcastToUser: vi.fn() }));
vi.mock('../services/queueManager', () => ({ reserveProspect: vi.fn(() => true), releaseProspect: vi.fn(), recoverInterruptedJobs: vi.fn() }));
vi.mock('../services/notificationCenter', () => ({ sendNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../services/accountChatAutomation', () => ({ processAccountChatAutomations: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../services/prospecting', () => ({ processProspectFollowUps: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../services/accountCampaignSafety', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/accountCampaignSafety')>()),
  pauseCampaignsForAccount: mocks.pauseCampaignsForAccount
}));
vi.mock('../services/accountLock', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/accountLock')>()),
  withAccountLock: mocks.withAccountLock
}));

const campaign = {
  id: 'c1', userId: 'u1', accountId: 'a1', name: 'Outreach', status: 'RUNNING', dailyLimit: 10, maxPending: 100,
  randomDelay: 45, workingDays: 'Sun,Mon,Tue,Wed,Thu,Fri,Sat', workingHours: '00:00-23:59', timezone: 'UTC'
};
const prospect = { id: 'p1', campaignId: 'c1', firstName: 'Ada', lastName: 'L', linkedinUrl: 'https://www.linkedin.com/in/ada/', status: 'PENDING' };

async function freshRunner() {
  vi.resetModules();
  const runner = await import('../services/campaignRunner');
  const lock = await import('../services/accountLock');
  return { runner, lock };
}

describe('campaign runner engine safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.campaign.findMany.mockResolvedValueOnce([campaign]).mockResolvedValue([]);
    db.campaign.findUnique.mockResolvedValue({ ...campaign });
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
    db.campaignProspect.count.mockResolvedValue(0);
    db.campaignProspect.findFirst.mockResolvedValue(prospect);
    db.campaignProspect.findMany.mockResolvedValue([]);
    db.campaignProspect.updateMany.mockResolvedValue({ count: 1 });
    db.campaignProspect.update.mockImplementation(async ({ data }: any) => ({ ...prospect, ...data }));
    db.linkedInAccount.findUnique.mockResolvedValue({ id: 'a1', status: 'CONNECTED', dailyLimit: 20, timezone: 'UTC' });
    db.linkedInAccount.findFirst.mockResolvedValue({ id: 'a1' });
    mocks.pauseCampaignsForAccount.mockResolvedValue([]);
  });

  it('leaves the prospect PENDING and does not pause when the account lock is busy', async () => {
    const { runner, lock } = await freshRunner();
    mocks.withAccountLock.mockRejectedValue(new lock.LockBusyError());

    await runner.processActiveCampaigns();

    expect(db.campaignProspect.updateMany).not.toHaveBeenCalled();
    expect(db.campaignProspect.update).not.toHaveBeenCalled();
    expect(mocks.pauseCampaignsForAccount).not.toHaveBeenCalled();
    expect(db.campaign.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'PAUSED' } }));
  });

  it('claims PROCESSING only inside the lock, and an already-pending invite does not consume budget', async () => {
    const { runner } = await freshRunner();
    const order: string[] = [];
    mocks.withAccountLock.mockImplementation(async (_key: string, fn: () => Promise<unknown>) => { order.push('lock'); return fn(); });
    db.campaignProspect.updateMany.mockImplementation(async () => { order.push('claim'); return { count: 1 }; });
    mocks.executeLinkedinConnection.mockImplementation(async () => {
      runner.requestCampaignRunnerStop(); // also proves shutdown lets the in-flight prospect finish
      return { status: 'PENDING' };
    });

    await runner.processActiveCampaigns();

    expect(order).toEqual(['lock', 'claim']);
    expect(db.campaignProspect.updateMany).toHaveBeenCalledWith({ where: { id: 'p1', status: 'PENDING' }, data: { status: 'PROCESSING' } });
    expect(db.campaignProspect.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'INVITED', sentAt: null, reason: 'ALREADY_PENDING' })
    }));
    // Shutdown: no verification/follow-up pass after the in-flight prospect finished.
    expect(db.campaign.findMany).toHaveBeenCalledTimes(1);
  });

  it('with warm-up on, warms up the next person instead of inviting, and records the result', async () => {
    const { runner } = await freshRunner();
    db.campaign.findMany.mockReset().mockResolvedValueOnce([{ ...campaign, warmUpEnabled: true, warmUpWaitHours: 24 }]).mockResolvedValue([]);
    // 1st lookup: nobody warmed up 24h ago is ready to invite. 2nd: the next person to warm up.
    db.campaignProspect.findFirst.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(prospect).mockResolvedValue(null);
    db.campaignProspect.findUnique.mockResolvedValue({ status: 'PENDING', warmedAt: null });
    mocks.withAccountLock.mockImplementation(async (_key: string, fn: () => Promise<unknown>) => fn());
    mocks.warmUpProspect.mockImplementation(async () => {
      runner.requestCampaignRunnerStop();
      return { result: 'LIKED', detail: 'Visited the profile and liked their post from 2 days ago.' };
    });

    await runner.processActiveCampaigns();

    const readyQuery = db.campaignProspect.findFirst.mock.calls[0][0];
    expect(readyQuery.where.warmedAt.lte).toBeInstanceOf(Date);
    expect(Date.now() - readyQuery.where.warmedAt.lte.getTime()).toBeGreaterThanOrEqual(24 * 3600_000 - 1000);
    expect(mocks.warmUpProspect).toHaveBeenCalledWith('p1', { allowLike: true });
    expect(mocks.executeLinkedinConnection).not.toHaveBeenCalled();
    expect(db.campaignProspect.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: expect.objectContaining({ warmUpResult: 'LIKED', warmedAt: expect.any(Date) }) });
    expect(db.campaign.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'COMPLETED' } }));
  });

  it('reads the shared like budget only after taking the account lock, and respects feed likes', async () => {
    const { runner } = await freshRunner();
    const order: string[] = [];
    db.campaign.findMany.mockReset().mockResolvedValueOnce([{ ...campaign, warmUpEnabled: true, warmUpWaitHours: 24 }]).mockResolvedValue([]);
    db.campaignProspect.findFirst.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(prospect).mockResolvedValue(null);
    db.campaignProspect.findUnique.mockResolvedValue({ status: 'PENDING', warmedAt: null });
    mocks.withAccountLock.mockImplementation(async (_key: string, fn: () => Promise<unknown>) => { order.push('lock'); return fn(); });
    // The feed autopilot already used today's 25 likes while this warm-up waited for the lock.
    db.engagedPost.count.mockImplementation(async () => { order.push('budget'); return 25; });
    mocks.warmUpProspect.mockImplementation(async () => {
      runner.requestCampaignRunnerStop();
      return { result: 'VISITED', detail: 'Visited the profile.' };
    });

    await runner.processActiveCampaigns();

    expect(order.indexOf('lock')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('budget')).toBeGreaterThan(order.indexOf('lock'));
    expect(mocks.warmUpProspect).toHaveBeenCalledWith('p1', { allowLike: false });
    db.engagedPost.count.mockImplementation(async () => 0);
  });

  it('pauses the campaign when LinkedIn blocks a warm-up visit', async () => {
    const { runner } = await freshRunner();
    db.campaign.findMany.mockReset().mockResolvedValueOnce([{ ...campaign, warmUpEnabled: true, warmUpWaitHours: 24 }]).mockResolvedValue([]);
    db.campaignProspect.findFirst.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(prospect).mockResolvedValue(null);
    db.campaignProspect.findUnique.mockResolvedValue({ status: 'PENDING', warmedAt: null });
    mocks.withAccountLock.mockImplementation(async (_key: string, fn: () => Promise<unknown>) => fn());
    mocks.warmUpProspect.mockRejectedValue(new warmUpModule.WarmUpBlockedError('CAPTCHA_TRIGGERED', 'LinkedIn asked for a security check.'));

    await runner.processActiveCampaigns();

    expect(mocks.pauseCampaignsForAccount).toHaveBeenCalledWith('a1', 'u1', false);
    expect(db.campaign.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'PAUSED' } }));
    expect(db.campaignProspect.update).not.toHaveBeenCalled();
  });

  it('a campaign with warm-up on is not completed while warmed-up people wait for their invite', async () => {
    const { runner } = await freshRunner();
    db.campaign.findMany.mockReset().mockResolvedValueOnce([{ ...campaign, warmUpEnabled: true, warmUpWaitHours: 24 }]).mockResolvedValue([]);
    db.campaignProspect.findFirst.mockReset().mockResolvedValue(null);
    db.campaignProspect.count.mockImplementation(async ({ where }: any) => (where?.warmedAt?.not === null ? 3 : 0));

    await runner.processActiveCampaigns();

    expect(mocks.warmUpProspect).not.toHaveBeenCalled();
    expect(db.campaign.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'COMPLETED' } }));
  });

  it('records acceptedAt when the prospect was already connected', async () => {
    const { runner } = await freshRunner();
    mocks.withAccountLock.mockImplementation(async (_key: string, fn: () => Promise<unknown>) => fn());
    mocks.executeLinkedinConnection.mockImplementation(async () => {
      runner.requestCampaignRunnerStop();
      return { status: 'CONNECTED' };
    });

    await runner.processActiveCampaigns();

    expect(db.campaignProspect.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'ACCEPTED', acceptedAt: expect.any(Date), sentAt: null, reason: 'ALREADY_CONNECTED' })
    }));
  });

  it('does not reopen a WAITING campaign that the user paused meanwhile', async () => {
    const { runner } = await freshRunner();
    db.campaign.findMany.mockReset();
    db.campaign.findMany.mockResolvedValueOnce([{ ...campaign, status: 'WAITING' }]).mockResolvedValue([]);
    db.campaign.findUnique.mockResolvedValue({ ...campaign, status: 'WAITING' });
    db.campaign.updateMany.mockResolvedValue({ count: 0 });

    await runner.processActiveCampaigns();

    expect(db.campaign.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', status: 'WAITING' }, data: { status: 'RUNNING' } });
    expect(db.campaign.update).not.toHaveBeenCalled();
    expect(db.campaignProspect.findFirst).not.toHaveBeenCalled();
  });

  it('counts daily sends with an indexed sentAt range in the campaign timezone', async () => {
    const { runner } = await freshRunner();
    db.campaignProspect.count.mockResolvedValue(3);
    expect(await runner.countCampaignSendsToday('c1', 'Asia/Kolkata')).toBe(3);
    const where = db.campaignProspect.count.mock.calls[0][0].where;
    expect(where.campaignId).toBe('c1');
    expect(where.sentAt.lt.getTime() - where.sentAt.gte.getTime()).toBe(24 * 60 * 60 * 1000);

    // Local midnight in Kolkata (UTC+05:30) and across a New York DST change (23h day).
    expect(runner.dayBoundsInTimezone(new Date('2026-03-10T12:00:00Z'), 'Asia/Kolkata').start.toISOString()).toBe('2026-03-09T18:30:00.000Z');
    const ny = runner.dayBoundsInTimezone(new Date('2026-03-08T15:00:00Z'), 'America/New_York');
    expect(ny.start.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(ny.end.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('refuses deletion while today’s sends would vanish from the account budget', async () => {
    const { runner } = await freshRunner();
    db.campaignProspect.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
    expect(await runner.campaignDeletionBlocker(campaign)).toMatch(/sent invitations today/);

    db.campaignProspect.count.mockReset();
    db.campaignProspect.count.mockResolvedValueOnce(1);
    expect(await runner.campaignDeletionBlocker(campaign)).toMatch(/Pause it instead/);

    db.campaignProspect.count.mockReset();
    db.campaignProspect.count.mockResolvedValue(0);
    expect(await runner.campaignDeletionBlocker(campaign)).toBeNull();
  });
});
