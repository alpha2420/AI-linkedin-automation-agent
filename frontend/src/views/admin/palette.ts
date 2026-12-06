import { ADMIN_SECTIONS, SECTION_META } from './routing';
import type { AdminSection, FocusRequest, SearchResults } from './types';

export type PaletteTarget =
  | { type: 'section'; section: AdminSection; focus?: FocusRequest }
  | { type: 'emergency' };

export type PaletteGroup = 'Go to' | 'Actions' | 'Users' | 'Accounts' | 'Campaigns' | 'Leads';

export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  hint?: string;
  keywords?: string;
  danger?: boolean;
  target: PaletteTarget;
}

export const PALETTE_GROUP_ORDER: PaletteGroup[] = ['Go to', 'Actions', 'Users', 'Accounts', 'Campaigns', 'Leads'];
export const SEARCH_MIN_CHARS = 2;
export const SEARCH_DEBOUNCE_MS = 250;

export function buildStaticCommands(): PaletteItem[] {
  const navigation: PaletteItem[] = ADMIN_SECTIONS.map((section) => ({
    id: `nav:${section}`,
    group: 'Go to',
    label: SECTION_META[section].label,
    hint: SECTION_META[section].description,
    target: { type: 'section', section }
  }));
  const actions: PaletteItem[] = [
    { id: 'action:add-account', group: 'Actions', label: 'Add account', keywords: 'new linkedin profile create', target: { type: 'section', section: 'accounts', focus: { openAddAccount: true } } },
    { id: 'action:import-leads', group: 'Actions', label: 'Import leads', keywords: 'csv xlsx spreadsheet upload', target: { type: 'section', section: 'leads', focus: { openImport: true } } },
    { id: 'action:emergency-stop', group: 'Actions', label: 'Emergency stop', hint: 'Pause every campaign and chat automation', keywords: 'pause halt kill', danger: true, target: { type: 'emergency' } }
  ];
  return [...navigation, ...actions];
}

/** Every whitespace-separated token must appear in the label, hint or keywords. */
export function filterCommands(items: PaletteItem[], query: string): PaletteItem[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return items;
  return items.filter((item) => {
    const haystack = `${item.label} ${item.hint || ''} ${item.keywords || ''}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function searchResultItems(results: SearchResults | null): PaletteItem[] {
  if (!results) return [];
  return [
    ...(results.users || []).map<PaletteItem>((user) => ({
      id: `user:${user.id}`, group: 'Users', label: user.name || user.email, hint: user.email,
      target: { type: 'section', section: 'users', focus: { userId: user.id, userQuery: user.email } }
    })),
    ...(results.accounts || []).map<PaletteItem>((account) => ({
      id: `account:${account.id}`, group: 'Accounts', label: account.name, hint: `${account.username} · ${account.status}`,
      target: { type: 'section', section: 'accounts', focus: { accountId: account.id } }
    })),
    ...(results.campaigns || []).map<PaletteItem>((campaign) => ({
      id: `campaign:${campaign.id}`, group: 'Campaigns', label: campaign.name,
      hint: [campaign.status, campaign.accountName].filter(Boolean).join(' · '),
      target: { type: 'section', section: 'campaigns', focus: { campaignId: campaign.id } }
    })),
    ...(results.leads || []).map<PaletteItem>((lead) => ({
      id: `lead:${lead.id}`, group: 'Leads', label: lead.fullName || lead.linkedinUrl || 'Unnamed lead',
      hint: lead.company || undefined,
      target: { type: 'section', section: 'leads', focus: { leadQuery: lead.fullName || lead.linkedinUrl || '' } }
    }))
  ];
}

/** Orders items by group so the flat index used for arrow keys matches what is rendered. */
export function orderByGroup(items: PaletteItem[]): PaletteItem[] {
  return PALETTE_GROUP_ORDER.flatMap((group) => items.filter((item) => item.group === group));
}

export function wrapIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  return (((current + delta) % length) + length) % length;
}
