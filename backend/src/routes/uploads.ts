import { Router } from 'express';
import prisma from '../db';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { isAdminEmail } from '../services/adminAccess';
import { ownedUploadPath } from '../services/uploadMedia';

const router = Router();

router.get(['/:filename', '/:ownerId/:filename'], authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId }, select: { email: true } });
    if (!user) return res.sendStatus(403);
    const ownerId = req.params.ownerId;
    const allowedUserId = ownerId && isAdminEmail(user.email) ? ownerId : req.userId!;
    const file = await ownedUploadPath(req.originalUrl.split('?')[0], allowedUserId);
    if (!file) return res.sendStatus(404);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    return res.sendFile(file, (error) => { if (error && !res.headersSent) res.sendStatus(404); });
  } catch (error) {
    console.error('Upload access error:', error);
    return res.sendStatus(404);
  }
});

export default router;
