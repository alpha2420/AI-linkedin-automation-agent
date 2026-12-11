import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock('../db', () => ({ default: db }));

import { signSessionToken } from '../routes/auth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';
import { invalidatePageAccess, normalizeBlockedPages, pageAccessGuard, pageForRequest } from '../services/pageAccess';

function run(method: string, url: string, token?: string, via: 'cookie' | 'header' = 'cookie') {
  const req: any = { method, originalUrl: url, headers: {}, cookies: {} };
  if (token && via === 'cookie') req.cookies[AUTH_COOKIE_NAME] = token;
  if (token && via === 'header') req.headers.authorization = `Bearer ${token}`;
  const out: { status?: number; body?: any; next: boolean } = { next: false };
  const res: any = { status(code: number) { out.status = code; return this; }, json(body: any) { out.body = body; return this; } };
  return new Promise<typeof out>((resolve) => {
    pageAccessGuard(req, res, () => { out.next = true; resolve(out); });
    setTimeout(() => resolve(out), 20);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  invalidatePageAccess('u1');
  invalidatePageAccess('admin1');
  process.env.ADMIN_EMAILS = 'boss@example.test';
});

describe('pageForRequest', () => {
  it('maps API calls to the page they belong to', () => {
    expect(pageForRequest('GET', '/api/inbox/history')).toBe('inbox');
    expect(pageForRequest('POST', '/api/automation/send-reply/abc')).toBe('inbox');
    expect(pageForRequest('POST', '/api/engagement/reengage/1/approve')).toBe('inbox');
    expect(pageForRequest('GET', '/api/linkedin/campaigns?x=1')).toBe('connections');
    expect(pageForRequest('POST', '/api/platforms/connections')).toBe('content');
    expect(pageForRequest('GET', '/api/analytics')).toBe('analytics');
    expect(pageForRequest('PUT', '/api/engagement/settings')).toBe('settings');
  });

  it('settings blocks changes but leaves shared reads open; unrelated calls are not page-specific', () => {
    expect(pageForRequest('GET', '/api/memory')).toBeNull();
    expect(pageForRequest('PUT', '/api/memory')).toBe('settings');
    expect(pageForRequest('GET', '/api/automation/autopilot/status')).toBeNull();
    expect(pageForRequest('POST', '/api/automation/autopilot/toggle')).toBe('settings');
    expect(pageForRequest('GET', '/api/auth/me')).toBeNull();
    expect(pageForRequest('GET', '/api/automation/status')).toBeNull();
    expect(pageForRequest('GET', '/api/inboxes')).toBeNull(); // prefix must end at a path boundary
  });
});

describe('normalizeBlockedPages', () => {
  it('keeps known pages in a stable order and rejects anything else (Home cannot be turned off)', () => {
    expect(normalizeBlockedPages(['settings', 'inbox', 'inbox'])).toEqual(['inbox', 'settings']);
    expect(normalizeBlockedPages([])).toEqual([]);
    expect(normalizeBlockedPages(['dashboard'])).toBeNull();
    expect(normalizeBlockedPages(['admin-accounts'])).toBeNull();
    expect(normalizeBlockedPages('inbox')).toBeNull();
  });
});

describe('pageAccessGuard', () => {
  it('refuses a turned-off page with 403 PAGE_BLOCKED, cookie or bearer token', async () => {
    db.user.findUnique.mockResolvedValue({ email: 'user@example.test', blockedPages: ['inbox'] });
    const token = signSessionToken({ id: 'u1' });
    const viaCookie = await run('GET', '/api/inbox/history', token);
    expect(viaCookie).toMatchObject({ status: 403, next: false, body: { code: 'PAGE_BLOCKED', page: 'inbox' } });
    const viaHeader = await run('GET', '/api/comments/history', token, 'header');
    expect(viaHeader.status).toBe(403);
  });

  it('lets allowed pages and non-page calls through', async () => {
    db.user.findUnique.mockResolvedValue({ email: 'user@example.test', blockedPages: ['inbox'] });
    const token = signSessionToken({ id: 'u1' });
    expect((await run('GET', '/api/linkedin/campaigns', token)).next).toBe(true);
    expect((await run('GET', '/api/auth/me', token)).next).toBe(true);
  });

  it('never restricts an administrator, and passes requests without a valid session to the router', async () => {
    db.user.findUnique.mockResolvedValue({ email: 'boss@example.test', blockedPages: ['inbox'] });
    expect((await run('GET', '/api/inbox/history', signSessionToken({ id: 'admin1' }))).next).toBe(true);
    expect((await run('GET', '/api/inbox/history')).next).toBe(true);
    expect((await run('GET', '/api/inbox/history', 'not-a-token')).next).toBe(true);
  });

  it('an admin change applies at once after invalidatePageAccess', async () => {
    const token = signSessionToken({ id: 'u1' });
    db.user.findUnique.mockResolvedValue({ email: 'user@example.test', blockedPages: [] });
    expect((await run('GET', '/api/analytics', token)).next).toBe(true);
    db.user.findUnique.mockResolvedValue({ email: 'user@example.test', blockedPages: ['analytics'] });
    expect((await run('GET', '/api/analytics', token)).next).toBe(true); // cached for a few seconds
    invalidatePageAccess('u1');
    expect((await run('GET', '/api/analytics', token)).status).toBe(403);
  });

  it('fails closed (503) when access cannot be checked', async () => {
    db.user.findUnique.mockRejectedValue(new Error('db down'));
    const out = await run('GET', '/api/inbox/history', signSessionToken({ id: 'u1' }));
    expect(out).toMatchObject({ status: 503, next: false });
  });
});
