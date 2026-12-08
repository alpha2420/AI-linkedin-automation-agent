import fs from 'fs';
import path from 'path';
import { PROXY_PASSWORD, PROXY_SERVER, PROXY_USERNAME } from './automationConfig';
import { accountDataDir, accountsRootDir } from './dataPaths';

/**
 * Per-account proxy and session reset for the automation browser.
 *
 * A LinkedIn account may have its own proxy (server, username, password). When it has none,
 * the server-wide PROXY_* settings apply, and with neither the browser uses the server's own
 * network. The password is stored encrypted (AES-256-GCM, key derived from JWT_SECRET, bound
 * to the account id) and is never returned by any endpoint.
 */

export interface ProxyCredentials { server: string; username: string; password: string }
export interface StoredProxy { proxyServer?: string | null; proxyUsername?: string | null; proxySecret?: string | null }
export type ProxySource = 'account' | 'server' | 'none';

// The AES-GCM helpers moved to secretBox.ts (also used for platform credentials); re-exported
// so existing imports keep working.
export { encryptSecret, decryptSecret } from './secretBox';
import { decryptSecret } from './secretBox';

const SCHEMES = ['http', 'https', 'socks4', 'socks5'];

/**
 * Accepts "host:port" or "scheme://host:port". Credentials must go in their own fields: a
 * user:pass@ inside the server string would end up in Chromium's command line.
 */
export function normalizeProxyServer(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (!value || value.length > 255) return null;
  const withScheme = /^[a-z0-9]+:\/\//i.test(value) ? value : `http://${value}`;
  let url: URL;
  try { url = new URL(withScheme); } catch { return null; }
  const scheme = url.protocol.replace(':', '').toLowerCase();
  if (!SCHEMES.includes(scheme)) return null;
  if (url.username || url.password) return null;
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) return null;
  if (!url.port || !/^[a-z0-9.-]+$/i.test(url.hostname)) return null;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${scheme}://${url.hostname.toLowerCase()}:${port}`;
}

export function parseProxyInput(body: any): { server: string; username: string; password?: string } | { error: string } {
  const server = normalizeProxyServer(body?.server);
  if (!server) return { error: 'Enter the proxy as host:port, for example 123.45.67.89:8000 (http, https, socks4 or socks5). Put the username and password in their own fields.' };
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  if (username.length > 255) return { error: 'The proxy username is too long.' };
  const password = typeof body?.password === 'string' ? body.password : undefined;
  if (password !== undefined && password.length > 512) return { error: 'The proxy password is too long.' };
  if (/^socks/.test(server) && username) return { error: 'Chrome cannot sign in to SOCKS proxies with a username and password. Use an http proxy, or a SOCKS proxy that allows your server’s IP.' };
  return { server, username, ...(password !== undefined ? { password } : {}) };
}

/** The proxy the browser should use for this account: its own, else the server's, else none. */
export function resolveProxy(account: StoredProxy & { id: string }): (ProxyCredentials & { source: ProxySource }) | null {
  if (account.proxyServer) {
    const password = account.proxySecret ? decryptSecret(account.proxySecret, account.id) ?? '' : '';
    return { server: account.proxyServer, username: account.proxyUsername || '', password, source: 'account' };
  }
  if (PROXY_SERVER) return { server: PROXY_SERVER, username: PROXY_USERNAME, password: PROXY_PASSWORD, source: 'server' };
  return null;
}

/** Safe-to-show description: never the password. */
export function describeProxy(account: StoredProxy & { id: string }) {
  if (account.proxyServer) {
    return {
      source: 'account' as ProxySource,
      server: account.proxyServer,
      username: account.proxyUsername || '',
      hasPassword: !!account.proxySecret,
      passwordReadable: !account.proxySecret || decryptSecret(account.proxySecret, account.id) !== null,
    };
  }
  return { source: (PROXY_SERVER ? 'server' : 'none') as ProxySource, server: null, username: '', hasPassword: false, passwordReadable: true };
}

/**
 * Deletes this account's saved browser profile (cookies, local storage, cache), so the next
 * browser start is a clean, signed-out Chromium. The browser must already be closed. Refuses
 * any path that is not exactly <accounts root>/<accountId>.
 */
export function deleteAccountProfile(accountId: string): boolean {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(accountId)) throw new Error('Refusing to clear a profile for an invalid account id.');
  const root = path.resolve(accountsRootDir());
  const dir = path.resolve(accountDataDir(accountId));
  if (path.dirname(dir) !== root || path.basename(dir) !== accountId) throw new Error('Refusing to clear a profile outside the accounts folder.');
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}
