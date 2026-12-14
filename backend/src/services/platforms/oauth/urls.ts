// Public URLs used by connect flows: where providers send the user back (redirect_uri), and
// where we send the user afterwards (the app's Posts → Platforms tab, never a raw error page).

import type { Request } from 'express';
import { publicBaseUrl } from '../publicMedia';
import { getAllowedOrigins } from '../../corsOrigins';

/** Backend base as the outside world sees it: PUBLIC_BASE_URL, else derived from the request. */
export function backendBase(req: Request): string {
  const configured = publicBaseUrl();
  if (configured) return configured;
  const proxyPrefix = (req as any).proxyPrefix || '';
  const protocol = proxyPrefix ? 'https' : req.protocol;
  return `${protocol}://${req.get('host')}${proxyPrefix}`;
}

/** URL path segment per provider: /api/platforms/oauth/<segment>/callback. */
export const PROVIDER_SEGMENTS = { INSTAGRAM: 'instagram', FACEBOOK: 'facebook', X: 'x' } as const;
export type OAuthPlatform = keyof typeof PROVIDER_SEGMENTS;

export function providerFromSegment(segment: string): OAuthPlatform | null {
  const hit = (Object.entries(PROVIDER_SEGMENTS) as [OAuthPlatform, string][]).find(([, s]) => s === segment.toLowerCase());
  return hit ? hit[0] : null;
}

export function callbackUrl(base: string, platform: OAuthPlatform): string {
  return `${base.replace(/\/+$/, '')}/api/platforms/oauth/${PROVIDER_SEGMENTS[platform]}/callback`;
}

/** The web app's URL (Vite base /linkedin/). FRONTEND_APP_URL overrides; else first allowed origin. */
export function frontendAppUrl(): string {
  const explicit = (process.env.FRONTEND_APP_URL || '').trim();
  if (/^https?:\/\//i.test(explicit)) return explicit.endsWith('/') ? explicit : `${explicit}/`;
  const origin = getAllowedOrigins()[0] || 'http://localhost:5173';
  return `${origin.replace(/\/+$/, '')}/linkedin/`;
}

export type ConnectErrorCode =
  | 'not_configured' | 'denied' | 'expired_state' | 'signed_out' | 'no_pages' | 'not_business' | 'no_instagram' | 'token_failed' | 'unknown_platform';

/**
 * Back to Posts → Platforms with the outcome, e.g.
 *   …/linkedin/#content?platforms=connected&p=INSTAGRAM&count=1
 *   …/linkedin/#content?platforms=error&p=X&error=denied
 */
export function connectResultUrl(platform: string, outcome: { count: number } | { error: ConnectErrorCode }): string {
  const params = new URLSearchParams({ platforms: 'error' in outcome ? 'error' : 'connected', p: platform });
  if ('error' in outcome) params.set('error', outcome.error); else params.set('count', String(outcome.count));
  return `${frontendAppUrl()}#content?${params.toString()}`;
}
