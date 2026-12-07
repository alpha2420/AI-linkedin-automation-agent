/** A campaign as GET /api/linkedin/campaigns returns it. Newer fields are optional for old servers. */
export interface CampaignSummary {
  id: string;
  name: string;
  status: string; // DRAFT, VALIDATING, READY, RUNNING, PAUSED, WAITING, COMPLETED, FAILED, CANCELLED
  createdAt: string;
  updatedAt?: string;
  totalProspects: number;
  sent: number; // invited, waiting for an answer
  accepted: number;
  ignored?: number;
  failed: number;
  reviewRequired: number;
  pending: number;
  skipped?: number;
  followUpsSent?: number;
  lastSentAt?: string | null;
  dailyLimit?: number;
  workingDays?: string;
  followUpEnabled?: boolean;
  messageOption?: string;
  accountName?: string | null;
}

export type CampaignStatusKey = 'ACTIVE' | 'PAUSED' | 'ATTENTION' | 'COMPLETED' | 'DRAFT' | 'STOPPED';

export const CAMPAIGN_STATUS: Record<CampaignStatusKey, { label: string; dot: string; pill: string; bar: string }> = {
  ACTIVE: { label: 'Running', dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200', bar: 'from-emerald-500 to-emerald-400' },
  PAUSED: { label: 'Paused', dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-800 ring-amber-200', bar: 'from-amber-400 to-amber-300' },
  ATTENTION: { label: 'Needs review', dot: 'bg-rose-500', pill: 'bg-rose-50 text-rose-700 ring-rose-200', bar: 'from-rose-500 to-rose-400' },
  COMPLETED: { label: 'Completed', dot: 'bg-sky-500', pill: 'bg-sky-50 text-sky-700 ring-sky-200', bar: 'from-sky-500 to-sky-400' },
  DRAFT: { label: 'Not started', dot: 'bg-slate-400', pill: 'bg-slate-100 text-slate-700 ring-slate-200', bar: 'from-slate-400 to-slate-300' },
  STOPPED: { label: 'Stopped', dot: 'bg-slate-500', pill: 'bg-slate-100 text-slate-700 ring-slate-200', bar: 'from-slate-500 to-slate-400' },
};

export function campaignStatus(c: Pick<CampaignSummary, 'status' | 'reviewRequired'>): CampaignStatusKey {
  if ((c.reviewRequired || 0) > 0) return 'ATTENTION';
  switch (c.status) {
    case 'RUNNING': case 'WAITING': return 'ACTIVE';
    case 'PAUSED': return 'PAUSED';
    case 'COMPLETED': return 'COMPLETED';
    case 'FAILED': case 'CANCELLED': return 'STOPPED';
    default: return 'DRAFT';
  }
}

/** Invites that actually went out (waiting, accepted or ignored). */
export function invitesSent(c: CampaignSummary): number {
  return c.sent + c.accepted + (c.ignored || 0);
}

/** Accepted ÷ invites sent, as a whole percent; null before anything was sent. */
export function acceptanceRate(c: CampaignSummary): number | null {
  const n = invitesSent(c);
  return n > 0 ? Math.round((c.accepted / n) * 100) : null;
}

/** Share of people already handled (not waiting in the queue), 0–100. */
export function progress(c: CampaignSummary): number {
  if (!c.totalProspects) return 0;
  return Math.round(((c.totalProspects - c.pending - (c.reviewRequired || 0)) / c.totalProspects) * 100);
}

/** Days left at the daily limit, counting working days only roughly (5 a week by default). */
export function daysLeft(c: CampaignSummary): number | null {
  if (!c.pending || !c.dailyLimit) return null;
  const perWeek = Math.max(1, (c.workingDays || 'Mon,Tue,Wed,Thu,Fri').split(',').filter(Boolean).length);
  return Math.ceil((c.pending / c.dailyLimit) * (7 / perWeek));
}

export function canPause(c: CampaignSummary) { return ['RUNNING', 'WAITING'].includes(c.status); }
export function canResume(c: CampaignSummary) { return ['PAUSED', 'READY', 'DRAFT'].includes(c.status) && !(c.reviewRequired > 0) && c.pending > 0; }
export function canDeleteCampaign(c: CampaignSummary) { return c.status !== 'RUNNING'; }

export type CampaignSort = 'recent' | 'name' | 'progress' | 'acceptance';
export const CAMPAIGN_SORTS: Record<CampaignSort, string> = { recent: 'Newest first', name: 'Name A–Z', progress: 'Most progress', acceptance: 'Best acceptance' };

export function filterCampaigns(list: CampaignSummary[], query: string, status: CampaignStatusKey | 'ALL'): CampaignSummary[] {
  const q = query.trim().toLowerCase();
  return list.filter((c) => (status === 'ALL' || campaignStatus(c) === status) && (!q || c.name.toLowerCase().includes(q) || (c.accountName || '').toLowerCase().includes(q)));
}

export function sortCampaigns(list: CampaignSummary[], sort: CampaignSort): CampaignSummary[] {
  const out = [...list];
  if (sort === 'recent') out.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  if (sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'progress') out.sort((a, b) => progress(b) - progress(a));
  if (sort === 'acceptance') out.sort((a, b) => (acceptanceRate(b) ?? -1) - (acceptanceRate(a) ?? -1));
  return out;
}

/** Totals across campaigns for the summary tiles. */
export function totals(list: CampaignSummary[]) {
  const sent = list.reduce((n, c) => n + invitesSent(c), 0);
  const accepted = list.reduce((n, c) => n + c.accepted, 0);
  return {
    active: list.filter((c) => campaignStatus(c) === 'ACTIVE').length,
    people: list.reduce((n, c) => n + c.totalProspects, 0),
    sent,
    accepted,
    rate: sent > 0 ? Math.round((accepted / sent) * 100) : null,
    attention: list.filter((c) => campaignStatus(c) === 'ATTENTION' || c.failed > 0).length,
  };
}

export function timeAgo(value?: string | null, now = Date.now()): string {
  if (!value) return '';
  const s = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
