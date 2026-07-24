import type {
  AIMemory,
  ApiResult,
  AuthUser,
  CommentSuggestion,
  ConnectionRequest,
  LoginResponse,
  PostGenerateResult,
  SuggestedReply
} from './types';
import type { Settings } from './storage';

/** Every message the content script / popup / options page can send to the
 *  background service worker. The background owns all network I/O (see
 *  background/api-client.ts) — content scripts never call fetch() directly. */
export type ExtensionMessage =
  | { type: 'LOGIN'; email: string; password: string }
  | { type: 'LOGOUT' }
  | { type: 'GET_SESSION' }
  | { type: 'GET_MEMORY' }
  | { type: 'PUT_MEMORY'; memory: Partial<AIMemory> }
  | { type: 'SUGGEST_INBOX_REPLY'; senderName: string; conversationText: string; linkedinUrl?: string }
  | { type: 'SUGGEST_COMMENT_REPLY'; commenterName: string; commentText: string; postUrl?: string }
  | { type: 'GENERATE_CONNECTION_NOTE'; name: string; title?: string; company?: string; customCriteria?: string }
  | { type: 'GENERATE_POST'; postType: string; topic: string; extraInstructions?: string }
  | { type: 'GET_SETTINGS' }
  | { type: 'SET_SETTINGS'; settings: Settings };

/** Broadcasts the background sends unprompted (session expiry, sign-out) to
 *  every open LinkedIn tab's content script and to the popup if open. */
export type ExtensionBroadcast = { type: 'SESSION_EXPIRED' } | { type: 'SIGNED_OUT' };

/** Shared by content scripts, popup, and options page — all three only ever
 *  talk to the backend through the background service worker. Never throws:
 *  a dropped/invalidated extension context (e.g. reloaded mid-session) comes
 *  back as a normal ApiResult error instead of an uncaught exception. */
export async function sendMessage<T>(message: ExtensionMessage): Promise<ApiResult<T>> {
  try {
    return (await chrome.runtime.sendMessage(message)) as ApiResult<T>;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Extension unavailable — try reloading the page.'
    };
  }
}

export interface MessageResponseMap {
  LOGIN: LoginResponse;
  LOGOUT: { success: true };
  GET_SESSION: { token: string | null; user: AuthUser | null };
  GET_MEMORY: AIMemory;
  PUT_MEMORY: AIMemory;
  SUGGEST_INBOX_REPLY: SuggestedReply;
  SUGGEST_COMMENT_REPLY: CommentSuggestion;
  GENERATE_CONNECTION_NOTE: ConnectionRequest;
  GENERATE_POST: PostGenerateResult;
  GET_SETTINGS: Settings;
  SET_SETTINGS: { success: true };
}
