import { describe, expect, it } from 'vitest';
import { activeHoursError, activeHoursText, countByStatus, hourLabel, jobDetail, jobLabel } from './automationModel';

describe('automationModel', () => {
  it('names jobs in plain words', () => {
    expect(jobLabel('SEND_CONNECT')).toBe('Send invite');
    expect(jobLabel('SOME_NEW_THING')).toBe('Some new thing');
  });

  it('pulls a readable detail from the payload', () => {
    expect(jobDetail(JSON.stringify({ userId: 'u', name: 'Asha Rao' }))).toBe('Asha Rao');
    expect(jobDetail(JSON.stringify({ userId: 'u' }))).toBe('');
    expect(jobDetail('not json')).toBe('');
  });

  it('formats hours', () => {
    expect([hourLabel(0), hourLabel(9), hourLabel(12), hourLabel(22), hourLabel(24)]).toEqual(['12 AM', '9 AM', '12 PM', '10 PM', 'Midnight (end)']);
    expect(activeHoursText(8, 22)).toBe('8 AM to 10 PM');
    expect(activeHoursText(0, 24)).toBe('all day');
    expect(activeHoursText(22, 6)).toMatch(/overnight/);
    expect(activeHoursError(8, 8)).toMatch(/same/);
    expect(activeHoursError(8, 9)).toBeNull();
  });

  it('counts jobs by status', () => {
    const j = (status: string) => ({ id: status + Math.random(), type: 'SWEEP', payload: '{}', status, error: null, attempts: 1, createdAt: '', updatedAt: '' });
    expect(countByStatus([j('FAILED'), j('FAILED'), j('COMPLETED')])).toEqual({ FAILED: 2, COMPLETED: 1 });
  });
});
