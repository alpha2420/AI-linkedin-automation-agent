import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

vi.mock('../db', async () => {
  const { makeFakeDb } = await import('./engagementFakeDb');
  return { default: makeFakeDb() };
});
const mocks = vi.hoisted(() => ({
  queueJob: vi.fn(async (type: string) => ({ id: `job-${type}` })),
  getBrowserStatus: vi.fn(async () => ({ status: 'RUNNING' })),
  ai: { configured: true },
}));
vi.mock('../queue/queue', () => ({ queueJob: mocks.queueJob }));
vi.mock('../services/automation', () => ({ getBrowserStatus: mocks.getBrowserStatus }));
vi.mock('../services/ai/client', () => ({ isGeminiConfigured: () => mocks.ai.configured, callGemini: vi.fn() }));
vi.mock('../services/notificationCenter', () => ({ sendNotification: vi.fn() }));

import prisma from '../db';
import { resetFakeDb, type FakeDb } from './engagementFakeDb';
import engagementRouter from '../routes/engagement';
import commentRouter from '../routes/comment';
import { JWT_SECRET } from '../routes/auth';

const db = prisma as unknown as FakeDb;

function dispatch(router: any, method: string, url: string, body: any = {}, userId: string | null = 'user-a') {
  return new Promise<{ status: number; body?: any }>((resolve) => {
    const headers: Record<string, string> = userId ? { authorization: `Bearer ${jwt.sign({ userId }, JWT_SECRET)}` } : {};
    const [path, qs] = url.split('?');
    const query = Object.fromEntries(new URLSearchParams(qs || ''));
    const req = { method, url, originalUrl: url, path, headers, query, cookies: {}, body } as any;
    const result = { status: 200, body: undefined as any };
    const res = {
      status(value: number) { result.status = value; return this; },
      json(value: any) { result.body = value; resolve(result); return this; },
    } as any;
    router.handle(req, res, () => resolve({ status: 404 }));
  });
}

async function seed(userId: string, ready = true) {
  await db.aIMemory.create({ data: { userId, companyDesc: ready ? 'Close software' : '', targetAudience: 'CFOs' } });
  await db.linkedInAccount.create({ data: { userId, timezone: 'UTC', createdAt: new Date(0) } });
}

describe('engagement routes', () => {
  beforeEach(async () => {
    resetFakeDb(db);
    vi.clearAllMocks();
    mocks.ai.configured = true;
    mocks.getBrowserStatus.mockResolvedValue({ status: 'RUNNING' });
    await seed('user-a');
  });

  it('requires sign-in', async () => {
    expect((await dispatch(engagementRouter, 'GET', '/settings', {}, null)).status).toBe(401);
    expect((await dispatch(engagementRouter, 'POST', '/run', { feature: 'feed' }, null)).status).toBe(401);
  });

  it('returns defaults, readiness and the hard limits', async () => {
    const res = await dispatch(engagementRouter, 'GET', '/settings');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      profileReady: true, missingProfile: [], aiConfigured: true,
      limits: { likeMax: 40, commentMax: 15, commentAutoMax: 5, reengageMax: 15, reengageAutoMax: 10 },
      settings: { feedEnabled: false, feedCommentMode: 'DRAFT', feedKeywords: [], minRelevance: 70, pausedUntil: null },
    });
  });

  it('saves a partial update and rejects bad values with the field name', async () => {
    const ok = await dispatch(engagementRouter, 'PUT', '/settings', { feedEnabled: true, feedKeywords: ['month-end close', 'FP&A'], feedCommentMode: 'AUTO', dailyCommentLimit: 9 });
    expect(ok.status).toBe(200);
    expect(ok.body.settings).toMatchObject({ feedEnabled: true, feedKeywords: ['month-end close', 'FP&A'], feedCommentMode: 'AUTO', dailyCommentLimit: 5 });
    const bad = await dispatch(engagementRouter, 'PUT', '/settings', { dailyCommentLimit: 99 });
    expect(bad).toEqual({ status: 400, body: { error: expect.any(String), field: 'dailyCommentLimit' } });
  });

  it('run: 202 with a job, or 409/400 for each blocking state', async () => {
    await db.engagementSettings.create({ data: { userId: 'user-a', feedEnabled: true } });
    const ok = await dispatch(engagementRouter, 'POST', '/run', { feature: 'feed' });
    expect(ok).toEqual({ status: 202, body: { jobId: 'job-ENGAGE_FEED' } });
    expect(mocks.queueJob).toHaveBeenCalledWith('ENGAGE_FEED', { userId: 'user-a' }, 'user-a');

    await db.job.create({ data: { userId: 'user-a', type: 'ENGAGE_FEED', status: 'PROCESSING' } });
    expect((await dispatch(engagementRouter, 'POST', '/run', { feature: 'feed' })).status).toBe(409);
    db.job.rows.length = 0;

    mocks.getBrowserStatus.mockResolvedValue({ status: 'STOPPED' });
    const off = await dispatch(engagementRouter, 'POST', '/run', { feature: 'feed' });
    expect(off).toEqual({ status: 409, body: { error: 'Start the browser first.' } });
    mocks.getBrowserStatus.mockResolvedValue({ status: 'RUNNING' });

    db.engagementSettings.rows[0].pausedUntil = new Date(Date.now() + 3_600_000);
    expect((await dispatch(engagementRouter, 'POST', '/run', { feature: 'feed' })).status).toBe(409);
    const resumed = await dispatch(engagementRouter, 'POST', '/resume');
    expect(resumed.body.settings.pausedUntil).toBeNull();

    expect((await dispatch(engagementRouter, 'POST', '/run', { feature: 'reengage' })).status).toBe(409); // feature off
    expect((await dispatch(engagementRouter, 'POST', '/run', { feature: 'both' })).status).toBe(400);
    db.aIMemory.rows[0].companyDesc = '';
    expect((await dispatch(engagementRouter, 'POST', '/run', { feature: 'feed' })).status).toBe(400);
  });

  it('activity and stats are scoped to the signed-in user', async () => {
    const base = { postUrl: 'u', authorName: 'A', excerpt: 'e', source: 'HOME_FEED', action: 'LIKED', likedAt: new Date() };
    await db.engagedPost.create({ data: { ...base, userId: 'user-a', postUrn: 'urn:li:activity:1' } });
    await db.engagedPost.create({ data: { ...base, userId: 'user-b', postUrn: 'urn:li:activity:2' } });
    const mine = await dispatch(engagementRouter, 'GET', '/activity?type=feed');
    expect(mine.body.items.map((i: any) => i.postUrl)).toEqual(['u']);
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.nextCursor).toBeNull();
    const other = await dispatch(engagementRouter, 'GET', '/activity?type=feed', {}, 'user-b');
    expect(other.body.items).toHaveLength(1);

    const stats = await dispatch(engagementRouter, 'GET', '/stats');
    expect(stats.body.today.likes).toMatchObject({ used: 1, limit: 25, warmUp: 0 });
    expect(stats.body.last7Days).toHaveLength(7);
    expect(stats.body.last7Days[6].likes).toBe(1);
    expect(stats.body.browserRunning).toBe(true);
  });

  it('cannot skip another user\'s conversation', async () => {
    const c = await db.reengagementContact.create({ data: { userId: 'user-b', threadUrl: 't', personName: 'B', verdict: 'FIT' } });
    expect((await dispatch(engagementRouter, 'POST', `/reengage/${c.id}/skip`)).status).toBe(404);
    const mine = await db.reengagementContact.create({ data: { userId: 'user-a', threadUrl: 't2', personName: 'A', verdict: 'FIT' } });
    expect((await dispatch(engagementRouter, 'POST', `/reengage/${mine.id}/skip`)).body).toEqual({ ok: true });
    expect(db.reengagementContact.rows.find((r) => r.id === mine.id)).toMatchObject({ verdict: 'NOT_FIT', reason: 'Skipped by you.' });
  });
});

describe('comment approval', () => {
  beforeEach(() => { resetFakeDb(db); vi.clearAllMocks(); });
  const draft = (over: Record<string, any>) => db.commentSuggestion.create({ data: { userId: 'user-a', postUrl: 'p', commenterName: 'A', commentText: 't', sentiment: 'Neutral', suggestedReply: 'Nice point', ...over } });

  it('approving an OUTBOUND comment queues SEND_OUTBOUND_COMMENT and returns the job', async () => {
    const c = await draft({ kind: 'OUTBOUND' });
    const res = await dispatch(commentRouter, 'PATCH', `/status/${c.id}`, { status: 'APPROVED', suggestedReply: 'Edited comment' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ jobId: 'job-SEND_OUTBOUND_COMMENT', status: 'APPROVED', suggestedReply: 'Edited comment' });
    expect(mocks.queueJob).toHaveBeenCalledWith('SEND_OUTBOUND_COMMENT', { draftId: c.id, replyText: 'Edited comment' }, 'user-a');
    // Approving again does not queue a second post.
    expect((await dispatch(commentRouter, 'PATCH', `/status/${c.id}`, { status: 'APPROVED' })).status).toBe(409);
    expect(mocks.queueJob).toHaveBeenCalledTimes(1);
  });

  it('REPLY comments keep the old behaviour (status only, nothing queued)', async () => {
    const c = await draft({});
    const res = await dispatch(commentRouter, 'PATCH', `/status/${c.id}`, { status: 'APPROVED' });
    expect(res.status).toBe(200);
    expect(res.body.jobId).toBeUndefined();
    expect(mocks.queueJob).not.toHaveBeenCalled();
  });

  it('cannot approve another user\'s draft', async () => {
    const c = await draft({ kind: 'OUTBOUND', userId: 'user-b' });
    expect((await dispatch(commentRouter, 'PATCH', `/status/${c.id}`, { status: 'APPROVED' })).status).toBe(403);
    expect(mocks.queueJob).not.toHaveBeenCalled();
  });

  it('history rows carry the new kind fields', async () => {
    await draft({ kind: 'OUTBOUND', engagedPostId: 'ep1', explanation: 'About month-end close' });
    const res = await dispatch(commentRouter, 'GET', '/history');
    expect(res.body[0]).toMatchObject({ kind: 'OUTBOUND', engagedPostId: 'ep1', postUrl: 'p', commenterName: 'A', explanation: 'About month-end close' });
  });
});
