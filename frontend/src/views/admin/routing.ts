import type { AdminSection } from './types';

export interface SectionMeta { label: string; description: string; /** Short line under the page title. */ summary: string }

export const SECTION_META: Record<AdminSection, SectionMeta> = {
  command: { label: 'Command center', description: 'What needs a decision now, plus the headline numbers.', summary: 'What needs a decision now' },
  health: { label: 'Health', description: 'Worker, queue, proxy and per-account readiness before outreach runs.', summary: 'Worker, queue, proxy and account readiness' },
  accounts: { label: 'Accounts', description: 'Managed LinkedIn profiles, their browsers, Company Pages and chat automation.', summary: 'LinkedIn profiles, browsers and Pages' },
  campaigns: { label: 'Campaigns', description: 'Start, pause and review invitation outcomes. Limits stay enforced by the worker.', summary: 'Start, pause and review outreach' },
  leads: { label: 'Leads & import', description: 'Import spreadsheets, map columns, and build paused campaigns from selected leads.', summary: 'Import, map and build paused campaigns' },
  inbox: { label: 'Inbox', description: 'Saved conversations and AI drafts. CRM review never sends anything on LinkedIn.', summary: 'Review only. Nothing is sent on LinkedIn' },
  users: { label: 'Users', description: 'Customer access, profiles and timezones. Passwords are hashed and never shown.', summary: 'Customer access, profiles and timezones' },
  setup: { label: 'Setup & launch', description: 'Connect an account, add leads, and launch a first paused campaign.', summary: 'Launch a first paused campaign' },
  platforms: { label: 'Platform apps', description: 'Set up LinkedIn, Meta (Facebook + Instagram), X and the Telegram bot once, so users connect with one click.', summary: 'Connect each platform once for all users' },
  settings: { label: 'Settings', description: 'Server configuration checks. Secret values are never displayed.', summary: 'Server checks. Secrets are never shown' },
  activity: { label: 'Activity', description: 'Audit history of imports, campaign changes, chat replies and outreach events.', summary: 'Imports, campaign changes and replies' }
};

export const NAV_GROUPS: Array<{ label: string; sections: AdminSection[] }> = [
  { label: 'Overview', sections: ['command', 'health'] },
  { label: 'Operate', sections: ['accounts', 'campaigns', 'leads', 'inbox'] },
  { label: 'Manage', sections: ['users', 'setup', 'platforms', 'settings'] },
  { label: 'Audit', sections: ['activity'] }
];

export const ADMIN_SECTIONS = NAV_GROUPS.flatMap((group) => group.sections);
export const DEFAULT_SECTION: AdminSection = 'command';

// Names used by the previous tabbed console, kept so old bookmarks still land somewhere sensible.
const LEGACY_ALIASES: Record<string, AdminSection> = { overview: 'command', dashboard: 'command' };

export function isAdminSection(value: string): value is AdminSection {
  return (ADMIN_SECTIONS as string[]).includes(value);
}

export interface ParsedAdminHash { section: AdminSection; params: Record<string, string>; matched: boolean }

/** Parses "#admin/<section>" or "#admin/<section>?key=value". Anything else yields the default
 *  section with matched=false so the caller can decide whether to rewrite the hash. */
export function parseAdminHash(hash: string): ParsedAdminHash {
  const raw = hash.replace(/^#/, '');
  const match = /^admin(?:\/([^?]*))?(?:\?(.*))?$/.exec(raw);
  if (!match) return { section: DEFAULT_SECTION, params: {}, matched: false };
  const name = decodeURIComponent(match[1] || '').replace(/\/$/, '');
  const params = Object.fromEntries(new URLSearchParams(match[2] || ''));
  if (!name) return { section: DEFAULT_SECTION, params, matched: true };
  if (isAdminSection(name)) return { section: name, params, matched: true };
  if (LEGACY_ALIASES[name]) return { section: LEGACY_ALIASES[name], params, matched: true };
  return { section: DEFAULT_SECTION, params, matched: false };
}

export function buildAdminHash(section: AdminSection, params: Record<string, string | undefined> = {}): string {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => { if (value) query.set(key, value); });
  const qs = query.toString();
  return `#admin/${section}${qs ? `?${qs}` : ''}`;
}
