// Pure helpers for the Results page. Kept free of Prisma so they can be unit tested.

export interface DatedRow { sentAt: Date | null; acceptedAt: Date | null }

export interface DailyPoint { date: string; label: string; sent: number; accepted: number }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Invites sent and accepted per day for the last `days` days (oldest first, today last). */
export function dailyTrend(rows: DatedRow[], days: number, now = new Date()): DailyPoint[] {
  const points: DailyPoint[] = [];
  const index = new Map<string, DailyPoint>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const p = { date: dayKey(d), label: `${MONTHS[d.getMonth()]} ${d.getDate()}`, sent: 0, accepted: 0 };
    points.push(p);
    index.set(p.date, p);
  }
  for (const r of rows) {
    if (r.sentAt) { const p = index.get(dayKey(r.sentAt)); if (p) p.sent++; }
    if (r.acceptedAt) { const p = index.get(dayKey(r.acceptedAt)); if (p) p.accepted++; }
  }
  return points;
}

/** Whole-number percentage; 0 when nothing was sent. Never above 100. */
export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.round((part / whole) * 100));
}

export interface CampaignCounts { id: string; name: string; status: string; sent: number; accepted: number }

/** Campaigns that actually sent something, best acceptance first, then by volume. */
export function topCampaigns(list: CampaignCounts[], limit = 5) {
  return list
    .filter((c) => c.sent > 0)
    .map((c) => ({ ...c, rate: percent(c.accepted, c.sent) }))
    .sort((a, b) => b.rate - a.rate || b.sent - a.sent)
    .slice(0, limit);
}
