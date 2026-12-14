import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../db';
import { AUTH_COOKIE_NAME, ADMIN_RETURN_COOKIE_NAME, setAuthCookie, clearAuthCookie, clearAdminReturnCookie } from '../services/authCookies';
import { isAdminEmail, isReservedAdminEmail } from '../services/adminAccess';
import { authRateLimit, clearLoginFailures, isLoginLockedForEmail, LOGIN_LOCKOUT_RETRY_AFTER_SECONDS, recordLoginFailure } from '../services/authRateLimit';

const router = Router();

// Failing loudly on boot beats silently signing every session's token with a fallback secret
// that's sitting in plaintext in this file's git history — anyone with read access to the repo
// (or this fallback string) could forge a valid session for any user.
if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
  throw new Error('JWT_SECRET must be set in production — refusing to start with the insecure built-in fallback.');
}
export const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-linkedin-assistant-key-13579';

// Middleware to verify JWT token
export interface AuthenticatedRequest extends Request {
  userId?: string;
  /** Set when an administrator is viewing the app as this user ("Log in as user"). */
  impersonatorId?: string;
}

// --- Session tokens --------------------------------------------------------------------------
// Every JWT this server signs uses the same secret (session tokens, the LinkedIn OAuth `state`).
// Session tokens therefore carry an explicit `typ: 'session'` claim, and verification rejects any
// other token type — otherwise a short-lived OAuth state token (which carries a userId) could be
// replayed as a 10-minute session. Tokens issued before this claim existed (no `typ`) are still
// accepted for backward compatibility, but only when they also lack the `purpose`/`aud` claims
// that every non-session token carries. The algorithm is pinned to HS256.
export const SESSION_TOKEN_TYPE = 'session';
const JWT_ALGORITHMS: jwt.Algorithm[] = ['HS256'];

/** Present on a session an administrator opened as another user. */
export interface ImpersonationClaim { adminId: string; adminSessionVersion: number }
export interface SessionClaims { userId: string; sessionVersion: number; imp?: ImpersonationClaim }

export function signSessionToken(user: { id: string; sessionVersion?: number | null }): string {
  return jwt.sign(
    { userId: user.id, sessionVersion: user.sessionVersion ?? 0, typ: SESSION_TOKEN_TYPE },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '7d' }
  );
}

/** How long an administrator's "log in as user" session lasts before it must be reopened. */
export const IMPERSONATION_TTL_SECONDS = 60 * 60;

/**
 * A session for `target` opened by `admin`. It is bound to both accounts' current session
 * versions: the target changing their password, the admin signing out, or either account being
 * disabled ends it, and it expires after an hour regardless.
 */
export function signImpersonationToken(
  target: { id: string; sessionVersion?: number | null },
  admin: { id: string; sessionVersion?: number | null }
): string {
  return jwt.sign(
    {
      userId: target.id,
      sessionVersion: target.sessionVersion ?? 0,
      typ: SESSION_TOKEN_TYPE,
      imp: { adminId: admin.id, adminSessionVersion: admin.sessionVersion ?? 0 }
    },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: IMPERSONATION_TTL_SECONDS }
  );
}

function parseImpersonation(value: unknown): ImpersonationClaim | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') return null;
  const { adminId, adminSessionVersion } = value as Record<string, unknown>;
  if (typeof adminId !== 'string' || !adminId || typeof adminSessionVersion !== 'number') return null;
  return { adminId, adminSessionVersion };
}

/** Signature, expiry and token-type check only (no database lookup). */
export function verifySessionToken(token: string): SessionClaims | null {
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, JWT_SECRET, { algorithms: JWT_ALGORITHMS });
  } catch {
    return null;
  }
  if (!decoded || typeof decoded !== 'object') return null;
  const claims = decoded as Record<string, unknown>;
  if (claims.typ !== undefined) {
    if (claims.typ !== SESSION_TOKEN_TYPE) return null;
  } else if (claims.purpose !== undefined || claims.aud !== undefined || claims.imp !== undefined) {
    return null;
  }
  if (typeof claims.userId !== 'string' || !claims.userId) return null;
  const sessionVersion = claims.sessionVersion ?? 0;
  if (typeof sessionVersion !== 'number') return null;
  const imp = parseImpersonation(claims.imp);
  if (imp === null) return null;
  return imp ? { userId: claims.userId, sessionVersion, imp } : { userId: claims.userId, sessionVersion };
}

/**
 * Database half of session validation, shared by HTTP, WebSocket and OAuth callers: the user
 * exists, is active and the token's session version is current. For an impersonation session
 * the administrator must also still be active, still on ADMIN_EMAILS and still signed in to the
 * same session, and the target must not be an administrator.
 */
export async function isSessionCurrent(claims: SessionClaims): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: claims.userId }, select: { sessionVersion: true, disabledAt: true, email: true, canImpersonate: true } });
  if (!user || user.disabledAt || (user.sessionVersion ?? 0) !== claims.sessionVersion) return false;
  if (!claims.imp) return true;
  if (claims.imp.adminId === claims.userId || isAdminEmail(user.email)) return false;
  const actor = await prisma.user.findUnique({ where: { id: claims.imp.adminId }, select: { sessionVersion: true, disabledAt: true, email: true, canImpersonate: true } });
  if (!actor || actor.disabledAt || (actor.sessionVersion ?? 0) !== claims.imp.adminSessionVersion) return false;
  if (isAdminEmail(actor.email)) return true;
  // A helper (admin-granted "Log in as others"): the permission must still be on, and a
  // helper can never open another helper's account.
  return actor.canImpersonate === true && user.canImpersonate !== true;
}

/** Full check: signature/type plus the user still exists, is active and the session is current. */
export async function validateSessionToken(token: string): Promise<string | null> {
  const claims = verifySessionToken(token);
  if (!claims) return null;
  return await isSessionCurrent(claims) ? claims.userId : null;
}

// Marks a request that authenticateToken already validated, so mounting it at both the app
// level (server.ts, ahead of per-route body parsers and AI limiters) and inside a router does
// not repeat the database lookup.
const AUTHENTICATED = Symbol('authenticatedUserId');

export function authenticateToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if ((req as any)[AUTHENTICATED] && (req as any)[AUTHENTICATED] === req.userId) return next();
  // Three ways a caller can present a token, in priority order:
  // 1. Authorization header — the chrome-extension and n8n/API-style integrations (routes/n8n.ts),
  //    neither of which is a browser session that can carry the cookie below.
  // 2. The httpOnly session cookie — how the web frontend authenticates as of the cookie
  //    migration; set by /login, /signup, /refresh (see authCookies.ts).
  // Tokens are never accepted from the query string (here or in wsAuth.ts for WebSockets):
  // URLs are commonly saved in proxy logs and browser history.
  const authHeader = req.headers['authorization'];
  let token = authHeader && authHeader.split(' ')[1];
  // A literal "undefined"/"null" string (not the JS value — a header actually containing those
  // characters) shows up if a caller interpolates a missing variable into the header string
  // (e.g. `Bearer ${token}` where `token` is unset) rather than omitting the header entirely.
  // Treat it as absent and fall through to the cookie, instead of failing a real session.
  if (token === 'undefined' || token === 'null' || token === '') {
    token = undefined;
  }
  let fromCookie = false;

  if (!token) {
    token = req.cookies?.[AUTH_COOKIE_NAME];
    fromCookie = !!token;
  }

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  // CSRF defense-in-depth, cookie-auth only: a cookie rides along automatically on a
  // cross-site request (that's the whole CSRF problem), but Authorization headers and this
  // custom header cannot be set by a plain cross-site <form> submission — only same-origin
  // JS (i.e. this app's own frontend) can add them. SameSite=Lax on the cookie itself (see
  // authCookies.ts) already blocks the classic cross-site POST case in modern browsers; this
  // is a second, independent layer for state-changing requests in case that's ever misconfigured
  // or the browser is old enough not to enforce SameSite.
  const isStateChanging = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  if (fromCookie && isStateChanging && req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    return res.status(403).json({ error: 'Missing required CSRF header' });
  }

  const claims = verifySessionToken(token);
  if (!claims) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  isSessionCurrent(claims)
    .then((current) => {
      if (!current) {
        return res.status(401).json({ error: 'Session is no longer valid' });
      }
      req.userId = claims.userId;
      if (claims.imp) req.impersonatorId = claims.imp.adminId;
      (req as any)[AUTHENTICATED] = claims.userId;
      next();
    })
    .catch(() => res.status(503).json({ error: 'Session validation is temporarily unavailable' }));
}

// User signup
router.post('/signup', authRateLimit('signup'), async (req: Request, res: Response) => {
  const { email, password, name } = req.body;

  if (typeof email !== 'string' || typeof password !== 'string' || typeof name !== 'string' || !email.trim() || !name.trim()) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  if (password.length < 12) {
    return res.status(400).json({ error: 'Password must have at least 12 characters.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (isReservedAdminEmail(normalizedEmail)) {
    return res.status(403).json({ error: 'This account must be provisioned by an administrator.' });
  }

  try {
    const existingUser = await prisma.user.findFirst({ where: { email: { equals: normalizedEmail, mode: 'insensitive' } }, select: { id: true } });
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists with this email' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        password: hashedPassword,
        name: name.trim(),
        // Proactively seed basic AI Memory for the user
        aiMemory: {
          create: {
            companyName: 'Go4Database',
            industry: 'B2B Data Provider',
            products: 'Business Email Database, Decision Maker Database, Lead Generation',
            targetAudience: 'CEOs, Marketing Managers, Sales Teams, Recruiters',
            preferredCTA: 'Book a Demo',
            preferredTone: 'Helpful and Informative',
            writingStyle: 'Professional, Educational',
            brandVoice: 'Expert and trustworthy advisor',
            goals: 'Building personal brand, Selling services, Lead generation',
            avoidTopics: 'Overly promotional language, Clickbait'
          }
        }
      }
    });

    const token = signSessionToken(user);
    // Sets the httpOnly session cookie for the web frontend AND still returns the token in the
    // body — the chrome-extension and n8n/API-style integrations aren't a browser session and
    // need the copyable token; the web frontend now ignores this field and relies on the cookie.
    setAuthCookie(res, token);
    return res.status(201).json({
      token,
      user: { id: user.id, email: user.email, name: user.name }
    });
  } catch (error) {
    console.error('Signup error:', error);
    return res.status(500).json({ error: 'Internal server error during signup' });
  }
});

// A real bcrypt hash (of a random throwaway string) compared against when the email is unknown
// or the account is disabled, so those responses take as long as a wrong password for a real
// account instead of returning instantly (timing-based account enumeration).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(`dummy-${Math.random()}-${Date.now()}`, 10);

// User login
router.post('/login', authRateLimit('login'), async (req: Request, res: Response) => {
  const { email, password } = req.body;

  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }
  // bcrypt only looks at the first 72 bytes; refuse absurd inputs before hashing.
  if (password.length > 1024 || email.length > 320) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  // Signup stores emails lowercased; match the same normalization (case-insensitively, for any
  // legacy row stored with capitals) so "Alice@Example.com" can log in.
  const normalizedEmail = email.trim().toLowerCase();

  try {
    try {
      if (await isLoginLockedForEmail(normalizedEmail)) {
        res.setHeader('Retry-After', String(LOGIN_LOCKOUT_RETRY_AFTER_SECONDS));
        return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
      }
    } catch {
      return res.status(503).json({ error: 'Authentication is temporarily unavailable.' });
    }

    const user = await prisma.user.findFirst({
      where: { email: { equals: normalizedEmail, mode: 'insensitive' } },
      include: { aiMemory: true },
      orderBy: { createdAt: 'asc' }
    });

    const isValidPassword = await bcrypt.compare(password, user && !user.disabledAt ? user.password : DUMMY_PASSWORD_HASH);
    if (!user || user.disabledAt || !isValidPassword) {
      await recordLoginFailure(normalizedEmail);
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    await clearLoginFailures(normalizedEmail);
    // Best effort: "last sign-in" for the admin user directory never blocks a login.
    void Promise.resolve().then(() => prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })).catch(() => {});

    const token = signSessionToken(user);
    setAuthCookie(res, token);
    clearAdminReturnCookie(res);
    return res.json({
      token,
      user: { id: user.id, email: user.email, name: user.name, aiMemory: user.aiMemory, linkedinConnected: !!user.linkedinAccessToken, linkedinSandbox: !!user.linkedinAccessToken?.startsWith('mock_'), blockedPages: isAdminEmail(user.email) ? [] : (user.blockedPages || []), canImpersonate: !isAdminEmail(user.email) && user.canImpersonate === true }
    });
  } catch (error) {
    console.error('Login error:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Internal server error during login' });
  }
});

// Fetch current user details
router.get('/me', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      select: { id: true, email: true, name: true, aiMemory: true, linkedinAccessToken: true, blockedPages: true, canImpersonate: true }
    });
    const impersonator = req.impersonatorId
      ? await prisma.user.findUnique({ where: { id: req.impersonatorId }, select: { id: true, email: true, name: true } })
      : null;

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Never ship the raw access token to the browser — just tell the client whether
    // LinkedIn posting is connected, and whether it's real or running in sandbox mode
    // (sandbox = no LINKEDIN_CLIENT_ID/SECRET configured server-side, so nothing actually posts).
    const { linkedinAccessToken, blockedPages, canImpersonate, ...safeUser } = user;
    return res.json({
      ...safeUser,
      // Pages an admin turned off for this user (the menu hides them; the API refuses them).
      blockedPages: isAdminEmail(user.email) ? [] : blockedPages,
      linkedinConnected: !!linkedinAccessToken,
      linkedinSandbox: !!linkedinAccessToken?.startsWith('mock_'),
      // An administrator viewing as this user gets the user's view, not admin tools.
      isAdmin: !req.impersonatorId && isAdminEmail(user.email),
      // Admin-granted "Log in as others" (shows the Users page). Also true inside a viewed
      // session so the admin sees the same menu; /api/team refuses to start sessions from there.
      canImpersonate: !isAdminEmail(user.email) && canImpersonate === true,
      impersonatedBy: impersonator ? { ...impersonator, isAdmin: isAdminEmail(impersonator.email) } : null
    });
  } catch (error) {
    console.error('Fetch user error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Refresh JWT Token. Callers that already hold the bearer token (chrome-extension / API
// integrations, via the Authorization header or the legacy `token` body field) get the fresh
// token back in the body. Cookie-only callers (the web frontend) get ONLY the refreshed httpOnly
// cookie: echoing the token into the JSON body would hand it to page JavaScript, defeating the
// point of an httpOnly session cookie (any XSS could exfiltrate a 7-day bearer token).
router.post('/refresh', async (req: Request, res: Response) => {
  const authHeader = req.headers['authorization'];
  let headerToken = typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader) ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
  if (headerToken === 'undefined' || headerToken === 'null') headerToken = '';
  const bodyToken = typeof req.body?.token === 'string' ? req.body.token : '';
  const cookieToken = req.cookies?.[AUTH_COOKIE_NAME];
  const token = headerToken || bodyToken || cookieToken;
  const returnTokenInBody = !!(headerToken || bodyToken);
  if (!token) {
    return res.status(400).json({ error: 'Token is required' });
  }

  const decoded = verifySessionToken(token);
  if (!decoded) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  try {
    if (decoded.imp) {
      // An admin's "log in as user" session keeps its one-hour expiry: it is never re-signed or
      // handed out in a response body, only confirmed.
      if (!await isSessionCurrent(decoded)) return res.status(401).json({ error: 'Session is no longer valid' });
      return res.json({ success: true, authenticated: true, impersonating: true });
    }
    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });
    if (!user || user.disabledAt || (user.sessionVersion ?? 0) !== decoded.sessionVersion) {
      return res.status(401).json({ error: 'Session is no longer valid' });
    }

    // Sign a fresh token
    const newToken = signSessionToken(user);
    setAuthCookie(res, newToken);
    return res.json(returnTokenInBody ? { token: newToken } : { success: true, authenticated: true });
  } catch (error) {
    console.error('Token refresh error:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Failed to refresh token' });
  }
});

// Logout revokes every session issued before the user's next login.
router.post('/logout', async (req: Request, res: Response) => {
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const token = bearer || req.cookies?.[AUTH_COOKIE_NAME];
  // An invalid, expired or non-session token has no authority to revoke.
  const claims = token ? verifySessionToken(token) : null;
  if (claims?.userId) {
    try {
      // Signing out of a "log in as user" session signs the administrator out; the customer's
      // own sessions on their devices are left alone.
      const owner = claims.imp
        ? { id: claims.imp.adminId, sessionVersion: claims.imp.adminSessionVersion }
        : { id: claims.userId, sessionVersion: claims.sessionVersion };
      await prisma.user.updateMany({
        where: { id: owner.id, sessionVersion: owner.sessionVersion },
        data: { sessionVersion: { increment: 1 } }
      });
    } catch (error) {
      console.error('Logout revocation failed:', error);
      return res.status(503).json({ error: 'Could not revoke the session. Please try again.' });
    }
  }
  clearAuthCookie(res);
  clearAdminReturnCookie(res);
  return res.json({ success: true });
});

// Ends an administrator's "log in as user" session and puts the admin's own session back.
// Works even after the one-hour impersonation token expired, as long as the admin's saved
// session (httpOnly cookie set when impersonation started) is still valid.
router.post('/stop-impersonation', async (req: Request, res: Response) => {
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    return res.status(403).json({ error: 'Missing required CSRF header' });
  }
  const returnToken = req.cookies?.[ADMIN_RETURN_COOKIE_NAME];
  const current = verifySessionToken(req.cookies?.[AUTH_COOKIE_NAME] || '');
  const adminClaims = typeof returnToken === 'string' && returnToken ? verifySessionToken(returnToken) : null;
  try {
    const adminValid = !!adminClaims && !adminClaims.imp && await isSessionCurrent(adminClaims);
    const admin = adminValid
      ? await prisma.user.findUnique({ where: { id: adminClaims!.userId }, select: { id: true, email: true, canImpersonate: true } })
      : null;
    if (!admin || !(isAdminEmail(admin.email) || admin.canImpersonate)) {
      clearAuthCookie(res);
      clearAdminReturnCookie(res);
      return res.status(401).json({ error: 'Your admin session has ended. Please sign in again.' });
    }
    setAuthCookie(res, returnToken);
    clearAdminReturnCookie(res);
    if (current?.imp?.adminId === admin.id) {
      await prisma.adminActivity.create({ data: {
        type: 'IMPERSONATION_ENDED', message: `${isAdminEmail(admin.email) ? 'An administrator' : 'A helper'} stopped viewing the app as a customer.`,
        metadata: JSON.stringify({ actorId: admin.id, targetUserId: current.userId })
      } }).catch(() => {});
    }
    return res.json({ success: true });
  } catch (error) {
    console.error('Stop impersonation failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Could not return to the admin account.' });
  }
});

// "Forgot password?" on the sign-in page. There is no email-sending infrastructure, so this
// flags the account for an administrator (Users shows "Reset requested") instead of mailing a
// link. Always answers the same way, so it can't be used to discover which emails have accounts.
router.post('/forgot-password', authRateLimit('login'), async (req: Request, res: Response) => {
  const done = () => res.json({ success: true, message: 'If this email has an account, your administrator has been asked to reset the password.' });
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !email.includes('@')) return res.status(400).json({ error: 'Enter the email you sign in with.' });
  try {
    const user = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true, disabledAt: true, passwordResetRequestedAt: true },
      orderBy: { createdAt: 'asc' }
    });
    if (!user || user.disabledAt || isAdminEmail(user.email)) return done();
    // One flag per hour is plenty; repeated clicks don't flood the activity log.
    if (user.passwordResetRequestedAt && Date.now() - user.passwordResetRequestedAt.getTime() < 60 * 60 * 1000) return done();
    await prisma.user.update({ where: { id: user.id }, data: { passwordResetRequestedAt: new Date() } });
    await prisma.adminActivity.create({ data: {
      type: 'PASSWORD_RESET_REQUESTED', message: 'A user asked for a password reset from the sign-in page.',
      metadata: JSON.stringify({ targetUserId: user.id })
    } }).catch(() => {});
    return done();
  } catch (error) {
    console.error('Forgot password request failed:', error instanceof Error ? error.message : 'unknown error');
    return done();
  }
});

// Your own display name (the account panel in the sidebar). Changes no credential.
router.patch('/profile', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 120) return res.status(400).json({ error: 'Name must be 1 to 120 characters.' });
  try {
    const user = await prisma.user.update({ where: { id: req.userId }, data: { name }, select: { id: true, name: true, email: true } });
    return res.json(user);
  } catch (error) {
    console.error('Profile update failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Could not save your name.' });
  }
});

// Change password — requires the caller's own valid session AND their current password.
// There is no email-based "forgot password" flow (no email-sending infra exists in this
// app), so this only ever changes the already-authenticated user's own password; it can
// never be used to take over a different account.
router.post('/password-reset', authenticateToken, authRateLimit('password-change'), async (req: AuthenticatedRequest, res: Response) => {
  if (req.impersonatorId) {
    return res.status(403).json({ error: 'Password changes are not available while viewing as another user.' });
  }
  const { currentPassword, newPassword } = req.body;
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
    return res.status(400).json({ error: 'currentPassword and newPassword are required' });
  }
  if (newPassword.length < 12) {
    return res.status(400).json({ error: 'New password must have at least 12 characters.' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isValidPassword = await bcrypt.compare(currentPassword, user.password);
    if (!isValidPassword) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword, sessionVersion: { increment: 1 }, passwordResetRequestedAt: null }
    });
    clearAuthCookie(res);
    return res.json({ success: true, message: 'Password has been changed successfully.' });
  } catch (error) {
    console.error('Password change error:', error);
    return res.status(500).json({ error: 'Failed to change password' });
  }
});

export default router;
