import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  adminActivity: { create: vi.fn() },
  platformApp: { findUnique: vi.fn(), update: vi.fn() },
  platformConnection: { findMany: vi.fn() },
  platformAccessRequest: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock('../db', () => ({ default: db }));

import { signSessionToken } from '../routes/auth';
import { encryptSecret } from '../services/secretBox';
import { accessFor, parseProfile } from '../services/platforms/accessRequests';
import adminRouter from '../routes/adminPlatformAccess';
import platformsRouter from '../routes/platforms';

const META_ID = '1234567890';
const appRow = (platform: string, extra = '{}') => ({ platform, clientId: META_ID, secretEnc: encryptSecret('the-secret', `platform-app:${platform}`), extra });
const request = (extra = {}) => ({ id: 'r1', userId: 'u1', platform: 'FACEBOOK', handle: '100050526406630', status: 'PENDING', requestedAt: new Date(), invitedAt: null, ...extra });

function call(router: any, method: string, url: string, userId?: string, body: any = {}) {
  return new Promise<{ status: number; body?: any }>((resolve) => {
    const headers = userId ? { authorization: `Bearer ${signSessionToken({ id: userId, sessionVersion: 0 })}` } : {};
    const result: { status: number; body?: any } = { status: 200 };
    const res = {
      status(v: number) { result.status = v; return this; },
      json(v: any) { result.body = JSON.parse(JSON.stringify(v)); resolve(result); return this; },
      sendStatus(v: number) { result.status = v; resolve(result); return this; }, setHeader() { return this; },
    };
    router.handle({ method, url, originalUrl: url, headers, query: {}, cookies: {}, body, get: () => 'api.test', protocol: 'https' }, res, () => resolve({ status: 404 }));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  process.env.ADMIN_EMAILS = 'boss@example.test';
  delete process.env.META_APP_ID; delete process.env.INSTAGRAM_APP_ID;
  db.user.findUnique.mockImplementation(async ({ where }: any) => ({ sessionVersion: 0, disabledAt: null, email: where.id === 'admin' ? 'boss@example.test' : 'user@example.test' }));
  db.platformApp.findUnique.mockImplementation(async ({ where }: any) => (where.platform === 'META' ? appRow('META') : null));
  db.platformConnection.findMany.mockResolvedValue([]);
  db.platformAccessRequest.findUnique.mockResolvedValue(null);
  db.platformAccessRequest.findMany.mockResolvedValue([]);
  db.platformAccessRequest.upsert.mockImplementation(async ({ create }: any) => request(create));
  db.platformAccessRequest.updateMany.mockResolvedValue({ count: 1 });
  db.adminActivity.create.mockResolvedValue({});
});

describe('parseProfile', () => {
  it.each([
    ['https://www.facebook.com/profile.php?id=100050526406630', '100050526406630'],
    ['facebook.com/profile.php?id=100050526406630&sk=about', '100050526406630'],
    ['https://m.facebook.com/roshan.ara/?mibextid=abc', 'roshan.ara'],
    ['https://www.facebook.com/people/Roshan-Ara/100050526406630/', '100050526406630'],
    ['100050526406630', '100050526406630'],
    ['@roshan.ara', 'roshan.ara'],
  ])('Facebook: %s', (raw, id) => expect(parseProfile('FACEBOOK', raw)).toBe(id));

  it.each([['https://www.instagram.com/Acme.Co/?hl=en', 'acme.co'], ['@Acme_1', 'acme_1']])('Instagram: %s', (raw, id) => expect(parseProfile('INSTAGRAM', raw)).toBe(id));

  it.each([
    '', undefined, 'https://www.facebook.com/share/1AbC/', 'https://www.facebook.com/me', 'https://www.facebook.com/', 'https://facebook.com.evil.test/someone',
    'https://evil.test/facebook.com/someone', 'javascript:alert(1)', 'Roshan Ara', 'https://www.facebook.com/groups/123456', 'https://www.facebook.com/a%2f..%2fb',
  ])('refuses %s', (raw) => expect(() => parseProfile('FACEBOOK', raw)).toThrow());
});

describe('who has to be invited', () => {
  it('nobody when they are an admin, already signed in, or the app is open to everyone', async () => {
    const ctx = { isAdmin: false, connections: [] };
    expect(await accessFor('u1', 'FACEBOOK', ctx)).toMatchObject({ status: 'NONE' });
    expect(await accessFor('u1', 'FACEBOOK', { ...ctx, isAdmin: true })).toBeNull();
    expect(await accessFor('u1', 'FACEBOOK', { ...ctx, connections: [{ config: { mode: 'oauth', pageId: '1' } }] })).toBeNull();
    expect(await accessFor('u1', 'FACEBOOK', { ...ctx, connections: [{ config: { pageId: '1' } }] })).not.toBeNull();
    expect(await accessFor('u1', 'INSTAGRAM', ctx)).toBeNull(); // not set up
    expect(await accessFor('u1', 'X', ctx)).toBeNull();
    db.platformApp.findUnique.mockResolvedValue(appRow('META', '{"openToAll":"yes"}'));
    expect(await accessFor('u1', 'FACEBOOK', ctx)).toBeNull();
  });
});

describe('asking to connect', () => {
  it('saves the ID for the signed-in user only', async () => {
    const res = await call(platformsRouter, 'POST', '/access/facebook', 'u1', { profile: 'facebook.com/profile.php?id=100050526406630', userId: 'someone-else' });
    expect(res.status).toBe(201);
    expect(res.body.access).toMatchObject({ status: 'PENDING', handle: '100050526406630', profileUrl: 'https://www.facebook.com/100050526406630' });
    expect(db.platformAccessRequest.upsert.mock.calls[0][0].create).toMatchObject({ userId: 'u1', platform: 'FACEBOOK' });
    expect(db.adminActivity.create).toHaveBeenCalledTimes(1);
  });

  it('sending the same ID again does not undo an invitation', async () => {
    db.platformAccessRequest.findUnique.mockResolvedValue(request({ status: 'INVITED' }));
    const res = await call(platformsRouter, 'POST', '/access/facebook', 'u1', { profile: '100050526406630' });
    expect(res.body.access.status).toBe('INVITED');
    expect(db.platformAccessRequest.upsert).not.toHaveBeenCalled();
  });

  it('answers a bad link with a field error, and needs a sign-in', async () => {
    expect(await call(platformsRouter, 'POST', '/access/facebook', 'u1', { profile: 'hello there' })).toMatchObject({ status: 400, body: { field: 'profile' } });
    expect((await call(platformsRouter, 'POST', '/access/telegram', 'u1', { profile: 'x' })).status).toBe(400);
    expect((await call(platformsRouter, 'POST', '/access/facebook')).status).toBe(401);
  });
});

describe('/api/admin/platform-access', () => {
  it('is admin only', async () => {
    expect((await call(adminRouter, 'GET', '/', 'u1')).status).toBe(403);
    expect((await call(adminRouter, 'PATCH', '/r1', 'u1', { status: 'INVITED' })).status).toBe(403);
    expect(db.platformAccessRequest.updateMany).not.toHaveBeenCalled();
  });

  it('lists people with the link to the app’s roles page, and never a secret', async () => {
    db.platformAccessRequest.findMany.mockResolvedValue([
      { ...request(), user: { id: 'u1', name: 'Roshan', email: 'r@example.test', platformConnections: [] } },
      { ...request({ id: 'r2', userId: 'u2', status: 'INVITED' }), user: { id: 'u2', name: 'A', email: 'a@example.test', platformConnections: [{ platform: 'FACEBOOK', publicConfig: '{"mode":"oauth"}' }] } },
    ]);
    const res = await call(adminRouter, 'GET', '/', 'admin');
    expect(res.body.apps).toEqual([{ platform: 'FACEBOOK', inviteOnly: true, canOpen: true, rolesUrl: `https://developers.facebook.com/apps/${META_ID}/roles/roles/` }]);
    expect(res.body.requests.map((r: any) => r.connected)).toEqual([false, true]);
    expect(JSON.stringify(res.body)).not.toContain('the-secret');
    expect(JSON.stringify(res.body)).not.toContain('publicConfig');
  });

  it('refuses to mark someone invited when they changed their ID meanwhile', async () => {
    db.platformAccessRequest.findUnique.mockResolvedValue(request({ handle: 'new.name' }));
    db.platformAccessRequest.updateMany.mockResolvedValue({ count: 0 });
    const res = await call(adminRouter, 'PATCH', '/r1', 'admin', { status: 'INVITED', handle: '100050526406630' });
    expect(res.status).toBe(409);
    expect(db.adminActivity.create).not.toHaveBeenCalled();
  });

  it('opens a platform to everyone', async () => {
    db.platformApp.update.mockResolvedValue({});
    expect((await call(adminRouter, 'PUT', '/mode', 'admin', { platform: 'FACEBOOK', open: true })).status).toBe(200);
    expect(JSON.parse(db.platformApp.update.mock.calls[0][0].data.extra)).toEqual({ openToAll: 'yes' });
    expect((await call(adminRouter, 'PUT', '/mode', 'admin', { platform: 'INSTAGRAM', open: true })).status).toBe(400);
  });
});
