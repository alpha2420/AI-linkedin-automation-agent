import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { authenticateToken, AuthenticatedRequest, JWT_SECRET, validateSessionToken } from './auth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';
import prisma from '../db';
import { getPlatformApp } from '../services/platforms/platformApps';
import { connectResultUrl, type ConnectErrorCode } from '../services/platforms/oauth/urls';
import { publicBaseUrl } from '../services/platforms/publicMedia';

const router = Router();

// Client id/secret come from Admin → Platform apps (database) or LINKEDIN_CLIENT_ID/SECRET (env),
// read per request so an admin can set them up without restarting the server.
async function linkedInApp(): Promise<{ CLIENT_ID: string; CLIENT_SECRET: string }> {
  const app = await getPlatformApp('LINKEDIN');
  return { CLIENT_ID: app?.clientId || '', CLIENT_SECRET: app?.secret || '' };
}

/** Back to Posts → Platforms with the outcome (never a raw error page). */
function backToApp(res: Response, outcome: { count: number } | { error: ConnectErrorCode }) {
  return res.redirect(connectResultUrl('LINKEDIN', outcome));
}

// The OAuth `state` param used to be the raw userId, unsigned — the callback below trusted it
// verbatim to pick which User row to attach LinkedIn tokens to. There's no session/cookie store
// anywhere in this app (pure stateless JWT) binding the callback back to the browser that
// started the flow, so anyone who knew (or guessed) a victim's userId could complete their OWN
// LinkedIn OAuth consent, then call the callback with `state=<victim's userId>` directly — the
// server would attach the attacker's LinkedIn account to the victim's user record. Signing state
// as a short-lived, purpose-scoped JWT means the callback only trusts a value this server itself
// minted for this exact flow, closing that hijack path.
const OAUTH_STATE_PURPOSE = 'linkedin_oauth_state';
// A distinct audience and `typ` (on top of `purpose`) make the state token unusable as a
// session: authenticateToken/wsAuth reject any token whose typ is not 'session' or that carries
// purpose/aud claims, and this verifier rejects anything without this exact audience.
const OAUTH_STATE_AUDIENCE = 'linkedin-oauth-state';
const OAUTH_STATE_TYPE = 'oauth_state';

// Exported (only) so this signing/verification logic is unit-testable without spinning up
// the Express route around it — no behavior change.
export function signOAuthState(userId: string): string {
  return jwt.sign(
    { userId, purpose: OAUTH_STATE_PURPOSE, typ: OAUTH_STATE_TYPE },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '10m', audience: OAUTH_STATE_AUDIENCE }
  );
}

export function verifyOAuthState(state: string): string {
  const decoded = jwt.verify(state, JWT_SECRET, { algorithms: ['HS256'], audience: OAUTH_STATE_AUDIENCE }) as { userId?: string; purpose?: string; typ?: string };
  if (decoded.purpose !== OAUTH_STATE_PURPOSE || decoded.typ !== OAUTH_STATE_TYPE || typeof decoded.userId !== 'string' || !decoded.userId) {
    throw new Error('State token was not issued for the LinkedIn OAuth flow.');
  }
  return decoded.userId;
}

// Derived from whatever host actually served this request, so it works whether you're on
// localhost, a LAN IP, or a real domain behind a reverse-proxy path prefix (e.g. LiteSpeed
// forwarding /linkedin-api/* here with the prefix stripped, stashed as req.proxyPrefix by
// server.ts) — must match the redirect URI registered in your LinkedIn Developer App settings.
function getRedirectUri(req: Request): string {
  // Must equal the URL shown in Admin → Platform apps (and registered in the LinkedIn app):
  // PUBLIC_BASE_URL when configured, otherwise derived from the request as before.
  const configured = publicBaseUrl();
  if (configured) return `${configured}/api/auth/linkedin/callback`;
  const proxyPrefix = (req as any).proxyPrefix || '';
  // Requests that came through the /linkedin-api proxy are, by construction, always public
  // HTTPS traffic — force it explicitly rather than trust X-Forwarded-Proto alone, in case
  // LiteSpeed's proxy context doesn't forward that header correctly.
  const protocol = proxyPrefix ? 'https' : req.protocol;
  return `${protocol}://${req.get('host')}${proxyPrefix}/api/auth/linkedin/callback`;
}

// Start LinkedIn OAuth flow. Opened as a top-level navigation, so it authenticates with the
// httpOnly session cookie (authenticateToken never reads tokens from the query string — a
// legacy `?token=` parameter is simply ignored).
router.get('/linkedin/auth/login', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ error: 'Auth required' });
  }

  const redirectUri = getRedirectUri(req);
  const state = signOAuthState(userId);
  const { CLIENT_ID, CLIENT_SECRET } = await linkedInApp();

  // Development can use a mock connection, but production must never report a simulated
  // LinkedIn account as connected merely because OAuth credentials are missing.
  if (!CLIENT_ID || !CLIENT_SECRET) {
    if (process.env.NODE_ENV === 'production') {
      return backToApp(res, { error: 'not_configured' });
    }
    console.log('[LinkedIn Auth] No client credentials found in .env. Redirecting with mock token.');
    return res.redirect(`${redirectUri}?code=mock_authorization_code_123&state=${encodeURIComponent(state)}`);
  }

  const linkedinAuthUrl = `https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=${encodeURIComponent(CLIENT_ID)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}&scope=w_member_social%20openid%20profile%20email`;

  return res.redirect(linkedinAuthUrl);
});

// Callback handler
router.get('/auth/linkedin/callback', async (req: Request, res: Response) => {
  const { code, state, error } = req.query;
  const { CLIENT_ID, CLIENT_SECRET } = await linkedInApp();

  if (error) {
    return backToApp(res, { error: 'denied' });
  }

  if (!state || typeof state !== 'string') {
    return backToApp(res, { error: 'expired_state' });
  }

  if (process.env.NODE_ENV === 'production' && (typeof code !== 'string' || code.startsWith('mock_') || !CLIENT_ID || !CLIENT_SECRET)) {
    return backToApp(res, { error: !CLIENT_ID || !CLIENT_SECRET ? 'not_configured' : 'denied' });
  }

  let userId: string;
  try {
    userId = verifyOAuthState(state);
  } catch (err: any) {
    console.error('[LinkedIn Auth] Rejected callback with invalid/expired state:', err?.name || 'error');
    return backToApp(res, { error: 'expired_state' });
  }

  // Bind the callback to the browser that started the flow: the state alone is a bearer value
  // (it travels through LinkedIn and the URL), so also require that this browser's own session
  // cookie belongs to the same user. LinkedIn's redirect back here is a top-level GET
  // navigation, which carries the SameSite=Lax session cookie.
  const sessionToken = req.cookies?.[AUTH_COOKIE_NAME];
  let sessionUserId: string | null = null;
  try {
    sessionUserId = typeof sessionToken === 'string' && sessionToken ? await validateSessionToken(sessionToken) : null;
  } catch {
    return backToApp(res, { error: 'token_failed' });
  }
  if (!sessionUserId || sessionUserId !== userId) {
    return backToApp(res, { error: 'signed_out' });
  }

  try {
    let accessToken = 'mock_linkedin_access_token_' + Math.random().toString(36).substring(7);
    let linkedinId = 'mock_li_id_98765';
    let tokenExpiry = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000); // 60 days standard

    if (CLIENT_ID && CLIENT_SECRET && code && !code.toString().startsWith('mock_')) {
      // Exchange code for token via fetch
      const tokenUrl = 'https://www.linkedin.com/oauth/v2/accessToken';
      const response = await fetch(tokenUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code.toString(),
          redirect_uri: getRedirectUri(req),
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET
        })
      });

      const data = (await response.json()) as any;
      if (!response.ok) {
        throw new Error(data.error_description || 'Failed to exchange access token');
      }
      if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(data.expires_in)) {
        throw new Error('LinkedIn returned an incomplete access token response');
      }

      accessToken = data.access_token;
      tokenExpiry = new Date(Date.now() + data.expires_in * 1000);

      // Fetch user profile info to get LinkedIn Member ID (urn:li:person:...)
      const profileUrl = 'https://api.linkedin.com/v2/userinfo';
      const profileRes = await fetch(profileUrl, {
        signal: AbortSignal.timeout(20000),
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });
      const profileData = (await profileRes.json()) as any;
      if (!profileRes.ok || typeof profileData.sub !== 'string' || !profileData.sub) {
        throw new Error('LinkedIn did not return an account identifier');
      }
      linkedinId = profileData.sub; // openid sub identifier
    }

    // Save tokens to User model
    await prisma.user.update({
      where: { id: userId },
      data: {
        linkedinId,
        linkedinAccessToken: accessToken,
        linkedinTokenExpiry: tokenExpiry
      }
    });

    // Back to Posts → Platforms, which shows "LinkedIn connected".
    return backToApp(res, { count: 1 });

  } catch (err: any) {
    console.error('LinkedIn Callback Exchange Error:', err instanceof Error ? err.message : 'unknown error');
    return backToApp(res, { error: 'token_failed' });
  }
});

export default router;
