import { CalendarDays, LayoutDashboard, LineChart, MessageSquare, Settings, UserPlus, type LucideIcon } from 'lucide-react';
import { BLOCKABLE_PAGES, type BlockablePage } from '../../components/layout/navConfig';

export interface PageAccessRow { id: 'dashboard' | BlockablePage; label: string; description: string; icon: LucideIcon; locked?: boolean }

/** Every app page, in menu order. Home is always on: it is where a user lands. */
export const PAGE_ACCESS: PageAccessRow[] = [
  { id: 'dashboard', label: 'Home', description: 'Their start page. Always on.', icon: LayoutDashboard, locked: true },
  { id: 'connections', label: 'Campaigns', description: 'Upload lists, send invites and follow-ups.', icon: UserPlus },
  { id: 'inbox', label: 'Inbox', description: 'Messages, comments, leads and AI replies.', icon: MessageSquare },
  { id: 'content', label: 'Posts', description: 'Write, schedule and publish posts on all platforms.', icon: CalendarDays },
  { id: 'analytics', label: 'Results', description: 'Invite, reply and post numbers.', icon: LineChart },
  { id: 'settings', label: 'Settings', description: 'LinkedIn account, AI profile, Co-Pilot and Autopilot.', icon: Settings },
];

/** Allowed pages as a short label for the user table, e.g. "All pages" or "4 of 6 pages". */
export function accessSummary(blocked: string[] | undefined): { label: string; full: boolean } {
  const off = (blocked || []).filter((p) => (BLOCKABLE_PAGES as readonly string[]).includes(p)).length;
  const total = PAGE_ACCESS.length;
  return off ? { label: `${total - off} of ${total} pages`, full: false } : { label: 'All pages', full: true };
}

/** The new blocked list after switching one page on or off. */
export function toggleBlocked(blocked: string[] | undefined, page: BlockablePage, allowed: boolean): BlockablePage[] {
  const set = new Set((blocked || []).filter((p): p is BlockablePage => (BLOCKABLE_PAGES as readonly string[]).includes(p)));
  if (allowed) set.delete(page); else set.add(page);
  return BLOCKABLE_PAGES.filter((p) => set.has(p));
}
