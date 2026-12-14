// Instagram Business: Graph API content publishing. Instagram downloads the media itself from a
// public URL, so this needs PUBLIC_BASE_URL (see publicMedia.ts). Three steps: create a media
// container → wait until Instagram has processed it → publish it.

import type { Credentials, PlatformPublisher, PublicConfig, PublishInput, PublishResult, TestResult } from '../types';
import { PlatformError, requestJson, formBody, sleep as realSleep, type HttpClient } from '../http';
import { GRAPH_VERSION } from './facebook';
import { IG_GRAPH, IG_GRAPH_VERSION, IG_UNIFIED_GRAPH } from '../oauth/instagram';

const FB_GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const IG_LOGIN_GRAPH = `${IG_GRAPH}/${IG_GRAPH_VERSION}`;

/**
 * Three kinds of Instagram connection share this adapter:
 * - "Connect Instagram" (config.mode === 'instagram_login'): Instagram Login token, graph.instagram.com.
 * - "Connect Instagram" (config.mode === 'instagram_unified'): Unified Login token, graph.facebook.com,
 *   where /me is not the Instagram account, so calls always use the account ID.
 * - pasted keys (legacy): a Facebook Page token, graph.facebook.com.
 */
function endpoint(creds: Credentials, config: PublicConfig): { graph: string; token: string } {
  if (config.mode === 'instagram_unified') return { graph: IG_UNIFIED_GRAPH, token: creds.accessToken };
  return config.mode === 'instagram_login'
    ? { graph: IG_LOGIN_GRAPH, token: creds.accessToken }
    : { graph: FB_GRAPH, token: creds.pageAccessToken };
}
const ID_PATTERN = /^\d{5,30}$/;

export interface InstagramOptions {
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  /** How long to wait for Instagram to process the media. */
  imageTimeoutMs?: number;
  videoTimeoutMs?: number;
}

export function createInstagramPublisher(http: HttpClient, opts: InstagramOptions = {}): PlatformPublisher {
  const sleep = opts.sleep ?? realSleep;
  const pollMs = opts.pollIntervalMs ?? 3_000;

  async function waitUntilReady(GRAPH: string, creationId: string, token: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (let i = 0; ; i++) {
      const res = await requestJson<{ status_code?: string; status?: string }>(http, `${GRAPH}/${creationId}?fields=status_code,status&access_token=${encodeURIComponent(token)}`, { method: 'GET' }, 'Instagram media status');
      if (res.status_code === 'FINISHED' || res.status_code === 'PUBLISHED') return;
      if (res.status_code === 'ERROR' || res.status_code === 'EXPIRED') {
        throw new PlatformError(`Instagram could not process the media (${res.status || res.status_code}). Check the format and size.`);
      }
      if (Date.now() >= deadline || i > 400) {
        throw new PlatformError(`Instagram did not finish processing the media within ${Math.round(timeoutMs / 1000)} seconds.`, true);
      }
      await sleep(pollMs);
    }
  }

  return {
    id: 'INSTAGRAM',
    name: 'Instagram',
    capabilities: {
      maxChars: 2200, supportsImage: true, supportsVideo: true, requiresMedia: true,
      aspectRatios: ['4:5', '1:1', '9:16'], maxVideoMb: 200, maxImageMb: 8, linkPreview: false, requiresPublicMedia: true, imageFormats: ['jpg', 'jpeg'],
    },
    credentialFields: [
      { key: 'igUserId', label: 'Instagram account ID', secret: false, help: 'Your Instagram Business/Creator account ID (a number), linked to a Facebook Page. Graph API Explorer: GET /{page-id}?fields=instagram_business_account.' },
      { key: 'pageAccessToken', label: 'Page access token', secret: true, help: 'A long-lived token of the linked Facebook Page with instagram_basic and instagram_content_publish permissions.' },
    ],

    async test(creds: Credentials, config: PublicConfig): Promise<TestResult> {
      if (config.mode === 'instagram_login' || config.mode === 'instagram_unified') {
        const account = config.mode === 'instagram_unified' ? `${IG_UNIFIED_GRAPH}/${config.igUserId}?fields=id,username` : `${IG_LOGIN_GRAPH}/me?fields=user_id,username`;
        try {
          const me = await requestJson<{ username?: string }>(http, `${account}&access_token=${encodeURIComponent(creds.accessToken || '')}`, { method: 'GET' }, 'Instagram account check');
          return { ok: true, label: me.username ? `@${me.username}` : `Instagram ${config.igUserId}`, config };
        } catch (e: any) {
          return { ok: false, error: e instanceof PlatformError && !e.retryable ? 'Instagram no longer accepts this connection. Click Reconnect.' : e.message };
        }
      }
      const GRAPH = FB_GRAPH;
      const igUserId = (config.igUserId || '').trim();
      const token = (creds.pageAccessToken || '').trim();
      if (!ID_PATTERN.test(igUserId)) return { ok: false, field: 'igUserId', error: 'The Instagram account ID is a number (not your @username).' };
      if (token.length < 20) return { ok: false, field: 'pageAccessToken', error: 'Paste the full Page access token.' };
      try {
        const account = await requestJson<{ id: string; username?: string }>(http, `${GRAPH}/${igUserId}?fields=id,username&access_token=${encodeURIComponent(token)}`, { method: 'GET' }, 'Instagram account check');
        return { ok: true, label: account.username ? `@${account.username}` : `Instagram ${igUserId}`, config: { igUserId } };
      } catch (e: any) {
        if (e instanceof PlatformError && !e.retryable) {
          const field = /token|OAuth|session/i.test(e.message) ? 'pageAccessToken' : 'igUserId';
          return { ok: false, field, error: field === 'pageAccessToken' ? 'Facebook rejected this access token (expired or missing Instagram permissions).' : 'No Instagram Business account with this ID for this token.' };
        }
        return { ok: false, error: e.message };
      }
    },

    async publish(input: PublishInput, creds: Credentials, config: PublicConfig): Promise<PublishResult> {
      const { graph: GRAPH, token } = endpoint(creds, config);
      const igUserId = config.igUserId;
      if (input.mediaType !== 'IMAGE' && input.mediaType !== 'VIDEO') throw new PlatformError('Instagram needs an image or a video.');
      if (!input.publicMediaUrl) throw new PlatformError('Instagram needs PUBLIC_BASE_URL set by the admin so it can download the media.');

      const fields: Record<string, string> = { access_token: token, caption: input.text || '' };
      if (input.mediaType === 'VIDEO') {
        fields.media_type = 'REELS';
        fields.video_url = input.publicMediaUrl;
      } else {
        fields.image_url = input.publicMediaUrl;
      }
      const slides = input.mediaType === 'IMAGE' ? input.publicMediaUrls || [] : [];
      if (slides.length > 1) {
        // Carousel: one container per picture (no caption), then a parent container that lists them.
        const children: string[] = [];
        for (const url of slides) {
          const child = await requestJson<{ id: string }>(http, `${GRAPH}/${igUserId}/media`, { method: 'POST', body: formBody({ access_token: token, image_url: url, is_carousel_item: 'true' }) }, `Instagram picture ${children.length + 1}`);
          children.push(child.id);
        }
        for (const id of children) await waitUntilReady(GRAPH, id, token, opts.imageTimeoutMs ?? 60_000);
        delete fields.image_url;
        fields.media_type = 'CAROUSEL';
        fields.children = children.join(',');
      }
      const container = await requestJson<{ id: string }>(http, `${GRAPH}/${igUserId}/media`, { method: 'POST', body: formBody(fields) }, 'Instagram media upload');
      await waitUntilReady(GRAPH, container.id, token, input.mediaType === 'VIDEO' ? (opts.videoTimeoutMs ?? 5 * 60_000) : (opts.imageTimeoutMs ?? 60_000));
      const published = await requestJson<{ id: string }>(http, `${GRAPH}/${igUserId}/media_publish`, { method: 'POST', body: formBody({ creation_id: container.id, access_token: token }) }, 'Instagram publish', { safeToRetry: false });

      // The post is live now; a missing permalink must not fail the publish.
      let url: string | null = null;
      try {
        const info = await requestJson<{ permalink?: string }>(http, `${GRAPH}/${published.id}?fields=permalink&access_token=${encodeURIComponent(token)}`, { method: 'GET' }, 'Instagram permalink');
        url = info.permalink || null;
      } catch { /* keep null */ }
      return { externalId: published.id, url };
    },
  };
}
