// Single source of truth for which browser origins may talk to this API with credentials —
// used by the Express CORS middleware (server.ts) AND by the raw WebSocket upgrade handlers
// (websocket.ts / vncProxy.ts), which bypass Express entirely. Without the latter, any website
// a logged-in user visits could open a cookie-authenticated WebSocket (cross-site WebSocket
// hijacking): browsers attach SameSite=Lax cookies to same-site WS handshakes and CORS never
// applies to WebSockets.
const DEFAULT_DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export function getAllowedOrigins(): string[] {
  return process.env.FRONTEND_ORIGIN
    ? process.env.FRONTEND_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean)
    : ['https://go4database.in', 'https://www.go4database.in', ...DEFAULT_DEV_ORIGINS];
}

/**
 * Returns the cleaned single origin when every comma-separated piece of the header is on the
 * allow-list (some proxies duplicate the header into "a, a"), or null when it is not allowed.
 */
export function matchAllowedOrigin(origin: string): string | null {
  const allowed = getAllowedOrigins();
  const candidates = origin.split(',').map((o) => o.trim());
  return candidates.length > 0 && candidates.every((o) => allowed.includes(o)) ? candidates[0] : null;
}

/**
 * For WebSocket upgrades: a missing Origin is a non-browser client (allowed — it cannot ride a
 * victim's cookies); a present Origin must be on the allow-list.
 */
export function isUpgradeOriginAllowed(originHeader: string | string[] | undefined): boolean {
  if (originHeader === undefined) return true;
  const origin = Array.isArray(originHeader) ? originHeader.join(',') : originHeader;
  if (!origin.trim()) return true;
  return matchAllowedOrigin(origin) !== null;
}
