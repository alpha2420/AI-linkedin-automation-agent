// Shapes and pure helpers for the Results page (GET /api/analytics).

export interface DailyPoint { date: string; label: string; sent: number; accepted: number }
export interface TopCampaign { id: string; name: string; status: string; sent: number; accepted: number; rate: number }

export interface Outreach {
  invitesSent: number;
  accepted: number;
  acceptanceRate: number;
  waiting: number;
  followUpsSent: number;
  repliesSent: number;
  bySource: { campaigns: { sent: number; accepted: number }; single: { sent: number; accepted: number } };
  daily: DailyPoint[];
  topCampaigns: TopCampaign[];
}

export interface NamedCount { name: string; value: number }

export interface AnalyticsData {
  outreach?: Outreach;
  summary?: { postsCreated?: number; postsPublished?: number; repliesGenerated?: number; commentsHandled?: number; qualifiedLeads?: number };
  categoryBreakdown?: NamedCount[];
  sentimentBreakdown?: NamedCount[];
  weeklyTrend?: Array<{ day: string; published: number; generated: number }>;
}

export const EMPTY_OUTREACH: Outreach = {
  invitesSent: 0, accepted: 0, acceptanceRate: 0, waiting: 0, followUpsSent: 0, repliesSent: 0,
  bySource: { campaigns: { sent: 0, accepted: 0 }, single: { sent: 0, accepted: 0 } },
  daily: [], topCampaigns: [],
};

/** Only the slices that have something in them, biggest first. */
export function nonZero(list: NamedCount[] | undefined): NamedCount[] {
  return (list || []).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
}

/** Totals across the trend window, for the chart's caption. */
export function windowTotals(daily: DailyPoint[]): { sent: number; accepted: number } {
  return daily.reduce((t, d) => ({ sent: t.sent + d.sent, accepted: t.accepted + d.accepted }), { sent: 0, accepted: 0 });
}

/** A short, honest one-liner about acceptance, so the number has meaning for a new user. */
export function acceptanceVerdict(rate: number, sent: number): string {
  if (sent < 20) return sent === 0 ? 'Send your first invites to see results here.' : 'Too early to judge: wait for at least 20 invites.';
  if (rate >= 40) return 'Excellent: well above the usual 20–30%.';
  if (rate >= 25) return 'Healthy: in line with good LinkedIn outreach.';
  if (rate >= 15) return 'A bit low: try a shorter, more personal note.';
  return 'Low: check your audience and your note.';
}

/** Share of a whole as a 0–100 width for a bar. */
export function share(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}
