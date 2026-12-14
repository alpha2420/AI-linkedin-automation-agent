import { randomBytes, createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import bcrypt from 'bcryptjs';
import { Router, Response } from 'express';
import prisma from '../db';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { isAdminEmail, isReservedAdminEmail, requireAdmin } from '../services/adminAccess';
import { authRateLimit } from '../services/authRateLimit';
import { readVncSidecar } from '../services/displayPool';
import { accountDataDir } from '../services/dataPaths';
import { uploadPath } from '../services/uploadMedia';
import { stopAutopilotLoop } from '../services/autopilot';
import { isValidTimezone } from '../services/admin/timezone';
import { invalidatePageAccess, normalizeBlockedPages } from '../services/pageAccess';
import { beginImpersonation, cleanReason } from '../services/impersonation';

const router = Router();
router.use(authenticateToken, requireAdmin);
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

async function targetForAdmin(req: AuthenticatedRequest, res: Response) {
  const target = await prisma.user.findUnique({
    where: { id: req.params.userId },
    select: { id: true, email: true, name: true, disabledAt: true,
      linkedInAccounts: { select: { id: true } } }
  });
  if (!target) { res.status(404).json({ error: 'User not found.' }); return null; }
  if (target.id === req.userId || isAdminEmail(target.email)) {
    res.status(403).json({ error: 'An administrator account cannot be changed here.' });
    return null;
  }
  return target;
}

async function verifyAdminPassword(req: AuthenticatedRequest, res: Response) {
  const password = req.body?.adminPassword;
  if (typeof password !== 'string' || !password) {
    res.status(400).json({ error: 'Enter your admin password to continue.' });
    return false;
  }
  const actor = await prisma.user.findUnique({ where: { id: req.userId }, select: { password: true } });
  if (!actor || !await bcrypt.compare(password, actor.password)) {
    res.status(403).json({ error: 'Admin password was incorrect.' });
    return false;
  }
  return true;
}

async function activeWork(userId: string, accountIds: string[]) {
  const [jobs, prospects] = await Promise.all([
    prisma.job.count({ where: { userId, status: 'PROCESSING' } }),
    prisma.campaignProspect.count({ where: { campaign: { userId }, status: 'PROCESSING' } })
  ]);
  return { jobs, prospects, liveBrowser: accountIds.some(id => !!readVncSidecar(id)) };
}

const USER_SELECT = {
  id: true, email: true, name: true, disabledAt: true, createdAt: true, timezone: true, lastLoginAt: true, blockedPages: true, canImpersonate: true, passwordResetRequestedAt: true,
  _count: { select: { linkedInAccounts: true, campaigns: true, prospects: true, scheduledPosts: true, connectionRequests: true } }
} as const;

type UserRow = {
  id: string; email: string; name: string; disabledAt: Date | null; createdAt: Date; timezone: string | null; lastLoginAt: Date | null; blockedPages: string[]; canImpersonate: boolean; passwordResetRequestedAt: Date | null;
  _count: { linkedInAccounts: number; campaigns: number; prospects: number; scheduledPosts: number; connectionRequests: number };
};
const userSummary = ({ _count, ...user }: UserRow, leads = 0) => ({
  ...user, isAdmin: isAdminEmail(user.email),
  accounts: _count.linkedInAccounts, campaigns: _count.campaigns, prospects: _count.prospects,
  posts: _count.scheduledPosts, connections: _count.connectionRequests, leads
});

async function leadCounts(userIds: string[]): Promise<Map<string, number>> {
  if (!userIds.length) return new Map();
  const rows = await prisma.crmLead.groupBy({ by: ['ownerUserId'], where: { ownerUserId: { in: userIds } }, _count: { _all: true } });
  return new Map(rows.map(r => [r.ownerUserId, r._count._all]));
}

const tally = (rows: { status: string; _count: { _all: number } }[]) =>
  Object.fromEntries(rows.map(r => [r.status, r._count._all])) as Record<string, number>;

router.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const users = await prisma.user.findMany({
      ...(q ? { where: { OR: [{ name: { contains: q, mode: 'insensitive' as const } }, { email: { contains: q, mode: 'insensitive' as const } }] } } : {}),
      select: USER_SELECT,
      orderBy: { createdAt: 'desc' }
    });
    const leads = await leadCounts(users.map(u => u.id));
    res.json(users.map(u => userSummary(u as UserRow, leads.get(u.id) || 0)));
  } catch {
    res.status(500).json({ error: 'Could not load users.' });
  }
});

// Everything one customer has created, for the user directory's detail drawer. Read-only and
// limited to names, statuses and counts: no message text, cookies or credentials.
router.get('/:userId', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.params.userId;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: USER_SELECT });
    if (!user) return res.status(404).json({ error: 'User not found.' });
    const [accounts, campaigns, posts, connections, prospects, leads, recent] = await Promise.all([
      prisma.linkedInAccount.findMany({ where: { userId }, select: { id: true, name: true, username: true, status: true, createdAt: true }, orderBy: { createdAt: 'asc' } }),
      prisma.campaign.findMany({ where: { userId }, select: { id: true, name: true, status: true, createdAt: true, accountId: true, _count: { select: { prospects: true } } }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.scheduledPost.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
      prisma.connectionRequest.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
      prisma.prospect.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
      prisma.crmLead.count({ where: { ownerUserId: userId } }),
      prisma.auditLog.findMany({ where: { userId }, select: { id: true, action: true, timestamp: true }, orderBy: { timestamp: 'desc' }, take: 15 })
    ]);
    return res.json({
      user: userSummary(user as UserRow, leads),
      accounts,
      campaigns: campaigns.map(({ _count, ...c }) => ({ ...c, prospects: _count.prospects })),
      posts: tally(posts), connections: tally(connections), prospects: tally(prospects),
      recentActions: recent
    });
  } catch (error) {
    console.error('Admin user detail failed:', error);
    return res.status(500).json({ error: 'Could not load this user.' });
  }
});

// "Log in as user": the administrator sees the app exactly as this customer does, for support.
// The admin's own session is kept in a separate httpOnly cookie and restored by
// POST /api/auth/stop-impersonation. Administrators and deactivated users can't be opened, the
// session carries no admin rights, lasts at most an hour, and start/end are in the audit log.
router.post('/:userId/impersonate', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const target = await targetForAdmin(req, res);
    if (!target) return;
    if (target.disabledAt) return res.status(409).json({ error: 'Reactivate this user before signing in as them.' });
    return await beginImpersonation(res, req.userId!, target, cleanReason(req.body?.reason), 'admin');
  } catch (error) {
    console.error('Admin impersonation failed:', error);
    return res.status(500).json({ error: 'Could not sign in as this user.' });
  }
});

// Profile edits (display name, user-level timezone) and page access (blockedPages). Changes no credential or session, so no
// admin password is required; administrator identities stay read-only here like every other
// lifecycle action.
router.patch('/:userId', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  const body = req.body || {};
  const data: { name?: string; timezone?: string | null; blockedPages?: string[]; canImpersonate?: boolean } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 120) return res.status(400).json({ error: 'Name must be 1 to 120 characters.' });
    data.name = name;
  }
  if (body.timezone !== undefined) {
    if (body.timezone === null) data.timezone = null;
    else if (typeof body.timezone === 'string' && isValidTimezone(body.timezone.trim())) data.timezone = body.timezone.trim();
    else return res.status(400).json({ error: 'Timezone must be a valid IANA timezone such as Asia/Kolkata, or null.' });
  }
  if (body.blockedPages !== undefined) {
    const pages = normalizeBlockedPages(body.blockedPages);
    if (!pages) return res.status(400).json({ error: 'blockedPages must list pages such as "inbox" or "content". Home cannot be turned off.' });
    data.blockedPages = pages;
  }
  if (body.canImpersonate !== undefined) {
    if (typeof body.canImpersonate !== 'boolean') return res.status(400).json({ error: 'canImpersonate must be true or false.' });
    data.canImpersonate = body.canImpersonate;
  }
  if (!Object.keys(data).length) return res.status(400).json({ error: 'Provide a name, timezone or access setting to update.' });
  try {
    const target = await targetForAdmin(req, res);
    if (!target) return;
    const user = await prisma.$transaction(async tx => {
      const updated = await tx.user.update({ where: { id: target.id }, data, select: USER_SELECT });
      await tx.adminActivity.create({ data: { type: 'USER_UPDATED', message: 'A customer profile was updated by an administrator.', metadata: JSON.stringify({ targetUserId: target.id, actorId: req.userId, fields: Object.keys(data) }) } });
      return updated;
    });
    if (data.blockedPages) invalidatePageAccess(target.id);
    return res.json(userSummary(user as UserRow));
  } catch (error) {
    console.error('Admin user update failed:', error);
    return res.status(500).json({ error: 'Could not update user.' });
  }
});

router.post('/', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!await verifyAdminPassword(req, res)) return;
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !name || name.length > 120) {
      return res.status(400).json({ error: 'Enter a valid email and a name of up to 120 characters.' });
    }
    if (isReservedAdminEmail(email)) return res.status(403).json({ error: 'Administrator identities must be provisioned separately.' });
    const duplicate = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
    if (duplicate) return res.status(409).json({ error: 'A user with this email already exists.' });
    const temporaryPassword = randomBytes(24).toString('base64url');
    const passwordHash = await bcrypt.hash(temporaryPassword, 12);
    const user = await prisma.$transaction(async tx => {
      const created = await tx.user.create({ data: { email, name, password: passwordHash, aiMemory: { create: {} } }, select: { id: true, email: true, name: true } });
      await tx.adminActivity.create({ data: { type: 'USER_CREATED', message: 'A customer was created by an administrator.', metadata: JSON.stringify({ targetUserId: created.id, actorId: req.userId }) } });
      return created;
    });
    return res.status(201).json({ user, temporaryPassword });
  } catch (error) {
    console.error('Admin user creation failed:', error);
    return res.status(500).json({ error: 'Could not create user.' });
  }
});

router.post('/:userId/deactivate', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const target = await targetForAdmin(req, res);
    if (!target || !await verifyAdminPassword(req, res)) return;
    const work = await activeWork(target.id, target.linkedInAccounts.map(a => a.id));
    if (work.jobs || work.prospects || work.liveBrowser) {
      return res.status(409).json({ error: 'Close this user’s live browsers and wait for in-progress actions before deactivating.' });
    }
    await prisma.$transaction(async tx => {
      await tx.user.update({ where: { id: target.id }, data: { disabledAt: new Date(), sessionVersion: { increment: 1 } } });
      await tx.campaign.updateMany({ where: { userId: target.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
      await tx.autopilotConfig.updateMany({ where: { userId: target.id }, data: { enabled: false } });
      await tx.accountChatAutomation.updateMany({ where: { account: { userId: target.id } }, data: { enabled: false } });
      await tx.adminActivity.create({ data: { type: 'USER_DEACTIVATED', message: 'A customer was deactivated by an administrator.', metadata: JSON.stringify({ targetUserId: target.id, actorId: req.userId }) } });
    });
    stopAutopilotLoop(target.id);
    res.json({ success: true });
  } catch (error) {
    console.error('Admin user deactivation failed:', error);
    res.status(500).json({ error: 'Could not deactivate user.' });
  }
});

router.post('/:userId/reactivate', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const target = await targetForAdmin(req, res);
    if (!target || !await verifyAdminPassword(req, res)) return;
    await prisma.$transaction(async tx => {
      await tx.user.update({ where: { id: target.id }, data: { disabledAt: null, sessionVersion: { increment: 1 } } });
      await tx.adminActivity.create({ data: { type: 'USER_REACTIVATED', message: 'A customer was reactivated by an administrator.', metadata: JSON.stringify({ targetUserId: target.id, actorId: req.userId }) } });
    });
    res.json({ success: true });
  } catch (error) {
    console.error('Admin user reactivation failed:', error);
    res.status(500).json({ error: 'Could not reactivate user.' });
  }
});

router.post('/:userId/reset-password', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const target = await targetForAdmin(req, res);
    if (!target || !await verifyAdminPassword(req, res)) return;
    const temporaryPassword = randomBytes(24).toString('base64url');
    const passwordHash = await bcrypt.hash(temporaryPassword, 12);
    await prisma.$transaction(async tx => {
      await tx.user.update({ where: { id: target.id }, data: { password: passwordHash, sessionVersion: { increment: 1 }, passwordResetRequestedAt: null } });
      await tx.adminActivity.create({ data: { type: 'USER_PASSWORD_RESET', message: 'A customer password reset was issued.', metadata: JSON.stringify({ targetUserId: target.id, actorId: req.userId }) } });
    });
    res.json({ temporaryPassword });
  } catch (error) {
    console.error('Admin password reset failed:', error);
    res.status(500).json({ error: 'Could not reset password.' });
  }
});

router.delete('/:userId', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const target = await targetForAdmin(req, res);
    if (!target || !await verifyAdminPassword(req, res)) return;
    if (!target.disabledAt) return res.status(409).json({ error: 'Deactivate this user before deleting their data.' });
    if (req.body?.confirmEmail !== target.email || req.body?.backupConfirmed !== true) {
      return res.status(400).json({ error: 'Confirm the exact user email and a recent database and file backup.' });
    }
    const accountIds = target.linkedInAccounts.map(a => a.id);
    const work = await activeWork(target.id, accountIds);
    if (work.jobs || work.prospects || work.liveBrowser) {
      return res.status(409).json({ error: 'User still has a live browser or in-progress action.' });
    }
    await prisma.$transaction(async tx => {
      // These records use plain owner IDs rather than Prisma relations and would otherwise
      // survive the User cascade. Remove their activity entries while the rows still exist.
      await tx.$executeRaw`
        DELETE FROM "AdminActivity" WHERE "accountId" IN (SELECT id FROM "LinkedInAccount" WHERE "userId" = ${target.id})
          OR "campaignId" IN (SELECT id FROM "Campaign" WHERE "userId" = ${target.id})
          OR "leadId" IN (SELECT id FROM "CrmLead" WHERE "ownerUserId" = ${target.id})
      `;
      await tx.adminActivity.deleteMany({ where: { metadata: { contains: `"targetUserId":"${target.id}"` } } });
      await tx.job.deleteMany({ where: { userId: target.id } });
      await tx.crmLead.deleteMany({ where: { ownerUserId: target.id } });
      await tx.crmImport.deleteMany({ where: { ownerUserId: target.id } });
      await tx.user.delete({ where: { id: target.id } });
      await tx.adminActivity.create({ data: {
        type: 'USER_DELETED', message: 'A deactivated customer and their active records were deleted by an administrator.',
        metadata: JSON.stringify({ actorId: req.userId, userIdHash: createHash('sha256').update(target.id).digest('hex') })
      } });
    }, { timeout: 20_000 });
    stopAutopilotLoop(target.id);
    const cleanup = await Promise.allSettled([
      fs.rm(path.dirname(uploadPath(target.id, 'placeholder')), { recursive: true, force: true }),
      ...accountIds.map(id => fs.rm(accountDataDir(id), { recursive: true, force: true }))
    ]);
    const cleanupPending = cleanup.some(result => result.status === 'rejected');
    if (cleanupPending) console.error('User database deleted, but some user files require manual cleanup:', target.id);
    res.json({ success: true, cleanupPending });
  } catch (error) {
    console.error('Admin user deletion failed:', error);
    res.status(500).json({ error: 'Could not delete user.' });
  }
});

export default router;
