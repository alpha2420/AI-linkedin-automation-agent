import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { suggestCommentReply } from '../services/ai/service';
import { getCommentRules, updateCommentRules } from '../services/autopilot';
import prisma from '../db';
import { queueJob } from '../queue/queue';
import { aiRateLimit, limitBodyStrings } from '../services/aiGuards';
import { isAllowedManualReplyTransition, MANUAL_REPLY_STATUSES } from '../services/draftStatusTransitions';

const router = Router();

// Suggest post comment reply (with lead analysis and sentiment)
export const COMMENT_SUGGEST_LIMITS = { commenterName: 200, commentText: 5_000, postUrl: 2048 };

router.post('/suggest', authenticateToken, limitBodyStrings(COMMENT_SUGGEST_LIMITS), aiRateLimit(), async (req: AuthenticatedRequest, res: Response) => {
  const { commenterName, commentText, postUrl } = req.body;

  if (!commenterName || !commentText) {
    return res.status(400).json({ error: 'commenterName and commentText are required' });
  }

  try {
    const memory = await prisma.aIMemory.findUnique({
      where: { userId: req.userId }
    }) || {};

    const result = await suggestCommentReply(memory, commenterName, commentText);

    // Save suggestion log
    const commentSuggestion = await prisma.commentSuggestion.create({
      data: {
        userId: req.userId!,
        commenterName,
        commentText,
        sentiment: result.sentiment,
        suggestedReply: result.replyText,
        postUrl,
        status: 'PENDING',
        isHighValue: result.isHighValue,
        company: result.company || null,
        role: result.role || null,
        explanation: result.explanation || null
      }
    });

    // Log this action to Analytics
    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'comment_suggested',
        details: JSON.stringify({ commenterName, sentiment: result.sentiment, isHighValue: result.isHighValue })
      }
    });

    return res.json(commentSuggestion);
  } catch (error: any) {
    console.error('Suggest comment reply error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to suggest comment reply' });
  }
});

// Check LinkedIn now for new comments on the user's recent posts. Runs in the worker (it drives
// the browser); the caller polls the returned job.
router.post('/sync', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const open = await prisma.job.findFirst({
      where: { type: 'SYNC_COMMENTS', status: { in: ['PENDING', 'PROCESSING'] }, userId: req.userId },
      select: { id: true },
    });
    if (open) return res.json({ jobId: open.id, alreadyRunning: true });
    const job = await queueJob('SYNC_COMMENTS', { userId: req.userId }, req.userId);
    return res.json({ jobId: job.id });
  } catch (error: any) {
    console.error('Comment sync queue error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Could not start the comment check.' });
  }
});

// Update comment suggestion status (e.g. APPROVED, REJECTED)
router.patch('/status/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { status, suggestedReply, isHighValue, company, role, explanation } = req.body;

  if (!status) {
    return res.status(400).json({ error: 'status is required' });
  }
  // Only the user-settable statuses are accepted here; PROCESSING/REPLIED/FAILED are written by
  // the sending pipeline. Previously any string was stored, so REPLIED -> APPROVED re-armed an
  // already-posted comment reply for the autopilot sweep.
  if (!(MANUAL_REPLY_STATUSES as readonly string[]).includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${MANUAL_REPLY_STATUSES.join(', ')}` });
  }

  try {
    const existing = await prisma.commentSuggestion.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Comment suggestion not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    if (!isAllowedManualReplyTransition(existing.status, status)) {
      return res.status(409).json({ error: `Cannot change a ${String(existing.status || 'PENDING').toLowerCase()} comment reply to ${String(status).toLowerCase()}.` });
    }

    if (existing.kind === 'OUTBOUND' && status === 'APPROVED') {
      // A top-level comment on someone else's post: approving it posts it (queued job).
      const text = suggestedReply !== undefined ? String(suggestedReply).trim() : existing.suggestedReply;
      if (!text) return res.status(400).json({ error: 'The comment is empty.', field: 'suggestedReply' });
      const claimed = await prisma.commentSuggestion.updateMany({
        where: { id, userId: req.userId, status: { notIn: ['APPROVED', 'PROCESSING', 'REPLIED'] } },
        data: { status: 'APPROVED', suggestedReply: text },
      });
      if (claimed.count !== 1) return res.status(409).json({ error: 'This comment is already queued or posted.' });
      let job;
      try {
        job = await queueJob('SEND_OUTBOUND_COMMENT', { draftId: id, replyText: text }, req.userId);
      } catch (queueError) {
        await prisma.commentSuggestion.updateMany({ where: { id, status: 'APPROVED' }, data: { status: existing.status } }).catch(() => {});
        throw queueError;
      }
      const comment = await prisma.commentSuggestion.findUnique({ where: { id } });
      return res.json({ ...comment, jobId: job.id });
    }

    const updateData: any = { status };
    if (suggestedReply !== undefined) updateData.suggestedReply = suggestedReply;
    if (isHighValue !== undefined) updateData.isHighValue = isHighValue;
    if (company !== undefined) updateData.company = company;
    if (role !== undefined) updateData.role = role;
    if (explanation !== undefined) updateData.explanation = explanation;

    const comment = await prisma.commentSuggestion.update({
      where: { id },
      data: updateData
    });

    // If approved, create an analytics log
    if (status === 'APPROVED') {
      await prisma.analyticsLog.create({
        data: {
          userId: req.userId!,
          actionType: 'comment_replied',
          details: JSON.stringify({ commenterName: comment.commenterName })
        }
      });
    }

    return res.json(comment);
  } catch (error) {
    console.error('Update comment status error:', error);
    return res.status(500).json({ error: 'Failed to update comment status' });
  }
});

// Get comment engagement rules
router.get('/rules', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await getCommentRules(req.userId!));
  } catch (e: any) {
    console.error('Fetch comment rules error:', e?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch comment rules' });
  }
});

// Update comment engagement rules
router.post('/rules', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { autoCommentReplyEnabled, commentReplySentimentFilter, commentReplyDelayMins } = req.body;
  try {
    const updated = await updateCommentRules(req.userId!, {
      autoCommentReplyEnabled: !!autoCommentReplyEnabled,
      commentReplySentimentFilter: Array.isArray(commentReplySentimentFilter) ? commentReplySentimentFilter : ['Positive', 'Question'],
      commentReplyDelayMins: commentReplyDelayMins !== undefined ? Number(commentReplyDelayMins) : 5
    });
    return res.json(updated);
  } catch (e: any) {
    console.error('Save comment rules error:', e?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to save comment rules' });
  }
});

// Get historical list of comment suggestions
router.get('/history', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const history = await prisma.commentSuggestion.findMany({
      where: { userId: req.userId },
      orderBy: { createdAt: 'desc' },
      take: 50 // increased from 20 for better history management
    });
    return res.json(history);
  } catch (error) {
    console.error('Fetch comment history error:', error);
    return res.status(500).json({ error: 'Failed to fetch comment history' });
  }
});

export default router;
