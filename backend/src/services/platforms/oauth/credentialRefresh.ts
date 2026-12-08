// Keeps OAuth connections usable: returns current credentials for a connection, renewing tokens
// that are about to expire and saving the new ones (encrypted) before anything is published.
// - X (oauth2): access token ~2h; refresh tokens ROTATE, so refreshes of one connection are
//   serialized in-process and the row is re-read under the lock.
// - Instagram (instagram_login): 60-day token; renewed when < 10 days remain (renewal needs a
//   token at least 24h old; a refused early renewal is ignored while the token is still valid).

import prisma from '../../../db';
import { encryptSecret } from '../../secretBox';
import { defaultHttpClient, PlatformError, type HttpClient } from '../http';
import { readCredentials } from '../credentialStore';
import { getPlatformApp } from '../platformApps';
import type { Credentials } from '../types';
import { EXPIRES_AT } from './types';
import { refreshXToken } from './x';
import { refreshInstagramToken } from './instagram';

const X_REFRESH_MARGIN_MS = 2 * 60_000;
const IG_REFRESH_WINDOW_MS = 10 * 24 * 3600_000;

type Row = { id: string; platform: string; secret: string; publicConfig: string };

function modeOf(row: Row): string {
  try { return JSON.parse(row.publicConfig || '{}').mode || ''; } catch { return ''; }
}

const locks = new Map<string, Promise<unknown>>();

/** Runs `fn` after any refresh already running for the same connection (in this process). */
async function serialized<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(id) || Promise.resolve();
  const run = previous.catch(() => undefined).then(fn);
  locks.set(id, run);
  try {
    return await run;
  } finally {
    if (locks.get(id) === run) locks.delete(id);
  }
}

async function save(id: string, creds: Credentials): Promise<void> {
  await prisma.platformConnection.update({ where: { id }, data: { secret: encryptSecret(JSON.stringify(creds), id), status: 'ACTIVE', lastError: null } });
}

async function markBroken(id: string, message: string): Promise<void> {
  try {
    await prisma.platformConnection.update({ where: { id }, data: { status: 'ERROR', lastError: message.slice(0, 500), lastCheckedAt: new Date() } });
  } catch { /* the publish error is reported anyway */ }
}

function expiresAt(creds: Credentials): number {
  const t = Date.parse(creds[EXPIRES_AT] || '');
  return Number.isFinite(t) ? t : Infinity;
}

/** Current credentials for a connection row; refreshes and persists them when needed. */
export async function freshCredentials(row: Row, http: HttpClient = defaultHttpClient, now = () => Date.now()): Promise<Credentials> {
  const mode = modeOf(row);
  if (row.platform === 'X' && mode === 'oauth2') {
    return serialized(row.id, async () => {
      const current = await prisma.platformConnection.findUnique({ where: { id: row.id }, select: { id: true, secret: true } });
      const creds = readCredentials(current || row);
      if (expiresAt(creds) - now() > X_REFRESH_MARGIN_MS) return creds;
      const app = await getPlatformApp('X');
      if (!app) throw new PlatformError('X sign-in is no longer set up on this server. Ask your admin.');
      try {
        const next = await refreshXToken(http, app, creds.refreshToken);
        const updated = { ...creds, accessToken: next.accessToken, refreshToken: next.refreshToken, [EXPIRES_AT]: next.expiresAt };
        await save(row.id, updated);
        return updated;
      } catch (e: any) {
        if (e instanceof PlatformError && !e.retryable) {
          await markBroken(row.id, 'X sign-in expired. Click Reconnect.');
          throw new PlatformError('X sign-in expired. Reconnect X in Posts → Platforms.');
        }
        throw e;
      }
    });
  }
  if (row.platform === 'INSTAGRAM' && mode === 'instagram_login') {
    return serialized(row.id, async () => {
      // Re-read under the lock: a refresh that just finished saved a newer token.
      const current = await prisma.platformConnection.findUnique({ where: { id: row.id }, select: { id: true, secret: true } });
      const creds = readCredentials(current || row);
      const left = expiresAt(creds) - now();
      if (left > IG_REFRESH_WINDOW_MS) return creds;
      try {
        const next = await refreshInstagramToken(http, creds.accessToken);
        const updated = { ...creds, accessToken: next.accessToken, [EXPIRES_AT]: next.expiresAt };
        await save(row.id, updated);
        return updated;
      } catch (e: any) {
        if (left > 0) return creds; // still valid: try again next time
        await markBroken(row.id, 'Instagram sign-in expired. Click Reconnect.');
        throw new PlatformError('Instagram sign-in expired. Reconnect Instagram in Posts → Platforms.');
      }
    });
  }
  return readCredentials(row);
}

/** Background sweep: renew Instagram tokens nearing expiry even when nothing is being posted. */
export async function refreshExpiringConnections(http: HttpClient = defaultHttpClient): Promise<number> {
  const rows = await prisma.platformConnection.findMany({
    where: { platform: 'INSTAGRAM', status: 'ACTIVE', publicConfig: { contains: 'instagram_login' } },
    select: { id: true, platform: true, secret: true, publicConfig: true },
  });
  let refreshed = 0;
  for (const row of rows) {
    try {
      const before = readCredentials(row)[EXPIRES_AT];
      const after = (await freshCredentials(row, http))[EXPIRES_AT];
      if (after !== before) refreshed++;
    } catch (e: any) {
      console.error(`[Platforms] Token refresh for connection ${row.id} failed:`, e?.message || e);
    }
  }
  return refreshed;
}
