import { describe, it, expect } from 'vitest';
import { latestReplyPerConversation, threadIdFromUrl } from './inboxGrouping';

const r = (id: string, senderName: string, linkedinUrl: string | null, createdAt: string) => ({ id, senderName, linkedinUrl, createdAt });

describe('latestReplyPerConversation', () => {
  it('extracts canonical thread ids only from /messaging/thread/ URLs', () => {
    expect(threadIdFromUrl('https://www.linkedin.com/messaging/thread/2-abc/?x=1')).toBe('2-abc');
    expect(threadIdFromUrl('https://www.linkedin.com/feed/')).toBeNull();
    expect(threadIdFromUrl(null)).toBeNull();
  });

  it('keeps two people with the same name apart when their threads differ', () => {
    const out = latestReplyPerConversation([
      r('1', 'John Smith', 'https://www.linkedin.com/messaging/thread/A/', '2026-01-01'),
      r('2', 'John Smith', 'https://www.linkedin.com/messaging/thread/B/', '2026-01-02')
    ]);
    expect(out.map(x => x.id)).toEqual(['2', '1']);
  });

  it('collapses rows of the same thread (and url-less rows of a single-thread contact) to the latest', () => {
    const out = latestReplyPerConversation([
      r('1', 'Jane', 'https://www.linkedin.com/messaging/thread/A/', '2026-01-01'),
      r('2', 'jane ', null, '2026-01-03'),
      r('3', 'Jane', 'https://www.linkedin.com/messaging/thread/A/?mini=true', '2026-01-02'),
      r('4', 'Bob', null, '2026-01-01'),
      r('5', 'Bob', null, '2026-01-02')
    ]);
    expect(out.map(x => x.id)).toEqual(['2', '5']);
  });
});
