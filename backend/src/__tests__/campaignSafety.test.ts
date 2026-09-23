import { describe, expect, it } from 'vitest';
import { isWithinCampaignSchedule, validateCampaignSchedule } from '../services/campaignSchedule';
import { normalizeLinkedinProfileUrl } from '../services/linkedinProfileUrl';

describe('campaign input safety', () => {
  it('only accepts LinkedIn member profiles, never a lookalike host or another URL type', () => {
    expect(normalizeLinkedinProfileUrl('linkedin.com/in/Ada-123/?trk=import'))
      .toBe('https://www.linkedin.com/in/Ada-123/');
    for (const url of [
      'https://evil.example/linkedin.com/in/ada',
      'https://linkedin.com.evil.example/in/ada',
      'https://www.linkedin.com/company/acme',
      'file:///linkedin.com/in/ada',
      'https://user:pass@www.linkedin.com/in/ada'
    ]) {
      expect(normalizeLinkedinProfileUrl(url)).toBeNull();
    }
  });

  it('uses the previous day for the after-midnight part of an overnight window', () => {
    const schedule = { workingDays: 'Mon', workingHours: '21:00-01:00', timezone: 'UTC' };
    expect(isWithinCampaignSchedule(schedule, new Date('2026-09-21T22:00:00Z'))).toBe(true);
    expect(isWithinCampaignSchedule(schedule, new Date('2026-09-22T00:30:00Z'))).toBe(true);
    expect(isWithinCampaignSchedule(schedule, new Date('2026-09-22T02:00:00Z'))).toBe(false);
  });

  it('rejects invalid schedules so a bad timezone cannot run all day', () => {
    const invalid = { workingDays: 'Mon', workingHours: 'bad', timezone: 'UTC' };
    expect(validateCampaignSchedule(invalid)).toBeTruthy();
    expect(isWithinCampaignSchedule(invalid)).toBe(false);
    expect(validateCampaignSchedule({ workingDays: 'Mon', workingHours: '09:00-17:00', timezone: 'Invalid/Zone' })).toBeTruthy();
  });
});
