import * as api from './api-client';
import * as auth from './auth';
import { getSettings, setSettings } from '../shared/storage';
import type { ExtensionMessage } from '../shared/messages';
import type { ApiResult } from '../shared/types';

/** The service worker can be suspended after ~30s idle and Chrome wakes it
 *  automatically on the next event — so nothing here may rely on in-memory
 *  state surviving between messages. Every handler re-reads from
 *  chrome.storage.local (via shared/storage.ts) fresh, every time. */

async function handleMessage(message: ExtensionMessage): Promise<unknown> {
  switch (message.type) {
    case 'LOGIN':
      return auth.login(message.email, message.password);

    case 'LOGOUT':
      await auth.logout();
      return { ok: true, data: { success: true } } satisfies ApiResult<{ success: true }>;

    case 'GET_SESSION':
      return { ok: true, data: await auth.getSession() };

    case 'GET_MEMORY':
      return withSessionHandling(api.getMemory());

    case 'PUT_MEMORY':
      return withSessionHandling(api.putMemory(message.memory));

    case 'SUGGEST_INBOX_REPLY':
      return withSessionHandling(
        api.suggestInboxReply(message.senderName, message.conversationText, message.linkedinUrl)
      );

    case 'SUGGEST_COMMENT_REPLY':
      return withSessionHandling(
        api.suggestCommentReply(message.commenterName, message.commentText, message.postUrl)
      );

    case 'GENERATE_CONNECTION_NOTE':
      return withSessionHandling(
        api.generateConnectionNote(message.name, message.title, message.company, message.customCriteria)
      );

    case 'GENERATE_POST':
      return withSessionHandling(api.generatePost(message.postType, message.topic, message.extraInstructions));

    case 'GET_SETTINGS':
      return { ok: true, data: await getSettings() };

    case 'SET_SETTINGS': {
      const previous = await getSettings();
      await setSettings(message.settings);
      // A token issued by one backend is never valid against another (different
      // JWT_SECRET, different user IDs) — switching targets mid-session used to
      // leave a stale token in storage that would only fail, confusingly, on the
      // *next* AI request ("Session expired"). Clearing it immediately on switch
      // makes the popup show the login form right away instead.
      if (previous.apiBaseUrl !== message.settings.apiBaseUrl) {
        await auth.logout();
      }
      return { ok: true, data: { success: true } } satisfies ApiResult<{ success: true }>;
    }

    default: {
      const exhaustiveCheck: never = message;
      return { ok: false, error: `Unknown message type: ${JSON.stringify(exhaustiveCheck)}` };
    }
  }
}

/** Any 401 from the backend clears the token and notifies open tabs —
 *  centralized here so every endpoint handler above gets it for free. */
async function withSessionHandling<T>(resultPromise: Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  const result = await resultPromise;
  if (!result.ok && result.status === 401) {
    await auth.handleSessionExpired();
  }
  return result;
}

chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Unknown error' }));
  return true; // keep the message channel open for the async response
});
