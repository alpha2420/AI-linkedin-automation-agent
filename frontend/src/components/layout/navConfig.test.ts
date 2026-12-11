import { describe, expect, it } from 'vitest';
import { navItems, resolveNavTarget } from './navConfig';

describe('navigation', () => {
  it('has six task-based sections for customers plus the admin console', () => {
    expect(navItems.filter((i) => !i.adminOnly && !i.helperOnly).map((i) => i.name)).toEqual(['Home', 'Campaigns', 'Inbox', 'Posts', 'Results', 'Settings']);
  });
  it('sends old page ids and deep links to the right place', () => {
    expect(resolveNavTarget('ai-workspace')).toEqual({ view: 'settings', tab: 'profile' });
    expect(resolveNavTarget('automation')).toEqual({ view: 'settings', tab: 'automation' });
    expect(resolveNavTarget('content-studio')).toEqual({ view: 'content', tab: undefined });
    expect(resolveNavTarget('settings/linkedin')).toEqual({ view: 'settings', tab: 'linkedin' });
    expect(resolveNavTarget('inbox')).toEqual({ view: 'inbox', tab: undefined });
  });
});
