import { describe, expect, it } from 'vitest';
import { activityExportUrl, activityQuery, relativeTime } from './format';
import { API_BASE_URL } from '../../config';

describe('admin formatting', () => {
  const now = new Date('2026-12-07T12:00:00.000Z').getTime();
  it('formats relative times', () => {
    expect(relativeTime('2026-12-07T11:59:40.000Z', now)).toBe('just now');
    expect(relativeTime('2026-12-07T11:55:00.000Z', now)).toBe('5m ago');
    expect(relativeTime('2026-12-07T09:00:00.000Z', now)).toBe('3h ago');
    expect(relativeTime('2026-12-05T12:00:00.000Z', now)).toBe('2d ago');
    expect(relativeTime(null, now)).toBe('—');
  });
  it('builds activity queries and an absolute export URL without the row limit', () => {
    expect(activityQuery({ type: 'IMPORT', from: '', to: '2026-12-01', limit: 500 })).toBe('type=IMPORT&to=2026-12-01&limit=500');
    expect(activityExportUrl({ type: '', from: '2026-11-01', to: '', limit: 500 })).toBe(`${API_BASE_URL}/api/admin/activity/export?from=2026-11-01`);
  });
});
