// Drives every OAuth connect flow the same way (providers are Strategies):
//   start:    app configured? → signed state (+ PKCE) → provider authorize URL
//   callback: state valid for this provider + same signed-in browser → exchange → save connections

import { defaultHttpClient, type HttpClient } from '../http';
import { getPlatformApp, type ResolvedApp } from '../platformApps';
import { saveOAuthConnections } from '../connections';
import { createInstagramOAuth } from './instagram';
import { createFacebookOAuth } from './facebook';
import { createXOAuth } from './x';
import { codeChallengeS256, createCodeVerifier, signConnectState, verifyConnectState, StateError } from './state';
import { ConnectFlowError, type OAuthProvider } from './types';
import { callbackUrl, type OAuthPlatform } from './urls';

export function buildOAuthProviders(http: HttpClient = defaultHttpClient): Map<OAuthPlatform, OAuthProvider> {
  const providers = [createInstagramOAuth(http), createFacebookOAuth(http), createXOAuth(http)];
  return new Map(providers.map((p) => [p.platform, p]));
}

let providers: Map<OAuthPlatform, OAuthProvider> | null = null;

export function getOAuthProvider(platform: OAuthPlatform): OAuthProvider {
  if (!providers) providers = buildOAuthProviders();
  return providers.get(platform)!;
}

export function setOAuthProvidersForTests(next: Map<OAuthPlatform, OAuthProvider> | null): void {
  providers = next;
}

/**
 * The app a provider signs in with. Instagram Login only accepts the Instagram app ID/secret
 * (shown under the Instagram use case), never the Facebook App ID, so there is no fallback to
 * the Meta app: without a saved Instagram app, Instagram's one-click Connect stays hidden.
 */
export async function appForProvider(provider: OAuthProvider): Promise<ResolvedApp | null> {
  return getPlatformApp(provider.app);
}

export async function isOAuthAvailable(platform: OAuthPlatform): Promise<boolean> {
  return (await appForProvider(getOAuthProvider(platform))) !== null;
}

/** Authorize URL to send the user to. Throws ConnectFlowError('not_configured') when the admin has not set the app up. */
export async function startConnect(userId: string, platform: OAuthPlatform, backendBase: string): Promise<string> {
  const provider = getOAuthProvider(platform);
  const app = await appForProvider(provider);
  if (!app) throw new ConnectFlowError('not_configured', `${platform} sign-in is not set up yet. Ask your admin.`);
  const verifier = provider.usesPkce ? createCodeVerifier() : undefined;
  const state = signConnectState({ userId, provider: platform, ...(verifier ? { verifier } : {}) });
  return provider.authorizeUrl(app, {
    redirectUri: callbackUrl(backendBase, platform),
    state,
    ...(verifier ? { codeChallenge: codeChallengeS256(verifier) } : {}),
  });
}

export interface CallbackQuery { code?: unknown; state?: unknown; error?: unknown }

/**
 * Finishes a sign-in. `sessionUserId` is the user signed in to this browser (session cookie):
 * it must be the user who started the flow, so a leaked callback URL cannot attach someone
 * else's account. Returns how many connections were saved (Facebook: one per Page).
 */
export async function completeConnect(platform: OAuthPlatform, query: CallbackQuery, sessionUserId: string | null, backendBase: string): Promise<{ count: number }> {
  if (typeof query.error === 'string' && query.error) throw new ConnectFlowError('denied', 'The sign-in was cancelled.');
  if (typeof query.state !== 'string' || !query.state) throw new ConnectFlowError('expired_state', 'The sign-in link is incomplete. Start again.');
  let state;
  try {
    state = verifyConnectState(query.state, platform);
  } catch (e) {
    if (e instanceof StateError) throw new ConnectFlowError('expired_state', e.message);
    throw e;
  }
  if (!sessionUserId || sessionUserId !== state.userId) {
    throw new ConnectFlowError('signed_out', 'Sign in to the app in this browser, then connect again.');
  }
  if (typeof query.code !== 'string' || !query.code || query.code.length > 4000) throw new ConnectFlowError('denied', 'The platform did not return an authorization code.');

  const provider = getOAuthProvider(platform);
  const app = await appForProvider(provider);
  if (!app) throw new ConnectFlowError('not_configured', `${platform} sign-in is not set up yet. Ask your admin.`);
  const drafts = await provider.exchange(app, {
    code: query.code,
    redirectUri: callbackUrl(backendBase, platform),
    ...(state.verifier ? { codeVerifier: state.verifier } : {}),
  });
  const saved = await saveOAuthConnections(state.userId, platform, drafts);
  return { count: saved.length };
}
