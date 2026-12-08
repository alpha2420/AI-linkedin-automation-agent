// Settings → Automation: plain-language labels and helpers.

export interface Job {
  id: string;
  type: string;
  payload: string;
  status: string; // PENDING, PROCESSING, COMPLETED, FAILED
  error: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

const JOB_LABELS: Record<string, string> = {
  SWEEP: 'Co-Pilot check',
  LAUNCH_BROWSER: 'Start LinkedIn browser',
  CLOSE_BROWSER: 'Stop LinkedIn browser',
  VERIFY_LINKEDIN_SESSION: 'Check LinkedIn login',
  IMPORT_LINKEDIN_COOKIES: 'Sign in with cookies',
  RESET_LINKEDIN_SESSION: 'Remove LinkedIn account',
  SEND_CONNECT: 'Send invite',
  SEND_PROSPECT_CONNECT: 'Send invite to lead',
  SEND_REPLY: 'Send message reply',
  SEND_COMMENT_REPLY: 'Reply to comment',
  REPLY_ACTIVE_CHAT: 'Reply in open chat',
  REPLY_ALL_UNREAD: 'Read unread messages',
  SYNC_COMMENTS: 'Check post comments',
  SYNC_POST_STATS: 'Read post numbers',
  LINKEDIN_HEALTH_CHECK: 'LinkedIn health check',
  ENGAGE_FEED: 'Engage with posts',
  ENGAGE_REENGAGE: 'Re-engage conversations',
  SEND_OUTBOUND_COMMENT: 'Post comment',
  PUBLISH_ACCOUNT_POST: 'Publish post',
  OPEN_COMPANY_PAGE: 'Open company page',
};

export function jobLabel(type: string): string {
  return JOB_LABELS[type] || type.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** A person's name or a short detail from the job payload, never raw JSON. */
export function jobDetail(payload: string): string {
  try {
    const p = JSON.parse(payload);
    if (!p || typeof p !== 'object') return '';
    const v = p.name || p.senderName || p.commenterName || p.title || p.prospectName;
    return typeof v === 'string' ? v.slice(0, 60) : '';
  } catch {
    return '';
  }
}

export const JOB_STATUS: Record<string, { label: string; tone: 'success' | 'info' | 'danger' | 'neutral' }> = {
  PENDING: { label: 'Waiting', tone: 'neutral' },
  PROCESSING: { label: 'Running', tone: 'info' },
  COMPLETED: { label: 'Done', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
};

/** 0 → "12 AM", 13 → "1 PM", 24 → "Midnight (end of day)". */
export function hourLabel(h: number): string {
  if (h === 24) return 'Midnight (end)';
  const suffix = h < 12 ? 'AM' : 'PM';
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n} ${suffix}`;
}

export function activeHoursText(start: number, end: number): string {
  if (start === 0 && end === 24) return 'all day';
  return `${hourLabel(start)} to ${hourLabel(end)}${start > end ? ' (overnight)' : ''}`;
}

export function activeHoursError(start: number, end: number): string | null {
  return start === end ? 'Start and end cannot be the same hour.' : null;
}

export const POST_INTERVALS = [
  { value: 4, label: 'Every 4 hours' },
  { value: 8, label: 'Every 8 hours (recommended)' },
  { value: 12, label: 'Every 12 hours' },
  { value: 24, label: 'Once a day' },
  { value: 72, label: 'Every 3 days' },
  { value: 168, label: 'Once a week' },
];

export function countByStatus(jobs: Job[]): Record<string, number> {
  return jobs.reduce<Record<string, number>>((acc, j) => ({ ...acc, [j.status]: (acc[j.status] || 0) + 1 }), {});
}
