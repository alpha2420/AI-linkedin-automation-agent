// Platform apps: the one OAuth app (or shared bot) per platform that an admin sets up once, so
// every user can connect with a button instead of creating developer apps themselves.
// Resolution order: database row (saved from Admin → Platform apps) → environment variables.
// The secret is encrypted with secretBox and never leaves this module in readable form.

import prisma from '../../db';
import { decryptSecret, encryptSecret } from '../secretBox';
import { publicBaseUrl } from './publicMedia';

export const PLATFORM_APP_IDS = ['LINKEDIN', 'META', 'INSTAGRAM', 'X', 'TELEGRAM_BOT'] as const;
export type PlatformAppId = typeof PLATFORM_APP_IDS[number];

export function isPlatformAppId(value: unknown): value is PlatformAppId {
  return typeof value === 'string' && (PLATFORM_APP_IDS as readonly string[]).includes(value);
}

export type AppExtra = Record<string, string>;

export interface ResolvedApp {
  platform: PlatformAppId;
  /** OAuth client id / app id. Telegram's shared bot has none (the token is the secret). */
  clientId: string;
  secret: string;
  extra: AppExtra;
  source: 'db' | 'env';
}

/** Environment fallback per app: [client id var, secret var]. */
const ENV_VARS: Record<PlatformAppId, [string | null, string]> = {
  LINKEDIN: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
  META: ['META_APP_ID', 'META_APP_SECRET'],
  INSTAGRAM: ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET'],
  X: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
  TELEGRAM_BOT: [null, 'TELEGRAM_BOT_TOKEN'],
};

function secretScope(platform: PlatformAppId): string {
  return `platform-app:${platform}`;
}

function parseExtra(raw: string | null | undefined): AppExtra {
  try {
    const value = JSON.parse(raw || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string')) as AppExtra;
  } catch {
    return {};
  }
}

function needsClientId(platform: PlatformAppId): boolean {
  return ENV_VARS[platform][0] !== null;
}

function fromEnv(platform: PlatformAppId): ResolvedApp | null {
  const [idVar, secretVar] = ENV_VARS[platform];
  const clientId = idVar ? (process.env[idVar] || '').trim() : '';
  const secret = (process.env[secretVar] || '').trim();
  if (!secret || (idVar && !clientId)) return null;
  const extra: AppExtra = {};
  if (platform === 'TELEGRAM_BOT' && process.env.TELEGRAM_BOT_USERNAME) extra.botUsername = process.env.TELEGRAM_BOT_USERNAME.trim().replace(/^@/, '');
  if (platform === 'META' && process.env.FACEBOOK_LOGIN_CONFIG_ID) extra.facebookConfigId = process.env.FACEBOOK_LOGIN_CONFIG_ID.trim();
  return { platform, clientId, secret, extra, source: 'env' };
}

/** An Instagram row without its own secret is a Unified Login configuration ID. */
function isUnifiedRow(row: { platform: string; clientId: string | null; secretEnc: string | null } | null | undefined): boolean {
  return row?.platform === 'INSTAGRAM' && !row.secretEnc && !!row.clientId;
}

/** The usable app for a platform, or null when nobody has set it up yet. */
export async function getPlatformApp(platform: PlatformAppId): Promise<ResolvedApp | null> {
  const row = await prisma.platformApp.findUnique({ where: { platform } });
  if (isUnifiedRow(row)) {
    // Instagram Unified Login signs in with the Meta app itself plus this configuration.
    const meta = await getPlatformApp('META');
    return meta && { platform, clientId: meta.clientId, secret: meta.secret, extra: { ...parseExtra(row!.extra), unifiedConfigId: row!.clientId! }, source: 'db' };
  }
  if (row?.secretEnc) {
    const secret = decryptSecret(row.secretEnc, secretScope(platform));
    const clientId = (row.clientId || '').trim();
    if (secret && (!needsClientId(platform) || clientId)) {
      return { platform, clientId, secret, extra: parseExtra(row.extra), source: 'db' };
    }
    // Unreadable (JWT_SECRET rotated) or incomplete: fall back to the environment, if any.
  }
  return fromEnv(platform);
}

export async function isPlatformAppConfigured(platform: PlatformAppId): Promise<boolean> {
  return (await getPlatformApp(platform)) !== null;
}

export class PlatformAppError extends Error {
  constructor(message: string, public readonly status: number, public readonly field?: string) { super(message); }
}

const CLIENT_ID_MAX = 300;
const SECRET_MAX = 500;

/** Saves (creates or replaces) an app. An empty secret keeps the saved one (edit without re-pasting). */
export async function savePlatformApp(
  platform: PlatformAppId,
  input: { clientId?: unknown; secret?: unknown; extra?: unknown },
  updatedBy: string,
): Promise<void> {
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';
  const secret = typeof input.secret === 'string' ? input.secret.trim() : '';
  if (clientId.length > CLIENT_ID_MAX) throw new PlatformAppError('The client ID is too long.', 400, 'clientId');
  if (secret.length > SECRET_MAX) throw new PlatformAppError('The secret is too long.', 400, 'secret');
  if (needsClientId(platform) && !clientId) throw new PlatformAppError('Paste the client ID (app ID).', 400, 'clientId');

  const existing = await prisma.platformApp.findUnique({ where: { platform } });
  // Instagram: an ID alone is a Unified Login configuration; with a secret it is an (older)
  // Instagram Login app.
  const unified = platform === 'INSTAGRAM' && !secret;
  if (unified) {
    if (!/^\d{5,30}$/.test(clientId)) throw new PlatformAppError('The configuration ID is a number. Copy it from "API setup with Unified login".', 400, 'clientId');
    const meta = await getPlatformApp('META');
    if (!meta) throw new PlatformAppError('Set up the Meta app (Facebook Pages) first. Instagram uses the same app.', 400);
    if (clientId === meta.clientId) throw new PlatformAppError('That is the Meta App ID. Paste the configuration ID from "API setup with Unified login".', 400, 'clientId');
  }
  if (!unified && !secret && !existing?.secretEnc) {
    throw new PlatformAppError(platform === 'TELEGRAM_BOT' ? 'Paste the bot token.' : 'Paste the client secret.', 400, 'secret');
  }
  const extra = input.extra && typeof input.extra === 'object' && !Array.isArray(input.extra)
    ? Object.fromEntries(Object.entries(input.extra as Record<string, unknown>)
      .filter(([k, v]) => /^[a-zA-Z]{1,40}$/.test(k) && typeof v === 'string' && v.length <= 200)
      .map(([k, v]) => [k, (v as string).trim()]))
    : parseExtra(existing?.extra);

  // "Approved for everyone" was granted to the old app, not to a different one.
  if (existing?.clientId && existing.clientId !== clientId) delete extra.openToAll;

  const data = {
    clientId: needsClientId(platform) ? clientId : null,
    ...(secret ? { secretEnc: encryptSecret(secret, secretScope(platform)) } : unified ? { secretEnc: null } : {}),
    extra: JSON.stringify(extra),
    updatedBy,
  };
  await prisma.platformApp.upsert({ where: { platform }, create: { platform, ...data }, update: data });
}

/** Stores non-secret details learned while testing (e.g. the Telegram bot's @username). */
export async function mergePlatformAppExtra(platform: PlatformAppId, patch: AppExtra): Promise<void> {
  const row = await prisma.platformApp.findUnique({ where: { platform } });
  if (!row) return;
  await prisma.platformApp.update({ where: { platform }, data: { extra: JSON.stringify({ ...parseExtra(row.extra), ...patch }) } });
}

export async function deletePlatformApp(platform: PlatformAppId): Promise<void> {
  await prisma.platformApp.deleteMany({ where: { platform } });
}

/** Where each provider sends the user back; the admin pastes these into the platform's app. */
export function redirectUrisFor(platform: PlatformAppId, base: string): string[] {
  const b = base.replace(/\/+$/, '');
  switch (platform) {
    case 'LINKEDIN': return [`${b}/api/auth/linkedin/callback`];
    case 'META': return [`${b}/api/platforms/oauth/facebook/callback`];
    case 'INSTAGRAM': return [`${b}/api/platforms/oauth/instagram/callback`];
    case 'X': return [`${b}/api/platforms/oauth/x/callback`];
    case 'TELEGRAM_BOT': return [];
  }
}

export interface AdminAppView {
  platform: PlatformAppId;
  configured: boolean;
  source: 'db' | 'env' | null;
  clientIdMasked: string | null;
  redirectUris: string[];
  extra: AppExtra;
  updatedAt: Date | null;
}

function maskClientId(clientId: string): string | null {
  if (!clientId) return null;
  return clientId.length <= 8 ? `••••${clientId.slice(-2)}` : `${clientId.slice(0, 4)}…${clientId.slice(-4)}`;
}

/** Admin list: status of every app, never a secret. `fallbackBase` is used without PUBLIC_BASE_URL. */
export async function listPlatformAppsForAdmin(fallbackBase: string): Promise<AdminAppView[]> {
  const base = publicBaseUrl() || fallbackBase;
  const rows = await prisma.platformApp.findMany();
  const out: AdminAppView[] = [];
  for (const platform of PLATFORM_APP_IDS) {
    const resolved = await getPlatformApp(platform);
    const row = rows.find((r) => r.platform === platform);
    out.push({
      platform,
      configured: resolved !== null,
      source: resolved?.source ?? null,
      clientIdMasked: resolved ? maskClientId(resolved.extra.unifiedConfigId || resolved.clientId) : null,
      redirectUris: redirectUrisFor(platform, base),
      extra: resolved?.extra ?? {},
      updatedAt: row?.updatedAt ?? null,
    });
  }
  return out;
}
