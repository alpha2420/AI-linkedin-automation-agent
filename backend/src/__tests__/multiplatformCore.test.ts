import { afterEach, describe, expect, it } from 'vitest';
import { countChars, validateForPlatform } from '../services/platforms/validation';
import { aggregateStatus } from '../services/platforms/postStatus';
import { jitterMinute, localParts, suggestTimes, type HistorySample } from '../services/platforms/bestTime';
import { signMediaToken, signMediaUrl, verifyMediaToken } from '../services/platforms/publicMedia';
import { decryptSecret, encryptSecret } from '../services/secretBox';
import { encryptSecret as legacyEncrypt } from '../services/accountProxy';
import { maskHint, splitFields, toPublicConnection } from '../services/platforms/connections';
import { buildRegistry } from '../services/platforms/registry';
import { fitToLimit, rewriteForPlatform } from '../services/platforms/rewrite';
import { effectiveMediaType } from '../services/platforms/targetDispatcher';
import type { Capabilities, PlatformId } from '../services/platforms/types';

const registry = buildRegistry(async () => { throw new Error('no network in tests'); });
const caps = (id: PlatformId): Capabilities => registry.get(id)!.capabilities;
const base = { publicMediaAvailable: true, connected: true };
const codes = (issues: { code: string; level: string }[], level = 'error') => issues.filter((i) => i.level === level).map((i) => i.code);

describe('validateForPlatform', () => {
  it('X counts every link as 23 characters', () => {
    const url = `https://example.com/${'a'.repeat(100)}`;
    expect(countChars(`Read ${url}`, caps('X'))).toBe(5 + 23);
    expect(codes(validateForPlatform(caps('X'), { ...base, platformName: 'X', text: `${'x'.repeat(257)} ${url}`, mediaType: 'NONE' }))).toEqual(['TOO_LONG']);
    expect(codes(validateForPlatform(caps('X'), { ...base, platformName: 'X', text: `${'x'.repeat(256)} ${url}`, mediaType: 'NONE' }))).toEqual([]);
  });

  it('applies each platform text limit', () => {
    const limits: Array<[PlatformId, number]> = [['LINKEDIN', 3000], ['TELEGRAM', 4096], ['DISCORD', 2000], ['FACEBOOK', 63206], ['INSTAGRAM', 2200], ['X', 280]];
    for (const [id, limit] of limits) {
      const mediaType = id === 'INSTAGRAM' ? 'IMAGE' : 'NONE';
      expect(codes(validateForPlatform(caps(id), { ...base, platformName: id, text: 'a'.repeat(limit), mediaType }))).not.toContain('TOO_LONG');
      expect(codes(validateForPlatform(caps(id), { ...base, platformName: id, text: 'a'.repeat(limit + 1), mediaType }))).toContain('TOO_LONG');
    }
  });

  it('Telegram captions are limited to 1024 characters when media is attached', () => {
    expect(codes(validateForPlatform(caps('TELEGRAM'), { ...base, platformName: 'Telegram', text: 'a'.repeat(1025), mediaType: 'IMAGE' }))).toContain('TOO_LONG');
    expect(codes(validateForPlatform(caps('TELEGRAM'), { ...base, platformName: 'Telegram', text: 'a'.repeat(1025), mediaType: 'NONE' }))).toEqual([]);
  });

  it('Instagram needs media; LinkedIn has no video in v1; PDFs only on LinkedIn', () => {
    expect(codes(validateForPlatform(caps('INSTAGRAM'), { ...base, platformName: 'Instagram', text: 'Hi', mediaType: 'NONE' }))).toContain('MEDIA_REQUIRED');
    const video = validateForPlatform(caps('LINKEDIN'), { ...base, platformName: 'LinkedIn', text: 'Hi', mediaType: 'VIDEO' });
    expect(codes(video)).toContain('VIDEO_UNSUPPORTED');
    expect(video.find((i) => i.code === 'VIDEO_UNSUPPORTED')!.message).toBe('Video not supported on LinkedIn in this version.');
    expect(codes(validateForPlatform(caps('X'), { ...base, platformName: 'X', text: 'Hi', mediaType: 'DOCUMENT' }))).toContain('DOCUMENT_UNSUPPORTED');
    expect(codes(validateForPlatform(caps('LINKEDIN'), { ...base, platformName: 'LinkedIn', text: 'Hi', mediaType: 'DOCUMENT' }))).toEqual([]);
  });

  it('checks media size, PUBLIC_BASE_URL for Instagram, and the connection', () => {
    expect(codes(validateForPlatform(caps('DISCORD'), { ...base, platformName: 'Discord', text: 'Hi', mediaType: 'VIDEO', mediaBytes: 26 * 1024 * 1024 }))).toContain('MEDIA_TOO_LARGE');
    expect(codes(validateForPlatform(caps('INSTAGRAM'), { ...base, publicMediaAvailable: false, platformName: 'Instagram', text: 'Hi', mediaType: 'IMAGE' }))).toContain('PUBLIC_MEDIA_UNAVAILABLE');
    expect(codes(validateForPlatform(caps('TELEGRAM'), { ...base, connected: false, platformName: 'Telegram', text: 'Hi', mediaType: 'NONE' }))).toContain('NOT_CONNECTED');
  });

  it('aspect-ratio advice is a warning, never an error', () => {
    const issues = validateForPlatform(caps('INSTAGRAM'), { ...base, platformName: 'Instagram', text: 'Hi', mediaType: 'IMAGE' });
    expect(codes(issues)).toEqual([]);
    expect(codes(issues, 'warning')).toContain('ASPECT_RATIO');
  });
});

describe('aggregateStatus', () => {
  const t = (...statuses: string[]) => statuses.map((status) => ({ status }));
  it.each([
    [[], 'DRAFT'],
    [['PUBLISHED', 'PUBLISHED'], 'PUBLISHED'],
    [['PUBLISHED', 'PROCESSING'], 'PROCESSING'],
    [['SCHEDULED', 'FAILED'], 'SCHEDULED'],
    [['FAILED', 'MISSED', 'CANCELLED'], 'FAILED'],
    [['PUBLISHED', 'FAILED'], 'PARTIAL'],
    [['PUBLISHED', 'CANCELLED'], 'PARTIAL'],
    [['DRAFT', 'DRAFT'], 'DRAFT'],
    [['PUBLISHED', 'DRAFT'], 'PARTIAL'],
    [['PROCESSING', 'SCHEDULED'], 'PROCESSING'],
  ])('%j → %s', (statuses, expected) => {
    expect(aggregateStatus(t(...(statuses as string[])))).toBe(expected);
  });
});

describe('suggestTimes', () => {
  const from = new Date('2027-03-10T12:00:00Z'); // Wednesday

  it('is deterministic, labelled with reasons, and at least 15 minutes ahead', () => {
    const a = suggestTimes('LINKEDIN', 'Europe/London', [], from, { userId: 'u1' });
    const b = suggestTimes('LINKEDIN', 'Europe/London', [], from, { userId: 'u1' });
    expect(a).toEqual(b);
    expect(a).toHaveLength(3);
    for (const s of a) {
      expect(new Date(s.at).getTime()).toBeGreaterThanOrEqual(from.getTime() + 15 * 60_000);
      expect(s.reason.length).toBeGreaterThan(5);
      expect(s.score).toBeGreaterThan(0);
      expect(s.score).toBeLessThanOrEqual(1);
    }
    // one suggestion per day
    expect(new Set(a.map((s) => localParts(new Date(s.at), 'Europe/London').dateKey)).size).toBe(3);
  });

  it('uses a per-user minute so customers do not all post at :00', () => {
    const minute = jitterMinute('u1', 'LINKEDIN');
    expect(minute).toBeGreaterThanOrEqual(5);
    expect(minute).toBeLessThanOrEqual(25);
    for (const s of suggestTimes('LINKEDIN', 'UTC', [], from, { userId: 'u1' })) expect(new Date(s.at).getUTCMinutes()).toBe(minute);
  });

  it('keeps local hours across the US daylight-saving change (America/New_York, March)', () => {
    const s = suggestTimes('TELEGRAM', 'America/New_York', [], new Date('2027-03-13T00:00:00Z'), { userId: 'u1', days: 3, limit: 3 });
    const hours = s.map((x) => localParts(new Date(x.at), 'America/New_York').hour);
    expect(hours.every((h) => h === 9)).toBe(true); // 09:xx local before and after 14 March
    const utcHours = s.map((x) => new Date(x.at).getUTCHours());
    expect(utcHours).toContain(14); // EST
    expect(utcHours).toContain(13); // EDT
  });

  it('avoids hours already taken by other scheduled posts', () => {
    const first = suggestTimes('X', 'UTC', [], from, { userId: 'u1' })[0];
    const next = suggestTimes('X', 'UTC', [], from, { userId: 'u1', taken: [new Date(first.at)] });
    expect(next.map((s) => s.at)).not.toContain(first.at);
  });

  it('history changes the ranking only with at least 5 samples', () => {
    // Sunday 15:00 UTC is outside LinkedIn's default windows; history says it performs best.
    const sunday = (week: number) => new Date(Date.UTC(2027, 1, 7 + 7 * week, 15, 10));
    const strong: HistorySample[] = [0, 1, 2, 3, 4].map((w) => ({ publishedAt: sunday(w), engagement: 500 }));
    const four = suggestTimes('LINKEDIN', 'UTC', strong.slice(0, 4), from, { userId: 'u1', days: 7, limit: 7 });
    expect(four.some((s) => new Date(s.at).getUTCDay() === 0)).toBe(false);
    const five = suggestTimes('LINKEDIN', 'UTC', strong, from, { userId: 'u1', days: 7, limit: 7 });
    const sundaySlot = five.find((s) => new Date(s.at).getUTCDay() === 0);
    expect(sundaySlot?.reason).toMatch(/Your posts here did best on Sun ~15:00/);
  });
});

describe('public media links', () => {
  const original = process.env.PUBLIC_BASE_URL;
  afterEach(() => { process.env.PUBLIC_BASE_URL = original; });

  it('signs an owned upload and verifies it back to that one file', () => {
    process.env.PUBLIC_BASE_URL = 'https://go4database.in/linkedin-api/';
    const url = signMediaUrl('https://go4database.in/linkedin-api/uploads/user-1/123_post.png')!;
    expect(url).toMatch(/^https:\/\/go4database\.in\/linkedin-api\/media\/p\/[\w-]+\.[\w-]+\.png$/);
    const token = url.split('/media/p/')[1];
    const verified = verifyMediaToken(token)!;
    expect(verified.ownerId).toBe('user-1');
    expect(verified.filename).toBe('123_post.png');
    expect(verified.filePath.endsWith('/uploads/user-1/123_post.png')).toBe(true);
  });

  it('rejects expired, tampered and path-traversal tokens', () => {
    const expired = signMediaToken('/uploads/user-1/a.png', 1, Date.now() - 2 * 60_000)!;
    expect(verifyMediaToken(expired)).toBeNull();
    const good = signMediaToken('/uploads/user-1/a.png')!;
    const [payload, sig] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ o: 'user-2', f: 'a.png', e: Date.now() + 60_000 })).toString('base64url');
    expect(verifyMediaToken(`${forged}.${sig}`)).toBeNull();
    expect(verifyMediaToken(`${payload}.${sig}x`)).toBeNull();
    expect(signMediaToken('/uploads/user-1/../secret')).toBeNull();
    expect(signMediaToken('/uploads/a.png')).toBeNull(); // legacy upload without an owner folder
    expect(verifyMediaToken('../../etc/passwd')).toBeNull();
  });

  it('returns null without PUBLIC_BASE_URL', () => {
    delete process.env.PUBLIC_BASE_URL;
    expect(signMediaUrl('/uploads/user-1/a.png')).toBeNull();
  });
});

describe('secrets', () => {
  it('round-trips, is bound to its row id, and old proxy imports still work', () => {
    const stored = encryptSecret('{"botToken":"123:abc"}', 'conn-1');
    expect(stored).not.toContain('abc');
    expect(decryptSecret(stored, 'conn-1')).toBe('{"botToken":"123:abc"}');
    expect(decryptSecret(stored, 'conn-2')).toBeNull();
    expect(decryptSecret(legacyEncrypt('pw', 'acct'), 'acct')).toBe('pw');
  });

  it('the client view of a connection never contains the secret', () => {
    const secret = encryptSecret(JSON.stringify({ pageAccessToken: 'EAAG-super-secret-token-a91f' }), 'c1');
    const view = toPublicConnection({
      id: 'c1', platform: 'FACEBOOK', label: 'Acme', publicConfig: '{"pageId":"123"}', secret,
      secretHint: maskHint('EAAG-super-secret-token-a91f'), status: 'ACTIVE', lastError: null, lastCheckedAt: null,
    });
    const json = JSON.stringify(view);
    expect(json).not.toContain('super-secret');
    expect(json).not.toContain(secret);
    expect(view.secretHint).toBe('••••a91f');
    expect(view.config).toEqual({ pageId: '123' });
  });

  it('splits submitted fields into secrets and public config by the adapter field list', () => {
    const { creds, config } = splitFields(registry.get('TELEGRAM')!, { botToken: ' 1:abc ', chatId: '@acme', extra: 'ignored' });
    expect(creds).toEqual({ botToken: '1:abc' });
    expect(config).toEqual({ chatId: '@acme' });
  });
});

describe('rewrite', () => {
  it('keeps the result within the platform limit and strips wrapping quotes', async () => {
    const result = await rewriteForPlatform('Original post', 'X', 'X', caps('X'), 'NONE', null, async () => `"${'word '.repeat(100)}"`);
    expect(result.chars).toBeLessThanOrEqual(280);
    expect(result.maxChars).toBe(280);
    expect(result.text.startsWith('"')).toBe(false);
    expect(fitToLimit('short', 280, {})).toBe('short');
  });
});

describe('effectiveMediaType', () => {
  it('prefers the stored type, then infers from the files', () => {
    expect(effectiveMediaType({ mediaType: 'VIDEO', videoUrl: '/uploads/u/v.mp4' })).toBe('VIDEO');
    expect(effectiveMediaType({ mediaType: 'NONE', imageUrl: '/uploads/u/a.pdf' })).toBe('DOCUMENT');
    expect(effectiveMediaType({ mediaType: 'NONE', imageUrl: '/uploads/u/a.png' })).toBe('IMAGE');
    expect(effectiveMediaType({ mediaType: 'IMAGE' })).toBe('NONE');
  });
});
