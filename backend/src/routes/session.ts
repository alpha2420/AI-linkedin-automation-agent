import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';

const router = Router();

// Generate a summary at the end of the active session
router.post('/summary', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.userId!;

  try {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // 1. Gather all actions in last 24 hours
    const posts = await prisma.scheduledPost.findMany({
      where: {
        userId,
        createdAt: { gte: yesterday }
      }
    });

    const connections = await prisma.connectionRequest.findMany({
      where: {
        userId,
        createdAt: { gte: yesterday }
      }
    });

    const replies = await prisma.suggestedReply.findMany({
      where: {
        userId,
        createdAt: { gte: yesterday }
      }
    });

    const comments = await prisma.commentSuggestion.findMany({
      where: {
        userId,
        createdAt: { gte: yesterday }
      }
    });

    // 2. Format a Markdown report
    const summaryHeader = `### Session Summary (Last 24 Hours)\n\n`;
    
    let summaryBody = `No logs recorded in the last 24 hours. Connect with colleagues or write posts to generate metrics!`;
    
    if (posts.length > 0 || connections.length > 0 || replies.length > 0 || comments.length > 0) {
      summaryBody = `
#### Post Publishing
- Generated/Drafted: **${posts.length} posts**
${posts.map(p => `  * *${p.title}* [${p.status}]`).join('\n')}

#### Networking & Connections
- Invitation Drafts Created: **${connections.length} requests**
${connections.map(c => `  * Invited **${c.name}** (${c.title || 'Professional'} @ ${c.company || 'Firm'}) [${c.status}]`).join('\n')}

#### Interactions
- Message replies draft suggestions: **${replies.length} threads**
- Comment sentiment suggestions: **${comments.length} comments**
`;
    }

    const fullSummaryText = `${summaryHeader}${summaryBody}`;

    // 3. Save summary
    const savedSummary = await prisma.sessionSummary.create({
      data: {
        userId,
        summaryText: fullSummaryText
      }
    });

    return res.status(201).json(savedSummary);
  } catch (error) {
    console.error('Create session summary error:', error);
    return res.status(500).json({ error: 'Failed to compile session summary' });
  }
});

// Fetch user session summaries history
router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const summaries = await prisma.sessionSummary.findMany({
      where: { userId: req.userId },
      orderBy: { createdAt: 'desc' }
    });
    return res.json(summaries);
  } catch (error) {
    console.error('Fetch summaries error:', error);
    return res.status(500).json({ error: 'Failed to fetch session summaries' });
  }
});

export default router;
