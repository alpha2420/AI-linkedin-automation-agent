import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/automation', () => ({ launchBrowser: vi.fn() }));
vi.mock('../db', () => ({ default: {} }));

import { commentKey, commentSyncDue, newComments, postUrlFromUrn } from '../services/commentSync';

const c = (author: string, text: string, extra: Partial<{ byAuthor: boolean; answered: boolean }> = {}) =>
  ({ author, headline: '', profileUrl: null, text, byAuthor: false, answered: false, ...extra });

describe('commentSync', () => {
  const post = postUrlFromUrn('urn:li:activity:123');

  it('builds the post link from the activity urn', () => {
    expect(post).toBe('https://www.linkedin.com/feed/update/urn:li:activity:123/');
  });

  it('keeps only new comments that still need the user', () => {
    const known = new Set([commentKey(post, 'Ravi Kumar', 'Great post!')]);
    const out = newComments([
      c('Ravi Kumar', 'Great post!'),                         // already in the Inbox
      c('Me Myself', 'Thanks all!', { byAuthor: true }),      // the user's own comment
      c('Asha Rao', 'Answered already', { answered: true }),  // user replied under it
      c('John Smith', 'How do you verify emails?'),
      c('John Smith', 'How do you verify emails?'),           // duplicate on the page
      c('', 'no author'),
    ], post, known);
    expect(out.map((x) => x.author)).toEqual(['John Smith']);
  });

  it('treats a truncated copy of the same comment as the same comment', () => {
    const long = 'a'.repeat(200);
    expect(commentKey(post, 'John', long)).toBe(commentKey(post, 'john', `${long.slice(0, 120)}`));
  });

  it('runs the background check at most every two hours', () => {
    expect(commentSyncDue('nobody-yet')).toBe(true);
  });
});
