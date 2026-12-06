import cookie from 'cookie';
import { verifySessionToken, isSessionCurrent, SessionClaims } from '../routes/auth';
import { AUTH_COOKIE_NAME } from './authCookies';

/**
 * Resolves the authenticated userId for a raw WebSocket upgrade request. These bypass Express
 * entirely (server.on('upgrade', ...), not app.use(...)), so neither the authenticateToken
 * middleware nor cookie-parser ever runs on them — this duplicates just enough of both to work
 * here. Shared by websocket.ts and vncProxy.ts.
 *
 * Only the browser-native httpOnly session cookie is accepted. A `?token=` query parameter used
 * to be honoured as well, but URLs (including WebSocket URLs) end up in reverse-proxy access logs
 * and browser history, leaking a 7-day bearer token. Same-site WebSocket handshakes carry the
 * SameSite=Lax cookie automatically, so browser clients need no token at all. Token-type
 * checks (session tokens only, HS256 only) are shared with authenticateToken via
 * verifySessionToken.
 */
export function resolveWsUserId(request: any): string | null {
  return resolveWsSession(request)?.userId || null;
}

export function resolveWsSession(request: any): SessionClaims | null {
  const cookieHeader = request.headers?.cookie;
  if (typeof cookieHeader !== 'string' || !cookieHeader) return null;
  const cookieToken = cookie.parse(cookieHeader)[AUTH_COOKIE_NAME];
  return cookieToken ? verifySessionToken(cookieToken) : null;
}

export async function validateWsSession(request: any): Promise<string | null> {
  const session = resolveWsSession(request);
  if (!session) return null;
  return await isSessionCurrent(session) ? session.userId : null;
}
