import { describe, expect, it } from 'vitest';
import { acceptanceRate, campaignStatus, canResume, daysLeft, filterCampaigns, invitesSent, progress, sortCampaigns, timeAgo, totals, type CampaignSummary } from './campaignModel';

const c = (over: Partial<CampaignSummary>): CampaignSummary => ({
  id: 'c', name: 'Campaign', status: 'RUNNING', createdAt: '2026-12-01T00:00:00Z', totalProspects: 100,
  sent: 20, accepted: 10, ignored: 10, failed: 0, reviewRequired: 0, pending: 60, dailyLimit: 15, ...over,
});

describe('campaignModel', () => {
  it('maps raw statuses to what people understand', () => {
    expect(campaignStatus(c({ status: 'WAITING' }))).toBe('ACTIVE');
    expect(campaignStatus(c({ status: 'PAUSED', reviewRequired: 2 }))).toBe('ATTENTION');
    expect(campaignStatus(c({ status: 'READY' }))).toBe('DRAFT');
    expect(campaignStatus(c({ status: 'CANCELLED' }))).toBe('STOPPED');
  });

  it('computes sent, acceptance and progress', () => {
    const x = c({});
    expect(invitesSent(x)).toBe(40);
    expect(acceptanceRate(x)).toBe(25);
    expect(progress(x)).toBe(40);
    expect(acceptanceRate(c({ sent: 0, accepted: 0, ignored: 0 }))).toBeNull();
    expect(progress(c({ totalProspects: 0 }))).toBe(0);
  });

  it('estimates calendar days left from working days', () => {
    expect(daysLeft(c({ pending: 75, dailyLimit: 15, workingDays: 'Mon,Tue,Wed,Thu,Fri' }))).toBe(7);
    expect(daysLeft(c({ pending: 0 }))).toBeNull();
  });

  it('only offers resume when it can work', () => {
    expect(canResume(c({ status: 'PAUSED' }))).toBe(true);
    expect(canResume(c({ status: 'PAUSED', reviewRequired: 1 }))).toBe(false);
    expect(canResume(c({ status: 'PAUSED', pending: 0 }))).toBe(false);
  });

  it('filters, sorts and totals', () => {
    const list = [c({ id: 'a', name: 'Zeta', accountName: 'Main' }), c({ id: 'b', name: 'Alpha', status: 'PAUSED', accepted: 30 })];
    expect(filterCampaigns(list, 'main', 'ALL').map((x) => x.id)).toEqual(['a']);
    expect(filterCampaigns(list, '', 'PAUSED').map((x) => x.id)).toEqual(['b']);
    expect(sortCampaigns(list, 'name').map((x) => x.id)).toEqual(['b', 'a']);
    expect(sortCampaigns(list, 'acceptance').map((x) => x.id)).toEqual(['b', 'a']);
    expect(totals(list)).toMatchObject({ active: 1, people: 200, accepted: 40 });
  });

  it('formats time ago', () => {
    const now = new Date('2026-12-07T12:00:00Z').getTime();
    expect(timeAgo('2026-12-07T11:30:00Z', now)).toBe('30 min ago');
    expect(timeAgo('2026-12-06T11:00:00Z', now)).toBe('yesterday');
  });
});

import { parsePeople } from './inviteModel';
describe('parsePeople', () => {
  it('reads Name, Title, Company per line and skips blanks', () => {
    expect(parsePeople('Sarah Jenkins, VP, Cloudtech\n\n , x\nJohn')).toEqual([
      { name: 'Sarah Jenkins', title: 'VP', company: 'Cloudtech', linkedinUrl: '' },
      { name: 'John', title: '', company: '', linkedinUrl: '' },
    ]);
  });
});
