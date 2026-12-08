import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { publishPost } from '../services/publisher';
import { publishLinkedInTargetInline } from '../services/platforms/targetDispatcher';
import prisma from '../db';

const router = Router();

// Publish a scheduled post immediately via LinkedIn UGC Share API
router.post('/publish/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  try {
    // Managed-account posts can only be published through the account workspace, which
    // applies its browser lock and manual-company-mode protection.
    const post = await prisma.scheduledPost.findFirst({ where: { id, userId: req.userId!, linkedInAccountId: null }, select: { id: true } });
    if (!post) return res.status(404).json({ error: 'Post not found' });
    // A post with per-platform targets publishes its LinkedIn target through the same claim
    // the scheduler uses, so it can never go out twice.
    const viaTarget = await publishLinkedInTargetInline(id, req.userId!);
    if (viaTarget) return res.json(viaTarget);
    const result = await publishPost(id, req.userId!);
    return res.json(result);
  } catch (error: any) {
    console.error('LinkedIn Publish Error:', error);
    return res.status(500).json({ error: error.message || 'Failed to publish post to LinkedIn' });
  }
});

export default router;
