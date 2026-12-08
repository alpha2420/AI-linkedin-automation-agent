import { describe, expect, it } from 'vitest';
import {
  PLATFORM_APP_ORDER, adminGuide, checkAppField, checkField, connectPlan, connectReturnMessage, isConnectReturn,
  normalizeTelegramChat, oauthStartPath, parseConnectReturn, userGuide,
} from './connectGuides';
import type { PlatformId } from './platformModel';

const ALL: PlatformId[] = ['LINKEDIN', 'INSTAGRAM', 'FACEBOOK', 'X', 'TELEGRAM', 'DISCORD'];

describe('connectPlan', () => {
  it('keeps today’s behaviour for servers that send no connect methods', () => {
    expect(connectPlan({ id: 'LINKEDIN' })).toEqual({ primary: 'oauth', advanced: [], needsAdminSetup: false });
    expect(connectPlan({ id: 'X' })).toEqual({ primary: 'paste', advanced: [], needsAdminSetup: false });
  });

  it('prefers one-click sign-in and keeps keys as an advanced option', () => {
    expect(connectPlan({ id: 'INSTAGRAM', connectMethods: ['paste', 'oauth'], appConfigured: true }))
      .toEqual({ primary: 'oauth', advanced: ['paste'], needsAdminSetup: false });
  });

  it('falls back to keys and flags admin setup when the app is not configured', () => {
    expect(connectPlan({ id: 'INSTAGRAM', connectMethods: ['oauth', 'paste'], appConfigured: false }))
      .toEqual({ primary: 'paste', advanced: [], needsAdminSetup: true });
  });

  it('has nothing usable for LinkedIn without its app (no dead button)', () => {
    expect(connectPlan({ id: 'LINKEDIN', connectMethods: ['oauth'], appConfigured: false }))
      .toEqual({ primary: null, advanced: [], needsAdminSetup: true });
  });

  it('uses the shared Telegram bot only when its username is known', () => {
    expect(connectPlan({ id: 'TELEGRAM', connectMethods: ['shared_bot', 'paste'], appConfigured: true, sharedBotUsername: 'go4_bot' }).primary).toBe('shared_bot');
    expect(connectPlan({ id: 'TELEGRAM', connectMethods: ['shared_bot', 'paste'], appConfigured: true, sharedBotUsername: null }).primary).toBe('paste');
  });
});

describe('oauthStartPath', () => {
  it('uses the existing LinkedIn route and the generic route for the rest', () => {
    expect(oauthStartPath('LINKEDIN')).toBe('/api/linkedin/auth/login');
    expect(oauthStartPath('INSTAGRAM')).toBe('/api/platforms/oauth/instagram/start');
    expect(oauthStartPath('FACEBOOK')).toBe('/api/platforms/oauth/facebook/start');
    expect(oauthStartPath('X')).toBe('/api/platforms/oauth/x/start');
  });
});

describe('userGuide', () => {
  it('has steps for every platform and way of connecting it', () => {
    for (const p of ALL) {
      const modes = p === 'LINKEDIN' ? ['oauth'] as const : p === 'TELEGRAM' ? ['shared_bot', 'paste'] as const : p === 'DISCORD' ? ['paste'] as const : ['oauth', 'paste'] as const;
      for (const m of modes) {
        const g = userGuide(p, m, { botUsername: 'go4_bot' });
        expect(g.steps.length, `${p}/${m}`).toBeGreaterThanOrEqual(3);
        for (const s of [...g.before, ...g.steps]) {
          expect(s.title.length).toBeGreaterThan(3);
          if (s.link) expect(s.link.href).toMatch(/^https:\/\//);
        }
      }
    }
  });

  it('says Instagram needs a professional account but no Facebook Page', () => {
    const g = userGuide('INSTAGRAM', 'oauth');
    expect(g.before[0].title).toMatch(/Professional/);
    expect(g.promise).toMatch(/No Facebook Page needed/);
  });

  it('names the shared bot and links to it', () => {
    const g = userGuide('TELEGRAM', 'shared_bot', { botUsername: 'go4_bot' });
    expect(g.steps[0].title).toContain('@go4_bot');
    expect(g.steps[0].link?.href).toBe('https://t.me/go4_bot');
    expect(g.steps[0].copy?.value).toBe('@go4_bot');
  });

  it('links to BotFather for an own bot', () => {
    expect(userGuide('TELEGRAM', 'paste').steps[0].link?.href).toBe('https://t.me/BotFather');
  });
});

describe('checkField', () => {
  it('checks Telegram bot tokens', () => {
    expect(checkField('TELEGRAM', 'botToken', '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw').ok).toBe(true);
    expect(checkField('TELEGRAM', 'botToken', '123:abc').message).toMatch(/looks like/);
    expect(checkField('TELEGRAM', 'botToken', '').ok).toBe(false);
    expect(checkField('TELEGRAM', 'botToken', '').message).toBeUndefined();
  });

  it('checks Discord webhook URLs and explains a channel link', () => {
    expect(checkField('DISCORD', 'webhookUrl', 'https://discord.com/api/webhooks/1234567890/abcDEF_-123').ok).toBe(true);
    expect(checkField('DISCORD', 'webhookUrl', 'https://discord.com/channels/1/2').message).toMatch(/channel link/);
    expect(checkField('DISCORD', 'webhookUrl', 'https://example.com/hook').ok).toBe(false);
  });

  it('wants numbers for Page and Instagram ids', () => {
    expect(checkField('FACEBOOK', 'pageId', '104857392011').ok).toBe(true);
    expect(checkField('FACEBOOK', 'pageId', 'mypage').ok).toBe(false);
    expect(checkField('INSTAGRAM', 'igUserId', '17841400000000000').ok).toBe(true);
  });

  it('rejects pasted spaces', () => {
    expect(checkField('X', 'apiKey', 'abc def ghi jkl mno').message).toMatch(/spaces/);
  });
});

describe('normalizeTelegramChat', () => {
  it('accepts @names, t.me links and numeric ids', () => {
    expect(normalizeTelegramChat('@go4updates')).toEqual({ ok: true, normalized: '@go4updates' });
    expect(normalizeTelegramChat('go4updates')).toEqual({ ok: true, normalized: '@go4updates' });
    expect(normalizeTelegramChat('https://t.me/go4updates')).toEqual({ ok: true, normalized: '@go4updates' });
    expect(normalizeTelegramChat('t.me/go4updates/')).toEqual({ ok: true, normalized: '@go4updates' });
    expect(normalizeTelegramChat('-1001234567890')).toEqual({ ok: true, normalized: '-1001234567890' });
  });

  it('explains why invite links and bad names fail', () => {
    expect(normalizeTelegramChat('https://t.me/+AbCdEf').message).toMatch(/Invite links/);
    expect(normalizeTelegramChat('@ab').ok).toBe(false);
  });
});

describe('parseConnectReturn', () => {
  it('reads a success from the hash', () => {
    expect(parseConnectReturn('#content?platforms=connected&p=instagram')).toEqual({ status: 'connected', platform: 'INSTAGRAM', code: null, count: null });
  });

  it('reads an error, a page count, and the query string', () => {
    expect(parseConnectReturn('#posts/platforms?platforms=error&p=facebook&error=no_pages')).toMatchObject({ status: 'error', platform: 'FACEBOOK', code: 'no_pages' });
    expect(parseConnectReturn('', '?platforms=connected&p=facebook&count=2')).toMatchObject({ platform: 'FACEBOOK', count: 2 });
  });

  it('ignores unrelated addresses', () => {
    expect(parseConnectReturn('#admin/users')).toBeNull();
    expect(parseConnectReturn('#content')).toBeNull();
    expect(isConnectReturn('#dashboard')).toBe(false);
    expect(isConnectReturn('#content?platforms=error&p=x&error=denied')).toBe(true);
  });
});

describe('connectReturnMessage', () => {
  it('has a clear next step for every error code', () => {
    for (const code of ['not_configured', 'denied', 'expired_state', 'signed_out', 'no_pages', 'not_business', 'token_failed', 'unknown_platform', 'something_new']) {
      const m = connectReturnMessage({ status: 'error', platform: 'INSTAGRAM', code, count: null });
      expect(m.tone).toBe('error');
      expect(m.title).toBe('Instagram wasn’t connected');
      expect(m.detail.length).toBeGreaterThan(30);
    }
    expect(connectReturnMessage({ status: 'error', platform: 'INSTAGRAM', code: 'not_business', count: null }).detail).toMatch(/Professional/);
  });

  it('counts Facebook Pages on success', () => {
    expect(connectReturnMessage({ status: 'connected', platform: 'FACEBOOK', code: null, count: 2 }).detail).toMatch(/2 Pages added/);
  });
});

describe('admin guides', () => {
  const uris = ['https://go4database.in/linkedin-api/api/platforms/oauth/facebook/callback', 'https://go4database.in/linkedin-api/api/platforms/oauth/instagram/callback'];

  it('covers every platform app with real links', () => {
    for (const app of PLATFORM_APP_ORDER) {
      const steps = adminGuide(app, ['https://example.com/cb']);
      expect(steps.length).toBeGreaterThanOrEqual(3);
      expect(steps[0].link?.href).toMatch(/^https:\/\//);
    }
  });

  it('puts the Facebook and Instagram redirect URLs on their own apps', () => {
    expect(adminGuide('META', [uris[0]]).find((s) => s.copy)?.copy?.value).toBe(uris[0]);
    expect(adminGuide('INSTAGRAM', [uris[1]]).find((s) => s.copy)?.copy?.value).toBe(uris[1]);
  });

  it('offers the LinkedIn redirect URL to copy', () => {
    const steps = adminGuide('LINKEDIN', ['https://go4database.in/linkedin-api/api/auth/linkedin/callback']);
    expect(steps.some((s) => s.copy?.value.endsWith('/api/auth/linkedin/callback'))).toBe(true);
  });

  it('checks pasted app keys', () => {
    expect(checkAppField('META', 'clientId', '1234567890123456').ok).toBe(true);
    expect(checkAppField('META', 'clientId', 'abc').ok).toBe(false);
    expect(checkAppField('META', 'secret', 'a'.repeat(32)).ok).toBe(true);
    expect(checkAppField('INSTAGRAM', 'clientId', '9876543210123456').ok).toBe(true);
    expect(checkAppField('TELEGRAM_BOT', 'secret', '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw').ok).toBe(true);
    expect(checkAppField('X', 'secret', 'short').ok).toBe(false);
  });
});

describe('Telegram shared bot: ownership code step', () => {
  it('asks the user to post their personal code, with a copy button and the group command', async () => {
    const { userGuide } = await import('./connectGuides');
    const guide = userGuide('TELEGRAM', 'shared_bot', { botUsername: 'go4_publisher_bot', verifyCode: 'GO4-ABCD2345' });
    const step = guide.steps.find((s) => s.copy?.value === 'GO4-ABCD2345');
    expect(step?.title).toMatch(/code/i);
    expect(step?.body).toContain('/verify@go4_publisher_bot GO4-ABCD2345');
  });
});
