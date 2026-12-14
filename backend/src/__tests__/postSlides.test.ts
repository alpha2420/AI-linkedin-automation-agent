import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTelegramPublisher } from '../services/platforms/adapters/telegram';
import { createDiscordPublisher } from '../services/platforms/adapters/discord';
import { createFacebookPublisher } from '../services/platforms/adapters/facebook';
import { createInstagramPublisher } from '../services/platforms/adapters/instagram';
import { createXPublisher } from '../services/platforms/adapters/x';
import { createLinkedInPublisher } from '../services/platforms/adapters/linkedin';
import type { HttpClient } from '../services/platforms/http';
import type { PublishInput } from '../services/platforms/types';
import { jpegInfo, postImageUrls, slidesPdf } from '../services/platforms/slides';
import { validateForPlatform } from '../services/platforms/validation';

// A post with several pictures, on every platform.

const uploads = vi.hoisted(() => ({ files: new Map<string, Buffer>() }));
vi.mock('../db', () => ({ default: {} }));
vi.mock('../services/uploadMedia', async (original) => ({
  ...(await original<typeof import('../services/uploadMedia')>()),
  readOwnedUpload: vi.fn(async (url: string) => uploads.files.get(url) ?? null),
}));

import { linkedInCommentary, publishToLinkedIn } from '../services/publisher';

/** The smallest header a JPEG reader needs: start, an APP0 segment, then the frame header. */
function jpeg(width: number, height: number, components = 3): Buffer {
  const frame = Buffer.alloc(10 + components * 3);
  frame.writeUInt16BE(0xffc2, 0); // progressive
  frame.writeUInt16BE(8 + components * 3, 2);
  frame[4] = 8;
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  frame[9] = components;
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2]), frame, Buffer.from([0xff, 0xd9])]);
}

interface Call { url: string; init?: RequestInit }
function fakeHttp(responses: Array<[number, unknown]>) {
  const calls: Call[] = [];
  const http: HttpClient = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`Unexpected request to ${url}`);
    return new Response(JSON.stringify(next[1]), { status: next[0] });
  };
  return { http, calls };
}
const formOf = (call: Call) => new URLSearchParams(String(call.init?.body));

let dir: string;
let input: PublishInput;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slides-'));
  const paths = [1, 2, 3].map((n) => path.join(dir, `${n}.jpg`));
  paths.forEach((p) => fs.writeFileSync(p, jpeg(1080, 1350)));
  input = {
    text: 'Three tips', mediaType: 'IMAGE', userId: 'u1', imagePath: paths[0], imagePaths: paths,
    imageUrl: '/uploads/u1/1.jpg', imageUrls: [1, 2, 3].map((n) => `/uploads/u1/${n}.jpg`),
    publicMediaUrl: 'https://pub.example/1.jpg', publicMediaUrls: [1, 2, 3].map((n) => `https://pub.example/${n}.jpg`),
  };
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('several pictures on each platform', () => {
  it('Instagram: a container per picture, then one carousel with the caption', async () => {
    const ready: [number, unknown] = [200, { status_code: 'FINISHED' }];
    const { http, calls } = fakeHttp([[200, { id: 'a' }], [200, { id: 'b' }], [200, { id: 'c' }], ready, ready, ready, [200, { id: 'parent' }], ready, [200, { id: 'm1' }], [200, { permalink: 'https://instagram.com/p/x' }]]);
    const result = await createInstagramPublisher(http, { sleep: async () => {} }).publish(input, { accessToken: 't' }, { igUserId: '17841', mode: 'instagram_unified' });
    const child = formOf(calls[1]);
    expect(child.get('image_url')).toBe('https://pub.example/2.jpg');
    expect(child.get('is_carousel_item')).toBe('true');
    expect(child.get('caption')).toBeNull();
    const parent = formOf(calls[6]);
    expect(Object.fromEntries(parent)).toEqual({ access_token: 't', caption: 'Three tips', media_type: 'CAROUSEL', children: 'a,b,c' });
    expect(formOf(calls[8]).get('creation_id')).toBe('parent');
    expect(result.externalId).toBe('m1');
  });

  it('Facebook: photos are uploaded unpublished and attached to one post in order', async () => {
    const { http, calls } = fakeHttp([[200, { id: 'p1' }], [200, { id: 'p2' }], [200, { id: 'p3' }], [200, { id: '99_1' }]]);
    const result = await createFacebookPublisher(http).publish(input, { pageAccessToken: 't' }, { pageId: '99' });
    expect((calls[0].init?.body as FormData).get('published')).toBe('false');
    expect((calls[0].init?.body as FormData).get('caption')).toBeNull();
    expect(calls[3].url).toMatch(/\/99\/feed$/);
    const post = formOf(calls[3]);
    expect(post.get('message')).toBe('Three tips');
    expect([0, 1, 2].map((i) => JSON.parse(post.get(`attached_media[${i}]`)!).media_fbid)).toEqual(['p1', 'p2', 'p3']);
    expect(result.url).toBe('https://www.facebook.com/99_1');
  });

  it('Facebook: a photo that fails to upload stops before anything is posted', async () => {
    const { http, calls } = fakeHttp([[200, { id: 'p1' }], [400, { error: { message: 'bad photo' } }]]);
    await expect(createFacebookPublisher(http).publish(input, { pageAccessToken: 't' }, { pageId: '99' })).rejects.toThrow(/photo 2.*bad photo/);
    expect(calls.some((c) => c.url.endsWith('/feed'))).toBe(false);
  });

  it('Telegram: one album with the text on the first picture', async () => {
    const { http, calls } = fakeHttp([[200, { ok: true, result: [{ message_id: 5 }, { message_id: 6 }, { message_id: 7 }] }]]);
    const result = await createTelegramPublisher(http).publish(input, { botToken: 'b' }, { chatId: '@acme', chatUsername: 'acme' });
    expect(calls[0].url).toMatch(/\/sendMediaGroup$/);
    const form = calls[0].init?.body as FormData;
    expect(JSON.parse(String(form.get('media')))).toEqual([
      { type: 'photo', media: 'attach://photo0', caption: 'Three tips' }, { type: 'photo', media: 'attach://photo1' }, { type: 'photo', media: 'attach://photo2' },
    ]);
    expect(form.get('photo2')).toBeInstanceOf(Blob);
    expect(result).toEqual({ externalId: '5', url: 'https://t.me/acme/5' });
  });

  it('Discord and X attach every picture to one message', async () => {
    const discord = fakeHttp([[200, { id: 'm' }]]);
    await createDiscordPublisher(discord.http).publish(input, { webhookUrl: 'https://discord.com/api/webhooks/1/abc' }, {});
    const form = discord.calls[0].init?.body as FormData;
    expect([0, 1, 2].every((i) => form.get(`files[${i}]`) instanceof Blob)).toBe(true);

    const x = fakeHttp([[200, { media_id_string: '1' }], [200, { media_id_string: '2' }], [200, { media_id_string: '3' }], [201, { data: { id: '9' } }]]);
    await createXPublisher(x.http).publish(input, { apiKey: 'a', apiSecret: 'b', accessToken: 'c', accessSecret: 'd' }, {});
    expect(JSON.parse(String(x.calls[3].init?.body)).media.media_ids).toEqual(['1', '2', '3']);
  });

  it('LinkedIn: swipeable slides unless the grid was chosen', async () => {
    const sent: any[] = [];
    const publisher = createLinkedInPublisher(async (p) => { sent.push(p); return { urn: 'urn:li:share:1', mediaCategory: 'IMAGE' }; }, () => false);
    const creds = { accessToken: 't', personId: 'p' };
    await publisher.publish(input, creds, {});
    await publisher.publish({ ...input, mediaLayout: 'GRID' }, creds, {});
    await publisher.publish({ ...input, imageUrls: undefined, imagePaths: undefined }, creds, {});
    expect(sent[0]).toMatchObject({ layout: 'SLIDES', imageUrls: input.imageUrls });
    expect(sent[1].layout).toBe('GRID');
    expect(sent[2].imageUrls).toBeUndefined();
  });
});

describe('publishing pictures to LinkedIn', () => {
  const bodies: any[] = [];
  const params = { accessToken: 't', personId: 'p1', userId: 'u1', title: 'my private note', content: 'Three tips (free)\nMore #sales', imageUrl: '/uploads/u1/a.jpg', mediaType: 'IMAGE', imageUrls: ['/uploads/u1/a.jpg', '/uploads/u1/b.jpg'] };
  beforeEach(() => {
    bodies.length = 0;
    uploads.files.clear();
    uploads.files.set('/uploads/u1/a.jpg', jpeg(1080, 1350)).set('/uploads/u1/b.jpg', jpeg(1080, 1350));
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const kind = /rest\/(images|documents)\?action/.exec(url)?.[1];
      if (kind) { n++; return Response.json({ value: { uploadUrl: 'https://up.example/x', image: `urn:li:image:${n}`, document: `urn:li:document:${n}` } }); }
      if (url === 'https://up.example/x') { bodies.push(init?.body); return new Response(null, { status: 201 }); }
      if (url.endsWith('/rest/posts')) { bodies.push(JSON.parse(String(init?.body))); return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:7' } }); }
      return Response.json({ status: 'AVAILABLE' });
    }));
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('sends a PDF of the pictures, titled from the post and never from the private title', async () => {
    const outcome = await publishToLinkedIn({ ...params, layout: 'SLIDES' });
    expect(Buffer.from(bodies[0]).subarray(0, 5).toString()).toBe('%PDF-');
    expect(bodies[1].content).toEqual({ media: { id: 'urn:li:document:1', title: 'Three tips (free)' } });
    expect(bodies[1].commentary).toBe('Three tips \\(free\\)\nMore #sales');
    expect(outcome).toEqual({ urn: 'urn:li:share:7', mediaCategory: 'NATIVE_DOCUMENT' });
  });

  it('sends a photo grid when chosen, and when a picture cannot become a page', async () => {
    await publishToLinkedIn({ ...params, layout: 'GRID' });
    expect(bodies.at(-1).content.multiImage.images.map((i: any) => i.id)).toEqual(['urn:li:image:1', 'urn:li:image:2']);
    uploads.files.set('/uploads/u1/b.jpg', Buffer.from('not a jpeg'));
    const outcome = await publishToLinkedIn({ ...params, layout: 'SLIDES' });
    expect(outcome.mediaCategory).toBe('IMAGE');
  });

  it('never posts when a picture is missing', async () => {
    uploads.files.delete('/uploads/u1/b.jpg');
    await expect(publishToLinkedIn({ ...params, layout: 'SLIDES' })).rejects.toThrow(/Pictures were not published/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('LinkedIn text with a picture', () => {
  it('escapes the characters LinkedIn treats as markup and keeps hashtags', () => {
    expect(linkedInCommentary('Free audit (2 spots) [link] a_b *now* me@x.com')).toBe('Free audit \\(2 spots\\) \\[link\\] a\\_b \\*now\\* me\\@x.com');
    expect(linkedInCommentary('#B2B #data2026 हिंदी #डेटा')).toBe('#B2B #data2026 हिंदी #डेटा');
    expect(linkedInCommentary('We are #1 in C# and a#b')).toBe('We are \\#1 in C\\# and a\\#b');
  });
});

describe('slides PDF', () => {
  it('reads JPEG sizes and refuses anything else', () => {
    expect(jpegInfo(jpeg(1080, 1350))).toEqual({ width: 1080, height: 1350, components: 3 });
    expect(jpegInfo(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))).toBeNull();
    expect(slidesPdf([jpeg(10, 10), jpeg(10, 10, 4)])).toBeNull(); // CMYK
    expect(slidesPdf([])).toBeNull();
  });

  it('makes one page per picture, with correct object positions', () => {
    const pdf = slidesPdf([jpeg(1080, 1350), jpeg(1080, 1080)])!;
    const text = pdf.toString('latin1');
    expect(text.match(/\/Type \/Page /g)).toHaveLength(2);
    expect(text).toContain('/MediaBox [0 0 1080 1080]');
    const rows = text.slice(text.indexOf('\nxref\n')).split('\n').filter((l) => / n $/.test(l));
    expect(rows).toHaveLength(8);
    rows.forEach((row, i) => expect(text.slice(Number(row.slice(0, 10))).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });
});

describe('rules', () => {
  it('one picture stays one picture', () => {
    expect(postImageUrls({ imageUrl: 'a', imageUrls: [] })).toEqual(['a']);
    expect(postImageUrls({ imageUrl: 'a', imageUrls: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(postImageUrls({ imageUrl: null })).toEqual([]);
  });

  it('warns about picture types Instagram does not document, without blocking', () => {
    const caps = createInstagramPublisher(fakeHttp([]).http).capabilities;
    const check = (imageTypes: string[]) => validateForPlatform(caps, { platformName: 'Instagram', text: 'x', mediaType: 'IMAGE', imageTypes, publicMediaAvailable: true, connected: true }).filter((i) => i.code === 'IMAGE_FORMAT');
    expect(check(['jpg', 'png'])).toMatchObject([{ level: 'warning' }]);
    expect(check(['jpg', 'jpg'])).toEqual([]);
  });
});
