import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import cookie from 'cookie';
import { resolveWsUserId } from '../services/wsAuth';
import { JWT_SECRET } from '../routes/auth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';

function makeRequest(opts: { cookieHeader?: string; url?: string }) {
  return {
    headers: opts.cookieHeader ? { cookie: opts.cookieHeader } : {},
    url: opts.url || '/ws'
  };
}

describe('resolveWsUserId', () => {
  it('resolves a userId from a valid session cookie', () => {
    const token = jwt.sign({ userId: 'user-123' }, JWT_SECRET);
    const cookieHeader = cookie.serialize(AUTH_COOKIE_NAME, token);

    expect(resolveWsUserId(makeRequest({ cookieHeader }))).toBe('user-123');
  });

  it('ignores a ?token= query param (tokens in URLs leak into proxy logs and history)', () => {
    const token = jwt.sign({ userId: 'user-456' }, JWT_SECRET);

    expect(resolveWsUserId(makeRequest({ url: `/ws?token=${token}` }))).toBeNull();
  });

  it('uses the cookie even when a query param is also present', () => {
    const cookieToken = jwt.sign({ userId: 'cookie-user' }, JWT_SECRET);
    const queryToken = jwt.sign({ userId: 'query-user' }, JWT_SECRET);
    const cookieHeader = cookie.serialize(AUTH_COOKIE_NAME, cookieToken);

    expect(resolveWsUserId(makeRequest({ cookieHeader, url: `/ws?token=${queryToken}` }))).toBe('cookie-user');
  });

  it('returns null for a garbage cookie value', () => {
    const cookieHeader = cookie.serialize(AUTH_COOKIE_NAME, 'not-a-real-jwt');
    expect(resolveWsUserId(makeRequest({ cookieHeader }))).toBeNull();
  });

  it('returns null for a garbage query token', () => {
    expect(resolveWsUserId(makeRequest({ url: '/ws?token=not-a-real-jwt' }))).toBeNull();
  });

  it('returns null for a token signed with the wrong secret', () => {
    const token = jwt.sign({ userId: 'user-789' }, 'a-completely-different-secret');
    expect(resolveWsUserId(makeRequest({ cookieHeader: cookie.serialize(AUTH_COOKIE_NAME, token) }))).toBeNull();
  });

  it('returns null when neither a cookie nor a query token is present', () => {
    expect(resolveWsUserId(makeRequest({}))).toBeNull();
  });
});
