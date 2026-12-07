import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';
import { queueJob } from '../queue/queue';
import { userInviteBlocked } from '../services/inviteBudget';
import { getProspectingConfig, updateProspectingConfig } from '../services/autopilot';

const router = Router();

// Get prospecting configuration
router.get('/config', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await getProspectingConfig(req.userId!));
  } catch (e: any) {
    return res.status(500).json({ error: e.message || 'Failed to fetch prospecting config' });
  }
});

// Update prospecting configuration
router.post('/config', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { prospectingEnabled, prospectingSourcePostUrl, prospectingDailyLimit, prospectingFollowUpDelayDays } = req.body;
  try {
    const updated = await updateProspectingConfig(req.userId!, {
      prospectingEnabled: !!prospectingEnabled,
      prospectingSourcePostUrl,
      prospectingDailyLimit: prospectingDailyLimit !== undefined ? Number(prospectingDailyLimit) : undefined,
      prospectingFollowUpDelayDays: prospectingFollowUpDelayDays !== undefined ? Number(prospectingFollowUpDelayDays) : undefined
    });
    return res.json(updated);
  } catch (e: any) {
    return res.status(500).json({ error: e.message || 'Failed to save prospecting config' });
  }
});

// List discovered prospects for the review queue (Prospects tab)
router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const prospects = await prisma.prospect.findMany({
      where: { userId: req.userId },
      orderBy: { discoveredAt: 'desc' },
      take: 100
    });
    return res.json(prospects);
  } catch (error: any) {
    console.error('Fetch prospects error:', error);
    return res.status(500).json({ error: error.message || 'Failed to fetch prospects' });
  }
});

// Approve a qualified prospect — queues the actual connection send. Requires human approval
// first, matching the same PENDING/QUALIFIED -> APPROVED -> SENT pattern already used for
// inbox replies, comment replies, and manual connection drafts elsewhere in this app.
router.post('/:id/approve', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { connectMessage } = req.body;

  try {
    const prospect = await prisma.prospect.findUnique({ where: { id } });
    if (!prospect) {
      return res.status(404).json({ error: 'Prospect not found' });
    }
    if (prospect.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    // REVIEW_REQUIRED: Send was clicked but never confirmed — the invite may exist on LinkedIn.
    if (['APPROVED', 'INVITED', 'ACCEPTED', 'REVIEW_REQUIRED', 'PROCESSING'].includes(prospect.status)) {
      return res.status(409).json({ error: `This prospect is already ${prospect.status.toLowerCase()} — refusing to send it again.` });
    }

    const budgetBlocked = await userInviteBlocked(req.userId!);
    if (budgetBlocked) {
      return res.status(429).json({ error: budgetBlocked });
    }

    if (connectMessage !== undefined) {
      await prisma.prospect.update({ where: { id }, data: { connectMessage } });
    }

    const job = await queueJob('SEND_PROSPECT_CONNECT', { prospectId: id }, prospect.userId);

    const updated = await prisma.prospect.update({
      where: { id },
      data: { status: 'APPROVED' }
    });

    return res.json({ message: `Queued connection request to ${updated.name || 'prospect'}`, jobId: job.id, prospect: updated });
  } catch (error: any) {
    console.error('Approve prospect error:', error);
    return res.status(500).json({ error: error.message || 'Failed to approve prospect' });
  }
});

// Reject a discovered/qualified prospect — a human decision distinct from the AI's own
// UNQUALIFIED verdict, so it's tracked as its own terminal status.
router.post('/:id/reject', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  try {
    const prospect = await prisma.prospect.findUnique({ where: { id } });
    if (!prospect) {
      return res.status(404).json({ error: 'Prospect not found' });
    }
    if (prospect.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const updated = await prisma.prospect.update({
      where: { id },
      data: { status: 'REJECTED' }
    });

    return res.json(updated);
  } catch (error: any) {
    console.error('Reject prospect error:', error);
    return res.status(500).json({ error: error.message || 'Failed to reject prospect' });
  }
});

export default router;
