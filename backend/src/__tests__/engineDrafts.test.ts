import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(async () => ({ email: 'customer@example.test' })) },
  connectionRequest: { findUnique: vi.fn(), updateMany: vi.fn() },
  suggestedReply: { findUnique: vi.fn(), updateMany: vi.fn() },
  commentSuggestion: { findUnique: vi.fn(), updateMany: vi.fn() },
  job: { create: vi.fn(), update: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  scheduledPost: { updateMany: vi.fn() }
}));
const mocks = vi.hoisted(() => ({ queueJob: vi.fn(), queueAdd: vi.fn(), requestStop: vi.fn(), waitIdle: vi.fn() }));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/inviteBudget', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/inviteBudget')>()),
  inviteActivity: async () => ({ today: 0, week: 0, firstSentAt: new Date('2020-01-01'), sampleSent: 0, sampleAccepted: 0 }),
  userInviteBlocked: async () => null,
}));
vi.mock('bullmq', () => ({
  Queue: class { add = mocks.queueAdd; },
  Worker: class { on() { return this; } close() { return Promise.resolve(); } }
}));
vi.mock('../queue/connection', () => ({ QUEUE_NAME: 'test', createRedisConnection: () => ({}) }));
vi.mock('../services/automation', () => ({}));
vi.mock('../services/autopilot', () => ({ executeAutopilotSweepLocal: vi.fn() }));
vi.mock('../services/displayPool', () => ({ cleanStaleSidecars: vi.fn() }));
vi.mock('../services/linkedin/prospectExecutor', () => ({ executeProspectConnection: vi.fn() }));
vi.mock('../services/linkedinCookieImport', () => ({ importLinkedinCookies: vi.fn() }));
vi.mock('../services/campaignRunner', () => ({
  startCampaignRunner: vi.fn(), requestCampaignRunnerStop: mocks.requestStop, waitForCampaignRunnerIdle: mocks.waitIdle
}));

import { JWT_SECRET } from '../routes/auth';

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

describe('draft send claims', () => {
  beforeEach(() => vi.clearAllMocks());

  it('queues a double-clicked connection request exactly once', async () => {
    vi.doMock('../queue/queue', () => ({ queueJob: mocks.queueJob }));
    vi.resetModules();
    const { default: router } = await import('../routes/automation');
    db.connectionRequest.findUnique.mockResolvedValue({ id: 'd1', userId: 'customer-a', name: 'Ada', message: 'Hi', status: 'PENDING' });
    db.connectionRequest.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    mocks.queueJob.mockResolvedValue({ id: 'job-1' });

    const [first, second] = await Promise.all([
      dispatch(router, 'POST', '/send-connect/d1'),
      dispatch(router, 'POST', '/send-connect/d1')
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(mocks.queueJob).toHaveBeenCalledTimes(1);
    expect(db.connectionRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'd1', userId: 'customer-a', status: { notIn: ['APPROVED', 'PROCESSING', 'SENT', 'ACCEPTED', 'REVIEW_REQUIRED'] } }
    }));
  });

  it('refuses to send a reply draft that is not tied to a messaging thread', async () => {
    vi.doMock('../queue/queue', () => ({ queueJob: mocks.queueJob }));
    vi.resetModules();
    const { default: router, isLinkedinMessagingThreadUrl } = await import('../routes/automation');
    db.suggestedReply.findUnique.mockResolvedValue({ id: 'r1', userId: 'customer-a', status: 'PENDING', suggestedText: 'Hi', linkedinUrl: 'https://www.linkedin.com/feed/' });

    const response = await dispatch(router, 'POST', '/send-reply/r1');

    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/specific LinkedIn conversation/);
    expect(db.suggestedReply.updateMany).not.toHaveBeenCalled();
    expect(mocks.queueJob).not.toHaveBeenCalled();
    expect(isLinkedinMessagingThreadUrl('https://www.linkedin.com/messaging/thread/2-abc==/')).toBe(true);
    for (const url of [null, 'https://www.linkedin.com/feed/', 'https://www.linkedin.com/messaging/', 'https://evil.example/messaging/thread/1', 'http://www.linkedin.com/messaging/thread/1']) {
      expect(isLinkedinMessagingThreadUrl(url)).toBe(false);
    }
  });

  it('lets only one sender claim an APPROVED draft in the worker', async () => {
    vi.resetModules();
    const { claimApprovedDraft } = await import('../queue/queueWorker');
    db.connectionRequest.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    expect(await claimApprovedDraft('connectionRequest', 'd1')).toBe(true);
    expect(await claimApprovedDraft('connectionRequest', 'd1')).toBe(false);
    expect(db.connectionRequest.updateMany).toHaveBeenCalledWith({ where: { id: 'd1', status: 'APPROVED' }, data: { status: 'PROCESSING' } });
  });
});

describe('queue boot recovery and shutdown', () => {
  beforeEach(() => vi.clearAllMocks());

  it('moves drafts of interrupted jobs to FAILED for review and releases abandoned post claims', async () => {
    vi.resetModules();
    const { recoverInterruptedQueueWork } = await import('../queue/queueWorker');
    db.job.findMany.mockResolvedValue([
      { id: 'j1', type: 'SEND_REPLY', payload: JSON.stringify({ draftId: 'r1' }) },
      { id: 'j2', type: 'PUBLISH_ACCOUNT_POST', payload: JSON.stringify({ postId: 'post-1' }) }
    ]);
    db.job.updateMany.mockResolvedValue({ count: 2 });
    db.suggestedReply.updateMany.mockResolvedValue({ count: 1 });
    db.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    await recoverInterruptedQueueWork();

    expect(db.job.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }));
    expect(db.suggestedReply.updateMany).toHaveBeenCalledWith({ where: { id: 'r1', status: { in: ['APPROVED', 'PROCESSING'] } }, data: { status: 'FAILED' } });
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'post-1', status: 'PROCESSING' } }));
    const stale = db.scheduledPost.updateMany.mock.calls[1][0];
    expect(stale.where.status).toBe('PROCESSING');
    expect(stale.where.updatedAt.lt).toBeInstanceOf(Date);
  });

  it('stops new work, waits for in-flight work, then exits on SIGTERM', async () => {
    vi.resetModules();
    const { installGracefulShutdown } = await import('../queue/queueWorker');
    const close = vi.fn().mockResolvedValue(undefined);
    const exit = vi.fn();
    mocks.waitIdle.mockResolvedValue(true);
    const shutdown = installGracefulShutdown({ close }, exit);
    await shutdown('SIGTERM');
    expect(mocks.requestStop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(mocks.waitIdle).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(0);
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
  });

  it('marks the Job FAILED when it cannot be enqueued and passes jobId to BullMQ', async () => {
    vi.doUnmock('../queue/queue');
    vi.resetModules();
    const { queueJob } = await import('../queue/queue');
    db.user.findUnique.mockResolvedValue({ disabledAt: null } as any);
    db.job.create.mockResolvedValue({ id: 'job-9', type: 'SEND_REPLY' });
    db.job.update.mockResolvedValue({});
    mocks.queueAdd.mockRejectedValueOnce(new Error('redis down'));

    await expect(queueJob('SEND_REPLY', { draftId: 'r1' }, 'u1')).rejects.toThrow('redis down');
    expect(mocks.queueAdd).toHaveBeenCalledWith('SEND_REPLY', { jobId: 'job-9' }, expect.objectContaining({ jobId: 'job-9' }));
    expect(db.job.update).toHaveBeenCalledWith({ where: { id: 'job-9' }, data: expect.objectContaining({ status: 'FAILED' }) });
  });
});
