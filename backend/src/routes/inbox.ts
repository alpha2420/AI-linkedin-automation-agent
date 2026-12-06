import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { suggestInboxReply } from '../services/ai/service';
import prisma from '../db';
import { aiRateLimit, limitBodyStrings } from '../services/aiGuards';
import { isAllowedManualReplyTransition } from '../services/draftStatusTransitions';

const router = Router();

// prisma/schema.prisma's inline comment on SuggestedReply.status only lists PENDING, APPROVED,
// REJECTED — but three more values are genuinely written to this same column elsewhere in this
// codebase and would otherwise get silently rejected here: PROCESSING (services/autopilot.ts's
// N8N sweep branch, as a transient in-flight state), REPLIED (services/automation.ts's
// sendSuggestedReply, set right after a real send succeeds — see persistOutcome.ts), and FAILED
// (queue/queueWorker.ts's job-failure handler). Without this check at all, PATCH /status/:id
// accepted any status string — including setting a REPLIED/FAILED row back to APPROVED — which
// bypasses the resend guard in routes/automation.ts's POST /send-reply/:id (that guard only
// blocks APPROVED/REPLIED) and could trigger a second real message send to the same person. Same
// pattern as scheduler.ts's VALID_POST_STATUSES.
export const VALID_REPLY_STATUSES = ['PENDING', 'APPROVED', 'PROCESSING', 'REPLIED', 'REJECTED', 'FAILED'];

// Suggest inbox response
/**
 * The send worker later opens a draft's linkedinUrl and types into the first chat box on that
 * page, so only an actual LinkedIn messaging-thread URL is safe to store: anything else (the
 * feed, a profile, an old extension build's window.location.href) could deliver the reply to the
 * wrong person. Returns the canonical https://www.linkedin.com/messaging/thread/<id>/ form, or
 * null for anything that is not a thread URL (query string and fragment are dropped).
 */
export function normalizeMessagingThreadUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'www.linkedin.com' && host !== 'linkedin.com') return null;
  const match = /^\/messaging\/thread\/([A-Za-z0-9_\-=.%]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  return `https://www.linkedin.com/messaging/thread/${match[1]}/`;
}

// Prompt-size caps: the conversation text is sent to the LLM twice per request (reply + summary).
export const INBOX_SUGGEST_LIMITS = { senderName: 200, conversationText: 20_000, linkedinUrl: 2048 };

router.post('/suggest', authenticateToken, limitBodyStrings(INBOX_SUGGEST_LIMITS), aiRateLimit(), async (req: AuthenticatedRequest, res: Response) => {
  const { senderName, conversationText } = req.body;
  const linkedinUrl = normalizeMessagingThreadUrl(req.body.linkedinUrl);

  if (!senderName || !conversationText) {
    return res.status(400).json({ error: 'senderName and conversationText are required' });
  }

  try {
    const memory = await prisma.aIMemory.findUnique({
      where: { userId: req.userId }
    }) || {};

    // Build on whatever the AI already understood about this person from earlier
    // exchanges, rather than re-deriving the relationship from scratch every time.
    // Prefer linkedinUrl over senderName as the identity key — two different contacts can
    // share a display name, and matching on name alone would bleed one person's summary/
    // qualification status into a reply meant for someone else entirely.
    const priorReply = await prisma.suggestedReply.findFirst({
      where: linkedinUrl
        ? { userId: req.userId, linkedinUrl }
        : { userId: req.userId, senderName },
      orderBy: { createdAt: 'desc' }
    });
    const priorContext = priorReply ? { summary: priorReply.summary, qualificationStatus: priorReply.qualificationStatus } : undefined;

    const { category, replyText, meetingIntentDetected } = await suggestInboxReply(memory, senderName, conversationText, priorContext);

    // AI Summarization and qualification pre-generation
    const { generateThreadSummaryAndRecommendation } = await import('../services/ai/service');
    let summary = null;
    let qualificationStatus = 'POTENTIAL';
    let followUpAction = null;
    let company = null;
    let industry = null;

    try {
      const summaryResult = await generateThreadSummaryAndRecommendation(memory, senderName, conversationText);
      summary = summaryResult.summary;
      qualificationStatus = summaryResult.qualificationStatus;
      followUpAction = summaryResult.followUpAction;
      company = summaryResult.company;
      industry = summaryResult.industry;
    } catch (e) {
      console.log('Error pre-generating summary:', e);
    }

    // Save suggestion log
    const suggestedReply = await prisma.suggestedReply.create({
      data: {
        userId: req.userId!,
        senderName,
        conversationText,
        replyCategory: category,
        suggestedText: replyText,
        linkedinUrl,
        status: 'PENDING',
        summary,
        qualificationStatus,
        followUpAction,
        company,
        industry,
        meetingIntentDetected
      }
    });

    // Log this action to Analytics
    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'reply_suggested',
        details: JSON.stringify({ senderName, category })
      }
    });

    return res.json(suggestedReply);
  } catch (error: any) {
    console.error('Suggest reply error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to suggest reply' });
  }
});

// Update suggested reply status and details (status, conversationStatus, qualificationStatus)
router.patch('/status/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { status, suggestedText, conversationStatus, qualificationStatus, summary, followUpAction, company, industry } = req.body;

  if (status !== undefined && !VALID_REPLY_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_REPLY_STATUSES.join(', ')}` });
  }

  try {
    const existing = await prisma.suggestedReply.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Reply not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    // Being a valid status value is not enough: e.g. REPLIED -> PENDING/APPROVED would re-arm an
    // already-sent reply for the autopilot sweep. See draftStatusTransitions.ts.
    if (status !== undefined && !isAllowedManualReplyTransition(existing.status, status)) {
      return res.status(409).json({ error: `Cannot change a ${String(existing.status || 'PENDING').toLowerCase()} reply to ${String(status).toLowerCase()}.` });
    }

    const updateData: any = {};
    if (status !== undefined) updateData.status = status;
    if (suggestedText !== undefined) updateData.suggestedText = suggestedText;
    if (conversationStatus !== undefined) updateData.conversationStatus = conversationStatus;
    if (qualificationStatus !== undefined) updateData.qualificationStatus = qualificationStatus;
    if (summary !== undefined) updateData.summary = summary;
    if (followUpAction !== undefined) updateData.followUpAction = followUpAction;
    if (company !== undefined) updateData.company = company;
    if (industry !== undefined) updateData.industry = industry;

    const reply = await prisma.suggestedReply.update({
      where: { id },
      data: updateData
    });

    return res.json(reply);
  } catch (error) {
    console.error('Update reply status error:', error);
    return res.status(500).json({ error: 'Failed to update reply status' });
  }
});

// Generate AI-powered conversation summary and recommendation on-demand
router.post('/thread/:id/summarize', authenticateToken, aiRateLimit(), async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  try {
    const thread = await prisma.suggestedReply.findUnique({
      where: { id }
    });

    if (!thread) {
      return res.status(404).json({ error: 'Thread not found' });
    }
    if (thread.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const memory = await prisma.aIMemory.findUnique({
      where: { userId: req.userId }
    }) || {};

    const { generateThreadSummaryAndRecommendation } = await import('../services/ai/service');
    const result = await generateThreadSummaryAndRecommendation(memory, thread.senderName, thread.conversationText);

    // Save summary details to DB
    const updatedThread = await prisma.suggestedReply.update({
      where: { id },
      data: {
        summary: result.summary,
        qualificationStatus: result.qualificationStatus,
        followUpAction: result.followUpAction,
        company: result.company,
        industry: result.industry
      }
    });

    return res.json(updatedThread);
  } catch (error: any) {
    console.error('Summarize thread error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to summarize thread' });
  }
});

// Get historical list of suggested replies
router.get('/history', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const history = await prisma.suggestedReply.findMany({
      where: { userId: req.userId },
      orderBy: { createdAt: 'desc' },
      take: 50 // increased from 20 for better history management
    });
    return res.json(history);
  } catch (error) {
    console.error('Fetch reply history error:', error);
    return res.status(500).json({ error: 'Failed to fetch reply history' });
  }
});

export default router;
