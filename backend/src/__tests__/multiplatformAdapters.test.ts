import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTelegramPublisher } from '../services/platforms/adapters/telegram';
import { createDiscordPublisher, isDiscordWebhookUrl } from '../services/platforms/adapters/discord';
import { createFacebookPublisher } from '../services/platforms/adapters/facebook';
import { createInstagramPublisher } from '../services/platforms/adapters/instagram';
import { createXPublisher } from '../services/platforms/adapters/x';
import { createLinkedInPublisher } from '../services/platforms/adapters/linkedin';
import { PlatformError, isRetryable, requestJson, type HttpClient } from '../services/platforms/http';
import { oauth1Header, oauth1Signature } from '../services/platforms/oauth1';
import type { PublishInput } from '../services/platforms/types';

interface Call { url: string; init?: RequestInit }

/** Fake platform: answers each call from a queue of [status, body] and records the requests. */
function fakeHttp(responses: Array<[number, unknown] | Error>) {
  const calls: Call[] = [];
  const http: HttpClient = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`Unexpected request to ${url}`);
    if (next instanceof Error) throw next;
    if (next[0] === 204) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(next[1]), { status: next[0], headers: { 'Content-Type': 'application/json' } });
  };
  return { http, calls };
}

const jsonBody = (call: Call) => JSON.parse(String(call.init?.body));
const formBodyOf = (call: Call) => new URLSearchParams(String(call.init?.body));

let dir: string;
let imagePath: string;
let videoPath: string;
const text: PublishInput = { text: 'Hello world', mediaType: 'NONE', userId: 'u1' };

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-adapters-'));
  imagePath = path.join(dir, 'a.png');
  videoPath = path.join(dir, 'v.mp4');
  fs.writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  fs.writeFileSync(videoPath, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(32)]));
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('Telegram', () => {
  const token = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef12';

  it('sends a text message with sendMessage and links public channels', async () => {
    const { http, calls } = fakeHttp([[200, { ok: true, result: { message_id: 42 } }]]);
    const result = await createTelegramPublisher(http).publish(text, { botToken: token }, { chatId: '@acme', chatUsername: 'acme' });
    expect(calls[0].url).toBe(`https://api.telegram.org/bot${token}/sendMessage`);
    expect(jsonBody(calls[0])).toEqual({ chat_id: '@acme', text: 'Hello world' });
    expect(result).toEqual({ externalId: '42', url: 'https://t.me/acme/42' });
  });

  it('sends an image with sendPhoto and the text as caption', async () => {
    const { http, calls } = fakeHttp([[200, { ok: true, result: { message_id: 7 } }]]);
    const result = await createTelegramPublisher(http).publish({ ...text, mediaType: 'IMAGE', imagePath }, { botToken: token }, { chatId: '-100123' });
    expect(calls[0].url).toMatch(/\/sendPhoto$/);
    const form = calls[0].init?.body as FormData;
    expect(form.get('caption')).toBe('Hello world');
    expect(form.get('chat_id')).toBe('-100123');
    expect(form.get('photo')).toBeInstanceOf(Blob);
    expect(result.url).toBeNull(); // private chat: no public link
  });

  it('test() blames the right field', async () => {
    const bad = await createTelegramPublisher(fakeHttp([]).http).test({ botToken: 'nope' }, { chatId: '@a' });
    expect(bad).toMatchObject({ ok: false, field: 'botToken' });
    const noChat = await createTelegramPublisher(fakeHttp([[200, { ok: true, result: {} }], [400, { ok: false, description: 'chat not found' }]]).http).test({ botToken: token }, { chatId: '@missing' });
    expect(noChat).toMatchObject({ ok: false, field: 'chatId' });
    const ok = await createTelegramPublisher(fakeHttp([[200, { ok: true, result: {} }], [200, { ok: true, result: { id: -1, title: 'Acme updates', username: 'acme' } }]]).http).test({ botToken: token }, { chatId: '@acme' });
    expect(ok).toEqual({ ok: true, label: 'Acme updates', config: { chatId: '@acme', chatUsername: 'acme' } });
  });

  it('a dropped connection on the sending call is not retried (it may have been posted)', async () => {
    const { http } = fakeHttp([new TypeError('fetch failed')]);
    const error = await createTelegramPublisher(http).publish(text, { botToken: token }, { chatId: '@a' }).catch((e) => e);
    expect(error).toBeInstanceOf(PlatformError);
    expect(isRetryable(error)).toBe(false);
  });
});

describe('Discord', () => {
  const webhookUrl = 'https://discord.com/api/webhooks/123456/abcDEF_-123';

  it('posts with ?wait=true and builds a message link', async () => {
    const { http, calls } = fakeHttp([[200, { id: '999', channel_id: '55' }]]);
    const result = await createDiscordPublisher(http).publish(text, { webhookUrl }, { guildId: '11' });
    expect(calls[0].url).toBe(`${webhookUrl}?wait=true`);
    expect(jsonBody(calls[0])).toEqual({ content: 'Hello world' });
    expect(result).toEqual({ externalId: '999', url: 'https://discord.com/channels/11/55/999' });
  });

  it('only accepts real Discord webhook URLs (no requests to other hosts)', async () => {
    expect(isDiscordWebhookUrl(webhookUrl)).toBe(true);
    expect(isDiscordWebhookUrl('https://evil.example/api/webhooks/1/x')).toBe(false);
    expect(isDiscordWebhookUrl('http://discord.com/api/webhooks/1/x')).toBe(false);
    const { http, calls } = fakeHttp([]);
    expect(await createDiscordPublisher(http).test({ webhookUrl: 'https://evil.example/x' }, {})).toMatchObject({ ok: false, field: 'webhookUrl' });
    expect(calls).toHaveLength(0);
  });

  it('attaches media as a multipart file', async () => {
    const { http, calls } = fakeHttp([[200, { id: '1' }]]);
    await createDiscordPublisher(http).publish({ ...text, mediaType: 'VIDEO', videoPath }, { webhookUrl }, {});
    const form = calls[0].init?.body as FormData;
    expect(JSON.parse(String(form.get('payload_json')))).toEqual({ content: 'Hello world' });
    expect(form.get('files[0]')).toBeInstanceOf(Blob);
  });
});

describe('Facebook', () => {
  it('text goes to /feed, images to /photos', async () => {
    const feed = fakeHttp([[200, { id: '1_2' }]]);
    const r1 = await createFacebookPublisher(feed.http).publish(text, { pageAccessToken: 'tok' }, { pageId: '12345' });
    expect(feed.calls[0].url).toMatch(/graph\.facebook\.com\/v[\d.]+\/12345\/feed$/);
    expect(formBodyOf(feed.calls[0]).get('message')).toBe('Hello world');
    expect(r1).toEqual({ externalId: '1_2', url: 'https://www.facebook.com/1_2' });

    const photo = fakeHttp([[200, { id: 'p1', post_id: '1_3' }]]);
    const r2 = await createFacebookPublisher(photo.http).publish({ ...text, mediaType: 'IMAGE', imagePath }, { pageAccessToken: 'tok' }, { pageId: '12345' });
    expect(photo.calls[0].url).toMatch(/\/12345\/photos$/);
    expect((photo.calls[0].init?.body as FormData).get('caption')).toBe('Hello world');
    expect(r2.externalId).toBe('1_3');
  });

  it('videos go to graph-video /videos', async () => {
    const { http, calls } = fakeHttp([[200, { id: 'v9' }]]);
    const result = await createFacebookPublisher(http).publish({ ...text, mediaType: 'VIDEO', videoPath }, { pageAccessToken: 'tok' }, { pageId: '12345' });
    expect(calls[0].url).toMatch(/graph-video\.facebook\.com\/v[\d.]+\/12345\/videos$/);
    expect(result.url).toBe('https://www.facebook.com/12345/videos/v9');
  });

  const creds = { pageAccessToken: 'EAAB-a-long-enough-token' };
  const check = (response: [number, unknown], pageId = '12345') => createFacebookPublisher(fakeHttp([response]).http).test(creds, { pageId });

  it('accepts a Page token for that Page', async () => {
    expect(await check([200, { id: '12345', name: 'Acme', category: 'Software' }])).toEqual({ ok: true, label: 'Acme', config: { pageId: '12345' } });
  });

  it('refuses a personal account, however Facebook reports it', async () => {
    const personal = { ok: false, field: 'pageAccessToken', error: expect.stringMatching(/personal Facebook account/) };
    expect(await check([400, { error: { code: 100, message: '(#100) Tried accessing nonexisting field (category) on node type (User)' } }])).toEqual(personal);
    expect(await check([200, { id: '12345', name: 'A Person' }])).toEqual(personal);
  });

  it('names the right Page ID when the token is for another Page, and reports a dead token', async () => {
    expect(await check([200, { id: '99999', name: 'Beta', category: 'Shop' }])).toMatchObject({ ok: false, field: 'pageId', error: expect.stringContaining('99999') });
    expect(await check([400, { error: { code: 190, message: 'Error validating access token' } }])).toMatchObject({ ok: false, field: 'pageAccessToken', error: expect.stringMatching(/rejected/) });
  });

  it('explains a post refused because the connection is a personal profile', async () => {
    const { http } = fakeHttp([[403, { error: { code: 200, message: '(#200) The permission(s) publish_actions are not available. It has been deprecated.' } }]]);
    const error: any = await createFacebookPublisher(http).publish(text, creds, { pageId: '12345' }).catch((e) => e);
    expect(error).toBeInstanceOf(PlatformError);
    expect(error).toMatchObject({ retryable: false, authExpired: true, message: expect.stringMatching(/tick your Page/) });
    expect(error.message).not.toMatch(/publish_actions/);
  });
});

describe('Instagram', () => {
  const opts = { sleep: async () => {}, pollIntervalMs: 1, imageTimeoutMs: 50 };
  const input: PublishInput = { ...text, mediaType: 'IMAGE', imagePath: '/x.png', publicMediaUrl: 'https://pub.example/media/p/t.png' };

  it('creates a container, waits until FINISHED, then publishes', async () => {
    const { http, calls } = fakeHttp([
      [200, { id: 'c1' }],
      [200, { status_code: 'IN_PROGRESS' }],
      [200, { status_code: 'FINISHED' }],
      [200, { id: 'm1' }],
      [200, { permalink: 'https://instagram.com/p/abc' }],
    ]);
    const result = await createInstagramPublisher(http, opts).publish(input, { pageAccessToken: 'tok' }, { igUserId: '17841' });
    expect(calls[0].url).toMatch(/\/17841\/media$/);
    expect(formBodyOf(calls[0]).get('image_url')).toBe('https://pub.example/media/p/t.png');
    expect(formBodyOf(calls[0]).get('caption')).toBe('Hello world');
    expect(calls[3].url).toMatch(/\/17841\/media_publish$/);
    expect(formBodyOf(calls[3]).get('creation_id')).toBe('c1');
    expect(result).toEqual({ externalId: 'm1', url: 'https://instagram.com/p/abc' });
  });

  it('videos are published as Reels', async () => {
    const { http, calls } = fakeHttp([[200, { id: 'c2' }], [200, { status_code: 'FINISHED' }], [200, { id: 'm2' }], [500, {}]]);
    const result = await createInstagramPublisher(http, opts).publish({ ...input, mediaType: 'VIDEO', videoPath: '/v.mp4' }, { pageAccessToken: 'tok' }, { igUserId: '17841' });
    expect(formBodyOf(calls[0]).get('media_type')).toBe('REELS');
    expect(formBodyOf(calls[0]).get('video_url')).toBe(input.publicMediaUrl);
    expect(result).toEqual({ externalId: 'm2', url: null }); // permalink failure never fails a live post
  });

  it('gives a clear error when processing never finishes, and never publishes', async () => {
    const responses: Array<[number, unknown]> = [[200, { id: 'c3' }]];
    for (let i = 0; i < 500; i++) responses.push([200, { status_code: 'IN_PROGRESS' }]);
    const { http, calls } = fakeHttp(responses);
    const error = await createInstagramPublisher(http, { ...opts, imageTimeoutMs: 0 }).publish(input, { pageAccessToken: 'tok' }, { igUserId: '17841' }).catch((e) => e);
    expect(error.message).toMatch(/did not finish processing/);
    expect(calls.some((c) => c.url.includes('media_publish'))).toBe(false);
  });

  it('refuses without a public media URL', async () => {
    const error = await createInstagramPublisher(fakeHttp([]).http, opts).publish({ ...input, publicMediaUrl: undefined }, { pageAccessToken: 'tok' }, { igUserId: '1' }).catch((e) => e);
    expect(error.message).toMatch(/PUBLIC_BASE_URL/);
  });
});

describe('X', () => {
  const creds = { apiKey: 'ck', apiSecret: 'cs', accessToken: 'at', accessSecret: 'as' };

  it('posts JSON to /2/tweets with an OAuth 1.0a header', async () => {
    const { http, calls } = fakeHttp([[201, { data: { id: '777' } }]]);
    const result = await createXPublisher(http).publish(text, creds, {});
    expect(calls[0].url).toBe('https://api.twitter.com/2/tweets');
    expect(jsonBody(calls[0])).toEqual({ text: 'Hello world' });
    expect((calls[0].init?.headers as any).Authorization).toMatch(/^OAuth .*oauth_signature="/);
    expect(result).toEqual({ externalId: '777', url: 'https://x.com/i/web/status/777' });
  });

  it('uploads an image first and attaches its media id', async () => {
    const { http, calls } = fakeHttp([[200, { media_id_string: 'm55' }], [201, { data: { id: '1' } }]]);
    await createXPublisher(http).publish({ ...text, mediaType: 'IMAGE', imagePath }, creds, {});
    expect(calls[0].url).toBe('https://upload.twitter.com/1.1/media/upload.json');
    expect(jsonBody(calls[1])).toEqual({ text: 'Hello world', media: { media_ids: ['m55'] } });
  });

  it('uploads video in INIT / APPEND / FINALIZE steps and waits for processing', async () => {
    const { http, calls } = fakeHttp([
      [202, { media_id_string: 'v1' }],
      [204, {}],
      [200, { processing_info: { state: 'pending', check_after_secs: 1 } }],
      [200, { processing_info: { state: 'succeeded' } }],
      [201, { data: { id: '2' } }],
    ]);
    await createXPublisher(http, { sleep: async () => {} }).publish({ ...text, mediaType: 'VIDEO', videoPath }, creds, {});
    expect(formBodyOf(calls[0]).get('command')).toBe('INIT');
    expect((calls[1].init?.body as FormData).get('command')).toBe('APPEND');
    expect(formBodyOf(calls[2]).get('command')).toBe('FINALIZE');
    expect(calls[3].url).toContain('command=STATUS');
    expect(jsonBody(calls[4]).media).toEqual({ media_ids: ['v1'] });
  });

  it('signature matches the published X/Twitter OAuth 1.0a example', () => {
    const sig = oauth1Signature(
      'POST', 'https://api.twitter.com/1.1/statuses/update.json?include_entities=true',
      { status: 'Hello Ladies + Gentlemen, a signed OAuth request!' },
      {
        oauth_consumer_key: 'xvz1evFS4wEEPTGEFPHBog', oauth_nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
        oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: '1318622958',
        oauth_token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', oauth_version: '1.0',
      },
      'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
    );
    expect(sig).toBe('hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
    const header = oauth1Header('GET', 'https://api.twitter.com/2/users/me', { consumerKey: 'a', consumerSecret: 'b', token: 'c', tokenSecret: 'd' }, {}, { nonce: 'n', timestamp: '1' });
    expect(header).toContain('oauth_consumer_key="a"');
    expect(header).not.toContain('"b"');
  });
});

describe('LinkedIn adapter', () => {
  it('passes the OAuth credentials and returns the post link', async () => {
    const calls: any[] = [];
    const publisher = createLinkedInPublisher(async (p) => { calls.push(p); return { urn: 'urn:li:share:9', mediaCategory: 'NONE' }; }, () => false);
    const result = await publisher.publish({ ...text, title: 'T' }, { accessToken: 'tok', personId: 'p1' }, {});
    expect(calls[0]).toMatchObject({ accessToken: 'tok', personId: 'p1', userId: 'u1', content: 'Hello world', imageUrl: null });
    expect(result).toEqual({ externalId: 'urn:li:share:9', url: 'https://www.linkedin.com/feed/update/urn:li:share:9/' });
  });

  it('an attachment failure is final (not retried)', async () => {
    class MediaErr extends Error {}
    const publisher = createLinkedInPublisher(async () => { throw new MediaErr('Image was not published: bad'); }, (e) => e instanceof MediaErr);
    const error = await publisher.publish({ ...text, mediaType: 'IMAGE', imageUrl: '/uploads/u1/a.png' }, { accessToken: 't', personId: 'p' }, {}).catch((e) => e);
    expect(isRetryable(error)).toBe(false);
  });
});

describe('requestJson retry classification', () => {
  it('429 and 5xx are retryable on safe calls; only 429 on the creating call', async () => {
    for (const [status, safe, expected] of [[429, true, true], [503, true, true], [400, true, false], [503, false, false], [429, false, true]] as const) {
      const { http } = fakeHttp([[status, { error: { message: 'x' } }]]);
      const error = await requestJson(http, 'https://p.example', {}, 'step', { safeToRetry: safe }).catch((e) => e);
      expect(isRetryable(error)).toBe(expected);
    }
  });
});
