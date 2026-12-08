import { describe, expect, it } from 'vitest';
import {
  commentDraftKind, isOutbound, isReengage, matchesCommentKind, matchesDraftFilter, matchesMessageKind, needsReply, quietSinceLabel, sendBlocker, statusBadge,
} from './inboxModel';

describe('Autopilot drafts in the Inbox', () => {
  it('recognises kinds; older rows without kind are normal replies', () => {
    expect(isOutbound({ kind: 'OUTBOUND' })).toBe(true);
    expect(isOutbound({})).toBe(false);
    expect(isReengage({ kind: 'REENGAGE' })).toBe(true);
    expect(isReengage({ kind: 'REPLY' })).toBe(false);
  });

  it('an approved outbound comment is posting, not waiting', () => {
    const k = commentDraftKind({ kind: 'OUTBOUND' });
    expect(needsReply('APPROVED', k)).toBe(false);
    expect(matchesDraftFilter('APPROVED', 'sent', k)).toBe(true);
    expect(statusBadge('APPROVED', k)?.label).toBe('Sending…');
    // A reply to a comment on your post keeps the old meaning.
    expect(needsReply('APPROVED', commentDraftKind({ kind: 'REPLY' }))).toBe(true);
  });

  it('kind filters', () => {
    expect(matchesMessageKind({ kind: 'REENGAGE' }, 'reengage')).toBe(true);
    expect(matchesMessageKind({}, 'reengage')).toBe(false);
    expect(matchesMessageKind({}, 'all')).toBe(true);
    expect(matchesCommentKind({ kind: 'OUTBOUND' }, 'others')).toBe(true);
    expect(matchesCommentKind({ kind: 'OUTBOUND' }, 'mine')).toBe(false);
    expect(matchesCommentKind({}, 'mine')).toBe(true);
    expect(matchesCommentKind({}, 'all')).toBe(true);
  });

  it('outbound wording in the send blocker', () => {
    const base = { linkedInReady: true, hasLink: false, status: 'PENDING', text: 'Nice post', kind: 'message' as const, outbound: true };
    expect(sendBlocker(base)).toMatch(/Copy the comment/);
    expect(sendBlocker({ ...base, hasLink: true, text: ' ' })).toBe('Write a comment first.');
  });

  it('quiet-since label', () => {
    const now = new Date('2026-12-08T10:00:00Z').getTime();
    expect(quietSinceLabel('2026-09-12T10:00:00Z', now)).toMatch(/^Quiet since .*12/);
    expect(quietSinceLabel('2025-03-01T10:00:00Z', now)).toMatch(/2025/);
    expect(quietSinceLabel(null, now)).toBe('');
    expect(quietSinceLabel('bad', now)).toBe('');
  });
});
