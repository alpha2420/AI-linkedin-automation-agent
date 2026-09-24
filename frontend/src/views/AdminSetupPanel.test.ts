import { describe, expect, it } from 'vitest';
import { parseProfiles } from '../lib/adminProfiles';

describe('admin profile-list import', () => {
  it('imports person URLs with optional names and drops tracking parameters', () => {
    expect(parseProfiles('https://www.linkedin.com/in/jane-doe/?trk=search,Jane,Doe\nhttps://linkedin.com/in/john/')).toEqual([
      { linkedinUrl: 'https://www.linkedin.com/in/jane-doe/', firstName: 'Jane', lastName: 'Doe', fullName: 'Jane Doe', source: 'Admin setup profile URLs' },
      { linkedinUrl: 'https://linkedin.com/in/john/', firstName: '', lastName: '', fullName: '', source: 'Admin setup profile URLs' }
    ]);
  });

  it('refuses company pages, other domains, and non-HTTPS links', () => {
    for (const url of ['https://www.linkedin.com/company/acme/', 'https://linkedin.com.evil.test/in/jane/', 'http://linkedin.com/in/jane/']) {
      expect(() => parseProfiles(url)).toThrow('not a LinkedIn person profile URL');
    }
  });
});
