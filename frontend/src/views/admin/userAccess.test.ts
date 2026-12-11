import { describe, expect, it } from 'vitest';
import { accessSummary, toggleBlocked, PAGE_ACCESS } from './userAccess';
import { canOpenPage } from '../../components/layout/navConfig';

describe('user access helpers', () => {
  it('summarises allowed pages', () => {
    expect(accessSummary(undefined)).toEqual({ label: 'All pages', full: true });
    expect(accessSummary(['inbox', 'analytics'])).toEqual({ label: `${PAGE_ACCESS.length - 2} of ${PAGE_ACCESS.length} pages`, full: false });
    expect(accessSummary(['dashboard', 'bogus'])).toEqual({ label: 'All pages', full: true });
  });

  it('toggles pages in menu order without duplicates', () => {
    expect(toggleBlocked(['settings'], 'inbox', false)).toEqual(['inbox', 'settings']);
    expect(toggleBlocked(['inbox', 'inbox'], 'inbox', false)).toEqual(['inbox']);
    expect(toggleBlocked(['inbox', 'content'], 'inbox', true)).toEqual(['content']);
  });

  it('never blocks Home and respects blocked pages', () => {
    const user = { blockedPages: ['inbox', 'dashboard'] } as any;
    expect(canOpenPage(user, 'dashboard')).toBe(true);
    expect(canOpenPage(user, 'inbox')).toBe(false);
    expect(canOpenPage(user, 'content')).toBe(true);
  });

  it('shows the helper Users page only to helpers, not admins or customers', () => {
    expect(canOpenPage({ canImpersonate: true } as any, 'team')).toBe(true);
    expect(canOpenPage({ canImpersonate: false } as any, 'team')).toBe(false);
    expect(canOpenPage({ isAdmin: true, canImpersonate: true } as any, 'team')).toBe(false);
    expect(canOpenPage({ canImpersonate: true } as any, 'admin-accounts')).toBe(false);
  });
});
