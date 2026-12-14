import type { MediaType, PlatformId, Target } from './platforms/platformModel';

/** A post as the scheduler API returns it (user calendar or a managed account's calendar). */
export interface Post {
  id: string;
  title: string;
  content: string;
  imageUrl?: string | null;
  /** Every picture in order, when there are several (imageUrl is the first). */
  imageUrls?: string[];
  scheduledTime: string;
  status: string; // DRAFT, SCHEDULED, PROCESSING, PUBLISHED, FAILED, MISSED
  createdAt: string;
  updatedAt: string;
  impressions: number;
  likes: number;
  comments: number;
  shares: number;
  /** When views/likes/comments were last read from LinkedIn; null = never (numbers are not real yet). */
  statsSyncedAt?: string | null;
  reviewStatus?: string;
  reviewNote?: string | null;
  reviewedAt?: string | null;
  publishedAt?: string | null;
  lastError?: string | null;
  publishAttempts?: number;
  /** Destinations (multi-platform). Missing on old servers and managed-account posts. */
  targets?: Target[];
  mediaType?: MediaType;
  videoUrl?: string | null;
}

export type StatusKey = 'DRAFT' | 'REVIEW' | 'SCHEDULED' | 'PROCESSING' | 'PUBLISHED' | 'PARTIAL' | 'FAILED' | 'MISSED';

/** One colour family per status, used for pills, calendar chips and filter dots. */
export const STATUS_META: Record<StatusKey, { label: string; dot: string; pill: string; chip: string; tile: string }> = {
  DRAFT: { label: 'Draft', dot: 'bg-slate-400', pill: 'bg-slate-100 text-slate-700 ring-slate-200', chip: 'border-l-slate-400 bg-slate-50 text-slate-700', tile: 'from-slate-50 to-white text-slate-700 ring-slate-200' },
  REVIEW: { label: 'Needs approval', dot: 'bg-violet-500', pill: 'bg-violet-50 text-violet-700 ring-violet-200', chip: 'border-l-violet-500 bg-violet-50 text-violet-800', tile: 'from-violet-50 to-white text-violet-700 ring-violet-200' },
  SCHEDULED: { label: 'Scheduled', dot: 'bg-sky-500', pill: 'bg-sky-50 text-sky-700 ring-sky-200', chip: 'border-l-sky-500 bg-sky-50 text-sky-800', tile: 'from-sky-50 to-white text-sky-700 ring-sky-200' },
  PROCESSING: { label: 'Publishing…', dot: 'bg-indigo-500', pill: 'bg-indigo-50 text-indigo-700 ring-indigo-200', chip: 'border-l-indigo-500 bg-indigo-50 text-indigo-800', tile: 'from-indigo-50 to-white text-indigo-700 ring-indigo-200' },
  PUBLISHED: { label: 'Published', dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200', chip: 'border-l-emerald-500 bg-emerald-50 text-emerald-800', tile: 'from-emerald-50 to-white text-emerald-700 ring-emerald-200' },
  PARTIAL: { label: 'Partly live', dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-800 ring-amber-200', chip: 'border-l-amber-500 bg-amber-50 text-amber-900', tile: 'from-amber-50 to-white text-amber-800 ring-amber-200' },
  FAILED: { label: 'Failed', dot: 'bg-rose-500', pill: 'bg-rose-50 text-rose-700 ring-rose-200', chip: 'border-l-rose-500 bg-rose-50 text-rose-800', tile: 'from-rose-50 to-white text-rose-700 ring-rose-200' },
  MISSED: { label: 'Missed', dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-800 ring-amber-200', chip: 'border-l-amber-500 bg-amber-50 text-amber-800', tile: 'from-amber-50 to-white text-amber-800 ring-amber-200' },
};

/** What to show for a post: account posts waiting for approval get their own status. */
export function statusOf(post: Post, workspace = false): StatusKey {
  if (workspace && post.status === 'DRAFT' && post.reviewStatus === 'PENDING') return 'REVIEW';
  return (post.status in STATUS_META ? post.status : 'DRAFT') as StatusKey;
}

/** Can this post be deleted? Never while publishing; account posts also keep what was published. */
export function canDelete(post: Post, workspace = false): boolean {
  if (post.status === 'PROCESSING') return false;
  return !(workspace && post.status === 'PUBLISHED');
}

/** Can the text, image or time still change? */
export function canEdit(post: Post): boolean {
  return post.status !== 'PUBLISHED' && post.status !== 'PROCESSING' && post.status !== 'PARTIAL';
}

export const isPdf = (url?: string | null) => !!url && /\.pdf(\?|$)/i.test(url);

export type SortKey = 'recent' | 'oldest' | 'date' | 'title';
export const SORTS: Record<SortKey, string> = { recent: 'Recently edited', oldest: 'Oldest first', date: 'By post date', title: 'Title A–Z' };

export function filterPosts(posts: Post[], opts: { query?: string; status?: StatusKey | 'ALL'; workspace?: boolean; platform?: PlatformId | 'ALL' }): Post[] {
  const q = (opts.query || '').trim().toLowerCase();
  return posts.filter((p) => {
    if (opts.status && opts.status !== 'ALL' && statusOf(p, opts.workspace) !== opts.status) return false;
    if (opts.platform && opts.platform !== 'ALL' && !(p.targets?.length ? p.targets.some((t) => t.platform === opts.platform) : opts.platform === 'LINKEDIN')) return false;
    if (!q) return true;
    return p.title.toLowerCase().includes(q) || p.content.toLowerCase().includes(q);
  });
}

export function sortPosts(posts: Post[], sort: SortKey): Post[] {
  const t = (s?: string | null) => (s ? new Date(s).getTime() : 0);
  const out = [...posts];
  if (sort === 'recent') out.sort((a, b) => t(b.updatedAt || b.createdAt) - t(a.updatedAt || a.createdAt));
  if (sort === 'oldest') out.sort((a, b) => t(a.createdAt) - t(b.createdAt));
  if (sort === 'date') out.sort((a, b) => t(a.scheduledTime) - t(b.scheduledTime));
  if (sort === 'title') out.sort((a, b) => a.title.localeCompare(b.title));
  return out;
}

export function countByStatus(posts: Post[], workspace = false): Record<StatusKey, number> {
  const out = Object.fromEntries(Object.keys(STATUS_META).map((k) => [k, 0])) as Record<StatusKey, number>;
  for (const p of posts) out[statusOf(p, workspace)] += 1;
  return out;
}

/** Local YYYY-MM-DD key for grouping by day. */
export function dayKey(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

export function postsByDay(posts: Post[]): Map<string, Post[]> {
  const map = new Map<string, Post[]>();
  for (const p of [...posts].sort((a, b) => new Date(a.scheduledTime).getTime() - new Date(b.scheduledTime).getTime())) {
    const k = dayKey(p.scheduledTime);
    const list = map.get(k);
    if (list) list.push(p); else map.set(k, [p]);
  }
  return map;
}

/** 6 weeks of days covering `month`, starting on Monday. */
export function monthGrid(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7; // Monday = 0
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
  return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

/** Same time of day, moved to another date (drag and drop on the calendar). */
export function moveToDay(scheduledTime: string, day: Date): Date {
  const t = new Date(scheduledTime);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.getHours(), t.getMinutes());
}

/** "Today, 09:00", "Tomorrow, 14:30", "Mon 12 Jan, 09:00", with the year only when it differs. */
export function whenLabel(value: string, now = new Date()): string {
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  if (diff === 0) return `Today, ${time}`;
  if (diff === 1) return `Tomorrow, ${time}`;
  if (diff === -1) return `Yesterday, ${time}`;
  const date = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  return `${date}, ${time}`;
}

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInput(value: string | Date): string {
  const d = typeof value === 'string' ? new Date(value) : value;
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
