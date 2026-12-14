// /api/platforms — multi-platform posting: platforms and connections, validation, suggested
// times, AI rewrite, video upload, publish now / retry / cancel. Thin HTTP layer: the logic
// lives in services/platforms/*.

import { MAX_POST_IMAGES } from '../services/platforms/slides';
import { Router, Request, Response } from 'express';
import fs from 'fs';
import { authenticateToken, AuthenticatedRequest, validateSessionToken } from './auth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';
import { isAdminUser } from '../services/adminAccess';
import { getPlatformApp, isPlatformAppConfigured } from '../services/platforms/platformApps';
import { completeConnect, isOAuthAvailable, startConnect } from '../services/platforms/oauth/connectService';
import { ConnectFlowError } from '../services/platforms/oauth/types';
import { backendBase, connectResultUrl, providerFromSegment, type OAuthPlatform } from '../services/platforms/oauth/urls';
import { AccessRequestError, accessFor, submitAccessRequest } from '../services/platforms/accessRequests';
import prisma from '../db';
import { aiRateLimit } from '../services/aiGuards';
import { resolveUserTimezone } from '../services/autopilot';
import { ownedUploadPath, saveOwnedUpload } from '../services/uploadMedia';
import { getPublisher, listPlatforms } from '../services/platforms/registry';
import { ConnectionError, createConnection, createSharedTelegramConnection, deleteConnection, listConnections, testConnection } from '../services/platforms/connections';
import { validateForPlatform } from '../services/platforms/validation';
import { suggestTimes, type HistorySample } from '../services/platforms/bestTime';
import { rewriteForPlatform } from '../services/platforms/rewrite';
import { publicMediaAvailable } from '../services/platforms/publicMedia';
import { TargetActionError, cancelTarget, publishNow, retryTarget } from '../services/platforms/targetDispatcher';
import { telegramVerifyCode } from '../services/platforms/telegramOwnership';
import { defaultHttpClient, requestJson } from '../services/platforms/http';
import { isPlatformId, MEDIA_TYPES, type MediaType, type PlatformId } from '../services/platforms/types';

const router = Router();

export const VIDEO_MAX_BYTES = 200 * 1024 * 1024;

async function linkedInConnected(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { linkedinAccessToken: true, linkedinId: true, linkedinTokenExpiry: true } });
  if (!user?.linkedinAccessToken || !user?.linkedinId) return false;
  // LinkedIn tokens last 60 days with no refresh: once expired, show "Connect" again, not "Connected".
  return user.linkedinAccessToken.startsWith('mock_') || !user.linkedinTokenExpiry || user.linkedinTokenExpiry > new Date();
}

function sendError(res: Response, error: unknown, fallback: string) {
  if (error instanceof ConnectionError) return res.status(error.status).json({ error: error.message, ...(error.field ? { field: error.field } : {}) });
  if (error instanceof AccessRequestError) return res.status(error.status).json({ error: error.message, ...(error.field ? { field: error.field } : {}) });
  if (error instanceof TargetActionError) return res.status(error.status).json({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) });
  console.error(`[Platforms] ${fallback}:`, (error as any)?.message || error);
  return res.status(500).json({ error: fallback });
}

/** How each platform can be connected. 'oauth' / 'shared_bot' are usable only when appConfigured. */
const CONNECT_METHODS: Record<PlatformId, ('oauth' | 'shared_bot' | 'paste')[]> = {
  LINKEDIN: ['oauth'],
  INSTAGRAM: ['oauth', 'paste'],
  FACEBOOK: ['oauth', 'paste'],
  X: ['oauth', 'paste'],
  TELEGRAM: ['shared_bot', 'paste'],
  DISCORD: ['paste'],
};

// The shared bot's @username, for the user guide. Saved by Admin → Platform apps → Test; a bot set
// only in .env (TELEGRAM_BOT_TOKEN) has none saved, so ask Telegram once and remember it.
const botUsernameCache = new Map<string, string>();
async function sharedBotUsername(app: Awaited<ReturnType<typeof getPlatformApp>>): Promise<string | null> {
  if (!app) return null;
  if (app.extra.botUsername) return app.extra.botUsername;
  const cached = botUsernameCache.get(app.secret);
  if (cached) return cached;
  try {
    const me = await requestJson<{ result?: { username?: string } }>(defaultHttpClient, `https://api.telegram.org/bot${app.secret}/getMe`, { method: 'GET' }, 'Telegram getMe');
    const username = me.result?.username || '';
    if (username) botUsernameCache.set(app.secret, username);
    return username || null;
  } catch {
    return null;
  }
}

async function appConfiguredFor(platform: PlatformId): Promise<boolean> {
  switch (platform) {
    case 'LINKEDIN': return isPlatformAppConfigured('LINKEDIN');
    case 'INSTAGRAM': case 'FACEBOOK': case 'X': return isOAuthAvailable(platform);
    case 'TELEGRAM': return isPlatformAppConfigured('TELEGRAM_BOT');
    default: return false;
  }
}

// GET /api/platforms — every platform with capabilities, credential fields, how it connects,
// whether the admin has set its app up, and the user's connections.
router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const [connections, linkedIn, isAdmin, telegramApp] = await Promise.all([
      listConnections(req.userId!), linkedInConnected(req.userId!), isAdminUser(req.userId, req.impersonatorId), getPlatformApp('TELEGRAM_BOT'),
    ]);
    const botUsername = await sharedBotUsername(telegramApp);
    const platforms = [];
    for (const p of listPlatforms()) {
      const own = p.id === 'LINKEDIN' ? [] : connections.filter((c) => c.platform === p.id);
      const access = await accessFor(req.userId!, p.id, { isAdmin, connections: own });
      platforms.push({
        id: p.id, name: p.name, capabilities: p.capabilities, credentialFields: p.credentialFields,
        connected: p.id === 'LINKEDIN' ? linkedIn : own.length > 0, connections: own,
        connectMethods: CONNECT_METHODS[p.id],
        appConfigured: await appConfiguredFor(p.id),
        ...(access ? { access } : {}),
        ...(p.id === 'TELEGRAM' && botUsername ? { sharedBotUsername: botUsername } : {}),
      });
    }
    return res.json({ platforms, publicMediaAvailable: publicMediaAvailable(), isAdmin });
  } catch (error) {
    return sendError(res, error, 'Could not load platforms.');
  }
});

// GET /api/platforms/access/:platform — how far this user's request to connect has got
// (null when they can simply connect).
router.get('/access/:platform', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const platform = String(req.params.platform || '').toUpperCase();
  if (!isPlatformId(platform)) return res.status(404).json({ error: 'Unknown platform.' });
  try {
    const [isAdmin, connections] = await Promise.all([isAdminUser(req.userId, req.impersonatorId), listConnections(req.userId!)]);
    return res.json({ access: await accessFor(req.userId!, platform, { isAdmin, connections: connections.filter((c) => c.platform === platform) }) });
  } catch (error) {
    return sendError(res, error, 'Could not check your request.');
  }
});

// POST /api/platforms/access/:platform — { profile }: the user's profile link, username or ID.
router.post('/access/:platform', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.status(201).json({ access: await submitAccessRequest(req.userId!, String(req.params.platform || '').toUpperCase(), req.body?.profile) });
  } catch (error) {
    return sendError(res, error, 'Could not send your request. Please try again.');
  }
});

// GET /api/platforms/oauth/:provider/start — top-level navigation from "Connect" (session cookie).
// Sends the user to the platform's sign-in page, or back to the app with ?platforms=error.
// A signed-out browser goes back to the app with "signed_out" instead of a raw 401 page.
router.get('/oauth/:provider/start', async (req: Request, res: Response) => {
  const segment = String(req.params.provider || '');
  if (segment.toLowerCase() === 'linkedin') return res.redirect(`${backendBase(req)}/api/linkedin/auth/login`);
  const platform = providerFromSegment(segment);
  if (!platform) return res.redirect(connectResultUrl(segment.toUpperCase().slice(0, 20), { error: 'unknown_platform' }));
  const userId = await sessionUser(req);
  if (!userId) return res.redirect(connectResultUrl(platform, { error: 'signed_out' }));
  try {
    return res.redirect(await startConnect(userId, platform, backendBase(req)));
  } catch (error: any) {
    if (error instanceof ConnectFlowError) return res.redirect(connectResultUrl(platform, { error: error.code }));
    console.error(`[Platforms] ${platform} connect start failed:`, error?.message || error);
    return res.redirect(connectResultUrl(platform, { error: 'token_failed' }));
  }
});

async function sessionUser(req: Request): Promise<string | null> {
  const token = req.cookies?.[AUTH_COOKIE_NAME];
  if (typeof token !== 'string' || !token) return null;
  try { return await validateSessionToken(token); } catch { return null; }
}

// GET /api/platforms/oauth/:provider/callback — the platform sends the user back here.
// No auth middleware: the signed state names the user, and the browser's own session must match.
router.get('/oauth/:provider/callback', async (req: Request, res: Response) => {
  const platform = providerFromSegment(String(req.params.provider || ''));
  if (!platform) return res.redirect(connectResultUrl('UNKNOWN', { error: 'unknown_platform' }));
  try {
    const result = await completeConnect(platform as OAuthPlatform, req.query as any, await sessionUser(req), backendBase(req));
    return res.redirect(connectResultUrl(platform, result));
  } catch (error: any) {
    if (error instanceof ConnectFlowError) {
      if (error.code === 'token_failed') console.error(`[Platforms] ${platform} connect failed:`, error.message);
      return res.redirect(connectResultUrl(platform, { error: error.code }));
    }
    console.error(`[Platforms] ${platform} connect callback failed:`, error?.message || error);
    return res.redirect(connectResultUrl(platform, { error: 'token_failed' }));
  }
});

// GET /api/platforms/connections/telegram-shared/code — the personal code the user posts in their
// channel to prove they control it (see telegramOwnership.ts).
router.get('/connections/telegram-shared/code', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const botUsername = await sharedBotUsername(await getPlatformApp('TELEGRAM_BOT'));
  return res.json({ code: telegramVerifyCode(req.userId!), botUsername });
});

// POST /api/platforms/connections/telegram-shared — "Use our bot": { chatId } (@name, t.me link or id).
router.post('/connections/telegram-shared', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const connection = await createSharedTelegramConnection(req.userId!, req.body?.chatId);
    return res.status(201).json({ connection });
  } catch (error) {
    return sendError(res, error, 'Could not connect the Telegram channel.');
  }
});

// POST /api/platforms/connections — test the credentials live, save only if they work.
router.post('/connections', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { platform, fields } = req.body || {};
  if (!isPlatformId(platform)) return res.status(400).json({ error: 'Choose a platform.' });
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return res.status(400).json({ error: 'fields are required.' });
  try {
    const connection = await createConnection(req.userId!, platform, fields);
    return res.status(201).json({ connection });
  } catch (error) {
    return sendError(res, error, 'Could not save the connection.');
  }
});

router.post('/connections/:id/test', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await testConnection(req.userId!, req.params.id));
  } catch (error) {
    return sendError(res, error, 'Could not test the connection.');
  }
});

// DELETE /api/platforms/linkedin — sign out of LinkedIn publishing: forget the token (and ask
// LinkedIn to revoke it, best effort). Scheduled LinkedIn posts are NOT cancelled: they publish
// normally if the user reconnects before they are due, otherwise they fail with "Connect LinkedIn".
// Campaigns and the engagement autopilot use the browser session, not this token, so they are unaffected.
router.delete('/linkedin', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { linkedinAccessToken: true } });
    const token = user?.linkedinAccessToken || '';
    await prisma.user.update({ where: { id: userId }, data: { linkedinAccessToken: null, linkedinId: null, linkedinTokenExpiry: null } });
    if (token && !token.startsWith('mock_')) {
      const app = await getPlatformApp('LINKEDIN');
      if (app) {
        fetch('https://www.linkedin.com/oauth/v2/revoke', {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: app.clientId, client_secret: app.secret, token }),
        }).catch(() => undefined); // the token is already forgotten here; revoking is a courtesy
      }
    }
    const scheduledPosts = await prisma.postTarget.count({ where: { platform: 'LINKEDIN', status: 'SCHEDULED', post: { userId } } });
    return res.json({ disconnected: true, scheduledPosts });
  } catch (error) {
    return sendError(res, error, 'Could not disconnect LinkedIn.');
  }
});

router.delete('/connections/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await deleteConnection(req.userId!, req.params.id));
  } catch (error) {
    return sendError(res, error, 'Could not remove the connection.');
  }
});

function parseMediaType(value: unknown): MediaType {
  return typeof value === 'string' && (MEDIA_TYPES as readonly string[]).includes(value) ? value as MediaType : 'NONE';
}

async function mediaBytes(url: unknown, userId: string): Promise<number | null> {
  if (typeof url !== 'string' || !url) return null;
  const file = await ownedUploadPath(url, userId);
  if (!file) return null;
  try { return (await fs.promises.stat(file)).size; } catch { return null; }
}

// POST /api/platforms/validate — per-platform issues for a draft (limits, media, connection).
router.post('/validate', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { content, mediaType: rawMediaType, imageUrl, imageUrls, videoUrl, targets } = req.body || {};
  if (!Array.isArray(targets) || targets.length > 12) return res.status(400).json({ error: 'targets must be an array (at most 12).' });
  try {
    const mediaType = parseMediaType(rawMediaType);
    const pictures: unknown[] = Array.isArray(imageUrls) && imageUrls.length ? imageUrls.slice(0, MAX_POST_IMAGES) : [imageUrl];
    const sizes = await Promise.all((mediaType === 'VIDEO' ? [videoUrl] : pictures).map((url) => mediaBytes(url, req.userId!)));
    const bytes = Math.max(0, ...sizes.map((n) => n || 0)) || null;
    const imageTypes = mediaType === 'IMAGE' ? pictures.map((url) => /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(String(url || ''))?.[1]?.toLowerCase()).filter((t): t is string => !!t) : undefined;
    const [connections, linkedIn] = await Promise.all([listConnections(req.userId!), linkedInConnected(req.userId!)]);
    const results = [];
    for (const target of targets) {
      if (!isPlatformId(target?.platform)) return res.status(400).json({ error: `Unknown platform: ${String(target?.platform).slice(0, 40)}` });
      const publisher = getPublisher(target.platform);
      const text = typeof target.contentOverride === 'string' && target.contentOverride.trim() ? target.contentOverride : String(content || '');
      results.push({
        platform: target.platform,
        issues: validateForPlatform(publisher.capabilities, {
          platformName: publisher.name, text, mediaType, mediaBytes: bytes, imageTypes, publicMediaAvailable: publicMediaAvailable(),
          connected: target.platform === 'LINKEDIN' ? linkedIn : connections.some((c) => c.platform === target.platform),
        }),
      });
    }
    return res.json({ results });
  } catch (error) {
    return sendError(res, error, 'Could not check the post.');
  }
});

// POST /api/platforms/best-times — top 3 suggested times per platform, with a reason each.
router.post('/best-times', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { platforms, from, days } = req.body || {};
  if (!Array.isArray(platforms) || !platforms.length || platforms.length > 6 || !platforms.every(isPlatformId)) {
    return res.status(400).json({ error: 'platforms must list 1-6 known platforms.' });
  }
  const start = from ? new Date(from) : new Date();
  if (isNaN(start.getTime())) return res.status(400).json({ error: 'from must be a valid date.' });
  try {
    const userId = req.userId!;
    const timezone = await resolveUserTimezone(userId);
    const suggestions = [];
    for (const platform of [...new Set(platforms as PlatformId[])]) {
      const [published, scheduled] = await Promise.all([
        prisma.postTarget.findMany({
          where: { platform, status: 'PUBLISHED', publishedAt: { not: null }, post: { userId, linkedInAccountId: null, statsSyncedAt: { not: null } } },
          select: { publishedAt: true, post: { select: { impressions: true, likes: true, comments: true, shares: true } } },
          orderBy: { publishedAt: 'desc' },
          take: 200,
        }),
        prisma.postTarget.findMany({
          where: { platform, status: 'SCHEDULED', post: { userId, linkedInAccountId: null } },
          select: { scheduledTime: true },
          take: 500,
        }),
      ]);
      const history: HistorySample[] = published.map((t) => ({
        publishedAt: t.publishedAt!,
        engagement: t.post.impressions > 0 ? t.post.impressions : t.post.likes + t.post.comments + t.post.shares,
      }));
      suggestions.push({
        platform,
        times: suggestTimes(platform, timezone, history, start, { userId, days: Number(days) || 7, taken: scheduled.map((s) => s.scheduledTime) }),
      });
    }
    return res.json({ timezone, suggestions });
  } catch (error) {
    return sendError(res, error, 'Could not suggest times.');
  }
});

// POST /api/platforms/rewrite — AI adapts the text to one platform (user reviews before use).
router.post('/rewrite', authenticateToken, aiRateLimit(), async (req: AuthenticatedRequest, res: Response) => {
  const { content, platform, mediaType } = req.body || {};
  if (typeof content !== 'string' || !content.trim()) return res.status(400).json({ error: 'Write the post first.' });
  if (content.length > 20_000) return res.status(400).json({ error: 'The post is too long to adapt (20,000 characters max).' });
  if (!isPlatformId(platform)) return res.status(400).json({ error: 'Choose a platform.' });
  try {
    const publisher = getPublisher(platform);
    const memory = await prisma.aIMemory.findUnique({ where: { userId: req.userId! }, select: { companyName: true, industry: true, preferredTone: true, brandVoice: true } });
    const result = await rewriteForPlatform(content, platform, publisher.name, publisher.capabilities, parseMediaType(mediaType),
      memory ? { name: memory.companyName, industry: memory.industry, tone: memory.preferredTone || memory.brandVoice } : null);
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'The AI could not adapt the post right now. Try again in a moment.');
  }
});

/** mp4 / mov from the file's first bytes ("ftyp" box); the filename is never trusted. */
export function detectVideoType(data: Buffer): 'mp4' | 'mov' | null {
  if (data.length < 12 || data.subarray(4, 8).toString('ascii') !== 'ftyp') return null;
  return data.subarray(8, 12).toString('ascii') === 'qt  ' ? 'mov' : 'mp4';
}

// POST /api/platforms/upload-video — raw binary (Content-Type video/* or application/octet-stream)
// or JSON { base64 } like upload-image. Up to 200 MB, mp4 or mov.
router.post('/upload-video', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    let data: Buffer | null = null;
    if (Buffer.isBuffer(req.body)) {
      data = req.body;
    } else if (typeof req.body?.base64 === 'string') {
      const cleaned = req.body.base64.replace(/^data:[^;]+;base64,/, '');
      if (cleaned.length > Math.ceil(VIDEO_MAX_BYTES * 4 / 3) + 4) return res.status(400).json({ error: 'Videos must be 200 MB or smaller.' });
      data = Buffer.from(cleaned, 'base64');
    }
    if (!data || !data.length) return res.status(400).json({ error: 'Choose a video to upload.' });
    if (data.length > VIDEO_MAX_BYTES) return res.status(400).json({ error: 'Videos must be 200 MB or smaller.' });
    const type = detectVideoType(data);
    if (!type) return res.status(400).json({ error: 'Use an MP4 or MOV video.' });
    const name = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_video.${type}`;
    const uploadUrl = saveOwnedUpload(req.userId!, name, data);
    const proxyPrefix = (req as any).proxyPrefix || '';
    const protocol = proxyPrefix ? 'https' : req.protocol;
    return res.status(201).json({ videoUrl: `${protocol}://${req.get('host')}${proxyPrefix}${uploadUrl}`, bytes: data.length, type });
  } catch (error) {
    return sendError(res, error, 'Could not upload the video.');
  }
});

// POST /api/platforms/posts/:id/publish-now — send the selected (or all unsent) targets now.
router.post('/posts/:id/publish-now', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { targetIds } = req.body || {};
  if (targetIds !== undefined && (!Array.isArray(targetIds) || targetIds.some((id: unknown) => typeof id !== 'string') || targetIds.length > 12)) {
    return res.status(400).json({ error: 'targetIds must be a list of target ids.' });
  }
  try {
    return res.json({ targets: await publishNow(req.params.id, req.userId!, targetIds) });
  } catch (error) {
    return sendError(res, error, 'Could not start publishing.');
  }
});

router.post('/targets/:id/retry', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { connectionId } = req.body || {};
  if (connectionId !== undefined && typeof connectionId !== 'string') return res.status(400).json({ error: 'connectionId must be text.' });
  try {
    return res.json({ target: await retryTarget(req.params.id, req.userId!, connectionId) });
  } catch (error) {
    return sendError(res, error, 'Could not retry.');
  }
});

router.post('/targets/:id/cancel', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json({ target: await cancelTarget(req.params.id, req.userId!) });
  } catch (error) {
    return sendError(res, error, 'Could not cancel.');
  }
});

export default router;
