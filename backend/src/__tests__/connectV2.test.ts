import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { createHash } from 'crypto';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  platformApp: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  platformConnection: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  postTarget: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
  platformAccessRequest: { findUnique: vi.fn() },
}));
vi.mock('../db', () => ({ default: db }));

import { signSessionToken } from '../routes/auth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';
import { encryptSecret, decryptSecret } from '../services/secretBox';
import { codeChallengeS256, createCodeVerifier, signConnectState, verifyConnectState } from '../services/platforms/oauth/state';
import { createInstagramOAuth } from '../services/platforms/oauth/instagram';
import { createFacebookOAuth } from '../services/platforms/oauth/facebook';
import { createXOAuth, refreshXToken } from '../services/platforms/oauth/x';
import { freshCredentials } from '../services/platforms/oauth/credentialRefresh';
import { completeConnect, setOAuthProvidersForTests, buildOAuthProviders, startConnect } from '../services/platforms/oauth/connectService';
import { connectResultUrl } from '../services/platforms/oauth/urls';
import { checkBotCanPost, normalizeTelegramChat } from '../services/platforms/adapters/telegram';
import { createInstagramPublisher } from '../services/platforms/adapters/instagram';
import { isDiscordWebhookUrl } from '../services/platforms/adapters/discord';
import { getPlatformApp, listPlatformAppsForAdmin, savePlatformApp, redirectUrisFor } from '../services/platforms/platformApps';
import { saveOAuthConnections, createSharedTelegramConnection } from '../services/platforms/connections';
import { resetTelegramOwnershipForTests, telegramVerifyCode } from '../services/platforms/telegramOwnership';
import adminPlatformAppsRouter, { setAdminPlatformAppsHttpForTests } from '../routes/adminPlatformApps';
import platformsRouter from '../routes/platforms';
import type { ResolvedApp } from '../services/platforms/platformApps';

// ── helpers ────────────────────────────────────────────────────────────────────────────────

type Route = { match: (url: string, init?: RequestInit) => boolean; status?: number; body: unknown };
interface Call { url: string; init?: RequestInit }

/** Fake HTTP client: first matching route answers; every call is recorded. */
function fakeHttp(routes: Route[]) {
  const calls: Call[] = [];
  const http = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const route = routes.find((r) => r.match(url, init));
    if (!route) return new Response(JSON.stringify({ error: { message: `no fake for ${url}` } }), { status: 404 });
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200 });
  };
  return { http, calls };
}

const meta: ResolvedApp = { platform: 'META', clientId: '1234567890', secret: 'meta-secret', extra: {}, source: 'db' };
const igApp: ResolvedApp = { platform: 'INSTAGRAM', clientId: '9876543210', secret: 'ig-secret', extra: {}, source: 'db' };
const xApp: ResolvedApp = { platform: 'X', clientId: 'x-client-id-123', secret: 'x-secret', extra: {}, source: 'db' };

function appRow(platform: string, clientId: string | null, secret: string, extra = '{}') {
  return { id: `app-${platform}`, platform, clientId, secretEnc: encryptSecret(secret, `platform-app:${platform}`), extra, updatedAt: new Date('2026-12-01'), updatedBy: 'admin' };
}

function routeCall(router: any, opts: { method: string; url: string; body?: any; userId?: string; query?: Record<string, string>; cookieUser?: string }) {
  return new Promise<{ status: number; body?: any; location?: string }>((resolve) => {
    const cookies: Record<string, string> = {};
    const headers: Record<string, string> = {};
    if (opts.userId) headers.authorization = `Bearer ${signSessionToken({ id: opts.userId, sessionVersion: 0 })}`;
    if (opts.cookieUser) cookies[AUTH_COOKIE_NAME] = signSessionToken({ id: opts.cookieUser, sessionVersion: 0 });
    const [path, qs] = opts.url.split('?');
    const query = opts.query || Object.fromEntries(new URLSearchParams(qs || ''));
    const req = { method: opts.method, url: opts.url, originalUrl: opts.url, path, headers, query, cookies, body: opts.body || {}, get: () => 'api.test', protocol: 'https' } as any;
    const result: { status: number; body?: any; location?: string } = { status: 200 };
    const res = {
      status(v: number) { result.status = v; return this; },
      json(v: any) { result.body = JSON.parse(JSON.stringify(v)); resolve(result); return this; },
      sendStatus(v: number) { result.status = v; resolve(result); return this; },
      redirect(url: string) { result.status = 302; result.location = url; resolve(result); return this; },
      setHeader() { return this; },
    } as any;
    router.handle(req, res, () => resolve({ status: 404 }));
  });
}

const ENV_KEYS = ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET', 'META_APP_ID', 'META_APP_SECRET', 'X_CLIENT_ID', 'X_CLIENT_SECRET', 'TELEGRAM_BOT_TOKEN', 'INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'PUBLIC_BASE_URL', 'ADMIN_EMAILS', 'FRONTEND_APP_URL'];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  process.env.PUBLIC_BASE_URL = 'https://go4.test/linkedin-api';
  process.env.FRONTEND_APP_URL = 'https://go4.test/linkedin/';
  db.platformApp.findUnique.mockResolvedValue(null);
  db.platformApp.findMany.mockResolvedValue([]);
  db.platformConnection.findMany.mockResolvedValue([]);
  db.user.findUnique.mockResolvedValue({ sessionVersion: 0, disabledAt: null, email: 'user@example.test' });
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  setOAuthProvidersForTests(null);
  setAdminPlatformAppsHttpForTests(null);
});

// ── OAuth state + PKCE ─────────────────────────────────────────────────────────────────────

describe('connect state and PKCE', () => {
  it('round-trips user, provider and the PKCE verifier; the verifier is not readable in the token', () => {
    const verifier = createCodeVerifier();
    const token = signConnectState({ userId: 'u1', provider: 'X', verifier });
    expect(token).not.toContain(verifier);
    expect(Buffer.from(token.split('.')[1], 'base64url').toString()).not.toContain(verifier);
    expect(verifyConnectState(token, 'X')).toEqual({ userId: 'u1', provider: 'X', verifier });
  });

  it('a state minted for one provider is refused by another', () => {
    const token = signConnectState({ userId: 'u1', provider: 'INSTAGRAM' });
    expect(() => verifyConnectState(token, 'FACEBOOK')).toThrow();
    expect(() => verifyConnectState('garbage', 'INSTAGRAM')).toThrow();
  });

  it('verifier is RFC 7636 shaped and the challenge is base64url(sha256(verifier))', () => {
    const verifier = createCodeVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(codeChallengeS256(verifier)).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(codeChallengeS256(verifier)).not.toContain('=');
  });
});

// ── Providers ──────────────────────────────────────────────────────────────────────────────

describe('Instagram login provider', () => {
  it('authorize URL asks for the Instagram business scopes with the Instagram app id', () => {
    const url = new URL(createInstagramOAuth(fakeHttp([]).http).authorizeUrl(igApp, { redirectUri: 'https://cb', state: 's' }));
    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('9876543210');
    expect(url.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_content_publish');
    expect(url.searchParams.get('response_type')).toBe('code');
  });

  it('exchanges code → short-lived (data-wrapped) → long-lived token and saves the account', async () => {
    const { http, calls } = fakeHttp([
      { match: (u) => u === 'https://api.instagram.com/oauth/access_token', body: { data: [{ access_token: 'short', user_id: '1789', permissions: 'instagram_business_basic' }] } },
      { match: (u) => u.includes('ig_exchange_token'), body: { access_token: 'long-token', token_type: 'bearer', expires_in: 5184000 } },
      { match: (u) => u.includes('/me?'), body: { user_id: '1789', username: 'acme', account_type: 'BUSINESS' } },
    ]);
    const drafts = await createInstagramOAuth(http).exchange(igApp, { code: 'abc', redirectUri: 'https://cb' });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ label: '@acme', creds: { accessToken: 'long-token' }, config: { mode: 'instagram_login', igUserId: '1789' }, identityKey: 'igUserId' });
    expect(Date.parse(drafts[0].creds.expiresAt) - Date.now()).toBeGreaterThan(59 * 24 * 3600_000);
    const form = calls[0].init!.body as URLSearchParams;
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('client_secret')).toBe('ig-secret');
    expect(calls[1].url).toContain('client_secret=ig-secret');
  });

  it('accepts the flat (older) token shape too', async () => {
    const { http } = fakeHttp([
      { match: (u) => u.includes('api.instagram.com'), body: { access_token: 'short', user_id: 42 } },
      { match: (u) => u.includes('ig_exchange_token'), body: { access_token: 'long', expires_in: 100 } },
      { match: (u) => u.includes('/me?'), body: { username: 'flat' } },
    ]);
    const [draft] = await createInstagramOAuth(http).exchange(igApp, { code: 'c', redirectUri: 'r' });
    expect(draft.config.igUserId).toBe('42');
  });

  it('a personal Instagram account is refused with not_business', async () => {
    const { http } = fakeHttp([
      { match: (u) => u.includes('api.instagram.com'), body: { access_token: 'short', user_id: 1 } },
      { match: (u) => u.includes('ig_exchange_token'), body: { access_token: 'long' } },
      { match: (u) => u.includes('/me?'), body: { user_id: '1', username: 'me', account_type: 'PERSONAL' } },
    ]);
    await expect(createInstagramOAuth(http).exchange(igApp, { code: 'c', redirectUri: 'r' })).rejects.toMatchObject({ code: 'not_business' });
  });
});

describe('Instagram Unified Login', () => {
  const unified: ResolvedApp = { platform: 'INSTAGRAM', clientId: '1234567890', secret: 'meta-secret', extra: { unifiedConfigId: '555666777' }, source: 'db' };

  it('signs in with the Meta app and the configuration, without scope', () => {
    const url = new URL(createInstagramOAuth(fakeHttp([]).http).authorizeUrl(unified, { redirectUri: 'https://cb', state: 's' }));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: '1234567890', config_id: '555666777', redirect_uri: 'https://cb', response_type: 'code', override_default_response_type: 'true', prompt: 'login', state: 's' });
  });

  it('saves one connection per shared account; a token without an expiry never expires', async () => {
    const { http, calls } = fakeHttp([
      { match: (u) => u.includes('/oauth/access_token'), body: { access_token: 'portfolio-token' } },
      { match: (u) => u.includes('/me/assigned_instagram_accounts') && u.includes('after=2'), body: { data: [{ id: '222' }] } },
      { match: (u) => u.includes('/me/assigned_instagram_accounts'), body: { data: [{ id: '111', username: 'acme' }], paging: { next: 'https://graph.facebook.com/v27.0/me/assigned_instagram_accounts?after=2' } } },
    ]);
    const drafts = await createInstagramOAuth(http).exchange(unified, { code: 'abc', redirectUri: 'https://cb' });
    expect(drafts).toEqual([
      { label: '@acme', creds: { accessToken: 'portfolio-token' }, config: { mode: 'instagram_unified', igUserId: '111', username: 'acme' }, identityKey: 'igUserId' },
      { label: 'Instagram 222', creds: { accessToken: 'portfolio-token' }, config: { mode: 'instagram_unified', igUserId: '222' }, identityKey: 'igUserId' },
    ]);
    expect(new URL(calls[0].url).searchParams.get('redirect_uri')).toBe('https://cb');
  });

  it('no shared account is explained, not a generic failure', async () => {
    const { http } = fakeHttp([{ match: (u) => u.includes('/oauth/access_token'), body: { access_token: 't', expires_in: 100 } }, { match: (u) => u.includes('assigned'), body: { data: [] } }]);
    await expect(createInstagramOAuth(http).exchange(unified, { code: 'c', redirectUri: 'r' })).rejects.toMatchObject({ code: 'no_instagram' });
  });

  it('posts and checks through the account ID on graph.facebook.com', async () => {
    const { http, calls } = fakeHttp([
      { match: (u) => u.endsWith('/111/media'), body: { id: 'c1' } },
      { match: (u) => u.includes('/c1?'), body: { status_code: 'FINISHED' } },
      { match: (u) => u.endsWith('/111/media_publish'), body: { id: 'p1' } },
      { match: (u) => u.includes('/p1?'), body: { permalink: 'https://www.instagram.com/p/x/' } },
      { match: (u) => u.includes('/111?fields=id,username'), body: { id: '111', username: 'acme' } },
    ]);
    const publisher = createInstagramPublisher(http);
    const config = { mode: 'instagram_unified', igUserId: '111' };
    expect(await publisher.test({ accessToken: 'tok' }, config)).toMatchObject({ ok: true, label: '@acme' });
    expect(await publisher.publish({ text: 'hi', mediaType: 'IMAGE', publicMediaUrl: 'https://x/y.jpg' } as any, { accessToken: 'tok' }, config)).toEqual({ externalId: 'p1', url: 'https://www.instagram.com/p/x/' });
    expect(calls.every((c) => c.url.startsWith('https://graph.facebook.com/v27.0/'))).toBe(true);
  });

  it('the admin saves only the configuration ID, after the Meta app', async () => {
    await expect(savePlatformApp('INSTAGRAM', { clientId: '555666777' }, 'admin')).rejects.toMatchObject({ status: 400 });
    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => (where.platform === 'META' ? appRow('META', '1234567890', 'meta-secret') : null));
    await expect(savePlatformApp('INSTAGRAM', { clientId: '1234567890' }, 'admin')).rejects.toMatchObject({ field: 'clientId' });
    await savePlatformApp('INSTAGRAM', { clientId: '555666777' }, 'admin');
    expect(db.platformApp.upsert.mock.calls[0][0].create).toMatchObject({ platform: 'INSTAGRAM', clientId: '555666777', secretEnc: null });

    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => (where.platform === 'META' ? appRow('META', '1234567890', 'meta-secret')
      : where.platform === 'INSTAGRAM' ? { platform: 'INSTAGRAM', clientId: '555666777', secretEnc: null, extra: '{"openToAll":"yes"}' } : null));
    expect(await getPlatformApp('INSTAGRAM')).toEqual({ platform: 'INSTAGRAM', clientId: '1234567890', secret: 'meta-secret', extra: { openToAll: 'yes', unifiedConfigId: '555666777' }, source: 'db' });
  });
});

describe('Facebook Pages provider', () => {
  it('uses scope by default and config_id when the admin saved a Login for Business configuration', () => {
    const provider = createFacebookOAuth(fakeHttp([]).http);
    const plain = new URL(provider.authorizeUrl(meta, { redirectUri: 'https://cb', state: 's' }));
    expect(plain.searchParams.get('scope')).toContain('pages_manage_posts');
    expect(plain.searchParams.get('config_id')).toBeNull();
    const business = new URL(provider.authorizeUrl({ ...meta, extra: { facebookConfigId: '555' } }, { redirectUri: 'https://cb', state: 's' }));
    expect(business.searchParams.get('config_id')).toBe('555');
    expect(business.searchParams.get('scope')).toBeNull();
  });

  it('creates one connection per Page the user can post to', async () => {
    const { http, calls } = fakeHttp([
      { match: (u) => u.includes('fb_exchange_token'), body: { access_token: 'long-user' } },
      { match: (u) => u.includes('/oauth/access_token'), body: { access_token: 'short-user' } },
      { match: (u) => u.includes('/me/accounts'), body: { data: [
        { id: '111', name: 'Acme', access_token: 'page-111', tasks: ['CREATE_CONTENT', 'MODERATE'] },
        { id: '222', name: 'Beta', access_token: 'page-222', tasks: ['MANAGE'] },
        { id: '333', name: 'Analyst only', access_token: 'page-333', tasks: ['ANALYZE'] },
      ] } },
    ]);
    const drafts = await createFacebookOAuth(http).exchange(meta, { code: 'c', redirectUri: 'https://cb' });
    expect(drafts.map((d) => d.config.pageId)).toEqual(['111', '222']);
    expect(drafts[0]).toMatchObject({ label: 'Acme', creds: { pageAccessToken: 'page-111' }, identityKey: 'pageId' });
    expect(calls.find((c) => c.url.includes('/me/accounts'))!.url).toContain('access_token=long-user');
  });

  it('no usable Page → no_pages', async () => {
    const { http } = fakeHttp([
      { match: (u) => u.includes('/oauth/access_token'), body: { access_token: 't' } },
      { match: (u) => u.includes('/me/accounts'), body: { data: [] } },
    ]);
    await expect(createFacebookOAuth(http).exchange(meta, { code: 'c', redirectUri: 'r' })).rejects.toMatchObject({ code: 'no_pages' });
  });
});

describe('X OAuth 2.0 PKCE provider', () => {
  it('authorize URL carries S256 challenge and the posting + media scopes', () => {
    const url = new URL(createXOAuth(fakeHttp([]).http).authorizeUrl(xApp, { redirectUri: 'https://cb', state: 's', codeChallenge: 'chal' }));
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(url.searchParams.get('code_challenge')).toBe('chal');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')!.split(' ')).toEqual(expect.arrayContaining(['tweet.write', 'media.write', 'offline.access']));
  });

  it('token call sends the verifier with Basic auth; saves access + refresh token', async () => {
    const { http, calls } = fakeHttp([
      { match: (u) => u.endsWith('/oauth2/token'), body: { access_token: 'acc', refresh_token: 'ref', expires_in: 7200 } },
      { match: (u) => u.endsWith('/users/me'), body: { data: { id: '42', username: 'acme' } } },
    ]);
    const [draft] = await createXOAuth(http).exchange(xApp, { code: 'c', redirectUri: 'https://cb', codeVerifier: 'ver' });
    expect(draft).toMatchObject({ label: '@acme', creds: { accessToken: 'acc', refreshToken: 'ref' }, config: { mode: 'oauth2', userId: '42' } });
    const tokenCall = calls[0];
    expect((tokenCall.init!.headers as any).Authorization).toBe(`Basic ${Buffer.from('x-client-id-123:x-secret').toString('base64')}`);
    expect((tokenCall.init!.body as URLSearchParams).get('code_verifier')).toBe('ver');
  });

  it('refresh returns the rotated refresh token', async () => {
    const { http, calls } = fakeHttp([{ match: (u) => u.endsWith('/oauth2/token'), body: { access_token: 'acc2', refresh_token: 'ref2', expires_in: 7200 } }]);
    const next = await refreshXToken(http, xApp, 'ref1');
    expect(next).toMatchObject({ accessToken: 'acc2', refreshToken: 'ref2' });
    expect((calls[0].init!.body as URLSearchParams).get('grant_type')).toBe('refresh_token');
    expect((calls[0].init!.body as URLSearchParams).get('refresh_token')).toBe('ref1');
  });
});

describe('credential refresh before publishing', () => {
  const xRow = (expiresInMs: number) => {
    const id = 'conn-x';
    return {
      id, platform: 'X', publicConfig: JSON.stringify({ mode: 'oauth2', userId: '42' }),
      secret: encryptSecret(JSON.stringify({ accessToken: 'old', refreshToken: 'ref1', expiresAt: new Date(Date.now() + expiresInMs).toISOString() }), id),
    };
  };

  it('a valid X token is used as is (no refresh call)', async () => {
    const row = xRow(60 * 60_000);
    db.platformConnection.findUnique.mockResolvedValue(row);
    const { http, calls } = fakeHttp([]);
    expect((await freshCredentials(row, http)).accessToken).toBe('old');
    expect(calls).toHaveLength(0);
  });

  it('an expiring X token is refreshed and the ROTATED refresh token is saved encrypted', async () => {
    const row = xRow(30_000);
    db.platformConnection.findUnique.mockResolvedValue(row);
    db.platformApp.findUnique.mockResolvedValue(appRow('X', 'x-client-id-123', 'x-secret'));
    const { http } = fakeHttp([{ match: (u) => u.endsWith('/oauth2/token'), body: { access_token: 'new', refresh_token: 'ref2', expires_in: 7200 } }]);
    const creds = await freshCredentials(row, http);
    expect(creds).toMatchObject({ accessToken: 'new', refreshToken: 'ref2' });
    const saved = db.platformConnection.update.mock.calls[0][0];
    expect(saved.where).toEqual({ id: 'conn-x' });
    expect(saved.data.secret).not.toContain('ref2');
    expect(JSON.parse(decryptSecret(saved.data.secret, 'conn-x')!)).toMatchObject({ refreshToken: 'ref2', accessToken: 'new' });
  });

  it('a refused X refresh marks the connection for Reconnect', async () => {
    const row = xRow(0);
    db.platformConnection.findUnique.mockResolvedValue(row);
    db.platformApp.findUnique.mockResolvedValue(appRow('X', 'x-client-id-123', 'x-secret'));
    const { http } = fakeHttp([{ match: (u) => u.endsWith('/oauth2/token'), status: 400, body: { error: 'invalid_request', error_description: 'bad refresh' } }]);
    await expect(freshCredentials(row, http)).rejects.toThrow(/Reconnect X/);
    expect(db.platformConnection.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'ERROR' }) }));
  });

  it('pasted (legacy) connections are returned untouched', async () => {
    const row = { id: 'c1', platform: 'TELEGRAM', publicConfig: '{"chatId":"@a"}', secret: encryptSecret(JSON.stringify({ botToken: 't' }), 'c1') };
    expect(await freshCredentials(row, fakeHttp([]).http)).toEqual({ botToken: 't' });
  });
});

// ── Telegram + Discord ─────────────────────────────────────────────────────────────────────

describe('Telegram channel input', () => {
  it.each([
    ['@mychannel', '@mychannel'], ['mychannel', '@mychannel'], ['t.me/mychannel', '@mychannel'],
    ['https://t.me/mychannel', '@mychannel'], ['https://t.me/mychannel/123', '@mychannel'], ['-1001234567890', '-1001234567890'],
  ])('%s → %s', (input, chatId) => {
    expect(normalizeTelegramChat(input)).toEqual({ chatId });
  });

  it('refuses private invite links and junk with a helpful message', () => {
    expect(normalizeTelegramChat('https://t.me/+AbCdEf123')).toMatchObject({ error: expect.stringContaining('Private invite links') });
    expect(normalizeTelegramChat('https://t.me/joinchat/AbC')).toMatchObject({ error: expect.stringContaining('Private invite links') });
    expect(normalizeTelegramChat('my channel!')).toMatchObject({ error: expect.any(String) });
    expect(normalizeTelegramChat('')).toMatchObject({ error: expect.any(String) });
  });
});

describe('Telegram bot rights check', () => {
  const tg = (member: Record<string, unknown>, type = 'channel') => fakeHttp([
    { match: (u) => u.endsWith('/getMe'), body: { ok: true, result: { id: 77, username: 'go4bot' } } },
    { match: (u) => u.includes('/getChat?'), body: { ok: true, result: { id: -100123, type, title: 'Acme News', username: 'acmenews' } } },
    { match: (u) => u.includes('/getChatMember?'), body: { ok: true, result: member } },
  ]).http;

  it('a channel admin with "Post messages" passes', async () => {
    expect(await checkBotCanPost(tg({ status: 'administrator', can_post_messages: true }), 'T', '@acmenews')).toMatchObject({ ok: true, chat: { id: -100123 } });
  });
  it('a channel admin without "Post messages" is told what to turn on', async () => {
    expect(await checkBotCanPost(tg({ status: 'administrator', can_post_messages: false }), 'T', '@acmenews')).toMatchObject({ ok: false, error: expect.stringContaining('Post messages') });
  });
  it('a plain member of a channel must be made admin', async () => {
    expect(await checkBotCanPost(tg({ status: 'member' }), 'T', '@acmenews')).toMatchObject({ ok: false, error: expect.stringContaining('@go4bot') });
  });
  it('a member of a group can post', async () => {
    expect(await checkBotCanPost(tg({ status: 'member' }, 'supergroup'), 'T', '-100123')).toMatchObject({ ok: true });
  });
  it('a chat the bot cannot see', async () => {
    const http = fakeHttp([{ match: (u) => u.endsWith('/getMe'), body: { ok: true, result: { id: 77, username: 'go4bot' } } }]).http;
    expect(await checkBotCanPost(http, 'T', '@nope')).toMatchObject({ ok: false, field: 'chatId' });
  });

  // Shared bot + the updates the bot has received (for the ownership code).
  const tgWithUpdates = (updates: unknown[]) => fakeHttp([
    { match: (u) => u.endsWith('/getMe'), body: { ok: true, result: { id: 77, username: 'go4bot' } } },
    { match: (u) => u.includes('/getChat?'), body: { ok: true, result: { id: -100123, type: 'channel', title: 'Acme News', username: 'acmenews' } } },
    { match: (u) => u.includes('/getChatMember?'), body: { ok: true, result: { status: 'administrator', can_post_messages: true } } },
    { match: (u) => u.includes('/getUpdates?'), body: { ok: true, result: updates } },
  ]).http;

  it('the ownership code is stable per user and differs between users', () => {
    expect(telegramVerifyCode('u1')).toMatch(/^GO4-[A-Z2-9]{8}$/);
    expect(telegramVerifyCode('u1')).toBe(telegramVerifyCode('u1'));
    expect(telegramVerifyCode('u1')).not.toBe(telegramVerifyCode('u2'));
  });

  it('"Use our bot" refuses a channel until the user posted their code there (another customer cannot claim it)', async () => {
    resetTelegramOwnershipForTests();
    db.platformApp.findUnique.mockResolvedValue(appRow('TELEGRAM_BOT', null, '123456:SHAREDTOKENSHAREDTOKENSHAREDTOKEN', '{"botUsername":"go4bot"}'));
    // The code of a DIFFERENT user, and u1's code in a DIFFERENT chat: neither proves u1 controls -100123.
    const http = tgWithUpdates([
      { update_id: 1, channel_post: { chat: { id: -100123 }, text: telegramVerifyCode('someone-else') } },
      { update_id: 2, channel_post: { chat: { id: -100999 }, text: telegramVerifyCode('u1') } },
    ]);
    await expect(createSharedTelegramConnection('u1', '@acmenews', http)).rejects.toMatchObject({ status: 400, field: 'code', message: expect.stringContaining(telegramVerifyCode('u1')) });
    expect(db.platformConnection.create).not.toHaveBeenCalled();
  });

  it('a code pulled by an earlier check is still found later (updates are delivered once)', async () => {
    resetTelegramOwnershipForTests();
    db.platformApp.findUnique.mockResolvedValue(appRow('TELEGRAM_BOT', null, '123456:SHAREDTOKENSHAREDTOKENSHAREDTOKEN', '{"botUsername":"go4bot"}'));
    db.platformConnection.create.mockImplementation(async ({ data }: any) => ({ ...data, lastError: null, lastCheckedAt: new Date() }));
    // Someone else's check pulls u1's post first…
    await expect(createSharedTelegramConnection('u2', '@acmenews', tgWithUpdates([
      { update_id: 5, channel_post: { chat: { id: -100123 }, text: `verify ${telegramVerifyCode('u1')}` } },
    ]))).rejects.toMatchObject({ field: 'code' });
    // …then u1 checks: Telegram returns nothing new, but the buffered post counts.
    const connection = await createSharedTelegramConnection('u1', '@acmenews', tgWithUpdates([]));
    expect(connection).toMatchObject({ platform: 'TELEGRAM', config: { mode: 'shared_bot', chatId: '-100123' } });
  });

  it('"Use our bot" saves a connection with the shared bot and no per-user token', async () => {
    resetTelegramOwnershipForTests();
    db.platformApp.findUnique.mockResolvedValue(appRow('TELEGRAM_BOT', null, '123456:SHAREDTOKENSHAREDTOKENSHAREDTOKEN', '{"botUsername":"go4bot"}'));
    db.platformConnection.create.mockImplementation(async ({ data }: any) => ({ ...data, lastError: null, lastCheckedAt: new Date() }));
    const base = tg({ status: 'administrator', can_post_messages: true });
    const http = async (url: string, init?: RequestInit) => url.includes('/getUpdates?')
      ? new Response(JSON.stringify({ ok: true, result: [{ update_id: 9, channel_post: { chat: { id: -100123 }, text: telegramVerifyCode('u1') } }] }), { status: 200 })
      : base(url, init);
    const connection = await createSharedTelegramConnection('u1', 't.me/acmenews', http);
    expect(connection).toMatchObject({ platform: 'TELEGRAM', label: 'Acme News', config: { mode: 'shared_bot', chatId: '-100123', chatUsername: 'acmenews' }, secretHint: '@go4bot' });
    const data = db.platformConnection.create.mock.calls[0][0].data;
    expect(decryptSecret(data.secret, data.id)).toBe('{}');
    expect(JSON.stringify(connection)).not.toContain('SHAREDTOKEN');
  });

  it('"Use our bot" without a shared bot set up → 409', async () => {
    await expect(createSharedTelegramConnection('u1', '@acme', fakeHttp([]).http)).rejects.toMatchObject({ status: 409 });
  });
});

describe('Discord webhook URL check', () => {
  it('accepts only real Discord webhook URLs', () => {
    expect(isDiscordWebhookUrl('https://discord.com/api/webhooks/123456/abcDEF_-x')).toBe(true);
    expect(isDiscordWebhookUrl('https://discordapp.com/api/webhooks/123456/abc')).toBe(true);
    expect(isDiscordWebhookUrl('https://canary.discord.com/api/webhooks/1/a')).toBe(true);
    expect(isDiscordWebhookUrl('http://discord.com/api/webhooks/1/a')).toBe(false);
    expect(isDiscordWebhookUrl('https://evil.com/api/webhooks/1/a')).toBe(false);
    expect(isDiscordWebhookUrl('https://discord.com.evil.com/api/webhooks/1/a')).toBe(false);
    expect(isDiscordWebhookUrl('https://discord.com/api/webhooks/1/a/extra')).toBe(false);
  });
});

// ── Platform apps (admin, once) ────────────────────────────────────────────────────────────

describe('platform app resolver', () => {
  it('a saved (database) app wins over the environment', async () => {
    process.env.LINKEDIN_CLIENT_ID = 'envid'; process.env.LINKEDIN_CLIENT_SECRET = 'envsecret';
    db.platformApp.findUnique.mockResolvedValue(appRow('LINKEDIN', 'dbid', 'dbsecret'));
    expect(await getPlatformApp('LINKEDIN')).toMatchObject({ clientId: 'dbid', secret: 'dbsecret', source: 'db' });
  });

  it('falls back to the environment when nothing is saved, or the saved secret is unreadable', async () => {
    process.env.LINKEDIN_CLIENT_ID = 'envid'; process.env.LINKEDIN_CLIENT_SECRET = 'envsecret';
    expect(await getPlatformApp('LINKEDIN')).toMatchObject({ clientId: 'envid', source: 'env' });
    db.platformApp.findUnique.mockResolvedValue({ ...appRow('LINKEDIN', 'dbid', 'x'), secretEnc: 'not-decryptable' });
    expect(await getPlatformApp('LINKEDIN')).toMatchObject({ clientId: 'envid', source: 'env' });
  });

  it('nothing anywhere → null', async () => {
    expect(await getPlatformApp('X')).toBeNull();
    expect(await getPlatformApp('TELEGRAM_BOT')).toBeNull();
  });

  it('saving requires a client id, encrypts the secret, and an empty secret keeps the saved one', async () => {
    await expect(savePlatformApp('X', { clientId: '', secret: 's' }, 'admin')).rejects.toMatchObject({ field: 'clientId' });
    await expect(savePlatformApp('X', { clientId: 'id', secret: '' }, 'admin')).rejects.toMatchObject({ field: 'secret' });

    await savePlatformApp('X', { clientId: 'client-1', secret: 'top-secret' }, 'admin');
    const created = db.platformApp.upsert.mock.calls[0][0].create;
    expect(created.secretEnc).toBeTruthy();
    expect(created.secretEnc).not.toContain('top-secret');
    expect(decryptSecret(created.secretEnc, 'platform-app:X')).toBe('top-secret');

    db.platformApp.findUnique.mockResolvedValue(appRow('X', 'client-1', 'top-secret'));
    await savePlatformApp('X', { clientId: 'client-2', secret: '' }, 'admin');
    expect(db.platformApp.upsert.mock.calls[1][0].update.secretEnc).toBeUndefined();
    expect(db.platformApp.upsert.mock.calls[1][0].update.clientId).toBe('client-2');
  });

  it('admin list never contains a secret and shows the redirect URIs to paste', async () => {
    db.platformApp.findMany.mockResolvedValue([appRow('META', '1234567890123', 'meta-super-secret')]);
    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => where.platform === 'META' ? appRow('META', '1234567890123', 'meta-super-secret') : null);
    const apps = await listPlatformAppsForAdmin('https://fallback');
    const json = JSON.stringify(apps);
    expect(json).not.toContain('meta-super-secret');
    expect(json).not.toContain('1234567890123');
    const m = apps.find((a) => a.platform === 'META')!;
    expect(m).toMatchObject({ configured: true, source: 'db', clientIdMasked: '1234…0123' });
    expect(m.redirectUris).toEqual(['https://go4.test/linkedin-api/api/platforms/oauth/facebook/callback']);
    expect(apps.find((a) => a.platform === 'INSTAGRAM')!.redirectUris).toEqual(['https://go4.test/linkedin-api/api/platforms/oauth/instagram/callback']);
    expect(apps.find((a) => a.platform === 'X')!.configured).toBe(false);
  });

  it('redirect URIs match the routes', () => {
    expect(redirectUrisFor('LINKEDIN', 'https://b')).toEqual(['https://b/api/auth/linkedin/callback']);
    expect(redirectUrisFor('X', 'https://b/')).toEqual(['https://b/api/platforms/oauth/x/callback']);
    expect(redirectUrisFor('TELEGRAM_BOT', 'https://b')).toEqual([]);
  });
});

describe('admin platform-apps routes', () => {
  it('a signed-in non-admin gets 403; no sign-in gets 401', async () => {
    process.env.ADMIN_EMAILS = 'admin@example.test';
    expect((await routeCall(adminPlatformAppsRouter, { method: 'GET', url: '/', userId: 'u1' })).status).toBe(403);
    expect((await routeCall(adminPlatformAppsRouter, { method: 'GET', url: '/' })).status).toBe(401);
    expect((await routeCall(adminPlatformAppsRouter, { method: 'PUT', url: '/X', userId: 'u1', body: { clientId: 'a', secret: 'b' } })).status).toBe(403);
    expect(db.platformApp.upsert).not.toHaveBeenCalled();
  });

  it('an admin can list, save (response without the secret) and test the shared Telegram bot', async () => {
    process.env.ADMIN_EMAILS = 'admin@example.test';
    db.user.findUnique.mockResolvedValue({ sessionVersion: 0, disabledAt: null, email: 'admin@example.test' });
    const list = await routeCall(adminPlatformAppsRouter, { method: 'GET', url: '/', userId: 'admin' });
    expect(list.status).toBe(200);
    expect(list.body.apps.map((a: any) => a.platform)).toEqual(['LINKEDIN', 'META', 'INSTAGRAM', 'X', 'TELEGRAM_BOT']);

    const saved = await routeCall(adminPlatformAppsRouter, { method: 'PUT', url: '/telegram_bot', userId: 'admin', body: { secret: '123456:BOTTOKENBOTTOKENBOTTOKENBOTTOKEN' } });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain('BOTTOKEN');

    db.platformApp.findUnique.mockResolvedValue(appRow('TELEGRAM_BOT', null, '123456:BOTTOKENBOTTOKENBOTTOKENBOTTOKEN'));
    setAdminPlatformAppsHttpForTests(fakeHttp([{ match: (u) => u.endsWith('/getMe'), body: { ok: true, result: { id: 1, username: 'go4bot' } } }]).http);
    const tested = await routeCall(adminPlatformAppsRouter, { method: 'POST', url: '/TELEGRAM_BOT/test', userId: 'admin' });
    expect(tested.body).toMatchObject({ ok: true, message: expect.stringContaining('@go4bot') });
    expect(db.platformApp.update).toHaveBeenCalledWith(expect.objectContaining({ data: { extra: JSON.stringify({ botUsername: 'go4bot' }) } }));
  });

  it('an unknown platform is 404', async () => {
    process.env.ADMIN_EMAILS = 'admin@example.test';
    db.user.findUnique.mockResolvedValue({ sessionVersion: 0, disabledAt: null, email: 'admin@example.test' });
    expect((await routeCall(adminPlatformAppsRouter, { method: 'PUT', url: '/MYSPACE', userId: 'admin', body: {} })).status).toBe(404);
  });
});

// ── Connect flow end to end (routes + service) ─────────────────────────────────────────────

describe('connect flow', () => {
  function useProviders(http: any) { setOAuthProvidersForTests(buildOAuthProviders(http)); }

  it('start without an app set up → back to the app with error=not_configured', async () => {
    const res = await routeCall(platformsRouter, { method: 'GET', url: '/oauth/x/start', cookieUser: 'u1' });
    expect(res.status).toBe(302);
    expect(res.location).toBe('https://go4.test/linkedin/#content?platforms=error&p=X&error=not_configured');
  });

  it('start for X redirects to x.com with a PKCE challenge and a state for this user', async () => {
    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => where.platform === 'X' ? appRow('X', 'x-client-id-123', 'x-secret') : null);
    const res = await routeCall(platformsRouter, { method: 'GET', url: '/oauth/x/start', cookieUser: 'u1' });
    const url = new URL(res.location!);
    expect(url.host).toBe('x.com');
    expect(url.searchParams.get('redirect_uri')).toBe('https://go4.test/linkedin-api/api/platforms/oauth/x/callback');
    const state = verifyConnectState(url.searchParams.get('state')!, 'X');
    expect(state.userId).toBe('u1');
    expect(url.searchParams.get('code_challenge')).toBe(codeChallengeS256(state.verifier!));
  });

  it('Instagram never borrows the Facebook (Meta) app: Instagram Login rejects that App ID', async () => {
    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => where.platform === 'META' ? appRow('META', '1234567890', 'meta-secret') : null);
    await expect(startConnect('u1', 'INSTAGRAM', 'https://go4.test/linkedin-api')).rejects.toMatchObject({ code: 'not_configured' });
  });

  it('start in a signed-out browser → back to the app with error=signed_out (no raw 401 page)', async () => {
    const res = await routeCall(platformsRouter, { method: 'GET', url: '/oauth/x/start' });
    expect(res.status).toBe(302);
    expect(res.location).toBe('https://go4.test/linkedin/#content?platforms=error&p=X&error=signed_out');
  });

  it('LinkedIn start goes to the existing LinkedIn sign-in route', async () => {
    const res = await routeCall(platformsRouter, { method: 'GET', url: '/oauth/linkedin/start', userId: 'u1' });
    expect(res.location).toBe('https://go4.test/linkedin-api/api/linkedin/auth/login');
  });

  it('callback in a browser signed in as someone else → signed_out, nothing saved', async () => {
    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => where.platform === 'META' ? appRow('META', '1234567890', 'meta-secret') : null);
    const { http, calls } = fakeHttp([]);
    useProviders(http);
    const state = signConnectState({ userId: 'victim', provider: 'FACEBOOK' });
    const res = await routeCall(platformsRouter, { method: 'GET', url: '/oauth/facebook/callback', query: { code: 'c', state }, cookieUser: 'attacker' });
    expect(res.location).toContain('error=signed_out');
    expect(calls).toHaveLength(0);
    expect(db.platformConnection.create).not.toHaveBeenCalled();
  });

  it('callback with a cancelled sign-in → denied; with a state for another provider → expired_state', async () => {
    expect((await routeCall(platformsRouter, { method: 'GET', url: '/oauth/x/callback', query: { error: 'access_denied' }, cookieUser: 'u1' })).location).toContain('error=denied');
    const igState = signConnectState({ userId: 'u1', provider: 'INSTAGRAM' });
    expect((await routeCall(platformsRouter, { method: 'GET', url: '/oauth/x/callback', query: { code: 'c', state: igState }, cookieUser: 'u1' })).location).toContain('error=expired_state');
  });

  it('a successful Facebook callback saves every Page and returns count to the app', async () => {
    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => where.platform === 'META' ? appRow('META', '1234567890', 'meta-secret') : null);
    useProviders(fakeHttp([
      { match: (u) => u.includes('fb_exchange_token'), body: { access_token: 'long' } },
      { match: (u) => u.includes('/oauth/access_token'), body: { access_token: 'short' } },
      { match: (u) => u.includes('/me/accounts'), body: { data: [{ id: '111', name: 'Acme', access_token: 'p1' }, { id: '222', name: 'Beta', access_token: 'p2' }] } },
    ]).http);
    db.platformConnection.create.mockImplementation(async ({ data }: any) => ({ ...data, lastError: null, lastCheckedAt: new Date() }));
    const state = signConnectState({ userId: 'u1', provider: 'FACEBOOK' });
    const res = await routeCall(platformsRouter, { method: 'GET', url: '/oauth/facebook/callback', query: { code: 'c', state }, cookieUser: 'u1' });
    expect(res.location).toBe('https://go4.test/linkedin/#content?platforms=connected&p=FACEBOOK&count=2');
    expect(db.platformConnection.create).toHaveBeenCalledTimes(2);
    expect(db.platformConnection.create.mock.calls[0][0].data).toMatchObject({ userId: 'u1', platform: 'FACEBOOK', label: 'Acme' });
  });

  it('reconnecting the same account updates it instead of creating a duplicate', async () => {
    db.platformConnection.findMany.mockResolvedValue([{ id: 'existing', userId: 'u1', platform: 'FACEBOOK', publicConfig: '{"mode":"oauth","pageId":"111"}' }]);
    db.platformConnection.update.mockImplementation(async ({ where, data }: any) => ({ id: where.id, platform: 'FACEBOOK', ...data }));
    db.platformConnection.create.mockImplementation(async ({ data }: any) => ({ ...data }));
    const saved = await saveOAuthConnections('u1', 'FACEBOOK', [
      { label: 'Acme', creds: { pageAccessToken: 'new-token' }, config: { mode: 'oauth', pageId: '111' }, identityKey: 'pageId' },
      { label: 'Gamma', creds: { pageAccessToken: 'g' }, config: { mode: 'oauth', pageId: '333' }, identityKey: 'pageId' },
    ]);
    expect(saved).toHaveLength(2);
    expect(db.platformConnection.update).toHaveBeenCalledTimes(1);
    expect(db.platformConnection.update.mock.calls[0][0].where).toEqual({ id: 'existing' });
    expect(db.platformConnection.create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(saved)).not.toContain('new-token');
  });

  it('two users each keep their own Facebook, even for the same Page', async () => {
    const rows: any[] = [];
    db.platformConnection.findMany.mockImplementation(async ({ where }: any) => rows.filter((r) => r.userId === where.userId && r.platform === where.platform));
    db.platformConnection.create.mockImplementation(async ({ data }: any) => { rows.push(data); return data; });
    const draft = (pageId: string, token: string) => [{ label: pageId, creds: { pageAccessToken: token }, config: { mode: 'oauth', pageId }, identityKey: 'pageId' }];
    db.platformConnection.update.mockClear();
    await saveOAuthConnections('u1', 'FACEBOOK', draft('111', 'a'));
    await saveOAuthConnections('u2', 'FACEBOOK', draft('222', 'b'));
    await saveOAuthConnections('u2', 'FACEBOOK', draft('111', 'c'));
    expect(rows.map((r) => [r.userId, r.label])).toEqual([['u1', '111'], ['u2', '222'], ['u2', '111']]);
    expect(db.platformConnection.update).not.toHaveBeenCalled();
  });

  it('completeConnect requires a code', async () => {
    db.platformApp.findUnique.mockResolvedValue(appRow('X', 'x-client-id-123', 'x-secret'));
    const state = signConnectState({ userId: 'u1', provider: 'X', verifier: createCodeVerifier() });
    await expect(completeConnect('X', { state }, 'u1', 'https://b')).rejects.toMatchObject({ code: 'denied' });
  });

  it('result URLs never echo provider text', () => {
    expect(connectResultUrl('X', { error: 'denied' })).toBe('https://go4.test/linkedin/#content?platforms=error&p=X&error=denied');
  });
});

describe('GET /api/platforms connect info', () => {
  it('reports how each platform connects, whether its app is set up, the shared bot, and never a secret', async () => {
    db.platformApp.findUnique.mockImplementation(async ({ where }: any) => (
      where.platform === 'TELEGRAM_BOT' ? appRow('TELEGRAM_BOT', null, '123456:SHAREDSHAREDSHAREDSHAREDSHARED', '{"botUsername":"go4bot"}')
        : where.platform === 'META' ? appRow('META', '1234567890', 'meta-secret') : null));
    const res = await routeCall(platformsRouter, { method: 'GET', url: '/', userId: 'u1' });
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.body.platforms.map((p: any) => [p.id, p]));
    expect(by.TELEGRAM).toMatchObject({ connectMethods: ['shared_bot', 'paste'], appConfigured: true, sharedBotUsername: 'go4bot' });
    expect(by.FACEBOOK).toMatchObject({ connectMethods: ['oauth', 'paste'], appConfigured: true });
    expect(by.INSTAGRAM.appConfigured).toBe(false); // needs its own Instagram app, never the Meta one
    expect(by.X.appConfigured).toBe(false);
    expect(by.LINKEDIN).toMatchObject({ connectMethods: ['oauth'], appConfigured: false });
    expect(by.DISCORD.connectMethods).toEqual(['paste']);
    expect(res.body.isAdmin).toBe(false);
    const json = JSON.stringify(res.body);
    expect(json).not.toContain('SHARED');
    expect(json).not.toContain('meta-secret');
  });

  it('POST /connections/telegram-shared validates the channel and returns 400 { error, field }', async () => {
    db.platformApp.findUnique.mockResolvedValue(appRow('TELEGRAM_BOT', null, '123456:SHAREDSHAREDSHAREDSHAREDSHARED'));
    const res = await routeCall(platformsRouter, { method: 'POST', url: '/connections/telegram-shared', userId: 'u1', body: { chatId: 'https://t.me/+private' } });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ field: 'chatId', error: expect.stringContaining('Private invite links') });
  });
});

describe('DELETE /api/platforms/linkedin', () => {
  it('forgets only this user\'s LinkedIn token, keeps scheduled posts and reports how many are waiting', async () => {
    db.user.update.mockResolvedValue({});
    db.postTarget.count.mockResolvedValue(2);
    const res = await routeCall(platformsRouter, { method: 'DELETE', url: '/linkedin', userId: 'u1' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ disconnected: true, scheduledPosts: 2 });
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { linkedinAccessToken: null, linkedinId: null, linkedinTokenExpiry: null } });
    expect(db.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a signed-out request', async () => {
    const res = await routeCall(platformsRouter, { method: 'DELETE', url: '/linkedin' });
    expect(res.status).toBe(401);
    expect(db.user.update).not.toHaveBeenCalled();
  });
});
