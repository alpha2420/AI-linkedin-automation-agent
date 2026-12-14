import type { AdminSection, AttentionItem, AttentionResponse, FocusRequest, Severity } from './types';

export type AttentionIntent =
  | { type: 'navigate'; section: AdminSection; focus?: FocusRequest }
  | { type: 'retryPost'; accountId: string; postId: string };

/** Maps an attention item's action to what the console should do. Pure, so it is unit-tested. */
export function mapAttentionAction(item: AttentionItem): AttentionIntent {
  const { action } = item;
  switch (action.type) {
    case 'OPEN_CAMPAIGN_REVIEW': {
      const campaignId = action.targetId || item.campaignId;
      return { type: 'navigate', section: 'campaigns', focus: campaignId ? { reviewCampaignId: campaignId } : undefined };
    }
    case 'OPEN_ACCOUNT': {
      const accountId = action.targetId || item.accountId;
      return { type: 'navigate', section: 'accounts', focus: accountId ? { accountId } : undefined };
    }
    case 'OPEN_HEALTH':
      return { type: 'navigate', section: 'health' };
    case 'OPEN_INBOX':
      return { type: 'navigate', section: 'inbox' };
    case 'OPEN_CAMPAIGNS': {
      const campaignId = action.targetId || item.campaignId;
      return { type: 'navigate', section: 'campaigns', focus: campaignId ? { campaignId } : undefined };
    }
    case 'OPEN_USERS': {
      const userId = action.targetId || item.userId;
      return { type: 'navigate', section: 'users', focus: userId ? { userId } : undefined };
    }
    case 'OPEN_PLATFORMS':
      return { type: 'navigate', section: 'platforms' };
    case 'RETRY_POST':
      // The retry route is account-scoped; without both ids the safest fallback is the account.
      if (item.accountId && action.targetId) return { type: 'retryPost', accountId: item.accountId, postId: action.targetId };
      if (item.accountId) return { type: 'navigate', section: 'accounts', focus: { accountId: item.accountId } };
      return { type: 'navigate', section: 'health' };
    default:
      return { type: 'navigate', section: 'command' };
  }
}

export const SEVERITY_ORDER: Severity[] = ['critical', 'warning', 'info'];

export function groupBySeverity(items: AttentionItem[]): Array<{ severity: Severity; items: AttentionItem[] }> {
  return SEVERITY_ORDER
    .map((severity) => ({
      severity,
      items: items
        .filter((item) => item.severity === severity)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    }))
    .filter((group) => group.items.length > 0);
}

/** Count shown on the bell and the Command center nav item: critical + warning only. */
export function attentionBadgeCount(data: AttentionResponse | null): number {
  if (!data) return 0;
  const counts = data.counts || { critical: 0, warning: 0, info: 0 };
  return (counts.critical || 0) + (counts.warning || 0);
}
