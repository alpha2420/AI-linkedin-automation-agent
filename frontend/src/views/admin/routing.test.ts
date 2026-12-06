import { describe, expect, it } from 'vitest';
import { ADMIN_SECTIONS, buildAdminHash, parseAdminHash } from './routing';

describe('admin hash routing', () => {
  it('round-trips every section through the hash', () => {
    for (const section of ADMIN_SECTIONS) {
      expect(parseAdminHash(buildAdminHash(section))).toEqual({ section, params: {}, matched: true });
    }
  });

  it('keeps focus parameters and drops empty ones', () => {
    const hash = buildAdminHash('campaigns', { review: 'c-1', account: undefined });
    expect(hash).toBe('#admin/campaigns?review=c-1');
    expect(parseAdminHash(hash)).toEqual({ section: 'campaigns', params: { review: 'c-1' }, matched: true });
  });

  it('falls back to the command center for unknown, empty, or foreign hashes', () => {
    expect(parseAdminHash('#admin')).toMatchObject({ section: 'command', matched: true });
    expect(parseAdminHash('#admin/')).toMatchObject({ section: 'command', matched: true });
    expect(parseAdminHash('#admin/nope')).toMatchObject({ section: 'command', matched: false });
    expect(parseAdminHash('')).toMatchObject({ section: 'command', matched: false });
    expect(parseAdminHash('#inbox')).toMatchObject({ section: 'command', matched: false });
  });

  it('maps the old tab names to their new sections', () => {
    expect(parseAdminHash('#admin/overview').section).toBe('command');
  });
});
