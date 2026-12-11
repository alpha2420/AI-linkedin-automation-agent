import {
  LayoutDashboard,
  UserPlus,
  MessageSquare,
  CalendarDays,
  Settings,
  LineChart,
  ShieldCheck,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  id: string;
  name: string;
  icon: LucideIcon;
  /** One plain-English line shown under the page title, so every page says what it is for. */
  description: string;
  /** Sidebar section label. */
  group: NavGroup;
  adminOnly?: boolean;
  /** Only for users an admin gave "Log in as others" (admins use the Admin Console instead). */
  helperOnly?: boolean;
}

export type NavGroup = 'Workspace' | 'Setup' | 'Admin';

export const navGroups: NavGroup[] = ['Workspace', 'Setup', 'Admin'];

// Six places, each named for a job the user came to do. View ids are what App.tsx switches
// on; 'connections' (Campaigns) and 'content' (Posts) keep their historical ids. The old
// 'ai-workspace' and 'automation' pages now live inside Settings (see resolveNavTarget).
export const navItems: NavItem[] = [
  { id: 'dashboard', name: 'Home', icon: LayoutDashboard, group: 'Workspace',
    description: 'What to do next, what needs you today, and how outreach is going.' },
  { id: 'connections', name: 'Campaigns', icon: UserPlus, group: 'Workspace',
    description: 'Upload a CSV or add single people, then send invites and follow-ups automatically.' },
  { id: 'inbox', name: 'Inbox', icon: MessageSquare, group: 'Workspace',
    description: 'Messages, comments and new leads, with AI-drafted replies you can edit and send.' },
  { id: 'content', name: 'Posts', icon: CalendarDays, group: 'Workspace',
    description: 'Write posts with AI and publish to LinkedIn, Instagram, Facebook, X and more, now or on a schedule.' },
  { id: 'analytics', name: 'Results', icon: LineChart, group: 'Workspace',
    description: 'Invites, acceptances, replies and posts: how your outreach is doing.' },
  { id: 'settings', name: 'Settings', icon: Settings, group: 'Setup',
    description: 'Your LinkedIn account and proxy, what the AI knows about you, and the Co-Pilot.' },
  { id: 'team', name: 'Users', icon: UsersRound, group: 'Setup', helperOnly: true,
    description: 'Sign in as a customer to help them. Your admin gave you this permission.' },
  { id: 'admin-accounts', name: 'Admin Console', icon: ShieldCheck, group: 'Admin', adminOnly: true,
    description: 'Manage users, LinkedIn accounts, campaigns and system health.' },
];

export type SettingsTab = 'linkedin' | 'profile' | 'automation' | 'engagement';

/** Old ids and deep links ("settings/profile") → the page and optional tab to open. */
export function resolveNavTarget(target: string): { view: string; tab?: string } {
  const aliases: Record<string, string> = {
    'ai-workspace': 'settings/profile',
    automation: 'settings/automation',
    autopilot: 'settings/engagement',
    'content-studio': 'content',
  };
  const [view, tab] = (aliases[target] || target).split('/');
  return { view, tab };
}

export function getNavItem(activeView: string): NavItem | undefined {
  return navItems.find((item) => item.id === activeView);
}

export function getNavTitle(activeView: string): string {
  return getNavItem(activeView)?.name || activeView;
}

export function getNavDescription(activeView: string): string {
  return getNavItem(activeView)?.description || '';
}

/** Pages an administrator can turn off per user (Admin → Users → Access). Home is always on. */
export const BLOCKABLE_PAGES = ['connections', 'inbox', 'content', 'analytics', 'settings'] as const;
export type BlockablePage = typeof BLOCKABLE_PAGES[number];

/** Whether this signed-in user may open a page: admin-only pages need an admin, and an admin
 * may have turned the page off for this user (the server refuses its API calls too). */
export function canOpenPage(user: { isAdmin?: boolean; blockedPages?: string[]; canImpersonate?: boolean } | null | undefined, viewId: string): boolean {
  const item = getNavItem(viewId);
  if (item?.adminOnly && !user?.isAdmin) return false;
  if (item?.helperOnly) return !!user?.canImpersonate && !user?.isAdmin;
  if (user?.isAdmin || !(BLOCKABLE_PAGES as readonly string[]).includes(viewId)) return true;
  return !(user?.blockedPages || []).includes(viewId);
}
