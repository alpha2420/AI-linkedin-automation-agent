// HTTP plumbing shared by the platform adapters. Adapters receive an HttpClient instead of
// calling fetch directly, so tests run them against a fake client with no network.

import fs from 'fs';
import path from 'path';

export type HttpClient = (url: string, init?: RequestInit) => Promise<Response>;

export const defaultHttpClient: HttpClient = (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(120_000) });

/**
 * A failure reported by a platform. `retryable` = worth trying again later (network trouble,
 * rate limit, server error); anything else (bad token, rejected content) fails at once.
 * `field` names the credential field to blame when testing a connection.
 */
export class PlatformError extends Error {
  /** True when the platform says the token is invalid, expired or revoked: the user must reconnect. */
  authExpired = false;
  constructor(message: string, public readonly retryable = false, public readonly field?: string) {
    super(message);
    this.name = 'PlatformError';
  }
}

// Meta (Facebook/Instagram Graph) reports throttling as HTTP 400/403 with these error codes, not
// 429: app/user/page/business-use-case limits. A throttled call was never executed, so it is
// safe to retry later even when it is the call that creates the post.
const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 613]);
export function isMetaRateLimit(body: any): boolean {
  const code = Number(body?.error?.code);
  return META_RATE_LIMIT_CODES.has(code) || (code >= 80000 && code <= 80014);
}

/** Meta code 190 = invalid/expired/revoked token (password changed, app removed, permission revoked). */
export function isAuthFailure(status: number, body: any): boolean {
  return status === 401 || Number(body?.error?.code) === 190;
}

/**
 * Appended to a failure when the post may be live anyway (connection lost or a server error on
 * the call that creates the post, or an interrupted worker). Such a target is never re-sent by
 * an edit, a reschedule or a default "Publish now": only an explicit Retry sends it again.
 */
export const POSSIBLY_LIVE_NOTE = 'It may already be live; check the platform before retrying.';

export function mightAlreadyBeLive(lastError: string | null | undefined): boolean {
  return !!lastError && lastError.includes(POSSIBLY_LIVE_NOTE);
}

export function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Network-level failures (no HTTP response at all) are worth a retry. */
export function isNetworkError(error: unknown): boolean {
  const e = error as any;
  const text = `${e?.name || ''} ${e?.message || ''} ${e?.cause?.code || ''}`;
  return /TypeError|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|TimeoutError|AbortError|socket hang up/i.test(text);
}

/**
 * Retry decision for any error thrown while publishing (adapters, or the legacy LinkedIn core).
 * A lost connection without a PlatformError is NOT retried: the post may already be live, and a
 * duplicate is worse than asking the user to check and press Retry.
 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof PlatformError) return error.retryable;
  // The LinkedIn publisher formats HTTP failures as "... (503): ...".
  return /\((429|5\d\d)\)/.test(String((error as any)?.message || ''));
}

/** Short, safe excerpt of an error body for messages (never echoes request secrets). */
function excerpt(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * Calls the platform and returns parsed JSON. Non-2xx → PlatformError with the platform's own
 * message when it gives one. `describe` names the step for the error ("Telegram sendPhoto").
 */
export interface RequestOptions {
  /**
   * false for the call that actually creates the post: if the connection drops there, the post
   * may be live already, so it must not be retried automatically.
   */
  safeToRetry?: boolean;
}

export async function requestJson<T = any>(http: HttpClient, url: string, init: RequestInit, describe: string, opts: RequestOptions = {}): Promise<T> {
  const safeToRetry = opts.safeToRetry ?? true;
  let response: Response;
  try {
    response = await http(url, init);
  } catch (error: any) {
    throw new PlatformError(safeToRetry
      ? `${describe} could not reach the platform (${error?.message || 'network error'}).`
      : `${describe}: the connection was lost before the platform answered. ${POSSIBLY_LIVE_NOTE}`, safeToRetry);
  }
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!response.ok) {
    const platformMessage = body?.description || body?.error?.message || body?.message || body?.detail || body?.errors?.[0]?.message || body?.title || excerpt(text);
    // A 5xx on the creating call is ambiguous too; only a rate limit (429) is certain to be unposted.
    const rateLimited = response.status === 429 || isMetaRateLimit(body);
    const retry = rateLimited || (safeToRetry && retryableStatus(response.status));
    const ambiguous = !safeToRetry && response.status >= 500;
    const error = new PlatformError(`${describe} failed (${response.status}): ${platformMessage || 'no details'}${ambiguous ? ` ${POSSIBLY_LIVE_NOTE}` : ''}`, retry);
    error.authExpired = !rateLimited && isAuthFailure(response.status, body);
    throw error;
  }
  return body as T;
}

export function jsonInit(method: string, payload: unknown, headers: Record<string, string> = {}): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) };
}

export function formBody(fields: Record<string, string>): URLSearchParams {
  return new URLSearchParams(fields);
}

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.pdf': 'application/pdf',
};

export function mimeFor(filePath: string): string {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

/** Reads a local upload into a Blob for multipart bodies. */
export async function fileBlob(filePath: string): Promise<{ blob: Blob; name: string; bytes: number; type: string }> {
  const data = await fs.promises.readFile(filePath);
  const type = mimeFor(filePath);
  return { blob: new Blob([data], { type }), name: path.basename(filePath), bytes: data.length, type };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
