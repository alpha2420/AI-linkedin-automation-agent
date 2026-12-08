import { API_BASE_URL } from '../config';

const REQUEST_TIMEOUT_MS = 40000;

/** Thrown specifically for a 401 so callers can react (bounce to the login screen) without
 *  string-matching an error message — mirrors the chrome-extension's own api-client.ts, which
 *  already gets this right and is the reference this file is modeled on. */
export class UnauthorizedError extends Error {}

/** Any non-2xx response. `data` is the parsed JSON body, so callers can read extra fields
 *  (for example `field` on a validation error) without parsing the message. */
export class ApiError extends Error {
  status: number;
  data: Record<string, unknown> | null;
  constructor(message: string, status: number, data: Record<string, unknown> | null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

/** Registers the app-wide reaction to a rejected session (App wires this to its logout
 *  handler). Returns an unregister function. Only a 401 from an authenticated request triggers
 *  it — a 403 is a permission refusal for a still-valid session, not a reason to log out. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null;
  };
}

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  /** Set false only for endpoints that are meant to work whether or not the caller is logged
   *  in — a 401 from one of those is a normal request-level failure, not "your session died". */
  auth?: boolean;
  signal?: AbortSignal;
  /** Override the default 40-second timeout for heavy endpoints (e.g. PDF upload + AI parsing).
   *  Pass a value in milliseconds — e.g. 180_000 for 3 minutes. */
  timeoutMs?: number;
}

/**
 * Shared fetch wrapper for the whole frontend — replaces 41 files' worth of hand-rolled
 * `fetch(API_BASE_URL + ..., { headers: { Authorization: Bearer ${token} } })`.
 *
 * `credentials: 'include'` is what actually authenticates every call now: the backend issues
 * an httpOnly session cookie on login (see backend/src/services/authCookies.ts) and this sends
 * it automatically — no token needs to be threaded through component props or read from
 * localStorage (which was itself an XSS-exposed token store) anymore.
 *
 * `X-Requested-With` is required by the backend's CSRF defense-in-depth (routes/auth.ts) for
 * any state-changing request authenticated via the cookie — a cross-site <form> POST can't set
 * a custom header, so this is a cheap, real signal that the request actually came from this
 * app's own JS. Harmless to send on GETs too.
 */
export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true, signal, timeoutMs = REQUEST_TIMEOUT_MS } = options;

  const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  // Let an external AbortSignal (e.g. a component unmounting) cancel the request too, without
  // giving up this function's own timeout-based abort.
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort);

  let response: Response;
  try {
    response = await fetch(API_BASE_URL + path, {
      method,
      headers,
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Request timed out — the backend took too long to respond.');
    }
    throw new Error(`Could not reach the backend at ${API_BASE_URL}.`);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  // Only 401 means "this session is no longer valid" (expired, revoked, never existed). A 403
  // (CSRF check, missing permission, plan limit) falls through to the generic error below so the
  // server's own message is shown, and the user stays logged in.
  if (auth && response.status === 401) {
    try {
      unauthorizedHandler?.();
    } catch (err) {
      console.error(err);
    }
    throw new UnauthorizedError('Session expired — please sign in again.');
  }

  let json: unknown = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      json = await response.json();
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    const message =
      json && typeof json === 'object' && 'error' in (json as Record<string, unknown>)
        ? String((json as Record<string, unknown>).error)
        : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, json && typeof json === 'object' ? (json as Record<string, unknown>) : null);
  }

  return json as T;
}
