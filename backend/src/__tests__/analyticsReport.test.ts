import { describe, expect, it } from 'vitest';
import { dailyTrend, percent, topCampaigns } from '../services/analyticsReport';

describe('analyticsReport', () => {
  it('buckets sends and accepts by local day, oldest first', () => {
    const now = new Date(2026, 11, 7, 15, 0, 0);
    const pts = dailyTrend([
      { sentAt: new Date(2026, 11, 7, 9), acceptedAt: null },
      { sentAt: new Date(2026, 11, 5, 23, 30), acceptedAt: new Date(2026, 11, 7, 1) },
      { sentAt: new Date(2026, 10, 1), acceptedAt: null }, // outside the window
    ], 3, now);
    expect(pts.map((p) => [p.label, p.sent, p.accepted])).toEqual([['Dec 5', 1, 0], ['Dec 6', 0, 0], ['Dec 7', 1, 1]]);
  });

  it('computes safe percentages', () => {
    expect(percent(1, 3)).toBe(33);
    expect(percent(5, 0)).toBe(0);
    expect(percent(7, 5)).toBe(100);
  });

  it('ranks campaigns that sent something by acceptance then volume', () => {
    const c = (id: string, sent: number, accepted: number) => ({ id, name: id, status: 'RUNNING', sent, accepted });
    expect(topCampaigns([c('a', 10, 2), c('b', 0, 0), c('c', 20, 4), c('d', 4, 3)]).map((x) => [x.id, x.rate])).toEqual([['d', 75], ['c', 20], ['a', 20]]);
  });
});
