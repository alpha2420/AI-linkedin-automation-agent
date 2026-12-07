import { describe, expect, it } from 'vitest';
import { NOTE_LIMIT, assignField, customFieldsFor, extraColumns, fillTemplate, finishDate, headerFor, limitSafety, validHours } from './wizardModel';

describe('wizardModel', () => {
  it('moves a field to another column and frees the old one', () => {
    const m = { URL: 'linkedinUrl', Name: 'firstName', Org: 'CUSTOM' };
    const next = assignField(m, 'firstName', 'Org');
    expect(next).toEqual({ URL: 'linkedinUrl', Name: 'CUSTOM', Org: 'firstName' });
    expect(headerFor(next, 'firstName')).toBe('Org');
    expect(extraColumns(next)).toEqual(['Name']);
    expect(assignField(next, 'firstName', '')).toEqual({ URL: 'linkedinUrl', Name: 'CUSTOM', Org: 'CUSTOM' });
  });

  it('rates the daily limit', () => {
    expect(limitSafety(10)).toBe('safe');
    expect(limitSafety(18)).toBe('moderate');
    expect(limitSafety(25)).toBe('risky');
  });

  it('counts only working days to the finish date', () => {
    // Monday 7 Dec 2026, 30 people at 10/day on weekdays = 3 working days → Wed 9 Dec.
    const r = finishDate(30, 10, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], new Date(2026, 11, 7))!;
    expect(r.workDays).toBe(3);
    expect(r.date.getDate()).toBe(9);
    // Friday start, 2 working days → Monday.
    expect(finishDate(20, 10, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], new Date(2026, 11, 11))!.date.getDate()).toBe(14);
    expect(finishDate(0, 10, ['Mon'])).toBeNull();
    expect(finishDate(10, 10, [])).toBeNull();
  });

  it('checks working hours', () => {
    expect(validHours('09:00', '17:00')).toBe(true);
    expect(validHours('17:00', '09:00')).toBe(false);
    expect(validHours('09:00', '09:30')).toBe(false);
  });
});

describe('custom columns and note filling', () => {
  const mapping = { URL: 'linkedinUrl', Name: 'firstName', Industry: 'CUSTOM', 'C++ Skills': 'CUSTOM' };
  it('collects only the extra columns', () => {
    expect(customFieldsFor({ URL: 'x', Name: 'Asha', Industry: ' Steel ', 'C++ Skills': undefined }, mapping))
      .toEqual({ Industry: 'Steel', 'C++ Skills': '' });
  });
  it('fills built-in and extra blanks like the sender, case-insensitively', () => {
    const person = { firstName: 'Asha', company: 'Acme', customFields: { Industry: 'Steel', 'C++ Skills': 'yes' } };
    expect(fillTemplate('Hi {{firstName}} at {{ company }} in {{industry}} {{C++ Skills}} {{unknown}}', person))
      .toBe('Hi Asha at Acme in Steel yes {{unknown}}');
  });
  it('uses the free-account limit', () => { expect(NOTE_LIMIT).toBe(200); });
});
