import { describe, it, expect } from 'vitest';
import { browserTimeZone, scheduleTimeZoneLabel, timeZoneOptions } from './timezone';

describe('timezone helpers', () => {
  it('returns a non-empty IANA zone for the browser', () => {
    expect(browserTimeZone()).toMatch(/\S/);
  });

  it('includes an unlisted selected zone and never labels UTC as London', () => {
    const options = timeZoneOptions('America/Sao_Paulo');
    expect(options[0]).toEqual({ value: 'America/Sao_Paulo', label: 'America/Sao Paulo (your timezone)' });
    expect(options.find(o => o.value === 'UTC')?.label).not.toMatch(/London/);
    expect(timeZoneOptions('UTC').filter(o => o.value === 'UTC')).toHaveLength(1);
  });

  it('labels schedule hours with the server zone or "server time"', () => {
    expect(scheduleTimeZoneLabel('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(scheduleTimeZoneLabel(null)).toBe('server time');
  });
});
