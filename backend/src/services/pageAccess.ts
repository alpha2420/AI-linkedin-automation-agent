// Per-user page access ("Authorization" in Admin → Users).
//
// An administrator can turn app pages off for a customer. The menu hides them, and this module
// makes it real on the server: every API call that belongs to a turned-off page gets 403, so a
// hidden page can't be reached by typing a URL or calling the API directly.
//
// Home is always on (it is where a user lands). Administrators are never restricted. While an
// admin uses "Log in as", the customer's restrictions apply, so the admin sees what they see.

import type { NextFunction, Request, Response } from 'express';
import prisma from '../db';
import { verifySessionToken } from '../routes/auth';
import { AUTH_COOKIE_NAME } from './authCookies';
import { isAdminEmail } from './adminAccess';

/** Pages an administrator can turn off. Ids match the frontend's navConfig. */
export const BLOCKABLE_PAGES = ['connections', 'inbox', 'content', 'analytics', 'settings'] as const;
export type BlockablePage = typeof BLOCKABLE_PAGES[number];

export const PAGE_LABELS: Record<BlockablePage, string> = {
  connections: 'Campaigns', inbox: 'Inbox', content: 'Posts', analytics: 'Results', settings: 'Settings',
};

export function isBlockablePage(value: unknown): value is BlockablePage {
  return typeof value === 'string' && (BLOCKABLE_PAGES as readonly string[]).includes(value);
}

/** Cleans an admin-submitted list: known pages only, no duplicates, stable order. */
export function normalizeBlockedPages(input: unknown): BlockablePage[] | null {
  if (!Array.isArray(input) || input.some((v) => !isBlockablePage(v))) return null;
  return BLOCKABLE_PAGES.filter((p) => input.includes(p));
}

type Rule = { prefix: string; page: BlockablePage; writesOnly?: boolean };

// Most specific prefix first: the first match wins. "writesOnly" rules leave reads open because
// other pages read the same data (e.g. Posts reads the AI profile from /api/memory).
const RULES: Rule[] = [
  // Campaigns
  { prefix: '/api/linkedin/campaigns', page: 'connections' },
  { prefix: '/api/linkedin/connections', page: 'connections' },
  { prefix: '/api/automation/send-connect', page: 'connections' },
  // Inbox
  { prefix: '/api/inbox', page: 'inbox' },
  { prefix: '/api/comments', page: 'inbox' },
  { prefix: '/api/prospects', page: 'inbox' },
  { prefix: '/api/automation/send-reply', page: 'inbox' },
  { prefix: '/api/automation/send-comment-reply', page: 'inbox' },
  { prefix: '/api/engagement/reengage', page: 'inbox' },
  // Posts
  { prefix: '/api/posts', page: 'content' },
  { prefix: '/api/scheduler', page: 'content' },
  { prefix: '/api/platforms', page: 'content' },
  { prefix: '/api/linkedin/publish', page: 'content' },
  { prefix: '/api/linkedin/auth', page: 'content' },
  // Results
  { prefix: '/api/analytics', page: 'analytics' },
  // Settings (changes only; other pages read some of this)
  { prefix: '/api/engagement', page: 'settings' },
  { prefix: '/api/memory', page: 'settings', writesOnly: true },
  { prefix: '/api/automation/autopilot', page: 'settings', writesOnly: true },
  { prefix: '/api/automation/proxy', page: 'settings', writesOnly: true },
  { prefix: '/api/automation/health-check', page: 'settings', writesOnly: true },
  { prefix: '/api/automation/reset-session', page: 'settings' },
];

const isWrite = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());

/** The page an API request belongs to, or null when it is not page-specific. */
export function pageForRequest(method: string, url: string): BlockablePage | null {
  const path = url.split('?')[0];
  for (const rule of RULES) {
    if (path === rule.prefix || path.startsWith(`${rule.prefix}/`)) {
      if (rule.writesOnly && !isWrite(method)) return null;
      return rule.page;
    }
  }
  return null;
}

// Short cache so the guard does not query the database on every request. An admin change
// clears the user's entry at once (invalidatePageAccess), so it applies on the next request.
const CACHE_MS = 15_000;
const cache = new Map<string, { blocked: string[]; at: number }>();

export function invalidatePageAccess(userId: string): void {
  cache.delete(userId);
}

export async function blockedPagesFor(userId: string): Promise<string[]> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.blocked;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, blockedPages: true } });
  const blocked = !user || isAdminEmail(user.email) ? [] : (user.blockedPages || []).filter(isBlockablePage);
  cache.set(userId, { blocked, at: Date.now() });
  return blocked;
}

function requestToken(req: Request): string | undefined {
  const header = req.headers.authorization?.split(' ')[1];
  if (header && header !== 'undefined' && header !== 'null') return header;
  return req.cookies?.[AUTH_COOKIE_NAME];
}

/**
 * Express middleware mounted on /api ahead of the routers. Requests without a valid session
 * pass through untouched (the router's own authentication answers them with 401).
 */
export function pageAccessGuard(req: Request, res: Response, next: NextFunction): void {
  const page = pageForRequest(req.method, req.originalUrl);
  if (!page) return next();
  const token = requestToken(req);
  const claims = token ? verifySessionToken(token) : null;
  if (!claims) return next();
  blockedPagesFor(claims.userId)
    .then((blocked) => {
      if (!blocked.includes(page)) return next();
      res.status(403).json({ error: `${PAGE_LABELS[page]} is turned off for your account. Ask your admin for access.`, code: 'PAGE_BLOCKED', page });
    })
    .catch(() => { res.status(503).json({ error: 'Could not check your access right now. Try again.' }); });
}
