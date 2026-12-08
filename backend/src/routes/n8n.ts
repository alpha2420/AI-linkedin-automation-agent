import { Router, Request, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { getN8nConfig, updateN8nConfig } from '../services/autopilot';
import prisma from '../db';
import { validateN8nWebhookUrl } from '../services/n8nWebhookSafety';
import fs from 'fs';
import path from 'path';

const router = Router();

// Helper: strip status banners and presence indicators from scraped LinkedIn names
function cleanName(raw: string): string {
  return raw
    .replace(/Status is online/gi, '')
    .replace(/Status is offline/gi, '')
    .replace(/Status is reachable/gi, '')
    .replace(/Active now/gi, '')
    .replace(/Mobile\s*•[^\n]*/gi, '')
    .replace(/\s+/g, ' ')
    .split(/[\(\-]/)[0]
    .trim();
}

// GET /api/n8n/workflow-layout (allows n8n to import the workflow via URL)
router.get('/workflow-layout', (req: Request, res: Response) => {
  try {
    const filePath = path.join(__dirname, '../../../user_data/n8n_workflows/linkedin_autopilot.json');
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Workflow file not found' });
    }
    const data = fs.readFileSync(filePath, 'utf8');
    return res.json(JSON.parse(data));
  } catch (error: any) {
    console.error('[n8n] Failed to read workflow layout:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to read workflow layout' });
  }
});


// GET /api/n8n/config
router.get('/config', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await getN8nConfig(req.userId!));
  } catch (error: any) {
    console.error('[n8n] Failed to fetch n8n config:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch n8n config' });
  }
});

// POST /api/n8n/config
router.post('/config', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const {
    automationEngine,
    n8nPublishPostWebhook,
    n8nSendConnectionWebhook,
    n8nReplyMessageWebhook,
    n8nReplyCommentWebhook,
    n8nQualifiedLeadWebhook
  } = req.body;

  if (!automationEngine || !['LOCAL', 'N8N'].includes(automationEngine)) {
    return res.status(400).json({ error: 'automationEngine must be LOCAL or N8N' });
  }

  // Validate webhook URLs up front so their (intentionally user-facing) validation messages can
  // be returned as 400s, while any other failure below gets a generic message.
  for (const webhook of [n8nPublishPostWebhook, n8nSendConnectionWebhook, n8nReplyMessageWebhook, n8nReplyCommentWebhook, n8nQualifiedLeadWebhook]) {
    try {
      validateN8nWebhookUrl(webhook);
    } catch (error: any) {
      return res.status(400).json({ error: error?.message || 'Invalid n8n webhook URL.' });
    }
  }

  try {
    const updated = await updateN8nConfig(req.userId!, {
      automationEngine,
      n8nPublishPostWebhook,
      n8nSendConnectionWebhook,
      n8nReplyMessageWebhook,
      n8nReplyCommentWebhook,
      n8nQualifiedLeadWebhook
    });
    return res.json(updated);
  } catch (error: any) {
    console.error('[n8n] Update config error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to update n8n config' });
  }
});

// GET /api/n8n/posts/pending (n8n queries scheduled posts due for publishing)
router.get('/posts/pending', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const posts = await prisma.scheduledPost.findMany({
      where: {
        userId: req.userId!,
        linkedInAccountId: null,
        status: 'SCHEDULED',
        scheduledTime: { lte: new Date() }
      }
    });
    return res.json(posts);
  } catch (error: any) {
    console.error('[n8n] Failed to fetch pending posts:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch pending posts' });
  }
});

// POST /api/n8n/posts/publish/:id (n8n notifies backend that a post has been published)
router.post('/posts/publish/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  try {
    const existing = await prisma.scheduledPost.findFirst({ where: { id, userId: req.userId!, linkedInAccountId: null } });
    if (!existing) {
      return res.status(404).json({ error: 'Post not found' });
    }

    const post = await prisma.scheduledPost.update({
      where: { id },
      data: { status: 'PUBLISHED' }
    });

    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'post_published',
        details: JSON.stringify({ title: post.title, id: post.id, engine: 'N8N' })
      }
    });

    return res.json({ success: true, post });
  } catch (error: any) {
    console.error('[n8n] Failed to mark post as published:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to mark post as published' });
  }
});

// GET /api/n8n/connections/pending (n8n queries pending connection request drafts)
router.get('/connections/pending', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const connections = await prisma.connectionRequest.findMany({
      where: {
        userId: req.userId!,
        status: 'APPROVED'
      }
    });
    return res.json(connections);
  } catch (error: any) {
    console.error('[n8n] Failed to fetch pending connections:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch pending connections' });
  }
});

// POST /api/n8n/connections/sent/:id (n8n notifies backend that a connection invite was sent)
router.post('/connections/sent/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  try {
    const existing = await prisma.connectionRequest.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Connection request not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const connection = await prisma.connectionRequest.update({
      where: { id },
      data: { status: 'SENT' }
    });

    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'connection_sent_automated',
        details: JSON.stringify({ name: connection.name, title: connection.title, company: connection.company, engine: 'N8N' })
      }
    });

    return res.json({ success: true, connection });
  } catch (error: any) {
    console.error('[n8n] Failed to mark connection as sent:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to mark connection as sent' });
  }
});

// GET /api/n8n/comments/pending (n8n queries pending comment reply drafts)
router.get('/comments/pending', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    // Outbound comments (on other people's posts) are posted only by this app, under its daily limit.
    const comments = await prisma.commentSuggestion.findMany({
      where: {
        userId: req.userId!,
        status: 'APPROVED',
        kind: 'REPLY'
      }
    });
    return res.json(comments);
  } catch (error: any) {
    console.error('[n8n] Failed to fetch pending comments:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch pending comments' });
  }
});

// POST /api/n8n/comments/replied/:id (n8n notifies backend that a comment reply was sent)
router.post('/comments/replied/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  try {
    const existing = await prisma.commentSuggestion.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Comment suggestion not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const comment = await prisma.commentSuggestion.update({
      where: { id },
      data: { status: 'REPLIED' }
    });

    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'comment_replied',
        details: JSON.stringify({ commenterName: comment.commenterName, engine: 'N8N' })
      }
    });

    return res.json({ success: true, comment });
  } catch (error: any) {
    console.error('[n8n] Failed to mark comment as replied:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to mark comment as replied' });
  }
});

// GET /api/n8n/inbox/pending (n8n queries pending inbox reply drafts)
router.get('/inbox/pending', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    // Re-engagement drafts are sent only by this app: it rechecks the thread right before sending.
    const replies = await prisma.suggestedReply.findMany({
      where: {
        userId: req.userId!,
        status: 'APPROVED',
        kind: { not: 'REENGAGE' }
      },
      orderBy: { createdAt: 'asc' }
    });

    // Deduplicate by linkedinUrl: only send the most recent approved reply per thread
    const seenUrls = new Map<string, typeof replies[0]>();
    for (const r of replies) {
      if (r.linkedinUrl) {
        seenUrls.set(r.linkedinUrl, r);
      } else {
        seenUrls.set(r.id, r);
      }
    }
    const unique = Array.from(seenUrls.values());

    // Sanitize senderName so Gemini doesn't see status banners in the prompt
    const sanitized = unique.map(r => ({
      ...r,
      senderName: cleanName(r.senderName),
      suggestedText: r.suggestedText
        .replace(/^Hi [^,]+(?:Status is[^,]*|Active now[^,]*|Mobile •[^,]*)?,/i,
          `Hi ${cleanName(r.senderName)},`)
    }));

    return res.json(sanitized);
  } catch (error: any) {
    console.error('[n8n] Failed to fetch pending inbox replies:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch pending inbox replies' });
  }
});

// POST /api/n8n/inbox/replied/:id (n8n notifies backend that a message reply was sent)
router.post('/inbox/replied/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  try {
    const existing = await prisma.suggestedReply.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Suggested reply not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const reply = await prisma.suggestedReply.update({
      where: { id },
      data: { status: 'REPLIED' }
    });

    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'reply_sent_automated',
        details: JSON.stringify({ senderName: reply.senderName, category: reply.replyCategory, engine: 'N8N' })
      }
    });

    return res.json({ success: true, reply });
  } catch (error: any) {
    console.error('[n8n] Failed to mark inbox reply as sent:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to mark inbox reply as sent' });
  }
});

// GET /api/n8n/prospects/pending (n8n queries qualified leads not yet pushed to the CRM)
router.get('/prospects/pending', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const prospects = await prisma.prospect.findMany({
      where: {
        userId: req.userId!,
        qualification: 'QUALIFIED',
        crmSyncStatus: { in: ['NOT_SYNCED', 'PENDING', 'FAILED'] }
      },
      orderBy: { discoveredAt: 'asc' }
    });
    return res.json(prospects);
  } catch (error: any) {
    console.error('[n8n] Failed to fetch pending prospects:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch pending prospects' });
  }
});

// POST /api/n8n/prospects/synced/:id (n8n notifies backend that a lead was pushed to the CRM)
router.post('/prospects/synced/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  try {
    const existing = await prisma.prospect.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Prospect not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const prospect = await prisma.prospect.update({
      where: { id },
      data: { crmSyncStatus: 'SYNCED', crmSyncedAt: new Date() }
    });

    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'prospect_synced_to_crm',
        details: JSON.stringify({ name: prospect.name, linkedinUrl: prospect.linkedinUrl, engine: 'N8N' })
      }
    });

    return res.json({ success: true, prospect });
  } catch (error: any) {
    console.error('[n8n] Failed to mark prospect as synced:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to mark prospect as synced' });
  }
});

export default router;
