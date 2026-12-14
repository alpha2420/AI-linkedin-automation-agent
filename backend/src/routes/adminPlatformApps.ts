// /api/admin/platform-apps — the admin sets up each platform's app once (client id + secret,
// or the shared Telegram bot token) so every user can connect with one click. Admin only.
// Secrets are write-only: responses carry configured/source/masked client id, never a secret.

import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { requireAdmin } from '../services/adminAccess';
import {
  PlatformAppError, deletePlatformApp, getPlatformApp, isPlatformAppId, listPlatformAppsForAdmin, mergePlatformAppExtra, savePlatformApp,
  type PlatformAppId,
} from '../services/platforms/platformApps';
import { backendBase } from '../services/platforms/oauth/urls';
import { defaultHttpClient, requestJson, type HttpClient } from '../services/platforms/http';
import { GRAPH_VERSION } from '../services/platforms/adapters/facebook';

let http: HttpClient = defaultHttpClient;
/** Tests inject a fake HTTP client. */
export function setAdminPlatformAppsHttpForTests(next: HttpClient | null): void {
  http = next || defaultHttpClient;
}

const router = Router();
router.use(authenticateToken, requireAdmin);

router.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json({ apps: await listPlatformAppsForAdmin(backendBase(req)) });
  } catch (error: any) {
    console.error('[PlatformApps] list failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not load platform apps.' });
  }
});

function platformParam(value: string): PlatformAppId | null {
  const upper = String(value || '').toUpperCase();
  return isPlatformAppId(upper) ? upper : null;
}

router.put('/:platform', async (req: AuthenticatedRequest, res: Response) => {
  const platform = platformParam(req.params.platform);
  if (!platform) return res.status(404).json({ error: 'Unknown platform app.' });
  try {
    await savePlatformApp(platform, req.body || {}, req.userId!);
    const app = (await listPlatformAppsForAdmin(backendBase(req))).find((a) => a.platform === platform);
    return res.json({ app });
  } catch (error: any) {
    if (error instanceof PlatformAppError) return res.status(error.status).json({ error: error.message, ...(error.field ? { field: error.field } : {}) });
    console.error('[PlatformApps] save failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not save the platform app.' });
  }
});

router.delete('/:platform', async (req: AuthenticatedRequest, res: Response) => {
  const platform = platformParam(req.params.platform);
  if (!platform) return res.status(404).json({ error: 'Unknown platform app.' });
  try {
    await deletePlatformApp(platform);
    return res.json({ deleted: true });
  } catch (error: any) {
    console.error('[PlatformApps] delete failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not remove the platform app.' });
  }
});

/**
 * Checks what can be checked without a user signing in:
 * - Telegram: getMe (also learns the bot's @username for the user guide).
 * - Meta / Instagram: app access token via client_credentials (proves id + secret match).
 * - LinkedIn / X: format only — they offer no app-only check; the first user sign-in confirms it.
 */
export async function testPlatformApp(platform: PlatformAppId, client: HttpClient = http): Promise<{ ok: boolean; message: string }> {
  const app = await getPlatformApp(platform);
  if (!app) return { ok: false, message: 'Not set up yet. Save the keys first.' };
  try {
    switch (platform) {
      case 'TELEGRAM_BOT': {
        const me = await requestJson<{ result?: { username?: string } }>(client, `https://api.telegram.org/bot${app.secret}/getMe`, { method: 'GET' }, 'Telegram getMe');
        const username = me.result?.username || '';
        if (username && app.source === 'db') await mergePlatformAppExtra('TELEGRAM_BOT', { botUsername: username });
        return { ok: true, message: username ? `Working. Users will add @${username} to their channels.` : 'Working.' };
      }
      case 'META': {
        await requestJson(client, `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token?${new URLSearchParams({ client_id: app.clientId, client_secret: app.secret, grant_type: 'client_credentials' })}`, { method: 'GET' }, 'Meta app check');
        return { ok: true, message: 'Meta accepted the App ID and App Secret.' };
      }
      case 'INSTAGRAM': {
        if (app.extra.unifiedConfigId) {
          await requestJson(client, `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token?${new URLSearchParams({ client_id: app.clientId, client_secret: app.secret, grant_type: 'client_credentials' })}`, { method: 'GET' }, 'Meta app check');
          return { ok: true, message: 'Saved, and the Meta app works. The first "Connect Instagram" confirms the configuration ID.' };
        }
        // Instagram app credentials are checked by the first sign-in; ids are numeric.
        return /^\d{5,30}$/.test(app.clientId)
          ? { ok: true, message: 'Saved. The Instagram app ID looks right; the first "Connect Instagram" confirms the secret.' }
          : { ok: false, message: 'The Instagram app ID is a number (Instagram → API setup with Instagram login → Instagram app ID).' };
      }
      case 'LINKEDIN':
        return /^[A-Za-z0-9]{8,40}$/.test(app.clientId)
          ? { ok: true, message: 'Saved. LinkedIn has no app-only check; the first "Connect LinkedIn" confirms it.' }
          : { ok: false, message: 'That Client ID does not look like a LinkedIn Client ID (letters and numbers, from the Auth tab).' };
      case 'X':
        return app.clientId.length >= 10
          ? { ok: true, message: 'Saved. X has no app-only check; the first "Connect X" confirms it.' }
          : { ok: false, message: 'That does not look like an X OAuth 2.0 Client ID (Keys and tokens → OAuth 2.0 Client ID).' };
    }
  } catch (error: any) {
    return { ok: false, message: platform === 'TELEGRAM_BOT' ? 'Telegram rejected this bot token.' : platform === 'META' || (platform === 'INSTAGRAM' && app.extra.unifiedConfigId) ? 'Meta rejected this App ID / App Secret pair.' : (error?.message || 'Check failed.') };
  }
}

router.post('/:platform/test', async (req: AuthenticatedRequest, res: Response) => {
  const platform = platformParam(req.params.platform);
  if (!platform) return res.status(404).json({ error: 'Unknown platform app.' });
  try {
    return res.json(await testPlatformApp(platform));
  } catch (error: any) {
    console.error('[PlatformApps] test failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not test the platform app.' });
  }
});

export default router;
