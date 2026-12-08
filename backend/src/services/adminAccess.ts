import type { NextFunction, Response } from 'express';
import prisma from '../db';
import type { AuthenticatedRequest } from '../routes/auth';

function configuredAdminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((email) => email.trim())
      .filter(Boolean)
  );
}

/**
 * Admin access is deliberately an environment allow-list, never a UI checkbox or database
 * field. A normal user cannot promote themselves through an API request or a compromised
 * client. Set ADMIN_EMAILS to one or more existing platform-login emails on the server.
 */
export function isAdminEmail(email: string): boolean {
  const admins = configuredAdminEmails();
  // PostgreSQL's unique email constraint is case-sensitive. A second account whose
  // email differs only by case must never inherit the configured admin's privileges.
  return admins.size > 0 && admins.has(email);
}

export function isReservedAdminEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  return [...configuredAdminEmails()].some((admin) => admin.toLowerCase() === normalized);
}

export async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    // A "log in as user" session never carries admin rights, whoever opened it.
    if (req.impersonatorId) {
      return res.status(403).json({ error: 'Administrator access is required.' });
    }
    const configured = configuredAdminEmails();
    if (configured.size === 0) {
      return res.status(403).json({ error: 'Admin access is not configured on this server.' });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      select: { email: true }
    });
    if (!user || !configured.has(user.email)) {
      return res.status(403).json({ error: 'Administrator access is required.' });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

/** True when this user is an admin (same rule as requireAdmin, for showing admin-only hints). */
export async function isAdminUser(userId: string | undefined, impersonatorId?: string): Promise<boolean> {
  if (!userId || impersonatorId) return false;
  const configured = configuredAdminEmails();
  if (configured.size === 0) return false;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return !!user && configured.has(user.email);
}
