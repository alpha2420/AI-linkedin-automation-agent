// Persistence for post targets: the client-facing shape, input checking, replacing a post's
// targets on save, and writing the derived post status. Routes and the dispatcher share it.

import prisma from '../../db';
import { aggregateStatus } from './postStatus';
import { isPlatformId, type PlatformId } from './types';
import { mightAlreadyBeLive } from './http';
import { SLIDE_LAYOUTS, type SlideLayout } from './slides';

export const FINAL_TARGET_STATUSES = ['PUBLISHED', 'PROCESSING'];

export interface TargetDto {
  id: string;
  platform: string;
  connectionId: string | null;
  connectionLabel: string | null;
  contentOverride: string | null;
  mediaLayout: string | null;
  scheduledTime: Date;
  status: string;
  attempts: number;
  lastError: string | null;
  externalUrl: string | null;
  publishedAt: Date | null;
}

type TargetRow = {
  id: string; platform: string; connectionId: string | null; contentOverride: string | null; mediaLayout?: string | null; scheduledTime: Date;
  status: string; attempts: number; lastError: string | null; externalUrl: string | null; publishedAt: Date | null;
  connection?: { label: string } | null;
};

export function serializeTarget(t: TargetRow): TargetDto {
  return {
    id: t.id, platform: t.platform, connectionId: t.connectionId, connectionLabel: t.connection?.label ?? (t.platform === 'LINKEDIN' ? 'LinkedIn' : null),
    contentOverride: t.contentOverride, mediaLayout: t.mediaLayout ?? null, scheduledTime: t.scheduledTime, status: t.status, attempts: t.attempts,
    lastError: t.lastError, externalUrl: t.externalUrl, publishedAt: t.publishedAt,
  };
}

export const TARGET_INCLUDE = { connection: { select: { label: true } } } as const;

/** Writes the post's derived status (and first publish time / a failure summary). */
export async function refreshPostStatus(postId: string): Promise<string | null> {
  const targets = await prisma.postTarget.findMany({ where: { postId }, select: { platform: true, status: true, lastError: true, publishedAt: true } });
  if (!targets.length) return null;
  const status = aggregateStatus(targets);
  const firstPublished = targets.map((t) => t.publishedAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] || null;
  const failures = targets.filter((t) => ['FAILED', 'MISSED'].includes(t.status) && t.lastError).map((t) => `${t.platform}: ${t.lastError}`);
  try {
    await prisma.scheduledPost.update({
      where: { id: postId },
      data: { status, ...(firstPublished ? { publishedAt: firstPublished } : {}), lastError: failures.length ? failures.join(' | ').slice(0, 1000) : null },
    });
  } catch (error: any) {
    console.error(`[Platforms] Could not update the status of post ${postId}:`, error?.message || error);
  }
  return status;
}

export interface TargetInput {
  platform: PlatformId; connectionId: string | null; contentOverride: string | null; scheduledTime: Date;
  /** Left out by older clients: the saved choice is kept. */
  mediaLayout?: SlideLayout;
}

export class TargetInputError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

/**
 * Checks a `targets` array from the client: known platform, a connection the user owns for that
 * platform (none for LinkedIn), a valid time, no duplicates. `fallbackTime` fills a missing time.
 */
export async function parseTargetsInput(raw: unknown, userId: string, fallbackTime: Date): Promise<TargetInput[]> {
  if (!Array.isArray(raw)) throw new TargetInputError('targets must be an array.');
  if (raw.length > 12) throw new TargetInputError('A post can go to at most 12 destinations.');
  const connectionIds = raw.map((t: any) => t?.connectionId).filter((id: unknown): id is string => typeof id === 'string' && !!id);
  const owned = connectionIds.length
    ? await prisma.platformConnection.findMany({ where: { id: { in: connectionIds }, userId }, select: { id: true, platform: true } })
    : [];
  const ownedById = new Map(owned.map((c) => [c.id, c.platform]));
  const seen = new Set<string>();
  const out: TargetInput[] = [];
  for (const item of raw as any[]) {
    if (!item || typeof item !== 'object') throw new TargetInputError('Each target must be an object.');
    if (!isPlatformId(item.platform)) throw new TargetInputError(`Unknown platform: ${String(item.platform).slice(0, 40)}`);
    let connectionId: string | null = null;
    if (item.platform !== 'LINKEDIN') {
      if (typeof item.connectionId !== 'string' || !item.connectionId) throw new TargetInputError(`Connect ${item.platform} first (connectionId is required).`);
      if (ownedById.get(item.connectionId) !== item.platform) throw new TargetInputError('Connection not found', 404);
      connectionId = item.connectionId;
    }
    const time = item.scheduledTime ? new Date(item.scheduledTime) : fallbackTime;
    if (isNaN(time.getTime())) throw new TargetInputError('Each target needs a valid scheduledTime.');
    if (item.contentOverride !== undefined && item.contentOverride !== null && typeof item.contentOverride !== 'string') {
      throw new TargetInputError('contentOverride must be text.');
    }
    const override = typeof item.contentOverride === 'string' && item.contentOverride.trim() ? item.contentOverride.slice(0, 70_000) : null;
    if (item.mediaLayout !== undefined && item.mediaLayout !== null && !SLIDE_LAYOUTS.includes(item.mediaLayout)) {
      throw new TargetInputError(`mediaLayout must be one of: ${SLIDE_LAYOUTS.join(', ')}`);
    }
    const key = `${item.platform}:${connectionId || ''}`;
    if (seen.has(key)) throw new TargetInputError('The same destination is listed twice.');
    seen.add(key);
    out.push({ platform: item.platform, connectionId, contentOverride: override, scheduledTime: time, ...(item.mediaLayout ? { mediaLayout: item.mediaLayout } : {}) });
  }
  return out;
}

const keyOf = (t: { platform: string; connectionId: string | null }) => `${t.platform}:${t.connectionId || ''}`;

/** A failed target that may be live anyway: saving the post keeps it as it is (Retry sends it). */
export const isPossiblyLiveFailure = (t: { status: string; lastError: string | null }) => t.status === 'FAILED' && mightAlreadyBeLive(t.lastError);

/**
 * Replaces a post's editable targets with `inputs`. Published or publishing targets are kept
 * untouched; trying to change one throws a 409. Targets not listed are removed.
 */
export async function replaceTargets(postId: string, inputs: TargetInput[], postStatus: 'DRAFT' | 'SCHEDULED'): Promise<void> {
  const existing = await prisma.postTarget.findMany({ where: { postId } });
  const byKey = new Map(existing.map((t) => [keyOf(t), t]));
  const wanted = new Set(inputs.map(keyOf));

  for (const input of inputs) {
    const current = byKey.get(keyOf(input));
    if (current && (FINAL_TARGET_STATUSES.includes(current.status) || current.externalId)) {
      const changed = (current.contentOverride || null) !== input.contentOverride || current.scheduledTime.getTime() !== input.scheduledTime.getTime();
      if (changed) throw new TargetInputError(`${input.platform} is already ${current.status === 'PUBLISHED' ? 'published' : 'being published'} and can't be changed.`, 409);
    }
  }

  const targetStatus = postStatus === 'SCHEDULED' ? 'SCHEDULED' : 'DRAFT';
  await prisma.$transaction(async (tx) => {
    // Destinations left out of the list are removed, except published/publishing ones and
    // cancelled ones (kept as history; the client sends only the editable destinations).
    const kept = [...FINAL_TARGET_STATUSES, 'CANCELLED'];
    const removable = existing.filter((t) => !wanted.has(keyOf(t)) && !kept.includes(t.status) && !t.externalId && !isPossiblyLiveFailure(t)).map((t) => t.id);
    if (removable.length) await tx.postTarget.deleteMany({ where: { id: { in: removable }, status: { notIn: kept }, externalId: null } });
    for (const input of inputs) {
      const current = byKey.get(keyOf(input));
      if (current && (FINAL_TARGET_STATUSES.includes(current.status) || current.externalId || isPossiblyLiveFailure(current))) continue;
      const data = {
        contentOverride: input.contentOverride, scheduledTime: input.scheduledTime, status: targetStatus,
        attempts: 0, nextAttemptAt: null, lastError: null,
        ...(input.mediaLayout ? { mediaLayout: input.mediaLayout } : {}),
      };
      if (current) {
        // Guarded: the dispatcher may have claimed it a moment ago.
        await tx.postTarget.updateMany({ where: { id: current.id, status: { notIn: FINAL_TARGET_STATUSES } }, data });
      } else {
        await tx.postTarget.create({ data: { postId, platform: input.platform, connectionId: input.connectionId, ...data } });
      }
    }
  });
  await refreshPostStatus(postId);
}
