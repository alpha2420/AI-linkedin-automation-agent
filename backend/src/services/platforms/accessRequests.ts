// Asking to be let in while Meta has not approved our app yet.
//
// Until App Review, Meta only lets people with a role on the app sign in, and it tells us nothing
// about anyone else, so clicking Connect cannot reveal who they are. Instead the user sends their
// profile link; the admin adds that ID as a tester on Meta's site and marks it invited; the user
// accepts on Facebook/Instagram and connects. Meta enforces the rule itself, so this only guides
// people: nothing here is a security check. Once Meta approves the app, the admin switches the
// step off (extra.openToAll) and Connect is one click for everyone.

import prisma from '../../db';
import { getPlatformApp, mergePlatformAppExtra, type PlatformAppId } from './platformApps';

export const ACCESS_PLATFORMS = ['FACEBOOK', 'INSTAGRAM'] as const;
export type AccessPlatform = typeof ACCESS_PLATFORMS[number];
export type AccessStatus = 'NONE' | 'PENDING' | 'INVITED' | 'SENT_BACK';

const APP_FOR: Record<AccessPlatform, PlatformAppId> = { FACEBOOK: 'META', INSTAGRAM: 'INSTAGRAM' };

export function isAccessPlatform(value: unknown): value is AccessPlatform {
  return typeof value === 'string' && (ACCESS_PLATFORMS as readonly string[]).includes(value);
}

export class AccessRequestError extends Error {
  constructor(message: string, public readonly status: number, public readonly field?: string) { super(message); }
}

/** Where the profile opens. Built from the cleaned handle, never from the text the user sent. */
export function profileUrl(platform: AccessPlatform, handle: string): string {
  return platform === 'FACEBOOK' ? `https://www.facebook.com/${handle}` : `https://www.instagram.com/${handle}/`;
}

// First path parts of facebook.com / instagram.com links that are not a person.
const NOT_A_PERSON = new Set([
  'me', 'home', 'groups', 'pages', 'events', 'watch', 'marketplace', 'photo', 'photos', 'posts', 'story', 'stories', 'reel', 'reels',
  'settings', 'login', 'friends', 'gaming', 'help', 'business', 'p', 'explore', 'accounts', 'direct', 'tv', 'permalink', 'messages', 'notifications',
]);

/**
 * The Facebook ID/username or Instagram username inside whatever was pasted: a profile link,
 * "@name", "name" or a numeric ID. Throws a message the user can act on.
 */
export function parseProfile(platform: AccessPlatform, raw: unknown): string {
  const bad = (message: string) => new AccessRequestError(message, 400, 'profile');
  const name = platform === 'FACEBOOK' ? 'Facebook' : 'Instagram';
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) throw bad(`Paste your ${name} profile link.`);
  if (text.length > 500) throw bad('That link is too long. Paste only your profile link.');

  let handle = text.replace(/^@/, '');
  if (/[/?]/.test(text) || /(?:facebook|instagram|fb)\.(?:com|me)/i.test(text)) {
    let url: URL;
    try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { throw bad(`That is not a ${name} profile link.`); }
    const host = url.hostname.toLowerCase();
    const ours = platform === 'FACEBOOK' ? /(^|\.)(facebook\.com|fb\.com)$/ : /(^|\.)instagram\.com$/;
    if (!ours.test(host)) throw bad(`That is not a ${name} link. Open your ${name} profile and copy its address.`);
    const parts = url.pathname.split('/').filter(Boolean);
    const first = (parts[0] || '').toLowerCase();
    if (platform === 'FACEBOOK' && first === 'profile.php') handle = url.searchParams.get('id') || '';
    else if (platform === 'FACEBOOK' && (first === 'people' || first === 'p') && parts.length > 1) handle = (parts[parts.length - 1].match(/(\d{5,20})$/) || [])[1] || '';
    else if (platform === 'FACEBOOK' && first === 'share') throw bad('Share links don’t show who you are. Open your profile in a browser and copy the address from the top of the page.');
    else handle = NOT_A_PERSON.has(first) ? '' : parts[0] || '';
    if (!handle) throw bad(`That link doesn’t open a ${name} profile. Open your own profile and copy its address.`);
  }

  const valid = platform === 'FACEBOOK' ? /^(\d{5,20}|[A-Za-z0-9.]{5,50})$/ : /^[A-Za-z0-9._]{1,30}$/;
  if (!valid.test(handle)) {
    throw bad(platform === 'FACEBOOK'
      ? 'We couldn’t read that. Paste your profile link, like facebook.com/your.name.'
      : 'We couldn’t read that. Type your Instagram username, like @yourname.');
  }
  return platform === 'INSTAGRAM' ? handle.toLowerCase() : handle;
}

export interface AccessView { status: AccessStatus; handle: string | null; profileUrl: string | null; requestedAt: Date | null; invitedAt: Date | null }

type Row = { platform: string; handle: string; status: string; requestedAt: Date; invitedAt: Date | null };

function view(platform: AccessPlatform, row: Row | null): AccessView {
  if (!row) return { status: 'NONE', handle: null, profileUrl: null, requestedAt: null, invitedAt: null };
  return { status: row.status as AccessStatus, handle: row.handle, profileUrl: profileUrl(platform, row.handle), requestedAt: row.requestedAt, invitedAt: row.invitedAt };
}

/** True while Meta only lets invited testers sign in to this platform's app. */
export async function inviteOnly(platform: AccessPlatform): Promise<boolean> {
  const app = await getPlatformApp(APP_FOR[platform]);
  return app !== null && app.extra.openToAll !== 'yes';
}

/** Connections made by signing in (not by pasting keys) prove the person is already let in. */
const signedIn = (connections: { publicConfig?: unknown; config?: unknown }[]) => connections.some((c) => {
  const raw = c.publicConfig ?? c.config;
  let config: any = raw;
  if (typeof raw === 'string') { try { config = JSON.parse(raw); } catch { config = {}; } }
  return config?.mode === 'oauth' || config?.mode === 'instagram_login' || config?.mode === 'instagram_unified';
});

/** The user's request, or null when there is nothing to ask: they can simply connect. */
export async function accessFor(userId: string, platform: string, ctx: { isAdmin: boolean; connections: object[] }): Promise<AccessView | null> {
  if (!isAccessPlatform(platform) || ctx.isAdmin || signedIn(ctx.connections)) return null;
  if (!await inviteOnly(platform)) return null;
  return view(platform, await prisma.platformAccessRequest.findUnique({ where: { userId_platform: { userId, platform } } }));
}

function log(type: string, message: string, metadata: Record<string, string>) {
  return prisma.adminActivity.create({ data: { type, message, metadata: JSON.stringify(metadata) } }).catch(() => undefined);
}

const label = (platform: string) => (platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook');

/** Sends (or corrects) the user's request. Sending the same details again changes nothing. */
export async function submitAccessRequest(userId: string, platform: string, profile: unknown): Promise<AccessView> {
  if (!isAccessPlatform(platform)) throw new AccessRequestError('This platform doesn’t need an invitation.', 400);
  const handle = parseProfile(platform, profile);
  if (!await inviteOnly(platform)) throw new AccessRequestError(`${label(platform)} doesn’t need an invitation. Reload this page and click Connect.`, 409);
  const where = { userId_platform: { userId, platform } };
  const existing = await prisma.platformAccessRequest.findUnique({ where });
  if (existing && existing.handle === handle && existing.status !== 'SENT_BACK') return view(platform, existing);
  const data = { handle, status: 'PENDING', requestedAt: new Date(), invitedAt: null };
  const row = await prisma.platformAccessRequest.upsert({ where, create: { userId, platform, ...data }, update: data });
  // Correcting a request that is still waiting is not a new event.
  if (existing?.status !== 'PENDING') await log('CONNECT_ACCESS_REQUESTED', `Asked to connect ${label(platform)}.`, { targetUserId: userId, platform });
  return view(platform, row);
}

// ── Admin ────────────────────────────────────────────────────────────────────────────────────

/** Meta allows most apps up to 50 testers. */
export const TESTER_LIMIT = 50;

export interface AdminAccessRequest extends AccessView {
  id: string;
  platform: AccessPlatform;
  /** They have signed in and connected: nothing left to do. */
  connected: boolean;
  user: { id: string; name: string; email: string };
}

export interface AdminAccessReport {
  requests: AdminAccessRequest[];
  /** Per platform that is set up: where to add people, and whether the step is still needed. */
  apps: { platform: AccessPlatform; inviteOnly: boolean; canOpen: boolean; rolesUrl: string }[];
  testerLimit: number;
}

export async function listAccessRequests(): Promise<AdminAccessReport> {
  const [rows, meta] = await Promise.all([
    prisma.platformAccessRequest.findMany({
      where: { user: { disabledAt: null } },
      include: { user: { select: { id: true, name: true, email: true, platformConnections: { where: { platform: { in: [...ACCESS_PLATFORMS] } }, select: { platform: true, publicConfig: true } } } } },
      orderBy: { requestedAt: 'desc' },
      take: 500,
    }),
    getPlatformApp('META'),
  ]);
  // Both platforms' testers are added on the Meta app's own Roles page (Instagram's app ID is not
  // the Meta app ID, so without a saved Meta app the admin picks the app from the list).
  const rolesUrl = meta && /^\d+$/.test(meta.clientId) ? `https://developers.facebook.com/apps/${meta.clientId}/roles/roles/` : 'https://developers.facebook.com/apps/';
  const apps: AdminAccessReport['apps'] = [];
  for (const platform of ACCESS_PLATFORMS) {
    const app = await getPlatformApp(APP_FOR[platform]);
    if (app) apps.push({ platform, inviteOnly: app.extra.openToAll !== 'yes', canOpen: app.source === 'db', rolesUrl });
  }
  return {
    testerLimit: TESTER_LIMIT,
    apps,
    requests: rows.filter((r) => isAccessPlatform(r.platform)).map((r) => ({
      id: r.id,
      platform: r.platform as AccessPlatform,
      ...view(r.platform as AccessPlatform, r),
      connected: signedIn(r.user.platformConnections.filter((c) => c.platform === r.platform)),
      user: { id: r.user.id, name: r.user.name, email: r.user.email },
    })),
  };
}

/** INVITED: the admin added them on Meta. SENT_BACK: the profile could not be found. */
export async function setAccessStatus(id: string, status: unknown, handle: unknown, actorId: string): Promise<void> {
  if (status !== 'INVITED' && status !== 'SENT_BACK' && status !== 'PENDING') throw new AccessRequestError('Choose a valid status.', 400);
  const row = await prisma.platformAccessRequest.findUnique({ where: { id } });
  if (!row) throw new AccessRequestError('This request no longer exists.', 404);
  // Only the ID the admin was looking at: the user may have corrected it a moment ago.
  const { count } = await prisma.platformAccessRequest.updateMany({
    where: { id, handle: typeof handle === 'string' ? handle : row.handle },
    data: { status, invitedAt: status === 'INVITED' ? new Date() : null },
  });
  if (!count) throw new AccessRequestError('They just changed their details. Check the new ID and try again.', 409);
  if (status === 'INVITED') await log('CONNECT_ACCESS_INVITED', `Marked as invited to connect ${label(row.platform)}.`, { actorId, targetUserId: row.userId, platform: row.platform });
}

export async function deleteAccessRequest(id: string): Promise<void> {
  await prisma.platformAccessRequest.deleteMany({ where: { id } });
}

/** Turns the invitation step off (Meta approved the app) or back on. */
export async function setOpenToAll(platform: unknown, open: unknown, actorId: string): Promise<void> {
  if (!isAccessPlatform(platform) || typeof open !== 'boolean') throw new AccessRequestError('Choose a platform and a setting.', 400);
  const app = await getPlatformApp(APP_FOR[platform]);
  if (!app) throw new AccessRequestError(`Set up the ${label(platform)} app first.`, 400);
  if (app.source !== 'db') throw new AccessRequestError('These keys are in the server file. Save them on this page first, then change this setting.', 400);
  await mergePlatformAppExtra(APP_FOR[platform], { openToAll: open ? 'yes' : 'no' });
  await log('CONNECT_ACCESS_MODE_CHANGED', open ? `${label(platform)} opened to everyone.` : `${label(platform)} set to invited people only.`, { actorId, platform });
}
