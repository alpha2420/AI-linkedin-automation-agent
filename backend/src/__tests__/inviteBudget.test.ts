import { describe, expect, it, vi } from 'vitest';
vi.mock('../db', () => ({ default: {} }));
import { inviteAllowance, markNoteAllowanceUsedUp, noteAllowanceUsedUp, startOfNextMonthUtc, WEEKLY_INVITE_LIMIT } from '../services/inviteBudget';

const now = new Date('2026-12-07T12:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
const activity = (over: Partial<Parameters<typeof inviteAllowance>[1]> = {}) => ({
  today: 0, week: 0, firstSentAt: daysAgo(60), sampleSent: 0, sampleAccepted: 0, ...over,
});

describe('inviteAllowance', () => {
  it('uses the configured daily limit for a warmed-up account', () => {
    const a = inviteAllowance(20, activity({ today: 5, week: 30 }), now);
    expect(a.dailyLimit).toBe(20);
    expect(a.remainingToday).toBe(15);
    expect(a.slowedBecause).toBeNull();
    expect(a.blocked).toBeNull();
  });

  it('warms up a new account: 8 a day in week one, 12 in week two', () => {
    expect(inviteAllowance(20, activity({ firstSentAt: null }), now).dailyLimit).toBe(8);
    expect(inviteAllowance(20, activity({ firstSentAt: daysAgo(3) }), now).dailyLimit).toBe(8);
    expect(inviteAllowance(20, activity({ firstSentAt: daysAgo(10) }), now).dailyLimit).toBe(12);
    expect(inviteAllowance(20, activity({ firstSentAt: daysAgo(15) }), now).dailyLimit).toBe(20);
    expect(inviteAllowance(5, activity({ firstSentAt: daysAgo(1) }), now).dailyLimit).toBe(5);
  });

  it('halves the pace when acceptance is low, but only with enough data', () => {
    const low = inviteAllowance(20, activity({ sampleSent: 40, sampleAccepted: 4 }), now);
    expect(low.dailyLimit).toBe(10);
    expect(low.slowedBecause).toMatch(/10%/);
    expect(inviteAllowance(20, activity({ sampleSent: 20, sampleAccepted: 0 }), now).dailyLimit).toBe(20);
    expect(inviteAllowance(20, activity({ sampleSent: 40, sampleAccepted: 12 }), now).dailyLimit).toBe(20);
    expect(inviteAllowance(4, activity({ sampleSent: 40, sampleAccepted: 0 }), now).dailyLimit).toBe(3);
  });

  it('blocks on the daily limit and on the rolling weekly limit', () => {
    expect(inviteAllowance(15, activity({ today: 15, week: 40 }), now).blocked).toMatch(/Daily limit/);
    const weekly = inviteAllowance(15, activity({ today: 2, week: WEEKLY_INVITE_LIMIT }), now);
    expect(weekly.blocked).toMatch(/Weekly safety limit/);
    expect(weekly.remainingToday).toBe(0);
    expect(inviteAllowance(15, activity({ today: 0, week: WEEKLY_INVITE_LIMIT - 3 }), now).remainingToday).toBe(3);
  });
});

describe('note allowance memory', () => {
  it('remembers a used-up allowance until the next month', () => {
    expect(startOfNextMonthUtc(new Date('2026-12-31T23:00:00Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(noteAllowanceUsedUp('acc-1', now)).toBe(false);
    markNoteAllowanceUsedUp('acc-1', now);
    expect(noteAllowanceUsedUp('acc-1', new Date('2026-12-20T00:00:00Z'))).toBe(true);
    expect(noteAllowanceUsedUp('acc-2', now)).toBe(false);
    expect(noteAllowanceUsedUp('acc-1', new Date('2027-01-01T00:00:01Z'))).toBe(false);
    expect(noteAllowanceUsedUp('acc-1', new Date('2026-12-20T00:00:00Z'))).toBe(false);
  });
});
