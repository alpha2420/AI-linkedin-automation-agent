import { describe, expect, it } from 'vitest';
import { isAllowedConnectionTransition, VALID_CONNECTION_STATUSES } from '../routes/connections';

describe('manual invite draft status changes', () => {
  it('never re-arms an invite that was sent or may have been sent', () => {
    for (const from of ['SENT', 'ACCEPTED', 'REVIEW_REQUIRED', 'PROCESSING']) {
      expect(isAllowedConnectionTransition(from, 'APPROVED')).toBe(false);
      expect(isAllowedConnectionTransition(from, 'PENDING')).toBe(false);
    }
  });

  it('lets an operator resolve an unconfirmed invite after checking LinkedIn', () => {
    expect(VALID_CONNECTION_STATUSES).toContain('REVIEW_REQUIRED');
    expect(isAllowedConnectionTransition('REVIEW_REQUIRED', 'SENT')).toBe(true);
    expect(isAllowedConnectionTransition('REVIEW_REQUIRED', 'FAILED')).toBe(true);
  });

  it('keeps the normal review flow and hand-sent invites working', () => {
    expect(isAllowedConnectionTransition('PENDING', 'APPROVED')).toBe(true);
    expect(isAllowedConnectionTransition('APPROVED', 'PENDING')).toBe(true);
    expect(isAllowedConnectionTransition('PENDING', 'SENT')).toBe(true);
    expect(isAllowedConnectionTransition('FAILED', 'PENDING')).toBe(true);
    expect(isAllowedConnectionTransition('SENT', 'SENT')).toBe(true);
    expect(isAllowedConnectionTransition(null, 'APPROVED')).toBe(true);
  });
});
