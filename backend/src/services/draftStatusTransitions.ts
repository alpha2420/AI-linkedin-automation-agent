/**
 * Which status changes a user may make by hand (PATCH /api/inbox/status/:id and
 * PATCH /api/comments/status/:id) on a reply draft.
 *
 * APPROVED is the "armed" state: the autopilot sweep and the queue worker send APPROVED drafts.
 * PROCESSING / REPLIED / FAILED are written only by the sending pipeline (autopilot, automation,
 * queueWorker). Letting a user move a REPLIED (already sent) row back to PENDING or APPROVED
 * re-arms it and causes a duplicate real LinkedIn message/comment, so those are system-owned:
 *
 *   PENDING  -> APPROVED | REJECTED
 *   APPROVED -> PENDING | REJECTED      (un-approve before the sweep picks it up)
 *   REJECTED -> PENDING                 (restore a dismissed draft for review)
 *   FAILED   -> PENDING | REJECTED      (re-review a failed send; it must be re-approved)
 *   PROCESSING, REPLIED                 -> no manual changes (in flight / already sent)
 *
 * Re-sending the current status is always allowed (a no-op), so a PATCH that only edits other
 * fields while echoing the status back keeps working.
 */
const MANUAL_REPLY_TRANSITIONS: Record<string, readonly string[]> = {
  PENDING: ['APPROVED', 'REJECTED'],
  APPROVED: ['PENDING', 'REJECTED'],
  REJECTED: ['PENDING'],
  FAILED: ['PENDING', 'REJECTED'],
  PROCESSING: [],
  REPLIED: []
};

export const MANUAL_REPLY_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;

export function isAllowedManualReplyTransition(from: string | null | undefined, to: string): boolean {
  const current = from || 'PENDING';
  if (current === to) return true;
  return (MANUAL_REPLY_TRANSITIONS[current] || []).includes(to);
}

