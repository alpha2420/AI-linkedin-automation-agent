// Suggested posting times per platform. Deterministic and explainable: typical engagement
// windows per platform in the user's timezone, nudged by the user's own published results once
// there are enough of them. Always presented as "Suggested", never as a guarantee.

import { createHash } from 'crypto';
import type { PlatformId } from './types';

export interface HistorySample { publishedAt: Date; engagement: number }
export interface TimeSuggestion { at: string; score: number; reason: string }

interface Window { days: number[]; hours: number[]; weight: number; label: string }

// days: 0 = Sunday … 6 = Saturday. Weights are relative (0..1).
const WINDOWS: Record<PlatformId, Window[]> = {
  LINKEDIN: [
    { days: [2, 3, 4], hours: [8, 9], weight: 1, label: 'weekday mornings' },
    { days: [2, 3, 4], hours: [12], weight: 0.85, label: 'weekday lunch' },
    { days: [1, 5], hours: [8, 9, 12], weight: 0.6, label: 'Monday/Friday mornings' },
    { days: [1, 2, 3, 4, 5], hours: [10, 11, 13, 17], weight: 0.45, label: 'working hours' },
  ],
  FACEBOOK: [
    { days: [3, 4, 5], hours: [9, 10, 11, 12, 13], weight: 1, label: 'late-week late mornings' },
    { days: [1, 2], hours: [9, 10, 11, 12], weight: 0.6, label: 'weekday mornings' },
    { days: [0, 6], hours: [10, 11], weight: 0.4, label: 'weekend mornings' },
  ],
  INSTAGRAM: [
    { days: [1, 2, 3, 4, 5], hours: [11, 12], weight: 1, label: 'weekday lunch' },
    { days: [1, 2, 3, 4, 5], hours: [19, 20], weight: 0.9, label: 'weekday evenings' },
    { days: [0, 6], hours: [10, 11, 19], weight: 0.55, label: 'weekend late mornings and evenings' },
  ],
  X: [
    { days: [1, 2, 3, 4, 5], hours: [8, 9], weight: 1, label: 'weekday mornings' },
    { days: [1, 2, 3, 4, 5], hours: [12], weight: 0.85, label: 'weekday lunch' },
    { days: [1, 2, 3, 4, 5], hours: [17, 18], weight: 0.5, label: 'after work' },
  ],
  TELEGRAM: [
    { days: [0, 1, 2, 3, 4, 5, 6], hours: [9], weight: 1, label: 'mornings' },
    { days: [0, 1, 2, 3, 4, 5, 6], hours: [18], weight: 0.95, label: 'early evenings' },
    { days: [0, 1, 2, 3, 4, 5, 6], hours: [13], weight: 0.5, label: 'lunchtime' },
  ],
  DISCORD: [
    { days: [0, 1, 2, 3, 4, 5, 6], hours: [18, 19], weight: 1, label: 'evenings' },
    { days: [0, 1, 2, 3, 4, 5, 6], hours: [17, 20], weight: 0.8, label: 'evenings' },
  ],
};

const PLATFORM_NAMES: Record<PlatformId, string> = {
  LINKEDIN: 'LinkedIn', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram', X: 'X', TELEGRAM: 'Telegram', DISCORD: 'Discord',
};
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export const MIN_HISTORY_SAMPLES = 5;
const MIN_LEAD_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function defaultWindow(platform: PlatformId, day: number, hour: number): Window | null {
  let best: Window | null = null;
  for (const w of WINDOWS[platform]) {
    if (w.days.includes(day) && w.hours.includes(hour) && (!best || w.weight > best.weight)) best = w;
  }
  return best;
}

/** Local weekday (0-6), hour, minute and a date key for an instant in a timezone. */
export function localParts(at: Date, timezone: string): { day: number; hour: number; minute: number; dateKey: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return {
    day: WEEKDAY_INDEX[get('weekday')] ?? 0,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
  };
}

/** Same user + platform always gets the same minute (:05-:25), so customers don't all post at :00. */
export function jitterMinute(userId: string, platform: PlatformId): number {
  const digest = createHash('sha256').update(`${userId}:${platform}`).digest();
  return 5 + (digest[0] % 21);
}

/** Mean engagement per (weekday, hour) bucket, normalised to 0..1 against the best bucket. */
function historyBuckets(history: HistorySample[], timezone: string): Map<string, { norm: number; count: number; day: number; hour: number }> {
  const sums = new Map<string, { total: number; count: number; day: number; hour: number }>();
  for (const sample of history) {
    const { day, hour } = localParts(sample.publishedAt, timezone);
    const key = `${day}:${hour}`;
    const entry = sums.get(key) || { total: 0, count: 0, day, hour };
    entry.total += Math.max(0, sample.engagement || 0);
    entry.count += 1;
    sums.set(key, entry);
  }
  const means = [...sums.entries()].map(([key, v]) => [key, { mean: v.total / v.count, count: v.count, day: v.day, hour: v.hour }] as const);
  const max = Math.max(0, ...means.map(([, v]) => v.mean));
  const out = new Map<string, { norm: number; count: number; day: number; hour: number }>();
  for (const [key, v] of means) out.set(key, { norm: max > 0 ? v.mean / max : 0, count: v.count, day: v.day, hour: v.hour });
  return out;
}

export interface SuggestOptions {
  userId: string;
  days?: number;
  /** Times already used by the user's other scheduled posts on this platform. */
  taken?: Date[];
  limit?: number;
}

export function suggestTimes(
  platform: PlatformId,
  timezone: string,
  history: HistorySample[],
  from: Date,
  opts: SuggestOptions,
): TimeSuggestion[] {
  const days = Math.min(Math.max(Math.round(opts.days ?? 7), 1), 14);
  const limit = opts.limit ?? 3;
  const minute = jitterMinute(opts.userId, platform);
  const useHistory = history.length >= MIN_HISTORY_SAMPLES;
  const buckets = useHistory ? historyBuckets(history, timezone) : new Map();
  const bestBucket = useHistory ? [...buckets.values()].sort((a, b) => b.norm - a.norm || b.count - a.count)[0] : null;
  const takenKeys = new Set((opts.taken || []).map((t) => { const p = localParts(t, timezone); return `${p.dateKey}:${p.hour}`; }));

  const earliest = from.getTime() + MIN_LEAD_MS;
  const candidates: Array<{ at: number; score: number; reason: string; dateKey: string }> = [];
  const seen = new Set<string>();
  // Walk hour by hour in UTC and snap each to its local hour start (handles DST and :30 zones).
  const startHour = Math.floor(from.getTime() / HOUR_MS) * HOUR_MS;
  for (let t = startHour; t <= from.getTime() + days * 24 * HOUR_MS; t += HOUR_MS) {
    const probe = localParts(new Date(t), timezone);
    const at = t - probe.minute * 60_000 + minute * 60_000;
    if (at < earliest) continue;
    const local = localParts(new Date(at), timezone);
    const key = `${local.dateKey}:${local.hour}`;
    if (seen.has(key) || takenKeys.has(key)) continue;
    seen.add(key);

    const window = defaultWindow(platform, local.day, local.hour);
    const base = window?.weight ?? 0;
    const bucket = useHistory ? buckets.get(`${local.day}:${local.hour}`) : undefined;
    const score = useHistory ? 0.6 * base + 0.4 * (bucket?.norm ?? 0) : base;
    if (score <= 0) continue;

    const historyDrove = useHistory && bucket && bucket.norm > 0 && 0.4 * bucket.norm >= 0.6 * base;
    const reason = historyDrove && bestBucket
      ? `Your posts here did best on ${DAY_NAMES[bestBucket.day]} ~${bestBucket.hour}:00.`
      : `Typical peak for ${PLATFORM_NAMES[platform]} (${window?.label || 'active hours'}).`;
    candidates.push({ at, score: Math.round(score * 100) / 100, reason, dateKey: local.dateKey });
  }

  // Best first; at most one suggestion per local day so the choices are genuinely different.
  const picked: typeof candidates = [];
  const usedDays = new Set<string>();
  for (const c of candidates.sort((a, b) => b.score - a.score || a.at - b.at)) {
    if (usedDays.has(c.dateKey)) continue;
    usedDays.add(c.dateKey);
    picked.push(c);
    if (picked.length >= limit) break;
  }
  return picked.map((c) => ({ at: new Date(c.at).toISOString(), score: c.score, reason: c.reason }));
}
