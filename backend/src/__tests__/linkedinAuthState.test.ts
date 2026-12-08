import { describe, it, expect, vi, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';
// No LinkedIn app saved (resolver returns null) — and no database needed.
vi.mock('../services/platforms/platformApps', () => ({ getPlatformApp: async () => null }));
import linkedinAuthRouter, { signOAuthState, verifyOAuthState } from '../routes/linkedinAuth';

/** Runs the router for a GET and captures where it redirects (or what it sends). */
function runRoute(req: any): Promise<{ status: number; text: string; location: string }> {
  return new Promise((resolve) => {
    const result = { status: 200, text: '', location: '' };
    const response = {
      status(code: number) { result.status = code; return this; },
      send(value: string) { result.text = value; resolve(result); return this; },
      redirect(url: string) { result.status = 302; result.location = url; resolve(result); return this; },
    };
    (linkedinAuthRouter as any).handle({ method: 'GET', ...req }, response as any, () => resolve({ status: 404, text: '', location: '' }));
  });
}
import { JWT_SECRET } from '../routes/auth';

// Guards the OAuth CSRF/account-hijack fix: `state` must be a signed, purpose-scoped JWT that
// only this server could have minted, not the raw userId a caller could otherwise forge.
describe('OAuth state signing (routes/linkedinAuth.ts)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('round-trips a validly-signed state back to the correct userId', () => {
    const state = signOAuthState('user-abc');
    expect(verifyOAuthState(state)).toBe('user-abc');
  });

  it('rejects a state signed with the wrong secret (the old raw-userId attack, generalized)', () => {
    const forged = jwt.sign({ userId: 'victim-user', purpose: 'linkedin_oauth_state' }, 'attacker-secret');
    expect(() => verifyOAuthState(forged)).toThrow();
  });

  it('rejects a raw, unsigned userId string outright (the exact previously-exploitable shape)', () => {
    expect(() => verifyOAuthState('victim-user-id')).toThrow();
  });

  it('rejects a state token without the linkedin_oauth_state purpose claim, even if validly signed', () => {
    // Same secret, same signer — but minted for a different purpose (e.g. a session token),
    // proving the purpose check isn't just checking the signature.
    const wrongPurpose = jwt.sign({ userId: 'user-abc', purpose: 'something_else' }, JWT_SECRET);
    expect(() => verifyOAuthState(wrongPurpose)).toThrow();
  });

  it('rejects an expired state', () => {
    const expired = jwt.sign({ userId: 'user-abc', purpose: 'linkedin_oauth_state' }, JWT_SECRET, { expiresIn: -10 });
    expect(() => verifyOAuthState(expired)).toThrow();
  });

  it('rejects a mock authorization code in production (back to the app, never connected)', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const result = await runRoute({ url: '/auth/linkedin/callback', query: { code: 'mock_authorization_code', state: signOAuthState('user-abc') } });
      expect(result.status).toBe(302);
      expect(result.location).toContain('platforms=error');
      expect(result.location).toContain('p=LINKEDIN');
      expect(result.location).toContain('error=not_configured');
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it('does not reflect LinkedIn callback error text anywhere (redirects with a fixed code)', async () => {
    const result = await runRoute({ url: '/auth/linkedin/callback', query: { error: 'access_denied', error_description: '<script>alert(1)</script>' } });
    expect(result.status).toBe(302);
    expect(result.location).toContain('error=denied');
    expect(result.location).not.toContain('script');
  });
});
