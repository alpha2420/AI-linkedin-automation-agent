import { describe, expect, it } from 'vitest';
import { partnerHasWritten, sameFullName } from '../services/linkedin/replyDetection';

describe('reply detection before follow-ups', () => {
  it('matches full names only', () => {
    expect(sameFullName('Asha Rao', 'Asha Rao')).toBe(true);
    expect(sameFullName('Asha Rao • 2nd', 'asha rao')).toBe(true);
    expect(sameFullName('Asha Kumar', 'Asha Rao')).toBe(false);
    expect(sameFullName('Asha', 'Asha')).toBe(false); // first name alone is too weak
    expect(sameFullName('', 'Asha Rao')).toBe(false);
  });

  it('sees a reply from the message styling or the sender name', () => {
    expect(partnerHasWritten({ otherFlags: [false, true], senderNames: [] }, 'Asha Rao')).toBe(true);
    expect(partnerHasWritten({ otherFlags: [false], senderNames: ['Shikhar Singh', 'Asha Rao'] }, 'Asha Rao')).toBe(true);
  });

  it('does not count our own messages or an empty thread', () => {
    expect(partnerHasWritten({ otherFlags: [], senderNames: [] }, 'Asha Rao')).toBe(false);
    expect(partnerHasWritten({ otherFlags: [false, false], senderNames: ['Shikhar Singh'] }, 'Asha Rao')).toBe(false);
  });
});
