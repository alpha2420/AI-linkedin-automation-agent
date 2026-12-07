import { describe, expect, it } from 'vitest';
import { clampWarmUpWaitHours, isOtherPersonActivity, matchPublishedPost, parseCount, postAgeDays, readPostCounts } from '../services/linkedin/engagement';

describe('parseCount', () => {
  it('reads LinkedIn number formats', () => {
    expect(parseCount('42')).toBe(42);
    expect(parseCount('1,234 impressions')).toBe(1234);
    expect(parseCount('1.2K')).toBe(1200);
    expect(parseCount('3M')).toBe(3_000_000);
    expect(parseCount('no numbers')).toBeNull();
  });
});

describe('readPostCounts', () => {
  it('reads reactions, comments, reposts and impressions', () => {
    expect(readPostCounts('42 reactions | 7 comments · 2 reposts | 1,203 impressions')).toEqual({ reactions: 42, comments: 7, reposts: 2, impressions: 1203 });
  });
  it('counts "Name and N others" as N + 1 reactions', () => {
    expect(readPostCounts('Asha Rao and 41 others | 3 comments').reactions).toBe(42);
  });
  it('falls back to the bare reactions counter', () => {
    expect(readPostCounts('React Like Comment', '15').reactions).toBe(15);
  });
  it('leaves missing numbers null so they never overwrite real ones', () => {
    expect(readPostCounts('React Like Comment Repost Send')).toEqual({ reactions: null, comments: null, reposts: null, impressions: null });
  });
});

describe('postAgeDays', () => {
  it('reads short and long LinkedIn ages', () => {
    expect(postAgeDays('3w • Edited •')).toBe(21);
    expect(postAgeDays('5mo •')).toBe(150);
    expect(postAgeDays('13h •')).toBe(0);
    expect(postAgeDays('45m •')).toBe(0);
    expect(postAgeDays('1yr •')).toBe(365);
    expect(postAgeDays('2d')).toBe(2);
    expect(postAgeDays('Posted 2 weeks ago')).toBe(14);
    expect(postAgeDays('')).toBeNull();
  });
});

describe('isOtherPersonActivity', () => {
  it('spots reposts, reactions and comments on other people\'s posts', () => {
    expect(isOtherPersonActivity('Asha Rao reposted this')).toBe(true);
    expect(isOtherPersonActivity('Asha Rao likes this')).toBe(true);
    expect(isOtherPersonActivity('Asha Rao commented on this')).toBe(true);
    expect(isOtherPersonActivity('Asha Rao celebrates this')).toBe(true);
    expect(isOtherPersonActivity('')).toBe(false);
  });
});

describe('matchPublishedPost', () => {
  const posts = [
    { id: 'a', content: 'Five lessons from hiring our first 20 engineers in Pune. Number one: write it down.', linkedinUrn: null },
    { id: 'b', content: 'We just launched our new data verification tool for sales teams!', linkedinUrn: 'urn:li:activity:2' },
  ];
  it('matches by stored urn first', () => {
    expect(matchPublishedPost('urn:li:activity:2', 'anything', posts)).toBe('b');
  });
  it('matches by the opening text, even when LinkedIn cut it off', () => {
    expect(matchPublishedPost('urn:li:activity:9', 'Five lessons from hiring our first 20 engineers in Pune. Number…see more', posts)).toBe('a');
  });
  it('does not match unrelated or very short text, or a post already taken', () => {
    expect(matchPublishedPost('urn:li:activity:9', 'Something else entirely that I wrote', posts)).toBeNull();
    expect(matchPublishedPost('urn:li:activity:9', 'Hi', posts)).toBeNull();
    expect(matchPublishedPost('urn:li:activity:9', 'Five lessons from hiring our first 20 engineers in Pune.', posts, new Set(['a']))).toBeNull();
  });
});

describe('clampWarmUpWaitHours', () => {
  it('keeps the wait between 4 hours and 7 days', () => {
    expect(clampWarmUpWaitHours(undefined)).toBe(24);
    expect(clampWarmUpWaitHours(1)).toBe(4);
    expect(clampWarmUpWaitHours(1000)).toBe(168);
    expect(clampWarmUpWaitHours('48')).toBe(48);
  });
});
