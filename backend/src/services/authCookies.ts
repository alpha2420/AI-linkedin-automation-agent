import { Response } from 'express';

export const AUTH_COOKIE_NAME = 'li_assistant_session';
/** Holds the administrator's own session while they view the app as another user. */
export const ADMIN_RETURN_COOKIE_NAME = 'li_assistant_admin_return';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// httpOnly so client-side JS (and anything an XSS bug might run) can never read this cookie's
// value — unlike the previous localStorage-token design. SameSite=Lax stops the cookie riding
// along on a cross-site form POST (the classic CSRF vector) while still allowing it on normal
// top-level navigations (the LinkedIn OAuth "Connect" link, WebSocket upgrades) and on same-site
// fetch calls. `secure` is only forced in production because local dev usually runs over plain
// http://localhost, where a Secure cookie would silently never be sent at all.
function cookieOptions(maxAge = SEVEN_DAYS_MS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    maxAge,
    path: '/'
  };
}

export function setAuthCookie(res: Response, token: string): void {
  res.cookie(AUTH_COOKIE_NAME, token, cookieOptions());
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, { ...cookieOptions(), maxAge: undefined });
}

export function setImpersonationCookies(res: Response, impersonationToken: string, adminToken: string, impersonationMaxAgeMs: number): void {
  res.cookie(AUTH_COOKIE_NAME, impersonationToken, cookieOptions(impersonationMaxAgeMs));
  res.cookie(ADMIN_RETURN_COOKIE_NAME, adminToken, cookieOptions());
}

export function clearAdminReturnCookie(res: Response): void {
  res.clearCookie(ADMIN_RETURN_COOKIE_NAME, { ...cookieOptions(), maxAge: undefined });
}
