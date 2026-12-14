// Telegram: a bot posts into a channel or group it administers (Bot API).
// Two modes: the user's own bot (token pasted, stored encrypted), or the app's shared bot
// (config.mode === 'shared_bot': the admin set up one bot in Admin → Platform apps; users only
// add it to their channel). The shared token is resolved at call time and never stored per user.

import type { Credentials, PlatformPublisher, PublicConfig, PublishInput, PublishResult, TestResult } from '../types';
import { PlatformError, fileBlob, requestJson, jsonInit, type HttpClient } from '../http';

const API = 'https://api.telegram.org';
const TOKEN_PATTERN = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

export type SharedBotTokenResolver = () => Promise<string | null>;

/**
 * Normalizes what a user types for their channel: "@name", "name", "t.me/name",
 * "https://t.me/name", or a numeric id ("-100…"). Returns the Bot API chat_id, or an error.
 */
export function normalizeTelegramChat(input: string): { chatId: string } | { error: string } {
  const raw = (input || '').trim();
  if (!raw) return { error: 'Type your channel, for example @mychannel.' };
  if (/^-?\d{5,20}$/.test(raw)) return { chatId: raw };
  const link = raw.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/(.+)$/i);
  const rest = (link ? link[1] : raw).replace(/^@/, '').split(/[/?#]/)[0];
  if (link && (rest.startsWith('+') || /^joinchat$/i.test(rest))) {
    return { error: 'Private invite links cannot be used. Make the channel public with a @username, or use its numeric id (starts with -100).' };
  }
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(rest)) return { error: 'That is not a valid channel username. It looks like @mychannel (letters, numbers, underscores).' };
  return { chatId: `@${rest}` };
}

interface ChatInfo { id: number; type?: string; title?: string; username?: string; first_name?: string }
interface MemberInfo { status: string; can_post_messages?: boolean }

/**
 * Confirms a bot can post in a chat: it must see the chat; in a channel it must be an admin
 * with "Post messages"; in a group it must be a member that is not restricted.
 */
export async function checkBotCanPost(http: HttpClient, token: string, chatId: string): Promise<{ ok: true; chat: ChatInfo } | { ok: false; error: string; field?: string }> {
  const call = <T>(method: string) => requestJson<{ ok: boolean; result: T }>(http, `${API}/bot${token}/${method}`, { method: 'GET' }, `Telegram ${method.split('?')[0]}`).then((r) => r.result);
  let bot: { id: number; username?: string };
  try {
    bot = await call('getMe');
  } catch (e: any) {
    return { ok: false, field: 'botToken', error: e instanceof PlatformError && !e.retryable ? 'Telegram rejected this bot token.' : e.message };
  }
  let chat: ChatInfo;
  try {
    chat = await call<ChatInfo>(`getChat?chat_id=${encodeURIComponent(chatId)}`);
  } catch {
    return { ok: false, field: 'chatId', error: `The bot${bot.username ? ` @${bot.username}` : ''} cannot see this channel. Check the name, and add the bot to the channel as an admin first.` };
  }
  let member: MemberInfo;
  try {
    member = await call<MemberInfo>(`getChatMember?chat_id=${encodeURIComponent(String(chat.id))}&user_id=${bot.id}`);
  } catch {
    return { ok: false, field: 'chatId', error: 'Could not check the bot\'s rights in this channel. Make the bot an admin and try again.' };
  }
  const isAdmin = member.status === 'administrator' || member.status === 'creator';
  if (chat.type === 'channel') {
    if (!isAdmin) return { ok: false, field: 'chatId', error: `Add${bot.username ? ` @${bot.username}` : ' the bot'} as an admin of the channel (Channel → Administrators → Add admin).` };
    if (member.status === 'administrator' && member.can_post_messages === false) {
      return { ok: false, field: 'chatId', error: 'The bot is an admin but cannot post. Edit its admin rights and turn on "Post messages".' };
    }
  } else if (!isAdmin && member.status !== 'member') {
    return { ok: false, field: 'chatId', error: `Add${bot.username ? ` @${bot.username}` : ' the bot'} to the group (preferably as an admin).` };
  }
  return { ok: true, chat };
}

export function createTelegramPublisher(http: HttpClient, resolveSharedToken: SharedBotTokenResolver = async () => null): PlatformPublisher {
  async function tokenFor(creds: Credentials, config: PublicConfig): Promise<string> {
    if (config.mode !== 'shared_bot') return creds.botToken;
    const token = await resolveSharedToken();
    if (!token) throw new PlatformError('The shared Telegram bot is no longer set up. Ask your admin, or connect your own bot.');
    return token;
  }

  const call = <T = any>(token: string, method: string, init: RequestInit, final = false) =>
    requestJson<{ ok: boolean; result: T }>(http, `${API}/bot${token}/${method}`, init, `Telegram ${method}`, { safeToRetry: !final }).then((r) => r.result);

  return {
    id: 'TELEGRAM',
    name: 'Telegram',
    capabilities: {
      maxChars: 4096, maxCharsWithMedia: 1024, supportsImage: true, supportsVideo: true, requiresMedia: false,
      aspectRatios: ['any'], maxVideoMb: 50, maxImageMb: 10, linkPreview: true,
    },
    credentialFields: [
      { key: 'botToken', label: 'Bot token', secret: true, help: 'Create a bot with @BotFather in Telegram and copy the token it gives you (looks like 123456:ABC-…).' },
      { key: 'chatId', label: 'Channel or chat', secret: false, help: 'Your channel username (e.g. @mychannel) or its numeric chat id. Add the bot to the channel as an admin first.' },
    ],

    async test(creds: Credentials, config: PublicConfig): Promise<TestResult> {
      if (config.mode === 'shared_bot') {
        const shared = await resolveSharedToken();
        if (!shared) return { ok: false, error: 'The shared Telegram bot is no longer set up. Ask your admin, or connect your own bot.' };
        const check = await checkBotCanPost(http, shared, config.chatId || '');
        if (!check.ok) return { ok: false, error: check.error };
        return { ok: true, label: check.chat.title || (check.chat.username ? `@${check.chat.username}` : config.chatId), config: { ...config, ...(check.chat.username ? { chatUsername: check.chat.username } : {}) } };
      }
      const token = (creds.botToken || '').trim();
      const chatId = (config.chatId || '').trim();
      if (!TOKEN_PATTERN.test(token)) return { ok: false, field: 'botToken', error: 'That does not look like a bot token from @BotFather.' };
      if (!chatId) return { ok: false, field: 'chatId', error: 'Enter the channel username (@name) or chat id.' };
      try {
        await call(token, 'getMe', { method: 'GET' });
      } catch (e: any) {
        return { ok: false, field: 'botToken', error: e instanceof PlatformError && !e.retryable ? 'Telegram rejected this bot token.' : e.message };
      }
      try {
        const chat = await call<{ id: number; title?: string; username?: string; first_name?: string }>(token, `getChat?chat_id=${encodeURIComponent(chatId)}`, { method: 'GET' });
        return {
          ok: true,
          label: chat.title || (chat.username ? `@${chat.username}` : chat.first_name || chatId),
          config: { chatId, ...(chat.username ? { chatUsername: chat.username } : {}) },
        };
      } catch (e: any) {
        return { ok: false, field: 'chatId', error: 'The bot cannot see this chat. Check the name and add the bot to the channel as an admin.' };
      }
    },

    async publish(input: PublishInput, creds: Credentials, config: PublicConfig): Promise<PublishResult> {
      const token = await tokenFor(creds, config);
      const chatId = config.chatId;
      let message: { message_id: number };
      const mediaPath = input.mediaType === 'VIDEO' ? input.videoPath : input.mediaType === 'IMAGE' ? input.imagePath : undefined;
      if (input.mediaType === 'IMAGE' && input.imagePaths && input.imagePaths.length > 1) {
        // An album: the text is the first picture's caption, which Telegram shows under the album.
        const form = new FormData();
        form.append('chat_id', chatId);
        form.append('media', JSON.stringify(input.imagePaths.map((_, i) => ({ type: 'photo', media: `attach://photo${i}`, ...(i === 0 && input.text ? { caption: input.text } : {}) }))));
        for (const [i, imagePath] of input.imagePaths.entries()) {
          const file = await fileBlob(imagePath);
          form.append(`photo${i}`, file.blob, file.name);
        }
        [message] = await call<{ message_id: number }[]>(token, 'sendMediaGroup', { method: 'POST', body: form }, true);
      } else if (mediaPath) {
        const file = await fileBlob(mediaPath);
        const form = new FormData();
        form.append('chat_id', chatId);
        if (input.text) form.append('caption', input.text);
        const field = input.mediaType === 'VIDEO' ? 'video' : 'photo';
        form.append(field, file.blob, file.name);
        message = await call(token, input.mediaType === 'VIDEO' ? 'sendVideo' : 'sendPhoto', { method: 'POST', body: form }, true);
      } else {
        message = await call(token, 'sendMessage', jsonInit('POST', { chat_id: chatId, text: input.text }), true);
      }
      const username = config.chatUsername;
      return { externalId: String(message.message_id), url: username ? `https://t.me/${username}/${message.message_id}` : null };
    },
  };
}
