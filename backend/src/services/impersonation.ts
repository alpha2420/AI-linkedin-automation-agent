import type { Response } from 'express';
import prisma from '../db';
import { signImpersonationToken, signSessionToken, IMPERSONATION_TTL_SECONDS } from '../routes/auth';
import { setImpersonationCookies } from './authCookies';

/**
 * Opens a "log in as" session for `targetId`, started by `actorId` (an admin or an admin-granted
 * helper). The caller has already checked that the actor may open this target. Records the
 * start in the activity log and sets the session + return cookies.
 */
export async function beginImpersonation(
  res: Response,
  actorId: string,
  target: { id: string; email: string; name: string },
  reason: string,
  role: 'admin' | 'helper'
): Promise<Response> {
  const [targetSession, actor] = await Promise.all([
    prisma.user.findUnique({ where: { id: target.id }, select: { id: true, sessionVersion: true } }),
    prisma.user.findUnique({ where: { id: actorId }, select: { id: true, sessionVersion: true } })
  ]);
  if (!targetSession || !actor) return res.status(404).json({ error: 'User not found.' });
  await prisma.adminActivity.create({ data: {
    type: 'IMPERSONATION_STARTED',
    message: role === 'admin' ? 'An administrator started viewing the app as a customer.' : 'A helper with "Log in as" permission started viewing the app as a customer.',
    metadata: JSON.stringify({ actorId: actor.id, actorRole: role, targetUserId: target.id, ...(reason ? { reason } : {}) })
  } });
  setImpersonationCookies(res, signImpersonationToken(targetSession, actor), signSessionToken(actor), IMPERSONATION_TTL_SECONDS * 1000);
  return res.json({ success: true, user: { id: target.id, email: target.email, name: target.name }, expiresInSeconds: IMPERSONATION_TTL_SECONDS });
}

export const cleanReason = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 300) : '');
