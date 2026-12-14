// Connect v2: everything a person needs to connect a platform, as plain data and pure helpers.
// Which way each platform connects (one-click sign-in, our shared bot, or pasted keys), the
// step-by-step guides with exact links, live checks of pasted values, and the messages shown
// when a sign-in returns to the app. No React and no network calls here.

import type { PlatformId, PlatformInfo } from './platformModel';

export type ConnectMode = 'oauth' | 'shared_bot' | 'paste';

export interface GuideStep {
  title: string;
  body?: string;
  /** Opens in a new tab. */
  link?: { label: string; href: string };
  /** A value the person copies from here and pastes somewhere else. */
  copy?: { label: string; value: string };
  /** "You should see…": what success looks like after this step. */
  hint?: string;
}

// ── Which way a platform connects ────────────────────────────────────────────────────────────

const DEFAULT_METHODS: Record<PlatformId, ConnectMode[]> = {
  LINKEDIN: ['oauth'],
  INSTAGRAM: ['paste'],
  FACEBOOK: ['paste'],
  X: ['paste'],
  TELEGRAM: ['paste'],
  DISCORD: ['paste'],
};

export interface ConnectPlan {
  /** The way we suggest first; null when nothing can be used yet. */
  primary: ConnectMode | null;
  /** Other ways, offered under "Advanced". */
  advanced: ConnectMode[];
  /** One-click sign-in exists for this platform but the admin has not set it up yet. */
  needsAdminSetup: boolean;
}

/**
 * Picks how this platform should be connected. Older servers send no connectMethods /
 * appConfigured, so the defaults keep today's behaviour (LinkedIn sign-in, keys elsewhere).
 */
export function connectPlan(info: Pick<PlatformInfo, 'id'> & Partial<Pick<PlatformInfo, 'connectMethods' | 'appConfigured' | 'sharedBotUsername'>>): ConnectPlan {
  const methods = info.connectMethods?.length ? info.connectMethods : DEFAULT_METHODS[info.id];
  const usable = methods.filter((m) => {
    if (m === 'oauth') return info.appConfigured !== false;
    if (m === 'shared_bot') return info.appConfigured !== false && !!info.sharedBotUsername;
    return true;
  });
  const order: ConnectMode[] = ['oauth', 'shared_bot', 'paste'];
  usable.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const blocked = methods.some((m) => (m === 'oauth' || m === 'shared_bot') && !usable.includes(m));
  return { primary: usable[0] ?? null, advanced: usable.slice(1), needsAdminSetup: blocked };
}

const OAUTH_SLUG: Partial<Record<PlatformId, string>> = { INSTAGRAM: 'instagram', FACEBOOK: 'facebook', X: 'x' };

/** Where the "Connect" button sends the browser (a top-level page visit; the session cookie signs it). */
export function oauthStartPath(platform: PlatformId): string {
  if (platform === 'LINKEDIN') return '/api/linkedin/auth/login';
  return `/api/platforms/oauth/${OAUTH_SLUG[platform] || platform.toLowerCase()}/start`;
}

// ── Guides for users ─────────────────────────────────────────────────────────────────────────

export interface UserGuide {
  /** Things that must be true before connecting (shown above the button). */
  before: GuideStep[];
  /** What happens after clicking Connect, or the steps of a paste flow. */
  steps: GuideStep[];
  /** One sentence under the big button. */
  promise?: string;
}

export function userGuide(platform: PlatformId, mode: ConnectMode, ctx: { botUsername?: string | null; verifyCode?: string | null } = {}): UserGuide {
  const bot = ctx.botUsername ? `@${ctx.botUsername.replace(/^@/, '')}` : 'our bot';
  if (mode === 'oauth') {
    switch (platform) {
      case 'LINKEDIN':
        return {
          before: [],
          promise: 'Posts publish from your personal LinkedIn profile.',
          steps: [
            { title: 'Click "Connect LinkedIn"', body: 'LinkedIn opens in this tab.' },
            { title: 'Sign in to LinkedIn', body: 'Use the LinkedIn account you want to post from.' },
            { title: 'Click "Allow"', body: 'You come straight back here.', hint: 'LinkedIn shows as Connected on this page.' },
          ],
        };
      case 'INSTAGRAM':
        return {
          before: [
            {
              title: 'Your Instagram must be a Professional account',
              body: 'Business or Creator. In the Instagram app: Profile → menu (three lines, top right) → Settings and activity → Account type and tools → Switch to professional account. It is free and takes a minute.',
              hint: 'Your profile shows a "Professional dashboard" button.',
            },
            {
              title: 'It must be in a Meta business portfolio',
              body: 'In Business settings: Accounts → Instagram accounts → Add. No portfolio yet? Create one there first; it is free.',
              link: { label: 'Open Business settings', href: 'https://business.facebook.com/settings' },
            },
          ],
          promise: 'No Facebook Page needed. Every Instagram post needs an image or a video.',
          steps: [
            { title: 'Click "Connect Instagram"', body: 'Meta’s sign-in page opens in this tab.' },
            { title: 'Log in with Instagram or Facebook', body: 'Either works. Use the one that manages the account you want to post to.' },
            { title: 'Pick your business portfolio and Instagram account', body: 'If it offers an ad account, you can skip it.' },
            { title: 'Allow access', body: 'You come straight back here.', hint: 'Your @username shows under Instagram on this page.' },
          ],
        };
      case 'FACEBOOK':
        return {
          before: [
            {
              title: 'You need a Facebook Page you manage',
              body: 'You log in with your own personal Facebook account, but posts go to a Page. Facebook does not let any app post to a personal profile. No Page yet? Create one in a few minutes.',
              link: { label: 'Create a Facebook Page', href: 'https://www.facebook.com/pages/create' },
            },
          ],
          promise: 'Each Page you choose becomes its own destination. Everyone on this app connects their own Facebook account.',
          steps: [
            { title: 'Click "Connect Facebook"', body: 'Facebook opens in this tab.' },
            { title: 'Log in with your personal Facebook account', body: 'Use the account that manages your Page.' },
            { title: 'Choose your Pages', body: 'Tick the Pages you want to post to, then continue.' },
            { title: 'Click "Save" / "Allow"', body: 'You come straight back here.', hint: 'Each chosen Page shows under Facebook on this page.' },
          ],
        };
      case 'X':
        return {
          before: [],
          promise: 'Posts publish from the X account you sign in with.',
          steps: [
            { title: 'Click "Connect X"', body: 'X opens in this tab.' },
            { title: 'Sign in to X', body: 'Use the account you want to post from.' },
            { title: 'Click "Authorize app"', body: 'You come straight back here.', hint: 'Your @username shows under X on this page.' },
          ],
        };
      default:
        return { before: [], steps: [] };
    }
  }

  if (mode === 'shared_bot') {
    return {
      before: [],
      promise: `Posts appear in your channel, sent by ${bot}.`,
      steps: [
        {
          title: `Add ${bot} to your channel as an admin`,
          body: `Open your channel in Telegram → tap its name → Edit (pencil) → Administrators → Add admin → search ${bot} → turn on "Post messages" → Save.`,
          copy: ctx.botUsername ? { label: 'Bot username', value: bot } : undefined,
          link: ctx.botUsername ? { label: `Open ${bot}`, href: `https://t.me/${ctx.botUsername.replace(/^@/, '')}` } : undefined,
          hint: `${bot} is listed under Administrators.`,
        },
        {
          title: 'Post your code in that channel',
          body: `This proves the channel is yours. In a channel, post the code as a normal message. In a group, send: /verify@${(ctx.botUsername || 'bot').replace(/^@/, '')} ${ctx.verifyCode || 'YOUR-CODE'}`,
          copy: ctx.verifyCode ? { label: 'Your code', value: ctx.verifyCode } : undefined,
          hint: 'Your message with the code is in the chat. You can delete it after connecting.',
        },
        {
          title: 'Type your channel below',
          body: 'Its public username (@mychannel) or link (t.me/mychannel). For a private channel or group, use its numeric id (starts with -100).',
        },
        { title: 'Click "Check and connect"', body: 'We check the bot can post there and that your code is in the chat.', hint: 'The channel name shows under Telegram on this page.' },
      ],
    };
  }

  // Paste flows: exact steps for people who bring their own keys.
  switch (platform) {
    case 'TELEGRAM':
      return {
        before: [],
        steps: [
          {
            title: 'Create a bot with @BotFather',
            body: 'Open @BotFather, tap Start, send /newbot. Give it a name, then a username that ends in "bot".',
            link: { label: 'Open @BotFather', href: 'https://t.me/BotFather' },
            hint: 'BotFather replies with a token like 123456789:AAH…',
          },
          { title: 'Copy the token', body: 'Tap the token in BotFather’s message to copy it, and paste it below.' },
          {
            title: 'Add your bot to the channel as an admin',
            body: 'Channel → tap its name → Edit → Administrators → Add admin → search your bot → turn on "Post messages" → Save.',
          },
          { title: 'Type your channel', body: '@mychannel or t.me/mychannel. Private channel or group: the numeric id that starts with -100.' },
        ],
      };
    case 'DISCORD':
      return {
        before: [{ title: 'You need "Manage Webhooks" permission', body: 'Server owners and admins have it.' }],
        steps: [
          { title: 'Open Server Settings', body: 'In Discord, click your server name (top left) → Server Settings.' },
          { title: 'Integrations → Webhooks → New Webhook', body: 'Discord creates a webhook called "Captain Hook" or similar.' },
          { title: 'Pick the channel', body: 'Click the webhook, choose the channel posts should go to. You can rename it, e.g. "Go4 Posts".' },
          { title: 'Click "Copy Webhook URL" and paste it below', hint: 'It starts with https://discord.com/api/webhooks/' },
        ],
      };
    case 'FACEBOOK':
      return {
        before: [{ title: 'This is the advanced way (your own Meta developer app)', body: 'The easy way is one-click Connect. An admin turns it on once in Admin → Platform apps → Meta app; after that you just click Connect.' }],
        steps: [
          { title: 'Open the Graph API Explorer', body: 'Choose your Meta app at the top right.', link: { label: 'Open Graph API Explorer', href: 'https://developers.facebook.com/tools/explorer/' } },
          { title: 'Add permissions', body: 'Under Permissions add pages_show_list, pages_manage_posts and pages_read_engagement, then Generate Access Token and allow.' },
          { title: 'Switch to your Page token', body: 'In "User or Page", pick your Page. A personal (User) token will not work. Copy the token shown (it starts with EA…).' },
          { title: 'Make it long-lived', body: 'Click the ⓘ next to the token → Open in Access Token Tool → Extend Access Token. Copy the new token.', link: { label: 'Open Access Token Tool', href: 'https://developers.facebook.com/tools/debug/accesstoken/' } },
          { title: 'Find your Page ID', body: 'On your Page: About → Page transparency. Paste the number and the token below.' },
        ],
      };
    case 'INSTAGRAM':
      return {
        before: [{ title: 'This is the advanced way (your own Meta developer app)', body: 'The easy way is one-click Connect. An admin turns it on once in Admin → Platform apps → Instagram app; after that you just click Connect.' }],
        steps: [
          { title: 'Link Instagram to a Facebook Page', body: 'Your Instagram must be a Professional account connected to your Facebook Page (Page settings → Linked accounts).' },
          { title: 'Open the Graph API Explorer', body: 'Add instagram_basic, instagram_content_publish and pages_show_list, Generate Access Token, then pick your Page in "User or Page".', link: { label: 'Open Graph API Explorer', href: 'https://developers.facebook.com/tools/explorer/' } },
          { title: 'Find your Instagram account ID', body: 'In the query box enter  me/accounts?fields=instagram_business_account  and Submit. Copy the "id" inside instagram_business_account.' },
          { title: 'Make the token long-lived', body: 'ⓘ next to the token → Open in Access Token Tool → Extend Access Token. Paste the ID and token below.', link: { label: 'Open Access Token Tool', href: 'https://developers.facebook.com/tools/debug/accesstoken/' } },
        ],
      };
    case 'X':
      return {
        before: [{ title: 'This is the advanced way (your own X developer app)', body: 'X charges per post through its API. The easy way is one-click Connect: an admin turns it on once in Admin → Platform apps → X app.' }],
        steps: [
          { title: 'Open the X Developer Console', body: 'Sign in and open your project → your app.', link: { label: 'Open X Developer Console', href: 'https://developer.x.com/en/portal/dashboard' } },
          { title: 'Allow posting', body: 'User authentication settings → Set up → App permissions: "Read and write" → Save.' },
          { title: 'Copy the API key and secret', body: 'Keys and tokens → API Key and Secret → Regenerate if needed.' },
          { title: 'Generate the Access token and secret', body: 'Same page → Access Token and Secret → Generate. Do this AFTER setting "Read and write". Paste all four below.' },
        ],
      };
    default:
      return { before: [], steps: [] };
  }
}

// ── Live checks of pasted values ─────────────────────────────────────────────────────────────

export interface FieldCheck { ok: boolean; message?: string; normalized?: string }

const TELEGRAM_TOKEN_RE = /^\d{6,12}:[A-Za-z0-9_-]{30,}$/;
// Mirrors the server's check exactly, so a value accepted here is accepted there.
const DISCORD_WEBHOOK_RE = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;

/** Telegram channel/chat from "@name", "t.me/name", "https://t.me/name" or "-100123…". */
export function normalizeTelegramChat(raw: string): FieldCheck {
  const v = raw.trim();
  if (!v) return { ok: false };
  if (/t\.me\/(\+|joinchat\/)/i.test(v)) {
    return { ok: false, message: 'Invite links can’t be used. Use the channel’s @username, or its numeric id (starts with -100).' };
  }
  const link = v.match(/^(?:https?:\/\/)?(?:www\.)?t(?:elegram)?\.me\/([A-Za-z0-9_]+)\/?$/i);
  const name = link ? link[1] : v.replace(/^@/, '');
  if (/^-?\d{5,20}$/.test(v)) return { ok: true, normalized: v };
  if (/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(name)) return { ok: true, normalized: `@${name}` };
  return { ok: false, message: 'Use @channelname, a t.me/channelname link, or the numeric id.' };
}

/** Checks one pasted credential by its field key. Empty values are "not done yet", not errors. */
export function checkField(platform: PlatformId, key: string, raw: string): FieldCheck {
  const v = raw.trim();
  if (!v) return { ok: false };
  if (/\s/.test(v) && key !== 'chatId') return { ok: false, message: 'Remove the spaces; paste the value exactly as shown.' };
  switch (key) {
    case 'botToken':
      return TELEGRAM_TOKEN_RE.test(v) ? { ok: true } : { ok: false, message: 'A bot token looks like 123456789:AAH… (numbers, a colon, then letters).' };
    case 'chatId':
      return normalizeTelegramChat(v);
    case 'webhookUrl':
      if (/discord(app)?\.com\/channels\//.test(v)) return { ok: false, message: 'That is a channel link. Copy the Webhook URL from Integrations → Webhooks instead.' };
      return DISCORD_WEBHOOK_RE.test(v) ? { ok: true } : { ok: false, message: 'It should start with https://discord.com/api/webhooks/ — use "Copy Webhook URL".' };
    case 'pageId':
    case 'igUserId':
      return /^\d{5,25}$/.test(v) ? { ok: true } : { ok: false, message: 'This is a number only, like 1784…' };
    case 'pageAccessToken':
      return v.length >= 40 ? { ok: true } : { ok: false, message: 'That looks too short for an access token. Copy the whole token.' };
    case 'apiKey':
    case 'apiSecret':
    case 'accessToken':
    case 'accessSecret':
      if (platform === 'X' && v.length < 15) return { ok: false, message: 'That looks too short. Copy the whole value.' };
      return { ok: true };
    default:
      return { ok: true };
  }
}

// ── Coming back from a sign-in ───────────────────────────────────────────────────────────────

export type ConnectErrorCode = 'not_configured' | 'denied' | 'expired_state' | 'signed_out' | 'no_pages' | 'not_business' | 'no_instagram' | 'token_failed' | 'unknown_platform';

export interface ConnectReturn { status: 'connected' | 'error'; platform: PlatformId | null; code: string | null; count: number | null }

const SLUG_TO_PLATFORM: Record<string, PlatformId> = {
  linkedin: 'LINKEDIN', instagram: 'INSTAGRAM', facebook: 'FACEBOOK', x: 'X', twitter: 'X', telegram: 'TELEGRAM', discord: 'DISCORD',
};

/**
 * Reads the result a sign-in leaves in the address: "#content?platforms=connected&p=instagram",
 * "#posts/platforms?…", or the same keys in the normal query string. null when there is none.
 */
export function parseConnectReturn(hash: string, search = ''): ConnectReturn | null {
  const fromHash = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
  for (const qs of [fromHash, search.replace(/^\?/, '')]) {
    const params = new URLSearchParams(qs);
    const status = params.get('platforms');
    if (status !== 'connected' && status !== 'error') continue;
    const slug = (params.get('p') || params.get('platform') || '').toLowerCase();
    const count = Number(params.get('count'));
    return {
      status,
      platform: SLUG_TO_PLATFORM[slug] || null,
      code: params.get('error') || params.get('code') || (status === 'error' ? 'token_failed' : null),
      count: Number.isFinite(count) && count > 0 ? count : null,
    };
  }
  return null;
}

/** True when the app should open Posts → Platforms because a sign-in just returned. */
export const isConnectReturn = (hash: string, search = '') => parseConnectReturn(hash, search) !== null || /^#(posts\/platforms|content\/platforms)/.test(hash);

const NAMES: Record<PlatformId, string> = { LINKEDIN: 'LinkedIn', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', X: 'X', TELEGRAM: 'Telegram', DISCORD: 'Discord' };

/** The message for a returned sign-in: title + what to do next. */
export function connectReturnMessage(r: ConnectReturn): { tone: 'success' | 'error'; title: string; detail: string } {
  const name = r.platform ? NAMES[r.platform] : 'The platform';
  if (r.status === 'connected') {
    const detail = r.platform === 'FACEBOOK' && r.count
      ? `${r.count} Page${r.count === 1 ? '' : 's'} added. Pick ${r.count === 1 ? 'it' : 'them'} when you create a post.`
      : 'You can pick it when you create a post.';
    return { tone: 'success', title: `${name} is connected`, detail };
  }
  const detail: Record<ConnectErrorCode, string> = {
    not_configured: `${name} sign-in isn’t set up on this app yet. Ask your admin to set it up once (Admin Console → Platform apps).`,
    denied: `You cancelled or didn’t allow access on ${name}. Click Connect again and choose Allow.`,
    expired_state: 'The sign-in took too long or was opened in another browser. Click Connect again from this page.',
    signed_out: 'You were signed out of this app while connecting. Sign in here again, then click Connect.',
    unknown_platform: 'That connect link was not recognised. Use the Connect button on this page.',
    no_pages: 'Your Facebook account doesn’t manage any Page, or no Page was ticked. Create a Page (or ask to be made an admin), then connect again and tick it.',
    not_business: 'This Instagram account is personal. Switch it to a Professional account (Settings and activity → Account type and tools), then connect again.',
    no_instagram: 'No Instagram account was shared. It must be a Professional account and belong to the business portfolio you pick. Check both, then connect again.',
    token_failed: `${name} didn’t finish the sign-in. Please try again in a minute; if it keeps happening, tell your admin.`,
  };
  return {
    tone: 'error',
    title: `${name} wasn’t connected`,
    detail: detail[r.code as ConnectErrorCode] || detail.token_failed,
  };
}

// ── Admin: platform apps, set up once for everyone ───────────────────────────────────────────

export type PlatformAppId = 'LINKEDIN' | 'META' | 'INSTAGRAM' | 'X' | 'TELEGRAM_BOT';

export interface PlatformApp {
  platform: PlatformAppId;
  configured: boolean;
  source: 'db' | 'env' | null;
  clientIdMasked: string | null;
  redirectUris: string[];
  extra?: { botUsername?: string } | null;
}

export const PLATFORM_APP_ORDER: PlatformAppId[] = ['LINKEDIN', 'META', 'INSTAGRAM', 'X', 'TELEGRAM_BOT'];

export const PLATFORM_APP_META: Record<PlatformAppId, {
  name: string;
  covers: PlatformId[];
  idLabel: string | null;
  /** null: this platform needs no secret of its own. */
  secretLabel: string | null;
  note?: string;
}> = {
  LINKEDIN: { name: 'LinkedIn app', covers: ['LINKEDIN'], idLabel: 'Client ID', secretLabel: 'Primary Client Secret' },
  META: {
    name: 'Meta app (Facebook Pages)', covers: ['FACEBOOK'], idLabel: 'App ID', secretLabel: 'App Secret',
    note: 'Until Meta approves App Review for pages_manage_posts, only people added under App roles (Admins / Testers) can connect. For customers, submit App Review and Business Verification.',
  },
  INSTAGRAM: {
    name: 'Instagram (Unified login)', covers: ['INSTAGRAM'], idLabel: 'Configuration ID', secretLabel: null,
    note: 'There is no secret here: Instagram signs in with the Meta app saved above. Until Meta approves the permissions, only people you invite can connect.',
  },
  X: {
    name: 'X app', covers: ['X'], idLabel: 'OAuth 2.0 Client ID', secretLabel: 'OAuth 2.0 Client Secret',
    note: 'The X API is pay-per-use (about $0.015 per post, about $0.20 for a post with a link, as of 2026), billed to your X developer account.',
  },
  TELEGRAM_BOT: { name: 'Telegram bot (shared)', covers: ['TELEGRAM'], idLabel: null, secretLabel: 'Bot token', note: 'Users add this one bot to their channel; nobody else needs BotFather.' },
};

/** Step-by-step setup for the admin, with the redirect URLs from the server ready to copy. */
export function adminGuide(app: PlatformAppId, redirectUris: string[]): GuideStep[] {
  const copyUris = (label: string): GuideStep['copy'][] =>
    redirectUris.map((value, i) => ({ label: redirectUris.length > 1 ? `${label} ${i + 1}` : label, value }));
  const uri = (match: string, label: string) => {
    const value = redirectUris.find((u) => u.includes(match));
    return value ? { label, value } : undefined;
  };
  switch (app) {
    case 'LINKEDIN':
      return [
        { title: 'Create a LinkedIn app', body: 'App name, your LinkedIn Company Page (create one if needed), a logo, accept the terms → Create app.', link: { label: 'Open LinkedIn Developers', href: 'https://www.linkedin.com/developers/apps/new' } },
        { title: 'Add the two products', body: 'Products tab → Request access for "Share on LinkedIn" and for "Sign In with LinkedIn using OpenID Connect".', hint: 'Both show "Added" (usually instantly).' },
        { title: 'Add the redirect URL', body: 'Auth tab → OAuth 2.0 settings → Authorized redirect URLs → Add redirect URL → paste → Update.', copy: copyUris('Redirect URL')[0] },
        { title: 'Copy the keys and paste them below', body: 'Auth tab → Application credentials: Client ID and Primary Client Secret. Then click Save and Test.' },
      ];
    case 'META':
      return [
        { title: 'Create a Meta app', body: 'Create app → name and contact email → use case "Manage everything on your Page" (add "Manage messaging & content on Instagram" too if you will set up Instagram) → Business portfolio (or skip) → Create.', link: { label: 'Open Meta for Developers', href: 'https://developers.facebook.com/apps' } },
        { title: 'Add the redirect URL', body: 'Use cases → Facebook Login for Business (or Facebook Login) → Settings → Valid OAuth Redirect URIs → paste → Save changes.', copy: uri('facebook', 'Redirect URL') },
        { title: 'Add testers while you wait for review', body: 'When someone clicks Connect Facebook, their Facebook ID appears at the top of this page with the link to add them.' },
        { title: 'Copy App ID and App Secret', body: 'App settings → Basic → App ID and App Secret (click Show). Paste them below, then Save and test.' },
        { title: 'Going live for customers', body: 'App Review → request pages_show_list, pages_manage_posts and pages_read_engagement; complete Business Verification; switch the app to Live.' },
      ];
    case 'INSTAGRAM':
      return [
        { title: 'Set up the Meta app first', body: 'Instagram uses the same app as Facebook Pages, so the Meta app above must show "Set up". It also needs the use case "Manage messaging & content on Instagram".', link: { label: 'Open Meta for Developers', href: 'https://developers.facebook.com/apps' } },
        { title: 'Connect your business portfolio', body: 'Use cases → Instagram → Customize → API setup with Unified login → Business portfolio. Pick your company’s portfolio.', hint: '"Configure your app" appears on that page.' },
        { title: 'Create a configuration', body: 'Configure your app → Create new configuration. Keep instagram_basic, instagram_manage_messages (Meta requires it) and instagram_content_publish. Edit permissions to remove the ads ones, then click Use this configuration.' },
        { title: 'Add the redirect URL', body: 'On the same page: Redirect URL → paste → Save.', copy: uri('instagram', 'Redirect URL') },
        { title: 'Copy the configuration ID and paste it below', body: 'It is the number after config_id= in the Login URL. It is not a secret.' },
        { title: 'Going live for customers', body: 'App Review → request Advanced Access to each permission in the configuration; complete Business Verification; switch the app to Live.' },
      ];
    case 'X':
      return [
        { title: 'Open the X Developer Console', body: 'Sign in, create a project and an app (or open your existing app). Add credits under Billing (pay-per-use).', link: { label: 'Open X Developer Console', href: 'https://developer.x.com/en/portal/dashboard' } },
        { title: 'Set up user authentication', body: 'Your app → User authentication settings → Set up. App permissions: "Read and write". Type of App: "Web App, Automated App or Bot" (confidential client).' },
        { title: 'Add the callback URL', body: 'Callback URI / Redirect URL → paste. Website URL → your site (e.g. https://go4database.in) → Save.', copy: copyUris('Callback URL')[0] },
        { title: 'Copy the OAuth 2.0 Client ID and Secret', body: 'Keys and tokens → OAuth 2.0 Client ID and Client Secret (the secret shows once; regenerate if lost). Paste below, then Save and Test.' },
      ];
    case 'TELEGRAM_BOT':
      return [
        { title: 'Create the bot', body: 'Open @BotFather → Start → /newbot → a name (e.g. "Go4 Publisher") → a username ending in "bot".', link: { label: 'Open @BotFather', href: 'https://t.me/BotFather' } },
        { title: 'Copy the token', body: 'BotFather replies with a token like 123456789:AAH… Paste it below, then Save and Test.', hint: 'Test shows the bot’s @username; users will add that bot to their channels.' },
        { title: 'Optional: make it look official', body: 'In BotFather: /setuserpic, /setdescription and /setabouttext.' },
      ];
  }
}

/** Live check of the admin's pasted app credentials. */
export function checkAppField(app: PlatformAppId, which: 'clientId' | 'secret', raw: string): FieldCheck {
  const v = raw.trim();
  if (!v) return { ok: false };
  if (/\s/.test(v)) return { ok: false, message: 'Remove the spaces; paste the value exactly as shown.' };
  if (app === 'TELEGRAM_BOT') return TELEGRAM_TOKEN_RE.test(v) ? { ok: true } : { ok: false, message: 'A bot token looks like 123456789:AAH…' };
  if (app === 'INSTAGRAM') return /^\d{5,30}$/.test(v) ? { ok: true } : { ok: false, message: 'The configuration ID is a number only. Copy what comes after config_id= in the Login URL.' };
  const meta = app === 'META';
  if (meta && which === 'clientId') return /^\d{10,20}$/.test(v) ? { ok: true } : { ok: false, message: 'The app ID is a number, like 1234567890123456.' };
  if (meta && which === 'secret') return /^[a-f0-9]{32}$/i.test(v) ? { ok: true } : { ok: false, message: 'The app secret is 32 letters and numbers. Click "Show" and copy all of it.' };
  if (v.length < 10) return { ok: false, message: 'That looks too short. Copy the whole value.' };
  return { ok: true };
}
