import { describe, expect, it } from 'vitest';
import { PlatformError, requestJson, type HttpClient } from '../services/platforms/http';

const reply = (status: number, body: unknown): HttpClient => async () => new Response(JSON.stringify(body), { status });

async function failure(http: HttpClient, safeToRetry = true): Promise<PlatformError> {
  try {
    await requestJson(http, 'https://graph.facebook.com/x', { method: 'POST' }, 'Facebook post', { safeToRetry });
  } catch (e) {
    return e as PlatformError;
  }
  throw new Error('expected a failure');
}

describe('Meta Graph errors', () => {
  it('treats Meta throttling (HTTP 400, code 4/17/32/613/80001) as retryable, even on the creating call', async () => {
    for (const code of [4, 17, 32, 613, 80001]) {
      const e = await failure(reply(400, { error: { message: 'Too many calls', code } }), false);
      expect(e.retryable).toBe(true);
      expect(e.authExpired).toBe(false);
    }
  });

  it('flags code 190 (revoked/expired token) as authExpired and not retryable', async () => {
    const e = await failure(reply(400, { error: { message: 'Error validating access token', code: 190 } }));
    expect(e.authExpired).toBe(true);
    expect(e.retryable).toBe(false);
  });

  it('a plain content rejection is neither retryable nor an auth failure', async () => {
    const e = await failure(reply(400, { error: { message: 'Invalid parameter', code: 100 } }), false);
    expect(e.retryable).toBe(false);
    expect(e.authExpired).toBe(false);
  });
});
