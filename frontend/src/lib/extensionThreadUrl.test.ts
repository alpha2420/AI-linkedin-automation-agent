// Exercises the Chrome extension's pure thread-URL helper (no DOM/chrome APIs), which decides
// whether a message draft gets a send-target URL at all.
import { describe, it, expect } from 'vitest';
import { isThreadPath, normalizeThreadUrl } from '../../../chrome-extension/src/content/thread-url';

describe('extension normalizeThreadUrl', () => {
  it('accepts only LinkedIn /messaging/thread/ URLs and canonicalizes them', () => {
    expect(normalizeThreadUrl('/messaging/thread/2-abc==/?mini=true', 'https://www.linkedin.com/feed/'))
      .toBe('https://www.linkedin.com/messaging/thread/2-abc==/');
    expect(normalizeThreadUrl('https://www.linkedin.com/messaging/thread/X')).toBe('https://www.linkedin.com/messaging/thread/X/');
  });

  it('rejects feed/profile/other-host URLs', () => {
    expect(normalizeThreadUrl('https://www.linkedin.com/feed/')).toBeNull();
    expect(normalizeThreadUrl('https://www.linkedin.com/in/jane/')).toBeNull();
    expect(normalizeThreadUrl('https://evil.example/messaging/thread/X/')).toBeNull();
    expect(normalizeThreadUrl('http://www.linkedin.com/messaging/thread/X/')).toBeNull();
    expect(normalizeThreadUrl(null)).toBeNull();
  });

  it('detects thread pages by pathname', () => {
    expect(isThreadPath('/messaging/thread/abc/')).toBe(true);
    expect(isThreadPath('/messaging/')).toBe(false);
    expect(isThreadPath('/feed/')).toBe(false);
  });
});
