import type { BadgeStatus } from '../../components/ui/Badge';
import { API_BASE_URL } from '../../config';
import type { ActivityFilters, InboxThread, Reply } from './types';

export const clean = (value: unknown) => value === undefined || value === null ? '' : String(value).trim();
export const headerKey = (value: string) => value.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
export const isLinkedin = (value: unknown) => /linkedin\.com\/in\//i.test(clean(value));
export const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, value) => sum + value, 0);
export const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;
export const humanize = (value: string) => value.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/** Full local timestamp — used as the hover title next to every relative time. */
export const dateTime = (value?: string | null) => value ? new Date(value).toLocaleString() : '—';

/** "just now", "5m ago", "3h ago", "2d ago"; older than 30 days falls back to a date. */
export function relativeTime(value: string | null | undefined, now: number = Date.now()): string {
  if (!value) return '—';
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return '—';
  const diff = now - time;
  const future = diff < 0;
  const seconds = Math.abs(diff) / 1000;
  const wrap = (text: string) => future ? `in ${text}` : `${text} ago`;
  if (seconds < 45) return future ? 'in a moment' : 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return wrap(`${minutes}m`);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return wrap(`${hours}h`);
  const days = Math.round(hours / 24);
  if (days <= 30) return wrap(`${days}d`);
  return new Date(time).toLocaleDateString();
}

export function tone(value: string): BadgeStatus {
  if (['RUNNING', 'CONNECTED', 'INVITED', 'ACCEPTED', 'APPROVED', 'READY', 'HEALTHY'].includes(value)) return 'success';
  if (['FAILED', 'SKIPPED', 'REJECTED', 'ARCHIVED', 'OFFLINE', 'BLOCKED'].includes(value)) return 'danger';
  if (['PAUSED', 'PENDING', 'PROCESSING', 'QUEUED', 'NEEDS_LINKEDIN', 'ATTENTION', 'STALE'].includes(value)) return 'warning';
  if (['NEW', 'POTENTIAL', 'ACTIVE'].includes(value)) return 'info';
  return 'neutral';
}

export const inboxThreadKey = (reply: Reply) =>
  `${reply.account?.id || reply.user.id}:${clean(reply.linkedinUrl).toLowerCase() || clean(reply.senderName).toLowerCase() || reply.id}`;

export function groupInboxThreads(replies: Reply[]): InboxThread[] {
  const groups = new Map<string, Reply[]>();
  replies.forEach((reply) => {
    const key = inboxThreadKey(reply);
    groups.set(key, [...(groups.get(key) || []), reply]);
  });
  const newestFirst = (left: Reply, right: Reply) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
  return [...groups.entries()]
    .map(([key, records]) => {
      const ordered = [...records].sort(newestFirst);
      return { key, latest: ordered[0], records: ordered };
    })
    .sort((left, right) => newestFirst(left.latest, right.latest));
}

/** Query string for /api/admin/activity and /api/admin/activity/export. Empty filters are left out. */
export function activityQuery(filters: Partial<ActivityFilters>): string {
  const params = new URLSearchParams();
  if (filters.type) params.set('type', filters.type);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.limit) params.set('limit', String(filters.limit));
  return params.toString();
}

/** Absolute download URL — apiRequest prefixes API_BASE_URL, so a plain <a href> must too. */
export function activityExportUrl(filters: Partial<ActivityFilters>): string {
  const query = activityQuery({ type: filters.type, from: filters.from, to: filters.to });
  return `${API_BASE_URL}/api/admin/activity/export${query ? `?${query}` : ''}`;
}

/** Shared form-control styling for admin inputs and selects (visible focus ring included). */
export const inputClass =
  'h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:border-accent';

/** Focus ring for custom clickable elements that aren't the UI-kit Button. */
export const focusRing = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background';
