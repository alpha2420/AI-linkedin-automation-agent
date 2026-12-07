import { describe, expect, it } from 'vitest';
import { changedKeys, cleanProfile, completeness, profileError, toProfile } from './profileModel';

describe('profileModel', () => {
  it('normalises memory into strings', () => {
    const p = toProfile({ jobTitle: 'CEO', industry: null, junk: 'x' } as any);
    expect(p.jobTitle).toBe('CEO');
    expect(p.industry).toBe('');
    expect((p as any).junk).toBeUndefined();
    expect(toProfile(null).knowledgeBase).toBe('');
  });

  it('detects changes', () => {
    const a = toProfile({ jobTitle: 'CEO' });
    expect(changedKeys(a, { ...a })).toEqual([]);
    expect(changedKeys(a, { ...a, goals: 'calls' })).toEqual(['goals']);
  });

  it('scores completeness on the core fields plus background notes', () => {
    expect(completeness(toProfile({})).percent).toBe(0);
    const some = completeness(toProfile({ jobTitle: 'CEO', companyName: 'X', knowledgeBase: 'notes' }));
    expect(some.percent).toBe(33);
    expect(some.missing[0].key).toBe('industry');
  });

  it('validates lengths and fixes links', () => {
    expect(profileError(toProfile({ goals: 'x'.repeat(5001) }))).toMatch(/too long/);
    expect(profileError(toProfile({ goals: 'ok' }))).toBeNull();
    const c = cleanProfile(toProfile({ website: ' go4database.com ', schedulingLink: 'http://cal.com/x', jobTitle: ' CEO ' }));
    expect([c.website, c.schedulingLink, c.jobTitle]).toEqual(['https://go4database.com', 'http://cal.com/x', 'CEO']);
  });
});
