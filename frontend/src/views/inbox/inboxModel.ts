export interface SuggestedReply {
  id: string;
  senderName: string;
  conversationText: string;
  replyCategory: string;
  suggestedText: string;
  /** PENDING, APPROVED, PROCESSING, REPLIED, REJECTED, FAILED */
  status: string;
  linkedinUrl: string | null;
  createdAt: string;
  conversationStatus: string;
  qualificationStatus: string;
  summary: string | null;
  followUpAction: string | null;
  company: string | null;
  industry: string | null;
  /** REPLY = they wrote to you; REENGAGE = Autopilot wrote first to a conversation that went quiet. Missing on older rows. */
  kind?: 'REPLY' | 'REENGAGE';
  /** REENGAGE only: when the conversation last had a message. */
  lastActivityAt?: string | null;
  /** REENGAGE only: the person's profile (linkedinUrl is the conversation). */
  personProfileUrl?: string | null;
}

export interface CommentSuggestion {
  id: string;
  commenterName: string;
  commentText: string;
  sentiment: string;
  suggestedReply: string;
  status: string;
  postUrl: string | null;
  createdAt: string;
  isHighValue: boolean;
  company: string | null;
  role: string | null;
  explanation: string | null;
  /** REPLY = a comment on your post; OUTBOUND = Autopilot's comment for someone else's post. Missing on older rows. */
  kind?: 'REPLY' | 'OUTBOUND';
  engagedPostId?: string | null;
  sentAt?: string | null;
}

export interface Prospect {
  id: string;
  linkedinUrl: string;
  sourcePostUrl: string | null;
  discoveredAt: string;
  name: string | null;
  headline: string | null;
  currentTitle: string | null;
  currentCompany: string | null;
  aboutText: string | null;
  qualification: string;
  qualificationReason: string | null;
  connectMessage: string | null;
  status: string;
  sentAt: string | null;
  acceptedAt: string | null;
  errorMessage: string | null;
  followUpMessage: string | null;
  followUpSentAt: string | null;
  meetingIntentDetected: boolean;
  crmSyncStatus: string;
}

export type InboxTab = 'messages' | 'comments' | 'leads';
export type DraftFilter = 'todo' | 'sent' | 'all';

/** A reply draft still needs a decision (not sent, not dismissed, not in flight). */
export type DraftKind = 'message' | 'comment';

// For a message, APPROVED means "queued to send right now" (the send endpoint sets it).
// For a comment it can also mean "approved, Co-Pilot will post it", which still waits on you.
export const needsReply = (status: string, kind: DraftKind = 'comment') =>
  status === 'PENDING' || status === 'FAILED' || (kind === 'comment' && status === 'APPROVED');
export const isSentDraft = (status: string, kind: DraftKind = 'comment') =>
  status === 'REPLIED' || status === 'PROCESSING' || (kind === 'message' && status === 'APPROVED');

export function matchesDraftFilter(status: string, filter: DraftFilter, kind: DraftKind = 'comment'): boolean {
  if (filter === 'all') return status !== 'REJECTED';
  return filter === 'todo' ? needsReply(status, kind) : isSentDraft(status, kind);
}

export const LEAD_TODO = ['DISCOVERED', 'QUALIFIED', 'FAILED'];
export const LEAD_DONE = ['APPROVED', 'PROCESSING', 'INVITED', 'ACCEPTED', 'MEETING_OFFERED', 'REVIEW_REQUIRED'];

export function matchesLeadFilter(status: string, filter: DraftFilter): boolean {
  if (filter === 'all') return true;
  return filter === 'todo' ? LEAD_TODO.includes(status) : LEAD_DONE.includes(status);
}

/** Leads that can still be approved (and sent). The server refuses the rest. */
export const canApproveLead = (status: string) => !['APPROVED', 'INVITED', 'ACCEPTED', 'REVIEW_REQUIRED', 'PROCESSING'].includes(status);

export const DRAFT_STATUS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'To reply', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  // Legacy approval step: the draft still waits for the user, exactly like PENDING.
  APPROVED: { label: 'To reply', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  PROCESSING: { label: 'Sending…', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  REPLIED: { label: 'Sent', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  FAILED: { label: 'Failed', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
  REJECTED: { label: 'Dismissed', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
};

export const LEAD_STATUS: Record<string, { label: string; cls: string }> = {
  DISCOVERED: { label: 'New', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  QUALIFIED: { label: 'Good fit', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  UNQUALIFIED: { label: 'Not a fit', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  APPROVED: { label: 'Sending…', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  PROCESSING: { label: 'Sending…', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  INVITED: { label: 'Invited', cls: 'bg-violet-50 text-violet-700 ring-violet-200' },
  ACCEPTED: { label: 'Connected', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  MEETING_OFFERED: { label: 'Meeting offered', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  REVIEW_REQUIRED: { label: 'Check on LinkedIn', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  REJECTED: { label: 'Skipped', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  FAILED: { label: 'Failed', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
  BLOCKED: { label: 'Blocked', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
};

export const CATEGORY_TONE: Record<string, string> = {
  Sales: 'bg-emerald-50 text-emerald-700',
  Client: 'bg-sky-50 text-sky-700',
  'Job Opportunity': 'bg-violet-50 text-violet-700',
  Networking: 'bg-amber-50 text-amber-800',
  Support: 'bg-slate-100 text-slate-700',
  Spam: 'bg-rose-50 text-rose-700',
};

export const CATEGORIES = ['Sales', 'Client', 'Job Opportunity', 'Networking', 'Support', 'Spam'];
export const QUALITY = ['Potential', 'Lead', 'Qualified', 'Unqualified'];
export const THREAD_STATES: Array<[string, string]> = [
  ['ACTIVE', 'Active'], ['WAITING_FOR_REPLY', 'Waiting for them'], ['REPLIED', 'Replied'], ['FOLLOW_UP_REQUIRED', 'Follow up'], ['CLOSED', 'Closed'],
];

export interface ChatLine { sender: string; text: string; key: number }

/** "Name: message" per line; lines without a sender continue the previous message. */
export function parseConversation(text: string): ChatLine[] {
  const out: ChatLine[] = [];
  (text || '').split('\n').forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const colon = trimmed.indexOf(':');
    if (colon > 0 && colon < 60) {
      out.push({ sender: trimmed.slice(0, colon).trim(), text: trimmed.slice(colon + 1).trim(), key: idx });
    } else if (out.length) {
      out[out.length - 1].text += `\n${trimmed}`;
    } else {
      out.push({ sender: '', text: trimmed, key: idx });
    }
  });
  return out;
}

export function lastMessage(text: string): string {
  const lines = parseConversation(text);
  return lines.length ? lines[lines.length - 1].text : '';
}

export function timeAgo(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const m = Math.max(0, Math.round((now - t) / 60000));
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return d < 7 ? `${d}d` : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function initials(name: string | null | undefined): string {
  return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

/** Why the Send button is off, in plain words; null when sending is possible. */
export function sendBlocker(opts: { linkedInReady: boolean; hasLink: boolean; status: string; text: string; kind: 'message' | 'comment'; outbound?: boolean }): string | null {
  if (isSentDraft(opts.status, opts.kind)) return opts.status === 'REPLIED' ? 'Already sent.' : 'Sending now…';
  if (opts.status === 'REJECTED') return 'Dismissed. Restore it to send.';
  if (!opts.text.trim()) return opts.outbound ? 'Write a comment first.' : 'Write a reply first.';
  if (!opts.hasLink) return opts.outbound ? 'No link to the post. Copy the comment and post it on LinkedIn.'
    : opts.kind === 'message' ? 'No link to this conversation. Copy the reply and send it on LinkedIn.' : 'No link to the post. Copy the reply and post it on LinkedIn.';
  if (!opts.linkedInReady) return 'Start LinkedIn and sign in to send from here.';
  return null;
}

/** Status badge worth showing next to a draft. "To reply" is implied in the To reply list, so it gets none. */
export function statusBadge(status: string, kind: DraftKind = 'comment'): { label: string; cls: string } | undefined {
  if (kind === 'message' && status === 'APPROVED') return DRAFT_STATUS.PROCESSING;
  return status === 'PENDING' || status === 'APPROVED' ? undefined : DRAFT_STATUS[status];
}

/** Hide the sender label when the same person sends several messages in a row. */
export function withSenderBreaks<T extends { sender: string | null }>(messages: T[]): Array<T & { showSender: boolean }> {
  return messages.map((m, i) => ({ ...m, showSender: i === 0 || (messages[i - 1].sender || '') !== (m.sender || '') }));
}

// ── Autopilot drafts (outbound comments, re-engagement messages) ────────────────────────────

export const isOutbound = (c: Pick<CommentSuggestion, 'kind'>) => c.kind === 'OUTBOUND';
export const isReengage = (r: Pick<SuggestedReply, 'kind'>) => r.kind === 'REENGAGE';

/**
 * Which status rules apply to a comment draft. An OUTBOUND comment is approved by the same
 * click that queues it, so APPROVED means "posting now" (like a message), not "still waiting".
 */
export const commentDraftKind = (c: Pick<CommentSuggestion, 'kind'>): DraftKind => (isOutbound(c) ? 'message' : 'comment');

export type MessageKindFilter = 'all' | 'reengage';
export type CommentKindFilter = 'all' | 'mine' | 'others';
export type KindFilter = MessageKindFilter | CommentKindFilter;

export const MESSAGE_KIND_FILTERS: Array<[MessageKindFilter, string]> = [['all', 'All'], ['reengage', 'Re-engage']];
export const COMMENT_KIND_FILTERS: Array<[CommentKindFilter, string]> = [['all', 'All'], ['mine', 'On my posts'], ['others', 'On others’ posts']];

export function matchesMessageKind(r: Pick<SuggestedReply, 'kind'>, f: KindFilter): boolean {
  return f === 'reengage' ? isReengage(r) : true;
}

export function matchesCommentKind(c: Pick<CommentSuggestion, 'kind'>, f: KindFilter): boolean {
  if (f === 'others') return isOutbound(c);
  if (f === 'mine') return !isOutbound(c);
  return true;
}

export const KIND_BADGE = {
  REENGAGE: { label: 'Re-engage', cls: 'bg-violet-50 text-violet-700 ring-violet-200' },
  OUTBOUND: { label: 'On someone else’s post', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
} as const;

/** "Quiet since 12 Mar" (with the year when it is not this year); '' when unknown. */
export function quietSinceLabel(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `Quiet since ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })}`;
}
