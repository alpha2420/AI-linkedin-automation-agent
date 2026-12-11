import type { BadgeStatus } from '../../components/ui/Badge';
import type { ManagedUser } from './types';

/** A row of GET /api/admin/users. The extra counts are optional so an older server still works. */
export interface DirectoryUser extends ManagedUser {
  lastLoginAt?: string | null;
  prospects?: number;
  posts?: number;
  connections?: number;
  leads?: number;
  /** Pages an admin turned off for this user (Access control). */
  blockedPages?: string[];
  /** Admin-granted: may use "Log in as" on other customers (gets a Users page). */
  canImpersonate?: boolean;
  /** The user clicked "Forgot password?" and is waiting for an admin to reset it. */
  passwordResetRequestedAt?: string | null;
}

export type StatusFilter = 'all' | 'active' | 'inactive' | 'admin';
export type SortKey = 'newest' | 'name' | 'lastLogin' | 'activity';

export function statusOf(user: DirectoryUser): { label: string; tone: BadgeStatus } {
  if (user.isAdmin) return { label: 'Admin', tone: 'info' };
  if (user.disabledAt) return { label: 'Inactive', tone: 'warning' };
  return { label: 'Active', tone: 'success' };
}

export function userInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Everything a user has created, as one number for sorting. */
export const createdCount = (user: DirectoryUser) =>
  user.accounts + user.campaigns + (user.prospects ?? 0) + (user.posts ?? 0) + (user.connections ?? 0) + (user.leads ?? 0);

export function filterUsers(users: DirectoryUser[], query: string, status: StatusFilter): DirectoryUser[] {
  const needle = query.trim().toLowerCase();
  return users.filter((user) => {
    if (needle && !`${user.name} ${user.email}`.toLowerCase().includes(needle)) return false;
    if (status === 'active') return !user.isAdmin && !user.disabledAt;
    if (status === 'inactive') return !user.isAdmin && Boolean(user.disabledAt);
    if (status === 'admin') return user.isAdmin;
    return true;
  });
}

const time = (value?: string | null) => (value ? new Date(value).getTime() : 0);

export function sortUsers(users: DirectoryUser[], key: SortKey): DirectoryUser[] {
  const rows = [...users];
  switch (key) {
    case 'name': return rows.sort((a, b) => a.name.localeCompare(b.name));
    case 'lastLogin': return rows.sort((a, b) => time(b.lastLoginAt) - time(a.lastLoginAt));
    case 'activity': return rows.sort((a, b) => createdCount(b) - createdCount(a));
    default: return rows.sort((a, b) => time(b.createdAt) - time(a.createdAt));
  }
}

export function directoryTotals(users: DirectoryUser[]) {
  return users.reduce((acc, user) => ({
    users: acc.users + 1,
    active: acc.active + (!user.disabledAt ? 1 : 0),
    accounts: acc.accounts + user.accounts,
    campaigns: acc.campaigns + user.campaigns
  }), { users: 0, active: 0, accounts: 0, campaigns: 0 });
}
