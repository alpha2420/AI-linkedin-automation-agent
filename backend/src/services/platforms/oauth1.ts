// OAuth 1.0a request signing (HMAC-SHA1) for the X API. Small local helper instead of a new
// dependency. Verified against the published Twitter/X signing example in the tests.

import { createHmac, randomBytes } from 'crypto';

export interface OAuth1Keys { consumerKey: string; consumerSecret: string; token: string; tokenSecret: string }

/** RFC 3986 percent-encoding (stricter than encodeURIComponent). */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Signature for one request. `params` = query parameters plus form-encoded body parameters
 * (JSON and multipart bodies are not signed), excluding the oauth_* values which are added here.
 */
export function oauth1Signature(method: string, url: string, params: Record<string, string>, oauth: Record<string, string>, consumerSecret: string, tokenSecret: string): string {
  const parsed = new URL(url);
  const all: Array<[string, string]> = [];
  parsed.searchParams.forEach((v, k) => all.push([k, v]));
  for (const [k, v] of Object.entries(params)) all.push([k, v]);
  for (const [k, v] of Object.entries(oauth)) all.push([k, v]);
  const normalized = all
    .map(([k, v]) => [percentEncode(k), percentEncode(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const baseUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  const base = [method.toUpperCase(), percentEncode(baseUrl), percentEncode(normalized)].join('&');
  const signingKey = `${percentEncode(consumerSecret)}&${percentEncode(tokenSecret)}`;
  return createHmac('sha1', signingKey).update(base).digest('base64');
}

/** Full "Authorization: OAuth …" header value. nonce/timestamp are injectable for tests. */
export function oauth1Header(
  method: string,
  url: string,
  keys: OAuth1Keys,
  params: Record<string, string> = {},
  fixed: { nonce?: string; timestamp?: string } = {},
): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: keys.consumerKey,
    oauth_nonce: fixed.nonce ?? randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: fixed.timestamp ?? String(Math.floor(Date.now() / 1000)),
    oauth_token: keys.token,
    oauth_version: '1.0',
  };
  const signature = oauth1Signature(method, url, params, oauth, keys.consumerSecret, keys.tokenSecret);
  const header = { ...oauth, oauth_signature: signature };
  return 'OAuth ' + Object.keys(header).sort().map((k) => `${percentEncode(k)}="${percentEncode((header as any)[k])}"`).join(', ');
}
