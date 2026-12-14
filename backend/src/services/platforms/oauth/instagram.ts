// Connect Instagram, in the two ways Meta offers without a Facebook Page:
// - Unified Login (new apps): the Meta app + a configuration ID; the person logs in with Instagram
//   or Facebook and picks a business portfolio. See unifiedLogin() below.
// - Instagram Login (older apps): the Instagram app ID + secret.
//
// Instagram API with Instagram Login (Business Login for Instagram). No Facebook Page needed;
// the account must be Professional (Business or Creator).
// Docs: developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login

import { requestJson, formBody, type HttpClient } from '../http';
import type { ResolvedApp } from '../platformApps';
import { ConnectFlowError, EXPIRES_AT, type AuthorizeParams, type ConnectionDraft, type ExchangeParams, type OAuthProvider } from './types';

export const IG_GRAPH_VERSION = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
export const IG_GRAPH = 'https://graph.instagram.com';
export const IG_SCOPES = ['instagram_business_basic', 'instagram_business_content_publish'];

/** Short-lived token response: newer docs wrap it in { data: [ … ] }, older ones are flat. */
function unwrapShortLived(body: any): { access_token?: string; user_id?: string | number; permissions?: string | string[] } {
  if (Array.isArray(body?.data) && body.data[0]) return body.data[0];
  return body || {};
}

/** Unified Login endpoints need a recent Graph version. */
export const IG_UNIFIED_GRAPH = `https://graph.facebook.com/${process.env.INSTAGRAM_UNIFIED_GRAPH_VERSION || 'v27.0'}`;

/**
 * Instagram API with Unified Login. Permissions come from the configuration, never from `scope`.
 * The token belongs to the person's business portfolio and covers every Instagram account they
 * shared, so each account becomes its own connection. It normally never expires.
 * Docs: developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
 */
async function unifiedLogin(http: HttpClient, app: ResolvedApp, { code, redirectUri }: ExchangeParams): Promise<ConnectionDraft[]> {
  const fail = (fallback: string) => (e: any): never => { throw new ConnectFlowError('token_failed', e?.message || fallback); };
  const token = await requestJson<{ access_token?: string; expires_in?: number }>(http,
    `${IG_UNIFIED_GRAPH}/oauth/access_token?${new URLSearchParams({ client_id: app.clientId, client_secret: app.secret, redirect_uri: redirectUri, code })}`,
    { method: 'GET' }, 'Instagram sign-in').catch(fail('Instagram did not accept the sign-in.'));
  if (!token.access_token) throw new ConnectFlowError('token_failed', 'Instagram did not return an access token.');

  const accounts: { id?: string; username?: string }[] = [];
  let next: string | null = `${IG_UNIFIED_GRAPH}/me/assigned_instagram_accounts?${new URLSearchParams({ fields: 'id,username', limit: '100', access_token: token.access_token })}`;
  for (let i = 0; next && i < 5; i++) {
    const page: { data?: { id?: string; username?: string }[]; paging?: { next?: string } } =
      await requestJson<any>(http, next, { method: 'GET' }, 'Instagram accounts').catch(fail('Could not list your Instagram accounts.'));
    accounts.push(...(page.data || []));
    next = page.paging?.next?.startsWith('https://graph.facebook.com/') ? page.paging.next : null;
  }
  const usable = accounts.filter((a) => a.id);
  if (!usable.length) throw new ConnectFlowError('no_instagram', 'No Instagram professional account was shared.');

  const seconds = Number(token.expires_in) || 0;
  return usable.map((a) => ({
    label: a.username ? `@${a.username}` : `Instagram ${a.id}`,
    creds: { accessToken: token.access_token!, ...(seconds > 0 ? { [EXPIRES_AT]: new Date(Date.now() + seconds * 1000).toISOString() } : {}) },
    config: { mode: 'instagram_unified', igUserId: String(a.id), ...(a.username ? { username: a.username } : {}) },
    identityKey: 'igUserId',
  }));
}

export function createInstagramOAuth(http: HttpClient): OAuthProvider {
  return {
    platform: 'INSTAGRAM',
    app: 'INSTAGRAM',
    usesPkce: false,

    authorizeUrl(app: ResolvedApp, { redirectUri, state }: AuthorizeParams): string {
      if (app.extra.unifiedConfigId) {
        // Same parameters as the Login URL Meta generates for the configuration.
        // prompt=login: always offer both Instagram and Facebook, even when signed in to Facebook.
        return `https://www.facebook.com/dialog/oauth?${new URLSearchParams({
          client_id: app.clientId, config_id: app.extra.unifiedConfigId, redirect_uri: redirectUri, response_type: 'code', override_default_response_type: 'true', prompt: 'login', state,
        })}`;
      }
      const q = new URLSearchParams({
        client_id: app.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: IG_SCOPES.join(','),
        state,
      });
      return `https://www.instagram.com/oauth/authorize?${q.toString()}`;
    },

    async exchange(app: ResolvedApp, { code, redirectUri }: ExchangeParams): Promise<ConnectionDraft[]> {
      if (app.extra.unifiedConfigId) return unifiedLogin(http, app, { code, redirectUri });
      const clientId = app.clientId;
      const clientSecret = app.secret;
      let short;
      try {
        short = unwrapShortLived(await requestJson(http, 'https://api.instagram.com/oauth/access_token', {
          method: 'POST',
          body: formBody({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', redirect_uri: redirectUri, code }),
        }, 'Instagram sign-in'));
      } catch (e: any) {
        throw new ConnectFlowError('token_failed', e?.message || 'Instagram did not accept the sign-in.');
      }
      if (!short.access_token) throw new ConnectFlowError('token_failed', 'Instagram did not return an access token.');

      const long = await requestJson<{ access_token: string; expires_in?: number }>(http,
        `${IG_GRAPH}/access_token?${new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: clientSecret, access_token: short.access_token })}`,
        { method: 'GET' }, 'Instagram long-lived token').catch((e: any) => { throw new ConnectFlowError('token_failed', e?.message || 'Could not get a long-lived Instagram token.'); });

      const me = await requestJson<{ user_id?: string | number; id?: string; username?: string; account_type?: string }>(http,
        `${IG_GRAPH}/${IG_GRAPH_VERSION}/me?${new URLSearchParams({ fields: 'user_id,username,account_type', access_token: long.access_token })}`,
        { method: 'GET' }, 'Instagram account').catch((e: any) => { throw new ConnectFlowError('token_failed', e?.message || 'Could not read the Instagram account.'); });

      if (me.account_type && !/BUSINESS|CREATOR|MEDIA_CREATOR/i.test(me.account_type)) {
        throw new ConnectFlowError('not_business', 'This Instagram account is personal. Switch it to a Professional account first.');
      }
      const igUserId = String(me.user_id ?? short.user_id ?? me.id ?? '');
      if (!igUserId) throw new ConnectFlowError('token_failed', 'Instagram did not return the account id.');
      const expiresAt = new Date(Date.now() + (Number(long.expires_in) || 60 * 24 * 3600) * 1000).toISOString();
      return [{
        label: me.username ? `@${me.username}` : `Instagram ${igUserId}`,
        creds: { accessToken: long.access_token, [EXPIRES_AT]: expiresAt },
        config: { mode: 'instagram_login', igUserId, ...(me.username ? { username: me.username } : {}) },
        identityKey: 'igUserId',
      }];
    },
  };
}

/** Renews a long-lived Instagram token (valid ≥ 24h old, not expired) for another 60 days. */
export async function refreshInstagramToken(http: HttpClient, accessToken: string): Promise<{ accessToken: string; expiresAt: string }> {
  const res = await requestJson<{ access_token: string; expires_in?: number }>(http,
    `${IG_GRAPH}/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: accessToken })}`,
    { method: 'GET' }, 'Instagram token refresh');
  return { accessToken: res.access_token, expiresAt: new Date(Date.now() + (Number(res.expires_in) || 60 * 24 * 3600) * 1000).toISOString() };
}
