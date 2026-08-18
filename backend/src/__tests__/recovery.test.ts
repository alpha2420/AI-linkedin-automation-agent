import { describe, it, expect, vi } from 'vitest';
import { isLoggedOutPage } from '../services/linkedin/recovery';

function mockPage(opts: { url?: string; hasLiAt?: boolean; domLooksLoggedOut?: boolean }) {
  return {
    url: () => opts.url ?? 'https://www.linkedin.com/in/someone/',
    cookies: vi.fn().mockResolvedValue(opts.hasLiAt ? [{ name: 'li_at', value: 'x' }] : []),
    evaluate: vi.fn().mockResolvedValue(
      opts.domLooksLoggedOut
        ? { hasGlobalNav: false, hasPasswordField: false, matchedPhrase: 'join linkedin', title: 'LinkedIn Login' }
        : { hasGlobalNav: true, hasPasswordField: false, matchedPhrase: null, title: 'LinkedIn' }
    ),
  };
}

// Reproduces a real production incident: a campaign's recovery flow reloaded a profile page
// after 4 failed click attempts, then falsely declared the session logged out — pausing the
// whole campaign — even though the account was confirmed still logged in seconds later. The
// old check had no cookie signal at all and relied purely on DOM text that can misread a real
// session as logged-out while the page is still mid-render right after a reload/navigation.
describe('isLoggedOutPage (recovery.ts)', () => {
  it('trusts a real li_at cookie even when the DOM still looks logged-out mid-render', async () => {
    expect(await isLoggedOutPage(mockPage({ hasLiAt: true, domLooksLoggedOut: true }))).toBe(false);
  });

  it('still detects a genuine logged-out guest page with no li_at cookie', async () => {
    expect(await isLoggedOutPage(mockPage({ hasLiAt: false, domLooksLoggedOut: true }))).toBe(true);
  });

  it('short-circuits on a definite auth URL regardless of cookies', async () => {
    expect(await isLoggedOutPage(mockPage({ url: 'https://www.linkedin.com/login', hasLiAt: true }))).toBe(true);
  });

  it('reports logged-in when neither the cookie nor DOM signal indicates a logout', async () => {
    expect(await isLoggedOutPage(mockPage({ hasLiAt: true, domLooksLoggedOut: false }))).toBe(false);
  });
});
