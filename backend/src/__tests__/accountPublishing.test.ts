import { describe, expect, it } from 'vitest';
import { accountPostCreateState, isApprovedAccountPost, scheduleAfterApproval } from '../services/accountPublishing';

describe('managed account publishing controls', () => {
  it('puts a scheduled account post into review before it can publish', () => {
    expect(accountPostCreateState('SCHEDULED')).toEqual({ status: 'DRAFT', reviewStatus: 'PENDING' });
    expect(accountPostCreateState('DRAFT')).toEqual({ status: 'DRAFT', reviewStatus: 'DRAFT' });
  });

  it('accepts only explicitly approved posts for publishing', () => {
    expect(isApprovedAccountPost('APPROVED')).toBe(true);
    expect(isApprovedAccountPost('PENDING')).toBe(false);
    expect(isApprovedAccountPost('REJECTED')).toBe(false);
  });

  it('moves an overdue approved post slightly forward instead of marking it missed', () => {
    const now = new Date('2026-09-20T10:00:00.000Z');
    expect(scheduleAfterApproval(new Date('2026-09-20T09:00:00.000Z'), now).toISOString()).toBe('2026-09-20T10:05:00.000Z');
    expect(scheduleAfterApproval(new Date('2026-09-20T12:00:00.000Z'), now).toISOString()).toBe('2026-09-20T12:00:00.000Z');
  });
});
