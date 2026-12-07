import { describe, expect, it } from 'vitest';
import { canEdit, countByTab, isSending, parsePeople, tabOf, type ConnectionDraft } from './inviteModel';

describe('inviteModel', () => {
  it('pulls a profile link out of any position and keeps empty positions', () => {
    expect(parsePeople('Asha Rao, COO, Acme, https://www.linkedin.com/in/asha-rao\nhttps://linkedin.com/in/ravi, Ravi K,,Steelco\nJo,,Beta')).toEqual([
      { name: 'Asha Rao', title: 'COO', company: 'Acme', linkedinUrl: 'https://www.linkedin.com/in/asha-rao' },
      { name: 'Ravi K', title: '', company: 'Steelco', linkedinUrl: 'https://linkedin.com/in/ravi' },
      { name: 'Jo', title: '', company: 'Beta', linkedinUrl: '' },
    ]);
  });
  it('groups every status into a tab, so nothing disappears', () => {
    expect(['PENDING', 'APPROVED', 'PROCESSING'].map(tabOf)).toEqual(['ready', 'ready', 'ready']);
    expect(['FAILED', 'REVIEW_REQUIRED'].map(tabOf)).toEqual(['attention', 'attention']);
    expect(tabOf('SENT')).toBe('sent');
    expect(tabOf('ACCEPTED')).toBe('accepted');
    const drafts = ['PENDING', 'APPROVED', 'FAILED', 'SENT', 'SENT', 'ACCEPTED'].map((status, i) => ({ id: String(i), status }) as ConnectionDraft);
    expect(countByTab(drafts)).toEqual({ ready: 2, attention: 1, sent: 2, accepted: 1 });
  });
  it('locks the note while sending', () => {
    expect(isSending({ status: 'APPROVED' })).toBe(true);
    expect(canEdit({ status: 'PENDING' })).toBe(true);
    expect(canEdit({ status: 'FAILED' })).toBe(true);
    expect(canEdit({ status: 'PROCESSING' })).toBe(false);
  });
});
