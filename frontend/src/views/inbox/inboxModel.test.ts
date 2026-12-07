import { describe, expect, it } from 'vitest';
import { canApproveLead, lastMessage, matchesDraftFilter, matchesLeadFilter, parseConversation, sendBlocker, timeAgo } from './inboxModel';

describe('inboxModel', () => {
  it('parses a conversation and joins continuation lines', () => {
    expect(parseConversation('Asha: Hi there\nhow are you?\n\nMe: Good, thanks!')).toEqual([
      { sender: 'Asha', text: 'Hi there\nhow are you?', key: 0 },
      { sender: 'Me', text: 'Good, thanks!', key: 3 },
    ]);
    expect(lastMessage('Asha: one\nMe: two')).toBe('two');
    expect(parseConversation('no sender here')).toEqual([{ sender: '', text: 'no sender here', key: 0 }]);
  });

  it('filters drafts and leads into to-do / sent', () => {
    expect(matchesDraftFilter('PENDING', 'todo')).toBe(true);
    expect(matchesDraftFilter('APPROVED', 'todo')).toBe(true);
    // A message marked APPROVED is already on its way: never offer to send it again.
    expect(matchesDraftFilter('APPROVED', 'todo', 'message')).toBe(false);
    expect(matchesDraftFilter('APPROVED', 'sent', 'message')).toBe(true);
    expect(matchesDraftFilter('REPLIED', 'todo')).toBe(false);
    expect(matchesDraftFilter('REPLIED', 'sent')).toBe(true);
    expect(matchesDraftFilter('REJECTED', 'all')).toBe(false);
    expect(matchesLeadFilter('QUALIFIED', 'todo')).toBe(true);
    expect(matchesLeadFilter('INVITED', 'sent')).toBe(true);
    expect(canApproveLead('QUALIFIED')).toBe(true);
    expect(canApproveLead('INVITED')).toBe(false);
  });

  it('explains why sending is blocked', () => {
    const base = { linkedInReady: true, hasLink: true, status: 'PENDING', text: 'Hi', kind: 'message' as const };
    expect(sendBlocker(base)).toBeNull();
    expect(sendBlocker({ ...base, status: 'APPROVED' })).toBe('Sending now…');
    expect(sendBlocker({ ...base, status: 'APPROVED', kind: 'comment' })).toBeNull();
    expect(sendBlocker({ ...base, status: 'REPLIED' })).toBe('Already sent.');
    expect(sendBlocker({ ...base, hasLink: false })).toMatch(/Copy the reply/);
    expect(sendBlocker({ ...base, linkedInReady: false })).toMatch(/Start LinkedIn/);
    expect(sendBlocker({ ...base, text: ' ' })).toMatch(/Write a reply/);
  });

  it('formats relative time', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    expect(timeAgo('2026-12-07T11:59:40Z', now)).toBe('now');
    expect(timeAgo('2026-12-07T11:15:00Z', now)).toBe('45m');
    expect(timeAgo('2026-12-07T06:00:00Z', now)).toBe('6h');
    expect(timeAgo('2026-12-05T12:00:00Z', now)).toBe('2d');
  });

  it('shows badges only when they add information', async () => {
    const { statusBadge, withSenderBreaks } = await import('./inboxModel');
    expect(statusBadge('PENDING')).toBeUndefined();
    expect(statusBadge('APPROVED')).toBeUndefined();
    expect(statusBadge('APPROVED', 'message')?.label).toBe('Sending…');
    expect(statusBadge('FAILED')?.label).toBe('Failed');
    expect(withSenderBreaks([{ sender: 'A' }, { sender: 'A' }, { sender: 'Me' }, { sender: 'A' }]).map((m) => m.showSender)).toEqual([true, false, true, true]);
  });
});
