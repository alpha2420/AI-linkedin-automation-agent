import { describe, expect, it } from 'vitest';
import { createdCount, directoryTotals, filterUsers, sortUsers, statusOf, userInitials, type DirectoryUser } from './userDirectoryModel';

const u = (over: Partial<DirectoryUser>): DirectoryUser => ({
  id: 'x', email: 'x@example.com', name: 'X', disabledAt: null, isAdmin: false, accounts: 0, campaigns: 0,
  createdAt: '2026-01-01T00:00:00Z', ...over
});

const users = [
  u({ id: 'a', name: 'Asha Rao', email: 'asha@acme.com', accounts: 2, campaigns: 3, leads: 10, createdAt: '2026-03-01T00:00:00Z', lastLoginAt: '2026-12-01T00:00:00Z' }),
  u({ id: 'b', name: 'Bilal Khan', email: 'bilal@acme.com', disabledAt: '2026-11-01T00:00:00Z', createdAt: '2026-05-01T00:00:00Z' }),
  u({ id: 'c', name: 'Admin', email: 'admin@go4.com', isAdmin: true, createdAt: '2026-01-01T00:00:00Z', lastLoginAt: '2026-12-06T00:00:00Z' })
];

describe('user directory model', () => {
  it('searches name and email case-insensitively and filters by status', () => {
    expect(filterUsers(users, 'ACME', 'all').map((x) => x.id)).toEqual(['a', 'b']);
    expect(filterUsers(users, '', 'active').map((x) => x.id)).toEqual(['a']);
    expect(filterUsers(users, '', 'inactive').map((x) => x.id)).toEqual(['b']);
    expect(filterUsers(users, '', 'admin').map((x) => x.id)).toEqual(['c']);
  });

  it('sorts by newest, name, last sign-in (never last) and amount created', () => {
    expect(sortUsers(users, 'newest').map((x) => x.id)).toEqual(['b', 'a', 'c']);
    expect(sortUsers(users, 'name').map((x) => x.id)).toEqual(['c', 'a', 'b']);
    expect(sortUsers(users, 'lastLogin').map((x) => x.id)).toEqual(['c', 'a', 'b']);
    expect(sortUsers(users, 'activity')[0].id).toBe('a');
    expect(createdCount(users[0])).toBe(15);
  });

  it('labels status, initials and totals', () => {
    expect(statusOf(users[2]).label).toBe('Admin');
    expect(statusOf(users[1]).label).toBe('Inactive');
    expect(statusOf(users[0]).label).toBe('Active');
    expect(userInitials('asha rao')).toBe('AR');
    expect(userInitials('  ')).toBe('?');
    expect(directoryTotals(users)).toEqual({ users: 3, active: 2, accounts: 2, campaigns: 3 });
  });
});
