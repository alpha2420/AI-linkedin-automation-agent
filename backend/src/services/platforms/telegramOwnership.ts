// "Use our bot" is shared by every customer, so "the bot can post in this channel" does not prove
// the PERSON connecting it controls the channel: one customer could type another customer's channel
// (where the shared bot is already an admin) and post there. Before saving a shared-bot connection
// the user posts a personal code in the chat; we only accept the chat once the bot has seen it.
//
// The code is derived from the user id with the server secret (stable, unguessable, no storage).
// Updates are read with getUpdates and kept briefly in memory, because each update is delivered
// once: a code posted for one user must still be findable when a different user's check pulled it.

import { createHash, createHmac } from 'crypto';
import { JWT_SECRET } from '../../routes/auth';
import { requestJson, type HttpClient } from './http';

const API = 'https://api.telegram.org';
const KEEP_MS = 60 * 60_000;
const MAX_KEPT = 2000;

/** The code this user posts in their channel, e.g. "GO4-7KQ2MZ4D". */
export function telegramVerifyCode(userId: string): string {
  const digest = createHmac('sha256', JWT_SECRET).update(`telegram-shared-verify:${userId}`).digest();
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 8; i++) code += alphabet[digest[i] % alphabet.length];
  return `GO4-${code}`;
}

interface Seen { chatId: string; text: string; at: number }
interface BotBuffer { offset: number; seen: Seen[] }
const buffers = new Map<string, BotBuffer>();

function bufferFor(token: string): BotBuffer {
  const key = createHash('sha256').update(token).digest('hex');
  let buffer = buffers.get(key);
  if (!buffer) { buffer = { offset: 0, seen: [] }; buffers.set(key, buffer); }
  return buffer;
}

export function resetTelegramOwnershipForTests(): void {
  buffers.clear();
}

type Update = { update_id: number; message?: Msg; channel_post?: Msg; edited_message?: Msg; edited_channel_post?: Msg };
type Msg = { chat?: { id?: number | string }; text?: string; caption?: string };

/** Pulls new updates for the bot into the short-lived buffer. */
async function pull(http: HttpClient, token: string, now: number): Promise<void> {
  const buffer = bufferFor(token);
  const params = new URLSearchParams({
    timeout: '0',
    allowed_updates: JSON.stringify(['message', 'channel_post', 'edited_message', 'edited_channel_post']),
    ...(buffer.offset ? { offset: String(buffer.offset) } : {}),
  });
  const res = await requestJson<{ ok: boolean; result?: Update[] }>(http, `${API}/bot${token}/getUpdates?${params}`, { method: 'GET' }, 'Telegram getUpdates');
  for (const update of res.result || []) {
    buffer.offset = Math.max(buffer.offset, update.update_id + 1);
    const msg = update.channel_post || update.message || update.edited_channel_post || update.edited_message;
    const chatId = msg?.chat?.id;
    const text = msg?.text || msg?.caption || '';
    if (chatId !== undefined && text) buffer.seen.push({ chatId: String(chatId), text: text.toUpperCase(), at: now });
  }
  buffer.seen = buffer.seen.filter((s) => now - s.at < KEEP_MS).slice(-MAX_KEPT);
}

/**
 * True when `code` was posted in `chatId` within the last hour. Throws a readable Error when
 * Telegram refuses getUpdates (e.g. a webhook is set on the shared bot).
 */
export async function codeSeenInChat(http: HttpClient, token: string, chatId: string, code: string, now = Date.now()): Promise<boolean> {
  try {
    await pull(http, token, now);
  } catch (e: any) {
    throw new Error(/409|webhook/i.test(String(e?.message)) ? 'The shared bot has a webhook set, so it cannot read the code. Ask your admin to remove the webhook.' : 'Could not read messages from Telegram. Try again in a moment.');
  }
  const want = code.toUpperCase();
  return bufferFor(token).seen.some((s) => s.chatId === chatId && s.text.includes(want));
}
