// X OAuth 2.0 Authorization Code with PKCE (confidential client: Basic auth on the token call).
// Access tokens last ~2 hours; refresh tokens rotate (each refresh returns a new one to store).
// Docs: docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code

import { requestJson, formBody, type HttpClient } from '../http';
import type { ResolvedApp } from '../platformApps';
import { ConnectFlowError, EXPIRES_AT, type AuthorizeParams, type ConnectionDraft, type ExchangeParams, type OAuthProvider } from './types';

export const X_API = 'https://api.x.com/2';
export const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'];

function basicAuth(app: ResolvedApp): string {
  return `Basic ${Buffer.from(`${encodeURIComponent(app.clientId)}:${encodeURIComponent(app.secret)}`).toString('base64')}`;
}

interface TokenResponse { access_token: string; refresh_token?: string; expires_in?: number; scope?: string }

function expiry(seconds: number | undefined): string {
  return new Date(Date.now() + (Number(seconds) || 7200) * 1000).toISOString();
}

export function createXOAuth(http: HttpClient): OAuthProvider {
  return {
    platform: 'X',
    app: 'X',
    usesPkce: true,

    authorizeUrl(app: ResolvedApp, { redirectUri, state, codeChallenge }: AuthorizeParams): string {
      const q = new URLSearchParams({
        response_type: 'code', client_id: app.clientId, redirect_uri: redirectUri, scope: X_SCOPES.join(' '),
        state, code_challenge: codeChallenge || '', code_challenge_method: 'S256',
      });
      return `https://x.com/i/oauth2/authorize?${q.toString()}`;
    },

    async exchange(app: ResolvedApp, { code, redirectUri, codeVerifier }: ExchangeParams): Promise<ConnectionDraft[]> {
      if (!codeVerifier) throw new ConnectFlowError('expired_state', 'The X sign-in link is incomplete. Start again.');
      const token = await requestJson<TokenResponse>(http, `${X_API}/oauth2/token`, {
        method: 'POST',
        headers: { Authorization: basicAuth(app), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formBody({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier, client_id: app.clientId }),
      }, 'X sign-in').catch((e: any) => { throw new ConnectFlowError('token_failed', e?.message || 'X did not accept the sign-in.'); });
      if (!token.refresh_token) throw new ConnectFlowError('token_failed', 'X did not return a refresh token (the app must request offline.access).');

      const me = await requestJson<{ data?: { id: string; username?: string; name?: string } }>(http, `${X_API}/users/me`,
        { method: 'GET', headers: { Authorization: `Bearer ${token.access_token}` } }, 'X account')
        .catch((e: any) => { throw new ConnectFlowError('token_failed', e?.message || 'Could not read the X account.'); });
      if (!me.data?.id) throw new ConnectFlowError('token_failed', 'X did not return the account id.');

      return [{
        label: me.data.username ? `@${me.data.username}` : me.data.name || 'X account',
        creds: { accessToken: token.access_token, refreshToken: token.refresh_token, [EXPIRES_AT]: expiry(token.expires_in) },
        config: { mode: 'oauth2', userId: me.data.id, ...(me.data.username ? { username: me.data.username } : {}) },
        identityKey: 'userId',
      }];
    },
  };
}

/** Swaps a refresh token for a new access + refresh token pair (the old refresh token stops working). */
export async function refreshXToken(http: HttpClient, app: ResolvedApp, refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresAt: string }> {
  const token = await requestJson<TokenResponse>(http, `${X_API}/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: basicAuth(app), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: app.clientId }),
  }, 'X token refresh');
  return { accessToken: token.access_token, refreshToken: token.refresh_token || refreshToken, expiresAt: expiry(token.expires_in) };
}
