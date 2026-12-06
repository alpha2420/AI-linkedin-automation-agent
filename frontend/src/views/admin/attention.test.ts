import { describe, expect, it } from 'vitest';
import { attentionBadgeCount, groupBySeverity, mapAttentionAction } from './attention';
import type { AttentionItem } from './types';

const item = (overrides: Partial<AttentionItem> & { action: AttentionItem['action'] }): AttentionItem => ({
  id: 'a1', kind: 'INVITE_REVIEW', severity: 'warning', title: 'T', detail: '', createdAt: '2026-12-01T00:00:00.000Z', ...overrides
});

describe('attention action mapping', () => {
  it('opens the invitation review for the target campaign', () => {
    expect(mapAttentionAction(item({ campaignId: 'c-9', action: { type: 'OPEN_CAMPAIGN_REVIEW', targetId: 'c-1', label: 'Review' } })))
      .toEqual({ type: 'navigate', section: 'campaigns', focus: { reviewCampaignId: 'c-1' } });
    expect(mapAttentionAction(item({ campaignId: 'c-9', action: { type: 'OPEN_CAMPAIGN_REVIEW', label: 'Review' } })))
      .toEqual({ type: 'navigate', section: 'campaigns', focus: { reviewCampaignId: 'c-9' } });
  });

  it('highlights (not reviews) a campaign for OPEN_CAMPAIGNS with a target', () => {
    expect(mapAttentionAction(item({ kind: 'CAMPAIGN_SAFETY_PAUSED', action: { type: 'OPEN_CAMPAIGNS', targetId: 'c-2', label: 'Open' } })))
      .toEqual({ type: 'navigate', section: 'campaigns', focus: { campaignId: 'c-2' } });
    expect(mapAttentionAction(item({ action: { type: 'OPEN_CAMPAIGNS', label: 'Open' } })))
      .toEqual({ type: 'navigate', section: 'campaigns', focus: undefined });
  });

  it('maps account, health, inbox and users actions', () => {
    expect(mapAttentionAction(item({ accountId: 'acc', action: { type: 'OPEN_ACCOUNT', label: 'Open' } })))
      .toEqual({ type: 'navigate', section: 'accounts', focus: { accountId: 'acc' } });
    expect(mapAttentionAction(item({ action: { type: 'OPEN_HEALTH', label: 'Open' } }))).toEqual({ type: 'navigate', section: 'health' });
    expect(mapAttentionAction(item({ action: { type: 'OPEN_INBOX', label: 'Open' } }))).toEqual({ type: 'navigate', section: 'inbox' });
    expect(mapAttentionAction(item({ action: { type: 'OPEN_USERS', targetId: 'u1', label: 'Open' } })))
      .toEqual({ type: 'navigate', section: 'users', focus: { userId: 'u1' } });
  });

  it('retries a post only when both account and post ids are known', () => {
    expect(mapAttentionAction(item({ kind: 'POST_FAILED', accountId: 'acc', action: { type: 'RETRY_POST', targetId: 'p1', label: 'Retry' } })))
      .toEqual({ type: 'retryPost', accountId: 'acc', postId: 'p1' });
    expect(mapAttentionAction(item({ kind: 'POST_FAILED', accountId: 'acc', action: { type: 'RETRY_POST', label: 'Retry' } })))
      .toEqual({ type: 'navigate', section: 'accounts', focus: { accountId: 'acc' } });
    expect(mapAttentionAction(item({ kind: 'POST_FAILED', action: { type: 'RETRY_POST', targetId: 'p1', label: 'Retry' } })))
      .toEqual({ type: 'navigate', section: 'health' });
  });

  it('groups by severity, newest first, and counts critical + warning for the bell', () => {
    const groups = groupBySeverity([
      item({ id: 'i', severity: 'info', action: { type: 'OPEN_HEALTH', label: 'x' } }),
      item({ id: 'old', severity: 'critical', createdAt: '2026-11-01T00:00:00.000Z', action: { type: 'OPEN_HEALTH', label: 'x' } }),
      item({ id: 'new', severity: 'critical', createdAt: '2026-12-02T00:00:00.000Z', action: { type: 'OPEN_HEALTH', label: 'x' } })
    ]);
    expect(groups.map((group) => group.severity)).toEqual(['critical', 'info']);
    expect(groups[0].items.map((entry) => entry.id)).toEqual(['new', 'old']);
    expect(attentionBadgeCount({ generatedAt: '', counts: { critical: 2, warning: 3, info: 9 }, items: [] })).toBe(5);
    expect(attentionBadgeCount(null)).toBe(0);
  });
});
