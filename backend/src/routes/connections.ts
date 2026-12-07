import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';
import { draftInviteNote, failureReasons, parsePerson, type InvitePerson } from '../services/singleInvites';
import { FREE_NOTE_LIMIT } from '../services/linkedin/outreachSafety';
import { normalizeLinkedinProfileUrl } from '../services/linkedinProfileUrl';

const router = Router();
const DAILY_LIMIT = 15; // Set limit to 15 (within 10-20 range)
export const BULK_IMPORT_MAX_ROWS = 200;

// prisma/schema.prisma's inline comment on ConnectionRequest.status only lists PENDING,
// APPROVED, SENT, ACCEPTED, FAILED — but two more values are genuinely written to this same
// column elsewhere in this codebase and would otherwise get silently rejected here: REJECTED
// (routes/connections.ts's own /analytics endpoint below counts by it, and it's the only
// plausible value the frontend's reject action could be sending to this very route) and
// PROCESSING (services/autopilot.ts's N8N sweep branch sets it as a transient in-flight state).
// Without this check at all, PATCH /status/:id accepted any status string — including setting a
// SENT/FAILED row back to APPROVED — which bypasses the resend guard in
// routes/automation.ts's POST /send-connect/:id (that guard only blocks APPROVED/SENT) and could
// trigger a second real connection invite to the same person. Same pattern as scheduler.ts's
// VALID_POST_STATUSES.
export const VALID_CONNECTION_STATUSES = ['PENDING', 'APPROVED', 'PROCESSING', 'SENT', 'ACCEPTED', 'REJECTED', 'FAILED', 'REVIEW_REQUIRED'];

/**
 * Status changes a user may make by hand on an invite draft. APPROVED arms a send, so a row that
 * was already sent (or may have been) must never go back to APPROVED/PENDING: that re-arms a
 * duplicate invitation. PENDING/APPROVED -> SENT stays allowed for invites sent by hand.
 * REVIEW_REQUIRED is resolved by the operator after checking the profile: SENT if LinkedIn shows
 * Pending, FAILED if not (FAILED can then be re-reviewed and re-approved deliberately).
 */
const MANUAL_CONNECTION_TRANSITIONS: Record<string, readonly string[]> = {
  PENDING: ['APPROVED', 'REJECTED', 'SENT'],
  APPROVED: ['PENDING', 'REJECTED', 'SENT'],
  REJECTED: ['PENDING'],
  FAILED: ['PENDING', 'REJECTED'],
  REVIEW_REQUIRED: ['SENT', 'FAILED'],
  SENT: ['ACCEPTED'],
  ACCEPTED: [],
  PROCESSING: []
};

export function isAllowedConnectionTransition(from: string | null | undefined, to: string): boolean {
  const current = from || 'PENDING';
  if (current === to) return true;
  return (MANUAL_CONNECTION_TRANSITIONS[current] || []).includes(to);
}

// Generate a connection request message. Also mounted at /draft — the frontend's
// manual "Create Draft Connection" form posts here.
router.post(['/generate', '/draft'], authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = parsePerson(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const hint = typeof req.body?.customCriteria === 'string' ? req.body.customCriteria.slice(0, 300) : null;

  try {
    // Daily safety cap (rolling 24 hours of drafts).
    const recentRequestsCount = await prisma.connectionRequest.count({
      where: { userId: req.userId!, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }
    });
    if (recentRequestsCount >= DAILY_LIMIT) {
      return res.status(400).json({ error: `Daily limit reached: ${recentRequestsCount} invites added in the last 24 hours (limit ${DAILY_LIMIT}). This keeps your LinkedIn account safe.` });
    }

    const memory: any = await prisma.aIMemory.findUnique({ where: { userId: req.userId } }) || {};
    const message = await draftInviteNote(parsed.person, memory, hint);
    const requestDraft = await prisma.connectionRequest.create({
      data: { userId: req.userId!, ...parsed.person, message, status: 'PENDING' }
    });
    return res.status(201).json(requestDraft);
  } catch (error) {
    console.error('Generate connection invite error:', error);
    return res.status(500).json({ error: 'Failed to generate invitation draft' });
  }
});

// Fetch user connection drafts
router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const drafts = await prisma.connectionRequest.findMany({
      where: { userId: req.userId },
      orderBy: { createdAt: 'desc' }
    });
    
    const count24h = await prisma.connectionRequest.count({
      where: {
        userId: req.userId!,
        createdAt: {
          gte: new Date(Date.now() - 24 * 60 * 60 * 1000)
        }
      }
    });

    // Why each failed invite failed, from its failed send job (no extra column needed).
    const failedIds = drafts.filter(d => d.status === 'FAILED').map(d => d.id);
    let reasons: Record<string, string> = {};
    if (failedIds.length) {
      const jobs = await prisma.job.findMany({
        where: { userId: req.userId, type: 'SEND_CONNECT', status: 'FAILED' },
        orderBy: { updatedAt: 'desc' },
        take: 500,
        select: { payload: true, error: true }
      });
      reasons = failureReasons(jobs);
    }

    return res.json({
      drafts: drafts.map(d => (d.status === 'FAILED' && reasons[d.id] ? { ...d, failureReason: reasons[d.id] } : d)),
      count24h,
      dailyLimit: DAILY_LIMIT,
      noteLimit: FREE_NOTE_LIMIT
    });
  } catch (error) {
    console.error('Fetch connections queue error:', error);
    return res.status(500).json({ error: 'Failed to fetch connection queue' });
  }
});

// Update draft status
router.patch('/status/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { status, message, linkedinUrl } = req.body; // status: APPROVED, SENT, REJECTED

  if (message !== undefined && (typeof message !== 'string' || message.trim().length > FREE_NOTE_LIMIT)) {
    return res.status(400).json({ error: `The note can be at most ${FREE_NOTE_LIMIT} characters.` });
  }
  if (status !== undefined && !VALID_CONNECTION_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_CONNECTION_STATUSES.join(', ')}` });
  }

  try {
    const existing = await prisma.connectionRequest.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Draft not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    if (status && !isAllowedConnectionTransition(existing.status, status)) {
      return res.status(409).json({ error: `An invite draft that is ${String(existing.status).toLowerCase()} cannot be changed to ${String(status).toLowerCase()}.` });
    }

    const updateData: any = {};
    if (status) updateData.status = status;
    if (status === 'SENT' && existing.status !== 'SENT') updateData.sentAt = new Date();
    if (linkedinUrl !== undefined) {
      // The profile link decides who receives the invite: same lock as the note.
      if (!['PENDING', 'FAILED', 'REJECTED'].includes(existing.status || 'PENDING')) {
        return res.status(409).json({ error: 'This invite is already being sent, so its profile link can no longer change.' });
      }
      if (linkedinUrl === null || linkedinUrl === '') updateData.linkedinUrl = null;
      else {
        const url = normalizeLinkedinProfileUrl(linkedinUrl);
        if (!url) return res.status(400).json({ error: 'That is not a LinkedIn profile link (expected linkedin.com/in/…).' });
        updateData.linkedinUrl = url;
      }
    }
    if (typeof message === 'string') {
      // The note is what gets sent: only editable while the invite has not gone out.
      if (!['PENDING', 'FAILED', 'REJECTED'].includes(existing.status || 'PENDING')) {
        return res.status(409).json({ error: 'This invite is already being sent, so its note can no longer change.' });
      }
      updateData.message = message.trim();
    }

    const request = await prisma.connectionRequest.update({
      where: { id },
      data: updateData
    });
    return res.json(request);
  } catch (error) {
    console.error('Update invite draft status error:', error);
    return res.status(500).json({ error: 'Failed to update invite draft status' });
  }
});

// Delete a connection draft (the frontend's trash/delete-draft button)
router.delete('/draft/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  try {
    const existing = await prisma.connectionRequest.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Draft not found' });
    }
    if (existing.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    await prisma.connectionRequest.delete({ where: { id } });
    return res.json({ success: true });
  } catch (error) {
    console.error('Delete connection draft error:', error);
    return res.status(500).json({ error: 'Failed to delete draft' });
  }
});


// NOTE: the AI Agent auto-connect feature (prompt -> AI decides connect/skip per profile) was
// removed here. Its only way to source candidate profileIds was the fake search endpoint that
// was already disabled, so it had no working input. Rebuild later by sourcing candidates from
// already-imported campaign leads instead of free-text search.

// Bulk import prospects list and auto-draft invitations
router.post('/bulk-import', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { prospects } = req.body; // Array of { name, title?, company?, linkedinUrl? }

  if (!prospects || !Array.isArray(prospects)) {
    return res.status(400).json({ error: 'prospects array is required' });
  }
  if (prospects.length > BULK_IMPORT_MAX_ROWS) {
    return res.status(413).json({ error: `You can import at most ${BULK_IMPORT_MAX_ROWS} prospects at a time.` });
  }
  const validProspects: InvitePerson[] = [];
  for (const p of prospects) {
    if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name.trim()) continue;
    const parsed = parsePerson(p);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    validProspects.push(parsed.person);
  }
  if (validProspects.length === 0) return res.status(400).json({ error: 'No names found. Use one person per line: Name, Job title, Company.' });

  try {
    // Same rolling 24-hour draft cap as /draft.
    const recentRequestsCount = await prisma.connectionRequest.count({
      where: { userId: req.userId!, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }
    });
    const remaining = Math.max(0, DAILY_LIMIT - recentRequestsCount);
    if (validProspects.length > remaining) {
      return res.status(400).json({
        error: remaining === 0
          ? `Daily limit reached: ${recentRequestsCount} invites added in the last 24 hours (limit ${DAILY_LIMIT}). This keeps your LinkedIn account safe.`
          : `You can add ${remaining} more ${remaining === 1 ? 'person' : 'people'} today (limit ${DAILY_LIMIT} per 24 hours). Remove some names and try again.`
      });
    }

    const memory: any = await prisma.aIMemory.findUnique({ where: { userId: req.userId } }) || {};
    // At most DAILY_LIMIT people, so the notes are written in parallel (each has its own timeout).
    const notes = await Promise.all(validProspects.map(p => draftInviteNote(p, memory)));

    const results = [];
    for (let i = 0; i < validProspects.length; i++) {
      results.push(await prisma.connectionRequest.create({
        data: { userId: req.userId!, ...validProspects[i], message: notes[i], status: 'PENDING' }
      }));
    }

    return res.status(201).json(results);
  } catch (error: any) {
    console.error('Bulk import prospects error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to bulk import prospects' });
  }
});

// Detailed connection analytics
router.get('/analytics', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.userId!;
  try {
    const totalSent = await prisma.connectionRequest.count({
      where: { userId, status: 'SENT' }
    });
    const totalPending = await prisma.connectionRequest.count({
      where: { userId, status: 'PENDING' }
    });
    const totalRejected = await prisma.connectionRequest.count({
      where: { userId, status: 'REJECTED' }
    });
    const totalAccepted = await prisma.connectionRequest.count({
      where: { userId, status: 'ACCEPTED' }
    });

    // Real acceptance rate: accepted vs. all resolved outcomes — no fabricated default.
    const resolvedCount = totalSent + totalAccepted + totalRejected;
    const acceptanceRate = resolvedCount > 0 ? Math.round((totalAccepted / resolvedCount) * 100) : 0;

    const trend = [];
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const today = new Date();

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(today.getDate() - i);
      const dayName = days[d.getDay()];

      const startOfDay = new Date(d.setHours(0, 0, 0, 0));
      const endOfDay = new Date(d.setHours(23, 59, 59, 999));

      const sentOnDay = await prisma.connectionRequest.count({
        where: {
          userId,
          status: 'SENT',
          createdAt: { gte: startOfDay, lte: endOfDay }
        }
      });
      const acceptedOnDay = await prisma.connectionRequest.count({
        where: {
          userId,
          status: 'ACCEPTED',
          acceptedAt: { gte: startOfDay, lte: endOfDay }
        }
      });

      trend.push({ day: dayName, sent: sentOnDay, accepted: acceptedOnDay });
    }

    return res.json({
      totalSent,
      totalPending,
      totalRejected,
      acceptanceRate,
      trend
    });
  } catch (error: any) {
    console.error('Connections analytics error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to fetch connection analytics' });
  }
});

export default router;
