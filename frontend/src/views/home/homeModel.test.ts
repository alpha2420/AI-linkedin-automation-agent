import { describe, expect, it } from 'vitest';
import { campaignsToShow, greeting, homeTodo } from './homeModel';
import type { CampaignSummary } from '../campaigns/campaignModel';

const camp = (id: string, status: string, reviewRequired = 0) => ({ id, name: id, status, reviewRequired, createdAt: '', totalProspects: 10, sent: 0, accepted: 0, failed: 0, pending: 5 }) as CampaignSummary;

describe('homeModel', () => {
  it('counts everything that waits for the user, urgent first, one row per conversation', () => {
    const t = (status: string, url: string | null, name = 'Asha') => ({ status, senderName: name, linkedinUrl: url, createdAt: '2026-12-01T00:00:00Z' });
    const todo = homeTodo({
      threads: [t('PENDING', 'https://www.linkedin.com/messaging/thread/1/'), t('PENDING', 'https://www.linkedin.com/messaging/thread/1/'), t('REPLIED', null, 'Ravi')],
      comments: [{ status: 'PENDING' }, { status: 'REPLIED' }],
      invites: [{ status: 'PENDING' }, { status: 'FAILED' }, { status: 'REVIEW_REQUIRED' }, { status: 'SENT' }],
      leads: [{ status: 'QUALIFIED' }, { status: 'INVITED' }],
      campaigns: [camp('a', 'RUNNING', 2), camp('b', 'RUNNING')],
    });
    expect(todo.map((x) => [x.key, x.count])).toEqual([
      ['campaigns', 1], ['inviteIssues', 2], ['messages', 1], ['comments', 1], ['invites', 1], ['leads', 1],
    ]);
    expect(todo[1].label).toBe('Invites need attention');
    expect(homeTodo({ threads: [], comments: [], invites: [], leads: [], campaigns: [] })).toEqual([]);
  });

  it('orders campaigns by what matters', () => {
    expect(campaignsToShow([camp('p', 'PAUSED'), camp('r', 'RUNNING'), camp('x', 'RUNNING', 1), camp('d', 'COMPLETED')]).map((c) => c.id)).toEqual(['x', 'r', 'p', 'd']);
    expect(campaignsToShow([camp('a', 'RUNNING'), camp('b', 'RUNNING')], 1)).toHaveLength(1);
  });

  it('greets by time of day', () => {
    expect(greeting(9)).toBe('Good morning');
    expect(greeting(14)).toBe('Good afternoon');
    expect(greeting(20)).toBe('Good evening');
  });
});
