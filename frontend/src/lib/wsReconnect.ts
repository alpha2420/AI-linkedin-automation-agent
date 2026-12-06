/** Close codes after which reconnecting can't help: the server rejected this session or the
 *  request (policy violation / app-level 4401 "session ended" / 4403 "not allowed"). */
const NON_RETRYABLE_CLOSE_CODES = new Set([1008, 4401, 4403]);

/** A failed HTTP upgrade (e.g. 401 at handshake) surfaces in the browser only as code 1006 with
 *  no open event, so give up after this many consecutive attempts that never opened. */
export const MAX_FAILED_CONNECTS = 6;

export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 60_000;

/** Exponential backoff with jitter, capped: ~1s, 2s, 4s ... up to 60s. */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
  return Math.round(exp / 2 + random() * (exp / 2));
}

export function shouldReconnect(closeCode: number, consecutiveFailedConnects: number): boolean {
  if (NON_RETRYABLE_CLOSE_CODES.has(closeCode)) return false;
  return consecutiveFailedConnects < MAX_FAILED_CONNECTS;
}
