export interface ConnectionDraft {
  id: string;
  name: string;
  title: string | null;
  company: string | null;
  message: string;
  /** PENDING, APPROVED, PROCESSING, SENT, ACCEPTED, FAILED, REVIEW_REQUIRED, REJECTED */
  status: string;
  createdAt: string;
  linkedinUrl?: string | null;
  sentAt?: string | null;
  acceptedAt?: string | null;
  failureReason?: string;
}

/** LinkedIn's note limit for free accounts; the sender refuses longer notes. */
export const INVITE_NOTE_LIMIT = 200;

export type InviteTab = 'ready' | 'attention' | 'sent' | 'accepted';

export function tabOf(status: string): InviteTab | null {
  switch (status) {
    case 'PENDING': case 'APPROVED': case 'PROCESSING': return 'ready';
    case 'FAILED': case 'REVIEW_REQUIRED': return 'attention';
    case 'SENT': return 'sent';
    case 'ACCEPTED': return 'accepted';
    default: return null;
  }
}

export const isSending = (d: Pick<ConnectionDraft, 'status'>) => d.status === 'APPROVED' || d.status === 'PROCESSING';
export const canEdit = (d: Pick<ConnectionDraft, 'status'>) => d.status === 'PENDING' || d.status === 'FAILED';

export function isProfileUrl(text: string): boolean {
  return /linkedin\.com\/in\/[^/\s?#]+/i.test(text);
}

/**
 * One person per line: "Name, Job title, Company", optionally with their LinkedIn profile link
 * anywhere on the line. Blank lines and lines without a name are skipped.
 */
export function parsePeople(text: string) {
  return text.split('\n').map((line) => {
    // Positions matter ("Name,,Company" has no title), so empty parts are kept; only the link is pulled out.
    const parts = line.split(/[,\t]/).map((x) => x.trim());
    const urlIndex = parts.findIndex(isProfileUrl);
    const urlPart = urlIndex >= 0 ? parts[urlIndex] : '';
    const rest = urlIndex >= 0 ? parts.filter((_, i) => i !== urlIndex) : parts;
    return { name: rest[0] || '', title: rest[1] || '', company: rest[2] || '', linkedinUrl: urlPart };
  }).filter((p) => p.name);
}

export function countByTab(drafts: ConnectionDraft[]): Record<InviteTab, number> {
  const out: Record<InviteTab, number> = { ready: 0, attention: 0, sent: 0, accepted: 0 };
  for (const d of drafts) { const t = tabOf(d.status); if (t) out[t]++; }
  return out;
}

export function shortDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
