import { Router, Response, NextFunction } from 'express';
import prisma from '../db';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { isAdminEmail } from '../services/adminAccess';
import { authRateLimit } from '../services/authRateLimit';
import { beginImpersonation, cleanReason } from '../services/impersonation';

/**
 * "Users" page for helpers: people an admin gave the "Log in as others" permission
 * (Admin → Users → Access control). A helper can list customer accounts and sign in as one,
 * nothing else: no creating, editing, deleting or access changes. Admins, deactivated users,
 * other helpers and the helper themself can never be opened.
 */
const router = Router();
router.use(authenticateToken);
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

export async function requireHelper(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    // Viewing a helper's account: the list is shown read-only so the page looks the same,
    // but no session can be started from inside a viewed session (no hopping between accounts).
    if (req.impersonatorId && req.method !== 'GET') {
      return res.status(403).json({ error: 'Log in as isn’t available while you’re viewing someone else’s account.', code: 'VIEWING_AS' });
    }
    const me = await prisma.user.findUnique({ where: { id: req.userId }, select: { email: true, disabledAt: true, canImpersonate: true } });
    if (!me || me.disabledAt || !(me.canImpersonate || isAdminEmail(me.email))) {
      return res.status(403).json({ error: 'You don’t have permission to log in as other users. Ask your admin.', code: 'NO_IMPERSONATE' });
    }
    res.locals.actorRole = isAdminEmail(me.email) ? 'admin' : 'helper';
    // Belt and braces: the handler below also refuses when this is set.
    res.locals.viewing = Boolean(req.impersonatorId);
    return next();
  } catch (error) {
    return next(error);
  }
}
router.use(requireHelper);

const openable = (user: { id: string; email: string; disabledAt: Date | null; canImpersonate: boolean } | null, actorId?: string) =>
  !!user && user.id !== actorId && !user.disabledAt && !user.canImpersonate && !isAdminEmail(user.email);

router.get('/users', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const rows = await prisma.user.findMany({
      where: {
        disabledAt: null, canImpersonate: false, NOT: { id: req.userId },
        ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] } : {})
      },
      select: { id: true, name: true, email: true, lastLoginAt: true, createdAt: true, _count: { select: { linkedInAccounts: true, campaigns: true } } },
      orderBy: { name: 'asc' },
      take: 500
    });
    return res.json(rows.filter((u) => !isAdminEmail(u.email)).map(({ _count, ...u }) => ({ ...u, accounts: _count.linkedInAccounts, campaigns: _count.campaigns })));
  } catch (error) {
    console.error('Helper user list failed:', error);
    return res.status(500).json({ error: 'Could not load users.' });
  }
});

router.post('/users/:userId/impersonate', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (req.impersonatorId || res.locals.viewing) return res.status(403).json({ error: 'Log in as isn’t available while you’re viewing someone else’s account.', code: 'VIEWING_AS' });
    const target = await prisma.user.findUnique({
      where: { id: req.params.userId },
      select: { id: true, email: true, name: true, disabledAt: true, canImpersonate: true }
    });
    if (!openable(target, req.userId)) return res.status(403).json({ error: 'You can’t sign in as this user.' });
    return await beginImpersonation(res, req.userId!, target!, cleanReason(req.body?.reason), res.locals.actorRole === 'admin' ? 'admin' : 'helper');
  } catch (error) {
    console.error('Helper impersonation failed:', error);
    return res.status(500).json({ error: 'Could not sign in as this user.' });
  }
});

export default router;
