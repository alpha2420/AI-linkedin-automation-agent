// Facebook Pages via Facebook Login. One connection per Page the user picks. A Page token
// obtained from a long-lived user token does not expire (until the user changes their password
// or removes the app), so no refresh is needed.
// If the admin saved a Facebook Login for Business configuration id (extra.facebookConfigId),
// it is sent as config_id instead of scope, as Meta requires for Business-type apps.

import { requestJson, type HttpClient } from '../http';
import type { ResolvedApp } from '../platformApps';
import { GRAPH_VERSION } from '../adapters/facebook';
import { ConnectFlowError, type AuthorizeParams, type ConnectionDraft, type ExchangeParams, type OAuthProvider } from './types';

const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const FB_SCOPES = ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement'];

interface PageRow { id: string; name?: string; access_token?: string; tasks?: string[] }

export function createFacebookOAuth(http: HttpClient): OAuthProvider {
  return {
    platform: 'FACEBOOK',
    app: 'META',
    usesPkce: false,

    authorizeUrl(app: ResolvedApp, { redirectUri, state }: AuthorizeParams): string {
      const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, state, response_type: 'code' });
      if (app.extra.facebookConfigId) q.set('config_id', app.extra.facebookConfigId);
      else q.set('scope', FB_SCOPES.join(','));
      return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${q.toString()}`;
    },

    async exchange(app: ResolvedApp, { code, redirectUri }: ExchangeParams): Promise<ConnectionDraft[]> {
      const fail = (e: any, fallback: string) => { throw new ConnectFlowError('token_failed', e?.message || fallback); };
      const short = await requestJson<{ access_token: string }>(http,
        `${GRAPH}/oauth/access_token?${new URLSearchParams({ client_id: app.clientId, client_secret: app.secret, redirect_uri: redirectUri, code })}`,
        { method: 'GET' }, 'Facebook sign-in').catch((e) => fail(e, 'Facebook did not accept the sign-in.')) as { access_token: string };
      const long = await requestJson<{ access_token: string }>(http,
        `${GRAPH}/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: app.clientId, client_secret: app.secret, fb_exchange_token: short.access_token })}`,
        { method: 'GET' }, 'Facebook long-lived token').catch((e) => fail(e, 'Could not get a long-lived Facebook token.')) as { access_token: string };

      const pages: PageRow[] = [];
      let next: string | null = `${GRAPH}/me/accounts?${new URLSearchParams({ fields: 'id,name,access_token,tasks', limit: '100', access_token: long.access_token })}`;
      for (let i = 0; next && i < 5; i++) {
        const page: { data?: PageRow[]; paging?: { next?: string } } = await requestJson(http, next, { method: 'GET' }, 'Facebook Pages').catch((e) => fail(e, 'Could not list your Facebook Pages.'));
        pages.push(...(page.data || []));
        next = page.paging?.next && page.paging.next.startsWith('https://graph.facebook.com/') ? page.paging.next : null;
      }
      // Posting needs a Page token and the CREATE_CONTENT task (absent tasks = older API, allow).
      const usable = pages.filter((p) => p.id && p.access_token && (!p.tasks || p.tasks.includes('CREATE_CONTENT') || p.tasks.includes('MANAGE')));
      if (!usable.length) throw new ConnectFlowError('no_pages', 'No Facebook Page you can post to was shared. You must be an admin of a Page and select it when Facebook asks.');

      return usable.map((p) => ({
        label: p.name || `Page ${p.id}`,
        creds: { pageAccessToken: p.access_token! },
        config: { mode: 'oauth', pageId: p.id },
        identityKey: 'pageId',
      }));
    },
  };
}
