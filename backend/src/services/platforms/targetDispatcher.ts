// Publishes post targets. The scheduler cron calls claimDueTargets() every minute: due targets
// are claimed atomically (SCHEDULED → PROCESSING) and handed to the worker, which runs
// publishTarget() (Template Method: load → validate → adapter.publish → record → aggregate).
// A target that went live is never sent again: it is recorded PUBLISHED with its external id
// right after the platform answers, and nothing re-queues a target with an external id.

import fs from 'fs';
import prisma from '../../db';
import { queueJob } from '../../queue/queue';
import { persistWithRetry } from '../persistOutcome';
import { ownedUploadPath } from '../uploadMedia';
import { linkedInCredentials } from '../publisher';
import { getPostingRules, isPostingDayAllowed, resolveUserTimezone } from '../autopilot';
import { dayBoundsInTimezone } from '../dayBounds';
import { getPublisher } from './registry';
import { freshCredentials } from './oauth/credentialRefresh';
import { hasErrors, validateForPlatform } from './validation';
import { publicMediaAvailable, signMediaUrl } from './publicMedia';
import { POSSIBLY_LIVE_NOTE, PlatformError, isNetworkError, isRetryable, mightAlreadyBeLive } from './http';
import { refreshPostStatus, serializeTarget, TARGET_INCLUDE, type TargetDto } from './targetStore';
import type { Credentials, MediaType, PlatformId, PublicConfig, PublishInput } from './types';

export const MAX_TARGET_ATTEMPTS = 3;
/** Wait before attempt 2 and attempt 3 after a temporary failure (5 min, then 30 min; 2 h spare). */
export const RETRY_BACKOFF_MS = [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
/** A target this far past its time (and never attempted) is MISSED instead of published late. */
export const MISSED_AFTER_MS = 6 * 60 * 60_000;
/** A target stuck in PROCESSING this long (worker crash) is failed for the user to check. */
export const STALE_PROCESSING_MS = 30 * 60_000;

export type EnqueueFn = (targetId: string, userId: string) => Promise<void>;

const defaultEnqueue: EnqueueFn = async (targetId, userId) => {
  await queueJob('PUBLISH_TARGET', { targetId, userId }, userId);
};

export function effectiveMediaType(post: { mediaType?: string | null; imageUrl?: string | null; videoUrl?: string | null }): MediaType {
  const stored = (post.mediaType || 'NONE').toUpperCase();
  if (stored === 'VIDEO' && post.videoUrl) return 'VIDEO';
  if ((stored === 'IMAGE' || stored === 'DOCUMENT') && post.imageUrl) return stored as MediaType;
  if (post.videoUrl) return 'VIDEO';
  if (post.imageUrl) return post.imageUrl.toLowerCase().split('?')[0].endsWith('.pdf') ? 'DOCUMENT' : 'IMAGE';
  return 'NONE';
}

// ── Claiming ──────────────────────────────────────────────────────────────────────────────

interface LinkedInGate { allowed: boolean; remaining: number }

/** Posting rules (allowed days, posts per day) apply to LinkedIn targets only, as before. */
async function linkedInGate(userId: string, now: Date): Promise<LinkedInGate> {
  const [rules, timezone] = await Promise.all([getPostingRules(userId), resolveUserTimezone(userId)]);
  if (!isPostingDayAllowed(rules.postingFrequency, now, rules.allowedWeekDays, rules.allowedMonthDay, timezone)) {
    return { allowed: false, remaining: 0 };
  }
  const { start, end } = dayBoundsInTimezone(now, timezone);
  const [targetsToday, legacyToday] = await Promise.all([
    prisma.postTarget.count({ where: { platform: 'LINKEDIN', status: 'PUBLISHED', publishedAt: { gte: start, lt: end }, post: { userId, linkedInAccountId: null } } }),
    prisma.scheduledPost.count({ where: { userId, linkedInAccountId: null, status: 'PUBLISHED', publishedAt: { gte: start, lt: end }, targets: { none: {} } } }),
  ]);
  const remaining = rules.postsPerDay - targetsToday - legacyToday;
  return { allowed: remaining > 0, remaining };
}

async function claim(targetId: string): Promise<boolean> {
  const result = await prisma.postTarget.updateMany({
    where: { id: targetId, status: 'SCHEDULED', externalId: null },
    data: { status: 'PROCESSING', attempts: { increment: 1 }, lastError: null, nextAttemptAt: null },
  });
  return result.count === 1;
}

async function claimAndEnqueue(target: { id: string; postId: string }, userId: string, enqueue: EnqueueFn): Promise<boolean> {
  if (!await claim(target.id)) return false;
  await refreshPostStatus(target.postId);
  try {
    await enqueue(target.id, userId);
    return true;
  } catch (error: any) {
    // Nothing was sent: give the claim back so the next minute tries again.
    await prisma.postTarget.updateMany({
      where: { id: target.id, status: 'PROCESSING' },
      data: { status: 'SCHEDULED', attempts: { decrement: 1 }, lastError: `Could not queue: ${error?.message || 'unknown error'}` },
    }).catch(() => {});
    await refreshPostStatus(target.postId);
    return false;
  }
}

/** Fails targets left in PROCESSING by a crashed worker. Not retried automatically: it may be live. */
export async function reapStaleTargets(now: Date = new Date()): Promise<number> {
  const stale = await prisma.postTarget.findMany({
    where: { status: 'PROCESSING', updatedAt: { lt: new Date(now.getTime() - STALE_PROCESSING_MS) } },
    select: { id: true, postId: true },
  });
  for (const t of stale) {
    const updated = await prisma.postTarget.updateMany({
      where: { id: t.id, status: 'PROCESSING' },
      data: { status: 'FAILED', lastError: `Publishing was interrupted. ${POSSIBLY_LIVE_NOTE}` },
    });
    if (updated.count) await refreshPostStatus(t.postId);
  }
  return stale.length;
}

/** Boot recovery for a PUBLISH_TARGET job the worker was running when it died. */
export async function failInterruptedTarget(targetId: string): Promise<boolean> {
  const target = await prisma.postTarget.findUnique({ where: { id: targetId }, select: { postId: true } });
  if (!target) return false;
  const updated = await prisma.postTarget.updateMany({
    where: { id: targetId, status: 'PROCESSING', externalId: null },
    data: { status: 'FAILED', nextAttemptAt: null, lastError: `Publishing was interrupted. ${POSSIBLY_LIVE_NOTE}` },
  });
  if (updated.count) await refreshPostStatus(target.postId);
  return updated.count === 1;
}

let claiming = false;

/** Called every minute by the scheduler cron (personal calendar posts only). */
export async function claimDueTargets(now: Date = new Date(), enqueue: EnqueueFn = defaultEnqueue): Promise<{ queued: number; missed: number }> {
  if (claiming) return { queued: 0, missed: 0 };
  claiming = true;
  let queued = 0;
  let missed = 0;
  try {
    await reapStaleTargets(now);
    const due = await prisma.postTarget.findMany({
      where: {
        status: 'SCHEDULED',
        scheduledTime: { lte: now },
        externalId: null,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        post: { linkedInAccountId: null },
      },
      include: { post: { select: { userId: true } } },
      orderBy: { scheduledTime: 'asc' },
      take: 200,
    });

    const gates = new Map<string, LinkedInGate>();
    for (const target of due) {
      try {
        if (target.attempts === 0 && now.getTime() - target.scheduledTime.getTime() > MISSED_AFTER_MS) {
          const marked = await prisma.postTarget.updateMany({
            where: { id: target.id, status: 'SCHEDULED' },
            data: { status: 'MISSED', lastError: 'The scheduled time passed while publishing was unavailable. Pick a new time.' },
          });
          if (marked.count) { missed++; await refreshPostStatus(target.postId); }
          continue;
        }
        if (target.platform === 'LINKEDIN') {
          const userId = target.post.userId;
          if (!gates.has(userId)) gates.set(userId, await linkedInGate(userId, now));
          const gate = gates.get(userId)!;
          if (!gate.allowed || gate.remaining <= 0) continue; // stays SCHEDULED; rules may allow it later
          if (await claimAndEnqueue(target, userId, enqueue)) { gate.remaining -= 1; queued++; }
          continue;
        }
        if (await claimAndEnqueue(target, target.post.userId, enqueue)) queued++;
      } catch (error: any) {
        console.error(`[Platforms] Could not dispatch target ${target.id}:`, error?.message || error);
      }
    }
  } finally {
    claiming = false;
  }
  return { queued, missed };
}

// ── Publishing one target (worker) ───────────────────────────────────────────────────────

export interface PublishTargetResult { targetId: string; status: string; error?: string; url?: string | null; skipped?: boolean }

async function recordFailure(target: { id: string; postId: string; attempts: number }, error: unknown): Promise<PublishTargetResult> {
  let message = String((error as any)?.message || error || 'Unknown error').slice(0, 900);
  // A raw network error from outside an adapter (e.g. the LinkedIn core) is just as ambiguous.
  if (!(error instanceof PlatformError) && isNetworkError(error) && !mightAlreadyBeLive(message)) message = `${message} ${POSSIBLY_LIVE_NOTE}`;
  const retry = isRetryable(error) && target.attempts < MAX_TARGET_ATTEMPTS;
  const delay = RETRY_BACKOFF_MS[Math.min(Math.max(target.attempts - 1, 0), RETRY_BACKOFF_MS.length - 1)];
  await prisma.postTarget.updateMany({
    where: { id: target.id, status: 'PROCESSING', externalId: null },
    data: retry
      ? { status: 'SCHEDULED', nextAttemptAt: new Date(Date.now() + delay), lastError: `${message} (will retry automatically)` }
      : { status: 'FAILED', nextAttemptAt: null, lastError: message },
  }).catch((e: any) => console.error(`[Platforms] Could not record the failure of target ${target.id}:`, e?.message || e));
  await refreshPostStatus(target.postId);
  return { targetId: target.id, status: retry ? 'SCHEDULED' : 'FAILED', error: message };
}

async function fileSize(filePath: string | undefined): Promise<number | null> {
  if (!filePath) return null;
  try { return (await fs.promises.stat(filePath)).size; } catch { return null; }
}

/** Publishes one claimed (PROCESSING) target. Never throws for platform errors; returns the outcome. */
export async function publishTarget(targetId: string): Promise<PublishTargetResult> {
  const target = await prisma.postTarget.findUnique({ where: { id: targetId }, include: { post: true, connection: true } });
  if (!target) throw new Error(`Post target ${targetId} not found.`);
  if (target.externalId) {
    // Already live: make sure it is recorded as such, and never send it again.
    if (target.status !== 'PUBLISHED') {
      await prisma.postTarget.updateMany({ where: { id: target.id }, data: { status: 'PUBLISHED', lastError: null } });
      await refreshPostStatus(target.postId);
    }
    return { targetId, status: 'PUBLISHED', skipped: true, url: target.externalUrl };
  }
  if (target.status !== 'PROCESSING') return { targetId, status: target.status, skipped: true };

  const post = target.post;
  const platform = target.platform as PlatformId;
  let result;
  try {
    const publisher = getPublisher(platform);
    const mediaType = effectiveMediaType(post);
    const imagePath = post.imageUrl && (mediaType === 'IMAGE' || mediaType === 'DOCUMENT') ? (await ownedUploadPath(post.imageUrl, post.userId)) || undefined : undefined;
    const videoPath = post.videoUrl && mediaType === 'VIDEO' ? (await ownedUploadPath(post.videoUrl, post.userId)) || undefined : undefined;
    const mediaPath = mediaType === 'VIDEO' ? videoPath : imagePath;
    // Several pictures: every one must be there. Publishing with a slide missing would be wrong.
    const slides = mediaType === 'IMAGE' && post.imageUrls?.length > 1 ? post.imageUrls : [];
    const slidePaths = await Promise.all(slides.map((url) => ownedUploadPath(url, post.userId)));
    if (slidePaths.some((p) => !p)) return recordFailure(target, new Error('One of the pictures was not found on this server. Upload it again.'));
    if (platform !== 'LINKEDIN' && mediaType !== 'NONE' && !mediaPath) {
      return recordFailure(target, new Error('The attached file was not found on this server. Upload it again.'));
    }
    const input: PublishInput = {
      text: target.contentOverride ?? post.content,
      title: post.title,
      mediaType,
      imagePath,
      videoPath,
      imageUrl: post.imageUrl || undefined,
      userId: post.userId,
      ...(slides.length ? {
        imagePaths: slidePaths as string[],
        imageUrls: slides,
        mediaLayout: target.mediaLayout,
        ...(publisher.capabilities.requiresPublicMedia ? { publicMediaUrls: slides.map((url) => signMediaUrl(url)).filter((url): url is string => !!url) } : {}),
      } : {}),
      publicMediaUrl: publisher.capabilities.requiresPublicMedia && mediaType !== 'NONE'
        ? signMediaUrl((mediaType === 'VIDEO' ? post.videoUrl : post.imageUrl) || '') || undefined
        : undefined,
    };

    const issues = validateForPlatform(publisher.capabilities, {
      platformName: publisher.name, text: input.text, mediaType,
      mediaBytes: slides.length ? Math.max(0, ...(await Promise.all(slidePaths.map((p) => fileSize(p!)))).map((n) => n || 0)) : await fileSize(mediaPath),
      publicMediaAvailable: publicMediaAvailable(), connected: true,
    });
    if (hasErrors(issues)) {
      return recordFailure(target, new Error(issues.filter((i) => i.level === 'error').map((i) => i.message).join(' ')));
    }

    let creds: Credentials;
    let config: PublicConfig = {};
    if (platform === 'LINKEDIN') {
      const user = await prisma.user.findUnique({ where: { id: post.userId }, select: { linkedinAccessToken: true, linkedinId: true, linkedinTokenExpiry: true } });
      creds = linkedInCredentials(user);
    } else {
      if (!target.connection) return recordFailure(target, new Error('Connection removed. Connect this platform again.'));
      creds = await freshCredentials(target.connection);
      try { config = JSON.parse(target.connection.publicConfig || '{}'); } catch { config = {}; }
    }

    result = await publisher.publish(input, creds, config);
  } catch (error) {
    if (error instanceof PlatformError && error.authExpired && target.connection) {
      // The platform revoked this sign-in (password changed, app removed, permission taken away):
      // show "Reconnect" on the connection instead of failing every future post silently.
      await prisma.platformConnection.update({
        where: { id: target.connection.id },
        data: { status: 'ERROR', lastError: `${platform.charAt(0) + platform.slice(1).toLowerCase()} sign-in expired or access was removed. Click Reconnect.`, lastCheckedAt: new Date() },
      }).catch(() => undefined);
    }
    return recordFailure(target, error);
  }

  // Live on the platform from here on: bookkeeping failures must never mark it FAILED.
  try {
    await persistWithRetry(
      () => prisma.postTarget.update({
        where: { id: target.id },
        data: { status: 'PUBLISHED', externalId: result.externalId, externalUrl: result.url, publishedAt: new Date(), lastError: null, nextAttemptAt: null },
      }),
      { context: `PostTarget ${target.id} (${platform}) marked PUBLISHED after a successful publish` },
    );
  } catch { /* persistWithRetry logged a RECONCILIATION NEEDED line */ }
  try {
    if (platform === 'LINKEDIN' && result.externalId.startsWith('urn:')) {
      await prisma.scheduledPost.update({ where: { id: post.id }, data: { linkedinUrn: result.externalId } });
    }
    await prisma.analyticsLog.create({ data: { userId: post.userId, actionType: 'post_published', details: JSON.stringify({ title: post.title, platform, source: 'multiplatform' }) } });
  } catch (error: any) {
    console.error(`[Platforms] Target ${target.id} was published, but its analytics entry could not be saved:`, error?.message || error);
  }
  await refreshPostStatus(post.id);
  return { targetId, status: 'PUBLISHED', url: result.url };
}

// ── User actions ─────────────────────────────────────────────────────────────────────────

export class TargetActionError extends Error {
  /** `choices`: the user must pick one of these connections and try again. */
  constructor(message: string, public readonly status: number, public readonly choices?: { id: string; label: string }[]) { super(message); }
}

/** "Publish now": selected (or all unsent) targets go out immediately, ignoring posting rules. */
export async function publishNow(postId: string, userId: string, targetIds?: string[], enqueue: EnqueueFn = defaultEnqueue): Promise<TargetDto[]> {
  const post = await prisma.scheduledPost.findFirst({ where: { id: postId, userId, linkedInAccountId: null }, select: { id: true } });
  if (!post) throw new TargetActionError('Post not found', 404);
  const where = { postId, externalId: null, status: { in: ['DRAFT', 'SCHEDULED', 'FAILED', 'MISSED'] }, ...(targetIds?.length ? { id: { in: targetIds } } : {}) };
  const candidates = await prisma.postTarget.findMany({ where, select: { id: true, postId: true, status: true, lastError: true } });
  // Without an explicit selection, a failure that may already be live is left for Retry.
  const ready = targetIds?.length ? candidates : candidates.filter((t) => !(t.status === 'FAILED' && mightAlreadyBeLive(t.lastError)));
  if (!ready.length) throw new TargetActionError('Nothing to publish: every destination is already published, publishing or cancelled.', 409);
  const now = new Date();
  await prisma.postTarget.updateMany({ where: { ...where, id: { in: ready.map((t) => t.id) } }, data: { status: 'SCHEDULED', scheduledTime: now, nextAttemptAt: null, attempts: 0, lastError: null } });
  for (const t of ready) await claimAndEnqueue(t, userId, enqueue);
  await refreshPostStatus(postId);
  const targets = await prisma.postTarget.findMany({ where: { postId }, include: TARGET_INCLUDE, orderBy: { createdAt: 'asc' } });
  return targets.map(serializeTarget);
}

async function ownedTarget(targetId: string, userId: string) {
  const target = await prisma.postTarget.findFirst({ where: { id: targetId, post: { userId, linkedInAccountId: null } } });
  if (!target) throw new TargetActionError('Target not found', 404);
  return target;
}

/**
 * A destination whose connection was disconnected is sent through one the user has now: the only
 * one, or the one they picked. Never one this post already goes to, so nothing is posted twice.
 */
async function replacementConnection(target: { id: string; postId: string; platform: string }, userId: string, chosenId?: string): Promise<string> {
  const name = getPublisher(target.platform as PlatformId).name;
  const noun = target.platform === 'FACEBOOK' ? 'Facebook Page' : `${name} account`;
  const [connections, siblings] = await Promise.all([
    prisma.platformConnection.findMany({ where: { userId, platform: target.platform }, select: { id: true, label: true, status: true }, orderBy: { createdAt: 'asc' } }),
    prisma.postTarget.findMany({ where: { postId: target.postId, id: { not: target.id }, status: { not: 'CANCELLED' } }, select: { connectionId: true } }),
  ]);
  if (!connections.length) throw new TargetActionError(`No ${noun} connected. Connect one, then press Retry.`, 409);
  const active = connections.filter((c) => c.status === 'ACTIVE');
  if (!active.length) throw new TargetActionError(`Your ${name} connection needs a fix. Reconnect it, then press Retry.`, 409);
  const used = new Set(siblings.map((s) => s.connectionId));
  const usable = active.filter((c) => !used.has(c.id));
  if (!usable.length) throw new TargetActionError(`This post already goes to every ${noun} you have connected.`, 409);
  if (chosenId) {
    if (!usable.some((c) => c.id === chosenId)) throw new TargetActionError('Connection not found', 404);
    return chosenId;
  }
  if (usable.length > 1) throw new TargetActionError(`Choose which ${noun} to post to.`, 409, usable.map(({ id, label }) => ({ id, label })));
  return usable[0].id;
}

export async function retryTarget(targetId: string, userId: string, chosenConnectionId?: string): Promise<TargetDto> {
  const target = await ownedTarget(targetId, userId);
  if (!['FAILED', 'MISSED'].includes(target.status) || target.externalId) {
    throw new TargetActionError('Only failed or missed destinations can be retried.', 409);
  }
  const connectionId = target.platform !== 'LINKEDIN' && !target.connectionId
    ? await replacementConnection(target, userId, chosenConnectionId)
    : undefined;
  await prisma.postTarget.updateMany({
    where: { id: targetId, status: { in: ['FAILED', 'MISSED'] }, externalId: null },
    data: { status: 'SCHEDULED', scheduledTime: new Date(), attempts: 0, nextAttemptAt: null, lastError: null, ...(connectionId ? { connectionId } : {}) },
  });
  await refreshPostStatus(target.postId);
  return serializeTarget((await prisma.postTarget.findUnique({ where: { id: targetId }, include: TARGET_INCLUDE }))!);
}

export async function cancelTarget(targetId: string, userId: string): Promise<TargetDto> {
  const target = await ownedTarget(targetId, userId);
  const updated = await prisma.postTarget.updateMany({
    where: { id: targetId, status: { in: ['DRAFT', 'SCHEDULED'] } },
    data: { status: 'CANCELLED', nextAttemptAt: null, lastError: 'Cancelled' },
  });
  if (!updated.count) throw new TargetActionError(`This destination is ${target.status.toLowerCase()} and can't be cancelled.`, 409);
  await refreshPostStatus(target.postId);
  return serializeTarget((await prisma.postTarget.findUnique({ where: { id: targetId }, include: TARGET_INCLUDE }))!);
}

/**
 * Legacy "Publish to LinkedIn now" (/api/linkedin/publish/:id) for a post that has targets:
 * publishes its LinkedIn target inline, through the same claim, so it can never go out twice.
 */
export async function publishLinkedInTargetInline(postId: string, userId: string): Promise<{ success: boolean; message: string } | null> {
  const target = await prisma.postTarget.findFirst({ where: { postId, platform: 'LINKEDIN', post: { userId, linkedInAccountId: null } } });
  if (!target) return null;
  if (target.status === 'PUBLISHED' || target.externalId) return { success: true, message: 'Post was already published.' };
  if (target.status === 'PROCESSING') return { success: true, message: 'This post is being published right now.' };
  await prisma.postTarget.updateMany({
    where: { id: target.id, status: { in: ['DRAFT', 'SCHEDULED', 'FAILED', 'MISSED', 'CANCELLED'] }, externalId: null },
    data: { status: 'SCHEDULED', scheduledTime: new Date(), attempts: 0, nextAttemptAt: null, lastError: null },
  });
  if (!await claim(target.id)) return { success: true, message: 'This post is being published right now.' };
  const outcome = await publishTarget(target.id);
  if (outcome.status !== 'PUBLISHED') throw new Error(outcome.error || 'LinkedIn publishing failed.');
  return { success: true, message: 'Post successfully published on LinkedIn!' };
}
