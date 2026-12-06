import { REQUEST_TIMEOUT_MS } from '../shared/constants';
import { getSettings, getToken } from '../shared/storage';
import type {
  AIMemory,
  ApiResult,
  AuthUser,
  CommentSuggestion,
  ConnectionRequest,
  LoginResponse,
  PostGenerateResult,
  SuggestedReply
} from '../shared/types';

/** Thrown internally to distinguish "server said 401" from every other
 *  failure, so callers can react (clear token, notify tabs) without string-
 *  matching an error message. */
class UnauthorizedError extends Error {}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; auth?: boolean } = {}
): Promise<T> {
  const { method = 'GET', body, auth = true } = options;
  const settings = await getSettings();
  const url = `${settings.apiBaseUrl}${path}`;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth) {
    const token = await getToken();
    if (!token) throw new UnauthorizedError('Not signed in.');
    headers['Authorization'] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Request timed out — the backend took too long to respond.');
    }
    throw new Error(
      `Could not reach the backend at ${settings.apiBaseUrl}. Check your connection or the backend URL in Settings.`
    );
  } finally {
    clearTimeout(timeout);
  }

  // Only an authenticated request's 401 means "your token was rejected" — a
  // 403 is a permission/plan refusal for a still-valid session and must show
  // the server's own message rather than signing the user out. Likewise
  // for unauthenticated calls (login/signup) a 401 is a
  // normal request-level failure (e.g. wrong password) and must fall through
  // to the generic error-body parsing below so the backend's actual message
  // ("Invalid email or password") reaches the user instead of being
  // overwritten with a misleading "Session expired."
  if (auth && response.status === 401) {
    throw new UnauthorizedError('Session expired — please sign in again.');
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = null;
  }

  if (!response.ok) {
    const message =
      json && typeof json === 'object' && 'error' in json
        ? String((json as { error: unknown }).error)
        : `Request failed (${response.status})`;
    throw new Error(message);
  }

  return json as T;
}

/** Wraps `request()` so every exported call resolves to ApiResult<T> instead
 *  of throwing — the message-router in background/index.ts never needs
 *  try/catch, and content scripts get a plain ok/error object across the
 *  chrome.runtime message boundary. */
async function toApiResult<T>(fn: () => Promise<T>): Promise<ApiResult<T>> {
  try {
    const data = await fn();
    return { ok: true, data };
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return { ok: false, error: err.message, status: 401 };
    }
    return { ok: false, error: err instanceof Error ? err.message : 'Unknown error' };
  }
}

export function login(email: string, password: string): Promise<ApiResult<LoginResponse>> {
  return toApiResult(() =>
    request<LoginResponse>('/api/auth/login', { method: 'POST', body: { email, password }, auth: false })
  );
}

export function getMe(): Promise<ApiResult<AuthUser>> {
  return toApiResult(() => request<AuthUser>('/api/auth/me'));
}

export function getMemory(): Promise<ApiResult<AIMemory>> {
  return toApiResult(() => request<AIMemory>('/api/memory'));
}

export function putMemory(memory: Partial<AIMemory>): Promise<ApiResult<AIMemory>> {
  return toApiResult(() => request<AIMemory>('/api/memory', { method: 'PUT', body: memory }));
}

export function suggestInboxReply(
  senderName: string,
  conversationText: string,
  linkedinUrl?: string
): Promise<ApiResult<SuggestedReply>> {
  return toApiResult(() =>
    request<SuggestedReply>('/api/inbox/suggest', {
      method: 'POST',
      body: { senderName, conversationText, linkedinUrl }
    })
  );
}

export function suggestCommentReply(
  commenterName: string,
  commentText: string,
  postUrl?: string
): Promise<ApiResult<CommentSuggestion>> {
  return toApiResult(() =>
    request<CommentSuggestion>('/api/comments/suggest', {
      method: 'POST',
      body: { commenterName, commentText, postUrl }
    })
  );
}

export function generateConnectionNote(
  name: string,
  title?: string,
  company?: string,
  customCriteria?: string
): Promise<ApiResult<ConnectionRequest>> {
  return toApiResult(() =>
    request<ConnectionRequest>('/api/linkedin/connections/generate', {
      method: 'POST',
      body: { name, title, company, customCriteria }
    })
  );
}

export function generatePost(
  postType: string,
  topic: string,
  extraInstructions?: string
): Promise<ApiResult<PostGenerateResult>> {
  return toApiResult(() =>
    request<PostGenerateResult>('/api/posts/generate', {
      method: 'POST',
      body: { postType, topic, extraInstructions }
    })
  );
}

export { UnauthorizedError };
