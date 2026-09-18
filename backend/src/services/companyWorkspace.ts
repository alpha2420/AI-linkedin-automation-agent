/**
 * Helpers for the manual Company Page workspace.
 *
 * A company workspace never changes the identity of the LinkedIn account. It only opens a
 * verified Company Page in that account's existing isolated browser, where a Page admin can
 * use LinkedIn's own controls manually.
 */
export function normalizeCompanyPageUrl(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;

  try {
    const url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    if (url.protocol !== 'https:' || !['linkedin.com', 'www.linkedin.com'].includes(url.hostname.toLowerCase())) return null;

    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 2 || parts[0].toLowerCase() !== 'company') return null;
    const slug = parts[1].trim();
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,199}$/i.test(slug)) return null;

    // Keep only the canonical Page URL. Query parameters and extra paths can point to a
    // specific admin action; the workspace must always open the Page itself.
    return `https://www.linkedin.com/company/${slug.toLowerCase()}/`;
  } catch {
    return null;
  }
}

export function companyWorkspaceBlocker(input: {
  archived: boolean;
  runningCampaigns: number;
  chatAutomationEnabled: boolean;
}): string | null {
  if (input.archived) return 'Archived accounts cannot open a company workspace.';
  if (input.runningCampaigns > 0) return 'Pause this account’s running campaign before opening its company workspace.';
  if (input.chatAutomationEnabled) return 'Pause this account’s chat automation before opening its company workspace.';
  return null;
}
