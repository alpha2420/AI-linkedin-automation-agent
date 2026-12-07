import { describe, expect, it } from 'vitest';
import { normalizeForMatch, pickComment } from '../services/linkedin/commentThread';

describe('commentThread.pickComment', () => {
  const list = [
    { author: 'Ravi Kumar', text: 'Great post!' },
    { author: 'John Smith • 2nd', text: 'How do you verify emails without sending? Curious about the SMTP part…see more' },
    { author: 'John Smith', text: 'Also, what about catch-all domains?' },
  ];

  it('normalises names and accents', () => {
    expect(normalizeForMatch('  José  Ñúñez! ')).toBe('jose nunez');
  });

  it('matches by author and text when the same person commented twice', () => {
    expect(pickComment(list, 'John Smith', 'Also, what about catch-all domains?')).toBe(2);
    expect(pickComment(list, 'John Smith', 'How do you verify emails without sending? Curious about the SMTP part and the rest')).toBe(1);
  });

  it('accepts the only comment by that person even if the text was edited', () => {
    expect(pickComment(list, 'Ravi Kumar', 'Great post, thanks!!')).toBe(0);
  });

  it('refuses when the person is not there or the match is ambiguous', () => {
    expect(pickComment(list, 'Asha Rao', 'Great post!')).toBe(-1);
    expect(pickComment(list, 'John Smith', 'something else entirely')).toBe(-1);
    expect(pickComment(list, 'John', 'Great post!')).toBe(-1);
  });
});
