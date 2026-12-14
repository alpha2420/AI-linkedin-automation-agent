import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  scheduledPost: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
  postTarget: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn(), count: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  platformConnection: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  analyticsLog: { create: vi.fn() },
  platformApp: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  $transaction: vi.fn(),
}));
const fakes = vi.hoisted(() => ({
  publish: vi.fn(),
  test: vi.fn(),
  rules: { postsPerDay: 2, postingFrequency: 'daily', allowedWeekDays: '0,1,2,3,4,5,6', allowedMonthDay: 1 },
}));

vi.mock('../db', () => ({ default: db }));
vi.mock('../queue/queue', () => ({ queueJob: vi.fn() }));
vi.mock('../services/autopilot', () => ({
  getPostingRules: vi.fn(async () => fakes.rules),
  isPostingDayAllowed: vi.fn(() => true),
  resolveUserTimezone: vi.fn(async () => 'UTC'),
  updatePostingRules: vi.fn(),
}));
vi.mock('../services/platforms/registry', () => {
  const make = (id: string, extra: Record<string, unknown> = {}) => ({
    id, name: id === 'TELEGRAM' ? 'Telegram' : id, credentialFields: [
      { key: 'botToken', label: 'Bot token', secret: true, help: '' },
      { key: 'chatId', label: 'Channel', secret: false, help: '' },
    ],
    capabilities: { maxChars: 4096, supportsImage: true, supportsVideo: true, requiresMedia: false, aspectRatios: ['any'], maxVideoMb: 50, maxImageMb: 10, linkPreview: true, ...extra },
    test: fakes.test, publish: fakes.publish,
  });
  const map = new Map([['TELEGRAM', make('TELEGRAM')], ['LINKEDIN', make('LINKEDIN', { maxChars: 3000, supportsVideo: false })]]);
  return { getPublisher: (id: string) => map.get(id), listPlatforms: () => [...map.values()], buildRegistry: () => map };
});

import { claimDueTargets, failInterruptedTarget, publishTarget, publishNow, retryTarget, cancelTarget, MISSED_AFTER_MS, MAX_TARGET_ATTEMPTS } from '../services/platforms/targetDispatcher';
import { replaceTargets } from '../services/platforms/targetStore';
import { createConnection, deleteConnection } from '../services/platforms/connections';
import { encryptSecret } from '../services/secretBox';
import { PlatformError, POSSIBLY_LIVE_NOTE, requestJson } from '../services/platforms/http';
import { JWT_SECRET } from '../routes/auth';
import schedulerRouter from '../routes/scheduler';
import platformsRouter from '../routes/platforms';

const now = new Date('2027-03-10T10:00:00Z');
const connection = { id: 'conn-1', label: 'Acme', publicConfig: '{"chatId":"@acme"}', secret: encryptSecret('{"botToken":"1:abc"}', 'conn-1') };
const post = { id: 'post-1', userId: 'u1', title: 'T', content: 'Hello', imageUrl: null, videoUrl: null, mediaType: 'NONE', linkedInAccountId: null };

function target(extra: Record<string, unknown> = {}) {
  return { id: 't1', postId: 'post-1', platform: 'TELEGRAM', connectionId: 'conn-1', contentOverride: null, scheduledTime: now, status: 'PROCESSING', attempts: 1, nextAttemptAt: null, lastError: null, externalId: null, externalUrl: null, publishedAt: null, post, connection, ...extra };
}

beforeEach(async () => {
  vi.resetAllMocks();
  const autopilot = await import('../services/autopilot');
  vi.mocked(autopilot.getPostingRules).mockResolvedValue(fakes.rules as any);
  vi.mocked(autopilot.isPostingDayAllowed).mockReturnValue(true);
  vi.mocked(autopilot.resolveUserTimezone).mockResolvedValue('UTC');
  db.postTarget.findMany.mockResolvedValue([]);
  db.postTarget.updateMany.mockResolvedValue({ count: 1 });
  db.postTarget.update.mockResolvedValue({});
  db.postTarget.count.mockResolvedValue(0);
  db.scheduledPost.update.mockResolvedValue({});
  db.scheduledPost.count.mockResolvedValue(0);
  db.analyticsLog.create.mockResolvedValue({});
  db.user.findUnique.mockResolvedValue({ email: 'u@example.test', linkedinAccessToken: 'tok', linkedinId: 'p1', linkedinTokenExpiry: null });
});

describe('publishTarget', () => {
  it('publishes a claimed target and records PUBLISHED with the external id in one update', async () => {
    db.postTarget.findUnique.mockResolvedValue(target());
    fakes.publish.mockResolvedValue({ externalId: '42', url: 'https://t.me/acme/42' });

    const result = await publishTarget('t1');

    expect(fakes.publish).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hello', mediaType: 'NONE', userId: 'u1' }), { botToken: '1:abc' }, { chatId: '@acme' });
    expect(db.postTarget.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: expect.objectContaining({ status: 'PUBLISHED', externalId: '42', externalUrl: 'https://t.me/acme/42' }) });
    expect(result).toMatchObject({ status: 'PUBLISHED', url: 'https://t.me/acme/42' });
  });

  it('never sends a target that already has an external id (retry or duplicate job)', async () => {
    db.postTarget.findUnique.mockResolvedValue(target({ externalId: '42', status: 'FAILED' }));
    const result = await publishTarget('t1');
    expect(fakes.publish).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'PUBLISHED', skipped: true });
  });

  it('only runs targets it claimed (PROCESSING)', async () => {
    db.postTarget.findUnique.mockResolvedValue(target({ status: 'SCHEDULED' }));
    expect((await publishTarget('t1')).skipped).toBe(true);
    expect(fakes.publish).not.toHaveBeenCalled();
  });

  it('a temporary failure is rescheduled with backoff, then FAILED after the last attempt', async () => {
    fakes.publish.mockRejectedValue(new PlatformError('Telegram sendMessage failed (503): busy', true));
    db.postTarget.findUnique.mockResolvedValue(target({ attempts: 1 }));
    expect((await publishTarget('t1')).status).toBe('SCHEDULED');
    const retryData = db.postTarget.updateMany.mock.calls[0][0];
    expect(retryData.where).toMatchObject({ id: 't1', status: 'PROCESSING', externalId: null });
    expect(retryData.data.status).toBe('SCHEDULED');
    expect(retryData.data.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);

    db.postTarget.updateMany.mockClear();
    db.postTarget.findUnique.mockResolvedValue(target({ attempts: MAX_TARGET_ATTEMPTS }));
    expect((await publishTarget('t1')).status).toBe('FAILED');
    expect(db.postTarget.updateMany.mock.calls[0][0].data.status).toBe('FAILED');
  });

  it('a 4xx (rejected request) fails at once', async () => {
    fakes.publish.mockRejectedValue(new PlatformError('Telegram sendMessage failed (400): chat not found', false));
    db.postTarget.findUnique.mockResolvedValue(target({ attempts: 1 }));
    const result = await publishTarget('t1');
    expect(result.status).toBe('FAILED');
    expect(result.error).toMatch(/chat not found/);
  });

  it('hands every picture to the platform in order', async () => {
    const imageUrls = ['/uploads/u1/a.jpg', '/uploads/u1/b.jpg'];
    db.postTarget.findUnique.mockResolvedValue(target({ post: { ...post, mediaType: 'IMAGE', imageUrl: imageUrls[0], imageUrls } }));
    fakes.publish.mockResolvedValue({ externalId: '42', url: null });
    await publishTarget('t1');
    const sent = fakes.publish.mock.calls[0][0];
    expect(sent.imageUrls).toEqual(imageUrls);
    expect(sent.imagePaths.map((p: string) => p.split('/').slice(-2).join('/'))).toEqual(['u1/a.jpg', 'u1/b.jpg']);
  });

  it('a picture of someone else is never published', async () => {
    db.postTarget.findUnique.mockResolvedValue(target({ post: { ...post, mediaType: 'IMAGE', imageUrl: '/uploads/u1/a.jpg', imageUrls: ['/uploads/u1/a.jpg', '/uploads/u2/b.jpg'] } }));
    expect((await publishTarget('t1')).status).toBe('FAILED');
    expect(fakes.publish).not.toHaveBeenCalled();
  });

  it('a removed connection fails without calling the platform', async () => {
    db.postTarget.findUnique.mockResolvedValue(target({ connection: null, connectionId: null }));
    const result = await publishTarget('t1');
    expect(result).toMatchObject({ status: 'FAILED', error: expect.stringMatching(/Connection removed/) });
    expect(fakes.publish).not.toHaveBeenCalled();
  });

  it('validation errors (too long) fail before anything is sent', async () => {
    db.postTarget.findUnique.mockResolvedValue(target({ contentOverride: 'a'.repeat(5000) }));
    const result = await publishTarget('t1');
    expect(result.status).toBe('FAILED');
    expect(fakes.publish).not.toHaveBeenCalled();
  });

  it('a bookkeeping failure after a successful publish never marks it FAILED', async () => {
    db.postTarget.findUnique.mockResolvedValue(target());
    fakes.publish.mockResolvedValue({ externalId: '42', url: null });
    db.postTarget.update.mockRejectedValue(new Error('database is locked'));
    const result = await publishTarget('t1');
    expect(result.status).toBe('PUBLISHED');
    expect(db.postTarget.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }));
  }, 10_000);
});

describe('claimDueTargets', () => {
  const due = (extra: Record<string, unknown> = {}) => ({ ...target({ status: 'SCHEDULED', attempts: 0 }), post: { userId: 'u1' }, ...extra });

  it('claims atomically: a target claimed elsewhere is not queued twice', async () => {
    db.postTarget.findMany.mockImplementation(async (args: any) => (args?.where?.status === 'SCHEDULED' ? [due()] : []));
    const enqueue = vi.fn(async () => {});
    db.postTarget.updateMany.mockResolvedValueOnce({ count: 1 });
    await claimDueTargets(now, enqueue);
    db.postTarget.updateMany.mockResolvedValueOnce({ count: 0 }); // the other run got it
    await claimDueTargets(now, enqueue);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(db.postTarget.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 't1', status: 'SCHEDULED', externalId: null }, data: { status: 'PROCESSING' } });
  });

  it('one target failing to queue does not touch its siblings', async () => {
    db.postTarget.findMany.mockImplementation(async (args: any) => (args?.where?.status === 'SCHEDULED' ? [due({ id: 'a' }), due({ id: 'b' })] : []));
    const enqueue = vi.fn(async (id: string) => { if (id === 'a') throw new Error('redis down'); });
    const result = await claimDueTargets(now, enqueue);
    expect(result.queued).toBe(1);
    expect(enqueue).toHaveBeenCalledWith('b', 'u1');
    // a's claim is handed back so the next minute retries it
    expect(db.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'a', status: 'PROCESSING' }, data: expect.objectContaining({ status: 'SCHEDULED' }) }));
  });

  it('marks a never-attempted target MISSED when it is more than 6 hours late', async () => {
    const late = new Date(now.getTime() - MISSED_AFTER_MS - 60_000);
    db.postTarget.findMany.mockImplementation(async (args: any) => (args?.where?.status === 'SCHEDULED' ? [due({ scheduledTime: late })] : []));
    const enqueue = vi.fn();
    const result = await claimDueTargets(now, enqueue);
    expect(result.missed).toBe(1);
    expect(enqueue).not.toHaveBeenCalled();
    expect(db.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'MISSED' }) }));
  });

  it('LinkedIn targets still obey posts-per-day; other platforms do not', async () => {
    db.postTarget.findMany.mockImplementation(async (args: any) => (args?.where?.status === 'SCHEDULED'
      ? [due({ id: 'l1', platform: 'LINKEDIN' }), due({ id: 'l2', platform: 'LINKEDIN' }), due({ id: 'tg', platform: 'TELEGRAM' })]
      : []));
    db.postTarget.count.mockResolvedValue(1); // one LinkedIn post already today, limit 2
    const enqueue = vi.fn(async (_id: string, _userId: string) => {});
    await claimDueTargets(now, enqueue);
    expect(enqueue.mock.calls.map((c) => c[0])).toEqual(['l1', 'tg']);
  });

  it('fails targets stuck in PROCESSING (crashed worker) instead of re-sending them', async () => {
    db.postTarget.findMany.mockImplementation(async (args: any) => (args?.where?.status === 'PROCESSING' ? [{ id: 'stuck', postId: 'post-1' }] : []));
    await claimDueTargets(now, vi.fn());
    expect(db.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'stuck', status: 'PROCESSING' }, data: expect.objectContaining({ status: 'FAILED' }) }));
  });
});

describe('retry / cancel', () => {
  it('retries only FAILED or MISSED targets that never went live', async () => {
    db.postTarget.findFirst.mockResolvedValue(target({ status: 'PUBLISHED', externalId: '1' }));
    await expect(retryTarget('t1', 'u1')).rejects.toMatchObject({ status: 409 });
    db.postTarget.findFirst.mockResolvedValue(target({ status: 'FAILED' }));
    db.postTarget.findUnique.mockResolvedValue(target({ status: 'SCHEDULED' }));
    expect((await retryTarget('t1', 'u1')).status).toBe('SCHEDULED');
    expect(db.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 't1', status: { in: ['FAILED', 'MISSED'] }, externalId: null } }));
  });

  describe('when the connection was disconnected', () => {
    const conn = (id: string, status = 'ACTIVE') => ({ id, label: `Label ${id}`, status });
    beforeEach(() => {
      db.postTarget.findFirst.mockResolvedValue(target({ status: 'FAILED', connectionId: null, connection: null }));
      db.postTarget.findUnique.mockResolvedValue(target({ status: 'SCHEDULED', connectionId: 'new' }));
    });

    it('uses the only connection the user has now', async () => {
      db.platformConnection.findMany.mockResolvedValue([conn('new'), conn('broken', 'ERROR')]);
      await retryTarget('t1', 'u1');
      expect(db.platformConnection.findMany.mock.calls[0][0].where).toEqual({ userId: 'u1', platform: 'TELEGRAM' });
      expect(db.postTarget.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'SCHEDULED', connectionId: 'new' });
    });

    it('says so at once when nothing usable is connected, and queues nothing', async () => {
      db.platformConnection.findMany.mockResolvedValue([]);
      await expect(retryTarget('t1', 'u1')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/No Telegram account connected/) });
      db.platformConnection.findMany.mockResolvedValue([conn('broken', 'ERROR')]);
      await expect(retryTarget('t1', 'u1')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/needs a fix/) });
      expect(db.postTarget.updateMany).not.toHaveBeenCalled();
    });

    it('asks which one when there are several, then uses the pick', async () => {
      db.platformConnection.findMany.mockResolvedValue([conn('a'), conn('b')]);
      const asked = await dispatch(platformsRouter, 'POST', '/targets/t1/retry');
      expect(asked.status).toBe(409);
      expect(asked.body.choices).toEqual([{ id: 'a', label: 'Label a' }, { id: 'b', label: 'Label b' }]);
      expect(db.postTarget.updateMany).not.toHaveBeenCalled();
      expect((await dispatch(platformsRouter, 'POST', '/targets/t1/retry', { connectionId: 'b' })).status).toBe(200);
      expect(db.postTarget.updateMany.mock.calls[0][0].data.connectionId).toBe('b');
      await expect(retryTarget('t1', 'u1', 'someone-elses')).rejects.toMatchObject({ status: 404 });
    });

    it('never picks a connection this post already goes to', async () => {
      db.platformConnection.findMany.mockResolvedValue([conn('a')]);
      db.postTarget.findMany.mockResolvedValue([{ connectionId: 'a' }]);
      await expect(retryTarget('t1', 'u1')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already goes to/) });
    });
  });

  it('keeps a connection that still exists', async () => {
    db.postTarget.findFirst.mockResolvedValue(target({ status: 'FAILED' }));
    db.postTarget.findUnique.mockResolvedValue(target({ status: 'SCHEDULED' }));
    await retryTarget('t1', 'u1', 'other');
    expect(db.postTarget.updateMany.mock.calls[0][0].data).not.toHaveProperty('connectionId');
    expect(db.platformConnection.findMany).not.toHaveBeenCalled();
  });

  it('cancels only DRAFT or SCHEDULED targets, and scopes by user', async () => {
    db.postTarget.findFirst.mockResolvedValue(null);
    await expect(cancelTarget('t1', 'intruder')).rejects.toMatchObject({ status: 404 });
    db.postTarget.findFirst.mockResolvedValue(target({ status: 'PROCESSING' }));
    db.postTarget.updateMany.mockResolvedValue({ count: 0 });
    await expect(cancelTarget('t1', 'u1')).rejects.toMatchObject({ status: 409 });
  });
});

describe('connections', () => {
  it('a failed live test saves nothing and names the field', async () => {
    fakes.test.mockResolvedValue({ ok: false, field: 'chatId', error: 'The bot cannot see this chat.' });
    await expect(createConnection('u1', 'TELEGRAM', { botToken: '1:abc', chatId: '@x' })).rejects.toMatchObject({ status: 400, field: 'chatId' });
    expect(db.platformConnection.create).not.toHaveBeenCalled();
  });

  it('saves encrypted credentials and returns only a masked hint', async () => {
    fakes.test.mockResolvedValue({ ok: true, label: 'Acme updates', config: { chatUsername: 'acme' } });
    db.platformConnection.create.mockImplementation(async ({ data }: any) => ({ ...data, lastError: null }));
    const saved = await createConnection('u1', 'TELEGRAM', { botToken: '123456:SECRETtokenValue9z1f', chatId: '@acme' });
    const stored = db.platformConnection.create.mock.calls[0][0].data;
    expect(stored.secret).not.toContain('SECRETtokenValue');
    expect(JSON.stringify(saved)).not.toContain('SECRETtokenValue');
    expect(saved).toMatchObject({ label: 'Acme updates', secretHint: '••••9z1f', config: { chatId: '@acme', chatUsername: 'acme' } });
  });

  it('deleting a connection cancels its unsent targets only', async () => {
    db.platformConnection.findFirst.mockResolvedValue({ id: 'conn-1' });
    db.postTarget.findMany.mockResolvedValue([{ postId: 'post-1' }]);
    db.postTarget.updateMany.mockResolvedValue({ count: 2 });
    const result = await deleteConnection('u1', 'conn-1');
    expect(result).toEqual({ deleted: true, cancelledTargets: 2 });
    expect(db.postTarget.updateMany).toHaveBeenCalledWith({ where: { connectionId: 'conn-1', status: { in: ['DRAFT', 'SCHEDULED'] } }, data: expect.objectContaining({ status: 'CANCELLED', lastError: 'Connection removed' }) });
  });
});

function dispatch(router: any, method: string, url: string, body: Record<string, unknown> = {}) {
  return new Promise<{ status: number; body?: any }>((resolve) => {
    const token = jwt.sign({ userId: 'u1' }, JWT_SECRET);
    const req = { method, url, originalUrl: url, headers: { authorization: `Bearer ${token}` }, query: {}, cookies: {}, body, get: () => 'localhost', protocol: 'http' } as any;
    const result = { status: 200, body: undefined as any };
    const res = {
      status(value: number) { result.status = value; return this; },
      json(value: any) { result.body = JSON.parse(JSON.stringify(value)); resolve(result); return this; },
      sendStatus(value: number) { result.status = value; resolve(result); return this; },
    } as any;
    router.handle(req, res, () => resolve({ status: 404 }));
  });
}

describe('scheduler routes (multi-platform)', () => {
  beforeEach(() => {
    db.$transaction.mockImplementation(async (fn: any) => fn(db));
    db.scheduledPost.create.mockImplementation(async ({ data }: any) => ({ id: 'post-9', ...data }));
    db.scheduledPost.findUnique.mockResolvedValue({ ...post, id: 'post-9', targets: [{ ...target({ status: 'SCHEDULED', platform: 'LINKEDIN', connectionId: null, connection: null }) }] });
    db.platformConnection.findMany.mockResolvedValue([]);
  });

  it('POST without targets creates one LinkedIn target (older clients keep working)', async () => {
    const res = await dispatch(schedulerRouter, 'POST', '/', { title: 'T', content: 'Hello', scheduledTime: now.toISOString(), status: 'SCHEDULED' });
    expect(res.status).toBe(201);
    expect(db.postTarget.create).toHaveBeenCalledWith({ data: expect.objectContaining({ postId: 'post-9', platform: 'LINKEDIN', connectionId: null, status: 'SCHEDULED' }) });
    expect(res.body.targets[0]).toMatchObject({ platform: 'LINKEDIN', status: 'SCHEDULED' });
  });

  it('POST with another user\'s connection is refused', async () => {
    db.platformConnection.findMany.mockResolvedValue([]); // not owned by u1
    const res = await dispatch(schedulerRouter, 'POST', '/', { title: 'T', content: 'Hello', scheduledTime: now.toISOString(), status: 'SCHEDULED', targets: [{ platform: 'TELEGRAM', connectionId: 'someone-elses' }] });
    expect(res.status).toBe(404);
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
  });

  it('POST with an empty targets list is refused instead of defaulting to LinkedIn', async () => {
    const res = await dispatch(schedulerRouter, 'POST', '/', { title: 'T', content: 'Hello', scheduledTime: now.toISOString(), status: 'SCHEDULED', targets: [] });
    expect(res.status).toBe(400);
  });

  it('PUT returns 409 when a published destination would change', async () => {
    db.scheduledPost.findFirst.mockResolvedValue({ ...post, status: 'PARTIAL', scheduledTime: now, targets: [target({ status: 'PUBLISHED', platform: 'LINKEDIN', connectionId: null, externalId: 'urn:1' })] });
    db.postTarget.findMany.mockResolvedValue([target({ status: 'PUBLISHED', platform: 'LINKEDIN', connectionId: null, externalId: 'urn:1' })]);
    db.scheduledPost.update.mockResolvedValue({});
    const res = await dispatch(schedulerRouter, 'PUT', '/post-1', { targets: [{ platform: 'LINKEDIN', contentOverride: 'changed', scheduledTime: now.toISOString() }] });
    expect(res.status).toBe(409);
  });

  describe('several pictures', () => {
    const pics = ['/uploads/u1/a.jpg', '/uploads/u1/b.jpg'];
    const save = (extra: Record<string, unknown>) => dispatch(schedulerRouter, 'POST', '/', { title: 'T', content: 'Hello', mediaType: 'IMAGE', scheduledTime: now.toISOString(), status: 'SCHEDULED', ...extra });

    it('keeps the order, repeats the first as imageUrl, and saves how LinkedIn shows them', async () => {
      const res = await save({ imageUrls: pics, targets: [{ platform: 'LINKEDIN', mediaLayout: 'GRID' }] });
      expect(res.status).toBe(201);
      expect(db.scheduledPost.create).toHaveBeenCalledWith({ data: expect.objectContaining({ imageUrl: pics[0], imageUrls: pics, mediaType: 'IMAGE' }) });
      expect(db.postTarget.create).toHaveBeenCalledWith({ data: expect.objectContaining({ platform: 'LINKEDIN', mediaLayout: 'GRID' }) });
    });

    it('refuses too many, other people\'s files, PDFs and unknown layouts', async () => {
      for (const extra of [{ imageUrls: Array(11).fill(pics[0]) }, { imageUrls: [pics[0], '/uploads/u2/b.jpg'] }, { imageUrls: [pics[0], '/uploads/u1/b.pdf'] }, { imageUrls: 'x' }, { imageUrls: pics, targets: [{ platform: 'LINKEDIN', mediaLayout: 'WALL' }] }]) {
        expect((await save(extra)).status).toBe(400);
      }
      expect(db.scheduledPost.create).not.toHaveBeenCalled();
    });

    it('a list of one is an ordinary image, and an older client replacing the image drops the slides', async () => {
      await save({ imageUrls: [pics[0]] });
      expect(db.scheduledPost.create).toHaveBeenCalledWith({ data: expect.objectContaining({ imageUrl: pics[0], imageUrls: [] }) });
      db.scheduledPost.findFirst.mockResolvedValue({ ...post, status: 'DRAFT', scheduledTime: now, targets: [] });
      await dispatch(schedulerRouter, 'PUT', '/post-1', { imageUrl: '/uploads/u1/c.jpg' });
      expect(db.scheduledPost.update).toHaveBeenLastCalledWith({ where: { id: 'post-1' }, data: expect.objectContaining({ imageUrl: '/uploads/u1/c.jpg', imageUrls: [] }) });
      await dispatch(schedulerRouter, 'PUT', '/post-1', { title: 'New title' });
      expect(db.scheduledPost.update.mock.lastCall![0].data.imageUrls).toBeUndefined();
    });
  });

  it('GET includes each post\'s targets', async () => {
    db.scheduledPost.findMany.mockResolvedValue([{ ...post, targets: [target({ status: 'SCHEDULED', connection: { label: 'Acme' } })] }]);
    const res = await dispatch(schedulerRouter, 'GET', '/');
    expect(res.body[0].targets[0]).toMatchObject({ platform: 'TELEGRAM', connectionLabel: 'Acme', status: 'SCHEDULED' });
    expect(JSON.stringify(res.body)).not.toContain(connection.secret);
  });
});

describe('platforms routes', () => {
  it('GET /api/platforms never includes secrets', async () => {
    db.platformConnection.findMany.mockResolvedValue([{ ...connection, platform: 'TELEGRAM', secretHint: '••••1abc', status: 'ACTIVE', lastError: null, lastCheckedAt: null }]);
    const res = await dispatch(platformsRouter, 'GET', '/');
    expect(res.status).toBe(200);
    const json = JSON.stringify(res.body);
    expect(json).not.toContain(connection.secret);
    expect(json).not.toContain('1:abc');
    const telegram = res.body.platforms.find((p: any) => p.id === 'TELEGRAM');
    expect(telegram).toMatchObject({ connected: true, connections: [{ id: 'conn-1', label: 'Acme', config: { chatId: '@acme' } }] });
    expect(res.body.platforms.find((p: any) => p.id === 'LINKEDIN').connected).toBe(true);
  });

  it('another user\'s connection or target is 404', async () => {
    db.platformConnection.findFirst.mockResolvedValue(null);
    expect((await dispatch(platformsRouter, 'DELETE', '/connections/conn-x')).status).toBe(404);
    db.postTarget.findFirst.mockResolvedValue(null);
    expect((await dispatch(platformsRouter, 'POST', '/targets/t-x/retry')).status).toBe(404);
  });

  it('POST /validate reports per-platform issues', async () => {
    db.platformConnection.findMany.mockResolvedValue([]);
    const res = await dispatch(platformsRouter, 'POST', '/validate', { content: 'a'.repeat(3500), mediaType: 'NONE', targets: [{ platform: 'LINKEDIN' }, { platform: 'TELEGRAM' }] });
    expect(res.status).toBe(200);
    const byPlatform = Object.fromEntries(res.body.results.map((r: any) => [r.platform, r.issues.map((i: any) => i.code)]));
    expect(byPlatform.LINKEDIN).toContain('TOO_LONG');
    expect(byPlatform.TELEGRAM).toEqual(['NOT_CONNECTED']);
  });
});

describe('a failure that may already be live is never re-sent silently', () => {
  const maybeLive = () => target({ status: 'FAILED', lastError: `Telegram sendMessage: the connection was lost before the platform answered. ${POSSIBLY_LIVE_NOTE}` });

  it('a server error on the creating call is marked as possibly live (and not retried)', async () => {
    const http = vi.fn(async () => new Response('{"description":"oops"}', { status: 502 }));
    const error = await requestJson(http as any, 'https://api.example/send', { method: 'POST' }, 'Telegram sendMessage', { safeToRetry: false }).catch((e) => e);
    expect(error).toBeInstanceOf(PlatformError);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain(POSSIBLY_LIVE_NOTE);
    const safe = await requestJson(http as any, 'https://api.example/upload', { method: 'POST' }, 'upload').catch((e) => e);
    expect(safe.retryable).toBe(true);
    expect(safe.message).not.toContain(POSSIBLY_LIVE_NOTE);
  });

  it('a raw network error from outside an adapter is marked too', async () => {
    db.postTarget.findUnique.mockResolvedValue(target());
    fakes.publish.mockRejectedValue(new TypeError('fetch failed'));
    const result = await publishTarget('t1');
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain(POSSIBLY_LIVE_NOTE);
  });

  it('saving or rescheduling the post keeps it as it is (no reset, no delete)', async () => {
    db.$transaction.mockImplementation(async (fn: any) => fn(db));
    db.postTarget.findMany.mockResolvedValue([maybeLive()]);
    await replaceTargets('post-1', [{ platform: 'TELEGRAM', connectionId: 'conn-1', contentOverride: null, scheduledTime: new Date(now.getTime() + 3600_000) }], 'SCHEDULED');
    expect(db.postTarget.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 't1' }) }));
    expect(db.postTarget.create).not.toHaveBeenCalled();
    await replaceTargets('post-1', [{ platform: 'LINKEDIN', connectionId: null, contentOverride: null, scheduledTime: now }], 'SCHEDULED');
    expect(db.postTarget.deleteMany).not.toHaveBeenCalled();
  });

  it('a plain failure (e.g. bad token) is rescheduled normally by saving', async () => {
    db.$transaction.mockImplementation(async (fn: any) => fn(db));
    db.postTarget.findMany.mockResolvedValue([target({ status: 'FAILED', lastError: 'Telegram rejected this bot token.' })]);
    await replaceTargets('post-1', [{ platform: 'TELEGRAM', connectionId: 'conn-1', contentOverride: null, scheduledTime: now }], 'SCHEDULED');
    expect(db.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 't1' }), data: expect.objectContaining({ status: 'SCHEDULED', attempts: 0 }) }));
  });

  it('"Publish now" without a selection skips it; selecting it explicitly sends it', async () => {
    db.scheduledPost.findFirst.mockResolvedValue({ id: 'post-1' });
    const fresh = target({ id: 't2', status: 'DRAFT', lastError: null });
    db.postTarget.findMany.mockResolvedValueOnce([maybeLive(), fresh]).mockResolvedValue([]);
    const enqueue = vi.fn(async () => {});
    await publishNow('post-1', 'u1', undefined, enqueue);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith('t2', 'u1');

    enqueue.mockClear();
    db.postTarget.findMany.mockResolvedValueOnce([maybeLive()]).mockResolvedValue([]);
    await publishNow('post-1', 'u1', ['t1'], enqueue);
    expect(enqueue).toHaveBeenCalledWith('t1', 'u1');
  });

  it('"Publish now" with only possibly-live failures is a 409, not a re-send', async () => {
    db.scheduledPost.findFirst.mockResolvedValue({ id: 'post-1' });
    db.postTarget.findMany.mockResolvedValueOnce([maybeLive()]);
    await expect(publishNow('post-1', 'u1', undefined, vi.fn())).rejects.toMatchObject({ status: 409 });
  });
});

describe('ownership on every multi-platform route', () => {
  it('another user\'s post, target or connection is 404 everywhere', async () => {
    db.scheduledPost.findFirst.mockResolvedValue(null);
    expect((await dispatch(platformsRouter, 'POST', '/posts/p-x/publish-now')).status).toBe(404);
    expect((await dispatch(schedulerRouter, 'PUT', '/p-x', { title: 'x' })).status).toBe(404);
    db.postTarget.findFirst.mockResolvedValue(null);
    expect((await dispatch(platformsRouter, 'POST', '/targets/t-x/cancel')).status).toBe(404);
    db.platformConnection.findFirst.mockResolvedValue(null);
    expect((await dispatch(platformsRouter, 'POST', '/connections/c-x/test')).status).toBe(404);
    // Scoped by user in the query itself, not checked afterwards.
    expect(db.scheduledPost.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u1' }) }));
    expect(db.postTarget.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ post: expect.objectContaining({ userId: 'u1' }) }) }));
    expect(db.platformConnection.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u1' }) }));
  });

  it('routes refuse requests without a valid sign-in', async () => {
    const res = await new Promise<{ status: number }>((resolve) => {
      const req = { method: 'GET', url: '/', originalUrl: '/', headers: {}, query: {}, cookies: {}, body: {}, get: () => 'localhost' } as any;
      const out = { status: 200 };
      const r = {
        status(v: number) { out.status = v; return this; }, json() { resolve(out); return this; },
        sendStatus(v: number) { out.status = v; resolve(out); return this; },
      } as any;
      (platformsRouter as any).handle(req, r, () => resolve({ status: 404 }));
    });
    expect([401, 403]).toContain(res.status);
  });
});

describe('worker crash recovery', () => {
  it('an interrupted PUBLISH_TARGET job fails its target as possibly live, never re-queues it', async () => {
    db.postTarget.findUnique.mockResolvedValue({ postId: 'post-1' });
    expect(await failInterruptedTarget('t1')).toBe(true);
    expect(db.postTarget.updateMany).toHaveBeenCalledWith({
      where: { id: 't1', status: 'PROCESSING', externalId: null },
      data: expect.objectContaining({ status: 'FAILED', lastError: expect.stringContaining(POSSIBLY_LIVE_NOTE) }),
    });
  });
});
