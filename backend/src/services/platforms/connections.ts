// Saved platform connections: create (only after a successful live test), re-test, list, delete.
// Secrets are encrypted with secretBox and never leave this module in readable form.

import { randomUUID } from 'crypto';
import prisma from '../../db';
import { encryptSecret } from '../secretBox';
import { freshCredentials } from './oauth/credentialRefresh';
import { checkBotCanPost, normalizeTelegramChat } from './adapters/telegram';
import { getPlatformApp } from './platformApps';
import { codeSeenInChat, telegramVerifyCode } from './telegramOwnership';
import { defaultHttpClient, type HttpClient } from './http';
import type { ConnectionDraft } from './oauth/types';
import { getPublisher } from './registry';
import { refreshPostStatus } from './targetStore';
import type { Credentials, PlatformId, PublicConfig, PlatformPublisher } from './types';

export interface PublicConnection {
  id: string;
  platform: string;
  label: string;
  secretHint: string;
  status: string;
  lastError: string | null;
  lastCheckedAt: Date | null;
  config: PublicConfig;
}

type ConnectionRow = {
  id: string; platform: string; label: string; publicConfig: string; secret: string; secretHint: string;
  status: string; lastError: string | null; lastCheckedAt: Date | null;
};

function parseConfig(raw: string): PublicConfig {
  try {
    const value = JSON.parse(raw || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** The client-safe view of a connection: no secret, only a masked hint. */
export function toPublicConnection(row: ConnectionRow): PublicConnection {
  return {
    id: row.id, platform: row.platform, label: row.label, secretHint: row.secretHint, status: row.status,
    lastError: row.lastError, lastCheckedAt: row.lastCheckedAt, config: parseConfig(row.publicConfig),
  };
}

export function maskHint(secret: string): string {
  const tail = secret.trim().slice(-4);
  return tail ? `••••${tail}` : '••••';
}

/** Splits submitted fields into secrets and public config using the adapter's field list. */
export function splitFields(publisher: PlatformPublisher, fields: Record<string, unknown>): { creds: Credentials; config: PublicConfig } {
  const creds: Credentials = {};
  const config: PublicConfig = {};
  for (const field of publisher.credentialFields) {
    const value = typeof fields[field.key] === 'string' ? (fields[field.key] as string).trim().slice(0, 2000) : '';
    if (field.secret) creds[field.key] = value; else config[field.key] = value;
  }
  return { creds, config };
}

export class ConnectionError extends Error {
  constructor(message: string, public readonly status: number, public readonly field?: string) { super(message); }
}

export async function createConnection(userId: string, platform: PlatformId, fields: Record<string, unknown>): Promise<PublicConnection> {
  if (platform === 'LINKEDIN') throw new ConnectionError('LinkedIn connects through "Connect LinkedIn" in Settings.', 400);
  const publisher = getPublisher(platform);
  const { creds, config } = splitFields(publisher, fields);
  const missing = publisher.credentialFields.find((f) => !(f.secret ? creds[f.key] : config[f.key]));
  if (missing) throw new ConnectionError(`${missing.label} is required.`, 400, missing.key);

  const result = await publisher.test(creds, config);
  if (!result.ok) throw new ConnectionError(result.error, 400, result.field);

  const id = randomUUID();
  const mainSecretField = publisher.credentialFields.find((f) => f.secret);
  const row = await prisma.platformConnection.create({
    data: {
      id,
      userId,
      platform,
      label: result.label.slice(0, 200),
      publicConfig: JSON.stringify({ ...config, ...(result.config || {}) }),
      secret: encryptSecret(JSON.stringify(creds), id),
      secretHint: maskHint(mainSecretField ? creds[mainSecretField.key] : ''),
      status: 'ACTIVE',
      lastCheckedAt: new Date(),
    },
  });
  return toPublicConnection(row);
}

export { readCredentials } from './credentialStore';

export async function testConnection(userId: string, id: string): Promise<{ ok: true; label: string } | { ok: false; error: string; field?: string }> {
  const row = await prisma.platformConnection.findFirst({ where: { id, userId } });
  if (!row) throw new ConnectionError('Connection not found', 404);
  let result;
  try {
    result = await getPublisher(row.platform as PlatformId).test(await freshCredentials(row), parseConfig(row.publicConfig));
  } catch (error: any) {
    result = { ok: false as const, error: error?.message || 'Could not test this connection.' };
  }
  await prisma.platformConnection.update({
    where: { id },
    data: result.ok
      ? { status: 'ACTIVE', lastError: null, lastCheckedAt: new Date(), label: result.label.slice(0, 200) }
      : { status: 'ERROR', lastError: result.error.slice(0, 500), lastCheckedAt: new Date() },
  });
  return result.ok ? { ok: true, label: result.label } : { ok: false, error: result.error, ...(result.field ? { field: result.field } : {}) };
}

export async function listConnections(userId: string): Promise<PublicConnection[]> {
  const rows = await prisma.platformConnection.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  return rows.map(toPublicConnection);
}

/** Deletes a connection; its not-yet-sent targets become CANCELLED ("Connection removed"). */
export async function deleteConnection(userId: string, id: string): Promise<{ deleted: true; cancelledTargets: number }> {
  const row = await prisma.platformConnection.findFirst({ where: { id, userId }, select: { id: true } });
  if (!row) throw new ConnectionError('Connection not found', 404);
  const affected = await prisma.postTarget.findMany({
    where: { connectionId: id, status: { in: ['DRAFT', 'SCHEDULED'] } },
    select: { postId: true },
  });
  const cancelled = await prisma.postTarget.updateMany({
    where: { connectionId: id, status: { in: ['DRAFT', 'SCHEDULED'] } },
    data: { status: 'CANCELLED', lastError: 'Connection removed', nextAttemptAt: null },
  });
  await prisma.platformConnection.delete({ where: { id } });
  for (const postId of new Set(affected.map((t) => t.postId))) await refreshPostStatus(postId);
  return { deleted: true, cancelledTargets: cancelled.count };
}

/**
 * Saves connections from an OAuth sign-in. An account the user already connected (same platform
 * and same identity, e.g. the same Page id) gets its tokens replaced instead of a duplicate row.
 */
export async function saveOAuthConnections(userId: string, platform: PlatformId, drafts: ConnectionDraft[]): Promise<PublicConnection[]> {
  const existing = await prisma.platformConnection.findMany({ where: { userId, platform } });
  const saved: PublicConnection[] = [];
  for (const draft of drafts) {
    const identity = draft.config[draft.identityKey];
    const match = identity ? existing.find((row) => parseConfig(row.publicConfig)[draft.identityKey] === identity) : undefined;
    const mainSecret = draft.creds.accessToken || draft.creds.pageAccessToken || '';
    if (match) {
      const row = await prisma.platformConnection.update({
        where: { id: match.id },
        data: {
          label: draft.label.slice(0, 200), publicConfig: JSON.stringify(draft.config),
          secret: encryptSecret(JSON.stringify(draft.creds), match.id), secretHint: maskHint(mainSecret),
          status: 'ACTIVE', lastError: null, lastCheckedAt: new Date(),
        },
      });
      saved.push(toPublicConnection(row));
      continue;
    }
    const id = randomUUID();
    const row = await prisma.platformConnection.create({
      data: {
        id, userId, platform, label: draft.label.slice(0, 200), publicConfig: JSON.stringify(draft.config),
        secret: encryptSecret(JSON.stringify(draft.creds), id), secretHint: maskHint(mainSecret),
        status: 'ACTIVE', lastCheckedAt: new Date(),
      },
    });
    saved.push(toPublicConnection(row));
  }
  return saved;
}

/**
 * "Use our bot": the user added the admin's shared bot to their channel and typed the channel.
 * Checks the bot can really post there, then saves a connection with no per-user secret.
 */
export async function createSharedTelegramConnection(userId: string, chatInput: unknown, http: HttpClient = defaultHttpClient): Promise<PublicConnection> {
  const app = await getPlatformApp('TELEGRAM_BOT');
  if (!app) throw new ConnectionError('The shared Telegram bot is not set up yet. Use your own bot, or ask your admin.', 409);
  const normalized = normalizeTelegramChat(typeof chatInput === 'string' ? chatInput : '');
  if ('error' in normalized) throw new ConnectionError(normalized.error, 400, 'chatId');
  const check = await checkBotCanPost(http, app.secret, normalized.chatId);
  if (!check.ok) throw new ConnectionError(check.error, 400, 'chatId');

  const chatId = String(check.chat.id);
  // The shared bot belongs to every customer: prove THIS user controls the chat.
  const code = telegramVerifyCode(userId);
  let seen: boolean;
  try {
    seen = await codeSeenInChat(http, app.secret, chatId, code);
  } catch (e: any) {
    throw new ConnectionError(e?.message || 'Could not read messages from Telegram.', 400, 'chatId');
  }
  if (!seen) {
    throw new ConnectionError(`Post the code ${code} in this ${check.chat.type === 'channel' ? 'channel' : 'group'} first (in a group: /verify@${app.extra.botUsername || 'yourbot'} ${code}), then click Check again. You can delete that message afterwards.`, 400, 'code');
  }
  const config: PublicConfig = { mode: 'shared_bot', chatId, ...(check.chat.username ? { chatUsername: check.chat.username } : {}) };
  const label = (check.chat.title || (check.chat.username ? `@${check.chat.username}` : chatId)).slice(0, 200);
  const existing = (await prisma.platformConnection.findMany({ where: { userId, platform: 'TELEGRAM' } }))
    .find((row) => { const c = parseConfig(row.publicConfig); return c.mode === 'shared_bot' && c.chatId === chatId; });
  if (existing) {
    const row = await prisma.platformConnection.update({ where: { id: existing.id }, data: { label, publicConfig: JSON.stringify(config), status: 'ACTIVE', lastError: null, lastCheckedAt: new Date() } });
    return toPublicConnection(row);
  }
  const id = randomUUID();
  const row = await prisma.platformConnection.create({
    data: {
      id, userId, platform: 'TELEGRAM', label, publicConfig: JSON.stringify(config),
      secret: encryptSecret('{}', id), secretHint: app.extra.botUsername ? `@${app.extra.botUsername}` : 'Shared bot',
      status: 'ACTIVE', lastCheckedAt: new Date(),
    },
  });
  return toPublicConnection(row);
}
