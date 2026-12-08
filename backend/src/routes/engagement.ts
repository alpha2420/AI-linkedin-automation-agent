// Engagement autopilot API (Settings → Autopilot). Every query is scoped to the signed-in user.

import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';
import { queueJob } from '../queue/queue';
import { isGeminiConfigured } from '../services/ai/client';
import { getBrowserStatus } from '../services/automation';
import { HARD_LIMITS, commentBudget, defaultAccount, likeBudget, reengageBudget } from '../services/engagement/budget';
import {
  SettingsValidationError, getSettingsRow, profileReadiness, saveSettings, toDTO, validateSettingsPatch,
} from '../services/engagement/settings';
import { isPaused } from '../services/engagement/state';
import { addDays } from '../services/engagement/rules';
import { campaignDayKey, dayBoundsInTimezone } from '../services/dayBounds';

const router = Router();
const DAY_MS = 86_400_000;

async function browserRunning(userId: string): Promise<boolean> {
  const s: any = await getBrowserStatus(userId).catch(() => null);
  return s?.status === 'RUNNING';
}

router.get('/settings', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const [row, memory] = await Promise.all([getSettingsRow(userId), prisma.aIMemory.findUnique({ where: { userId } })]);
    return res.json({ settings: toDTO(row), ...profileReadiness(memory), aiConfigured: isGeminiConfigured(), limits: { ...HARD_LIMITS } });
  } catch (err: any) {
    console.error('[Engagement] settings read failed:', err?.message);
    return res.status(500).json({ error: 'Could not load Autopilot settings.' });
  }
});

router.put('/settings', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const current = await getSettingsRow(userId);
    const data = validateSettingsPatch(req.body, current);
    const saved = await saveSettings(userId, data);
    return res.json({ settings: toDTO(saved) });
  } catch (err: any) {
    if (err instanceof SettingsValidationError) return res.status(400).json({ error: err.message, field: err.field });
    console.error('[Engagement] settings save failed:', err?.message);
    return res.status(500).json({ error: 'Could not save Autopilot settings.' });
  }
});

router.get('/stats', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const settings = await getSettingsRow(userId);
    const tz = (await defaultAccount(userId))?.timezone || 'UTC';
    const now = new Date();
    const [likes, comments, reengage, running] = await Promise.all([
      likeBudget({ userId, now }), commentBudget(userId, settings, tz, now), reengageBudget(userId, settings, tz, now), browserRunning(userId),
    ]);
    const last7Days = [];
    for (let i = 6; i >= 0; i--) {
      const day = new Date(now.getTime() - i * DAY_MS);
      const { start, end } = dayBoundsInTimezone(day, tz);
      const [l, c, r] = await Promise.all([
        prisma.engagedPost.count({ where: { userId, likedAt: { gte: start, lt: end } } }),
        prisma.commentSuggestion.count({ where: { userId, kind: 'OUTBOUND', status: 'REPLIED', sentAt: { gte: start, lt: end } } }),
        prisma.reengagementContact.count({ where: { userId, contactedAt: { gte: start, lt: end } } }),
      ]);
      last7Days.push({ date: campaignDayKey(day, tz), likes: l, comments: c, reengage: r });
    }
    return res.json({
      today: {
        likes: { used: likes.used, limit: likes.limit, warmUp: likes.warmUp },
        comments: { posted: comments.posted.used, drafted: comments.drafted.used, limit: comments.posted.limit },
        reengage: { sent: reengage.sent.used, drafted: reengage.drafted.used, limit: reengage.sent.limit },
      },
      last7Days,
      pausedUntil: isPaused(settings, now) ? settings.pausedUntil!.toISOString() : null,
      pauseReason: isPaused(settings, now) ? settings.pauseReason : null,
      lastFeedRunAt: settings.lastFeedRunAt?.toISOString() ?? null,
      lastReengageRunAt: settings.lastReengageRunAt?.toISOString() ?? null,
      browserRunning: running,
    });
  } catch (err: any) {
    console.error('[Engagement] stats failed:', err?.message);
    return res.status(500).json({ error: 'Could not load Autopilot numbers.' });
  }
});

router.get('/activity', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const type = req.query.type === 'reengage' ? 'reengage' : req.query.type === 'feed' || req.query.type === undefined ? 'feed' : null;
    if (!type) return res.status(400).json({ error: 'type must be feed or reengage', field: 'type' });
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const cursor = typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : null;

    if (type === 'feed') {
      if (cursor && !(await prisma.engagedPost.findFirst({ where: { id: cursor, userId }, select: { id: true } }))) return res.json({ items: [], nextCursor: null });
      const rows = await prisma.engagedPost.findMany({
        where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      const page = rows.slice(0, limit);
      const drafts = await prisma.commentSuggestion.findMany({
        where: { userId, kind: 'OUTBOUND', engagedPostId: { in: page.map((r) => r.id) } }, select: { id: true, engagedPostId: true },
      });
      const draftBy = new Map(drafts.map((d) => [d.engagedPostId, d.id]));
      return res.json({
        items: page.map((r) => ({
          id: r.id, at: r.updatedAt.toISOString(), action: r.action, skipReason: r.skipReason, postUrl: r.postUrl,
          authorName: r.authorName, authorHeadline: r.authorHeadline, excerpt: r.excerpt, relevance: r.relevance,
          reason: r.reason, source: r.source, commentDraftId: draftBy.get(r.id) ?? null,
        })),
        nextCursor: rows.length > limit ? page[page.length - 1].id : null,
      });
    }

    if (cursor && !(await prisma.reengagementContact.findFirst({ where: { id: cursor, userId }, select: { id: true } }))) return res.json({ items: [], nextCursor: null });
    const rows = await prisma.reengagementContact.findMany({
      where: { userId }, orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }], take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const iso = (d: Date | null) => d?.toISOString() ?? null;
    return res.json({
      items: page.map((r) => ({
        id: r.id, at: r.checkedAt.toISOString(), personName: r.personName, profileUrl: r.profileUrl, threadUrl: r.threadUrl,
        verdict: r.verdict, reason: r.reason, currentRole: r.currentRole, currentCompany: r.currentCompany,
        lastActivityAt: iso(r.lastActivityAt), draftId: r.draftId, contactedAt: iso(r.contactedAt), nextEligibleAt: iso(r.nextEligibleAt),
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    });
  } catch (err: any) {
    console.error('[Engagement] activity failed:', err?.message);
    return res.status(500).json({ error: 'Could not load the activity log.' });
  }
});

router.post('/run', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const feature = req.body?.feature;
    if (feature !== 'feed' && feature !== 'reengage') return res.status(400).json({ error: 'feature must be feed or reengage', field: 'feature' });
    const [settings, memory] = await Promise.all([getSettingsRow(userId), prisma.aIMemory.findUnique({ where: { userId } })]);
    const ready = profileReadiness(memory);
    if (!ready.profileReady) return res.status(400).json({ error: 'Fill in About you first (what you sell and who you sell to).', missingProfile: ready.missingProfile });
    if (!isGeminiConfigured()) return res.status(409).json({ error: 'AI is not configured on this server.' });
    if (feature === 'feed' ? !settings.feedEnabled : !settings.reengageEnabled) return res.status(409).json({ error: 'Turn this feature on first.' });
    if (isPaused(settings)) return res.status(409).json({ error: settings.pauseReason || 'Engagement is paused. Click Resume first.' });
    if (!(await browserRunning(userId))) return res.status(409).json({ error: 'Start the browser first.' });
    const type = feature === 'feed' ? 'ENGAGE_FEED' : 'ENGAGE_REENGAGE';
    const active = await prisma.job.findFirst({ where: { userId, type, status: { in: ['PENDING', 'PROCESSING'] } }, select: { id: true } });
    if (active) return res.status(409).json({ error: 'A run is already in progress.' });
    const job = await queueJob(type, { userId }, userId);
    return res.status(202).json({ jobId: job.id });
  } catch (err: any) {
    console.error('[Engagement] run failed:', err?.message);
    return res.status(500).json({ error: 'Could not start the run.' });
  }
});

router.post('/resume', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const saved = await saveSettings(req.userId!, { pausedUntil: null, pauseReason: null });
    return res.json({ settings: toDTO(saved) });
  } catch (err: any) {
    console.error('[Engagement] resume failed:', err?.message);
    return res.status(500).json({ error: 'Could not resume.' });
  }
});

router.post('/reengage/:contactId/skip', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const contact = await prisma.reengagementContact.findFirst({ where: { id: req.params.contactId, userId } });
    if (!contact) return res.status(404).json({ error: 'Conversation not found.' });
    const settings = await getSettingsRow(userId);
    await prisma.reengagementContact.update({
      where: { id: contact.id },
      data: { verdict: 'NOT_FIT', reason: 'Skipped by you.', nextEligibleAt: addDays(new Date(), settings.reengageCooldownDays), draftId: null },
    });
    if (contact.draftId) {
      await prisma.suggestedReply.updateMany({ where: { id: contact.draftId, userId, kind: 'REENGAGE', status: 'PENDING' }, data: { status: 'REJECTED' } });
    }
    return res.json({ ok: true });
  } catch (err: any) {
    console.error('[Engagement] skip failed:', err?.message);
    return res.status(500).json({ error: 'Could not skip this conversation.' });
  }
});

export default router;
