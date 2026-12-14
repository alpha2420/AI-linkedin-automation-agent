// X (Twitter): API v2 for posts. Two kinds of connection:
// - "Connect X" (config.mode === 'oauth2'): OAuth 2.0 user token (Bearer), v2 chunked media upload
//   (/2/media/upload/initialize → /{id}/append → /{id}/finalize). The dispatcher refreshes the
//   token before calling here (oauth/credentialRefresh.ts), so creds.accessToken is current.
// - pasted keys (legacy): OAuth 1.0a signatures, v1.1 media upload.

import fs from 'fs';
import type { Credentials, PlatformPublisher, PublishInput, PublishResult, TestResult } from '../types';
import { PlatformError, requestJson, formBody, mimeFor, sleep as realSleep, type HttpClient } from '../http';
import { oauth1Header, type OAuth1Keys } from '../oauth1';
import { X_API } from '../oauth/x';
import type { PublicConfig } from '../types';

const API = 'https://api.twitter.com/2';
const UPLOAD = 'https://upload.twitter.com/1.1/media/upload.json';
const CHUNK_BYTES = 4 * 1024 * 1024;

export interface XOptions { sleep?: (ms: number) => Promise<void>; maxProcessingMs?: number }

function keysFrom(creds: Credentials): OAuth1Keys {
  return { consumerKey: creds.apiKey || '', consumerSecret: creds.apiSecret || '', token: creds.accessToken || '', tokenSecret: creds.accessSecret || '' };
}

/** Local paths of the attached pictures, in order (none for text and video posts). */
function picturesOf(input: PublishInput): string[] {
  if (input.mediaType !== 'IMAGE') return [];
  if (input.imagePaths?.length) return input.imagePaths;
  return input.imagePath ? [input.imagePath] : [];
}

export function createXPublisher(http: HttpClient, opts: XOptions = {}): PlatformPublisher {
  const sleep = opts.sleep ?? realSleep;

  const bearer = (token: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string> || {}), Authorization: `Bearer ${token}` } });

  type ProcessingInfo = { state: string; check_after_secs?: number; error?: { message?: string } };

  /** v2 chunked upload with an OAuth 2.0 user token (needs the media.write scope). */
  async function uploadV2(path: string, token: string, category: 'tweet_image' | 'tweet_video'): Promise<string> {
    const data = await fs.promises.readFile(path);
    const started = await requestJson<{ data: { id: string } }>(http, `${X_API}/media/upload/initialize`,
      bearer(token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media_type: mimeFor(path), total_bytes: data.length, media_category: category }) }),
      'X media upload (start)');
    const mediaId = started.data.id;
    for (let offset = 0, index = 0; offset < data.length; offset += CHUNK_BYTES, index++) {
      const form = new FormData();
      form.append('segment_index', String(index));
      form.append('media', new Blob([data.subarray(offset, offset + CHUNK_BYTES)]), 'chunk');
      await requestJson(http, `${X_API}/media/upload/${encodeURIComponent(mediaId)}/append`, bearer(token, { method: 'POST', body: form }), `X media upload (part ${index + 1})`);
    }
    let info = (await requestJson<{ data?: { processing_info?: ProcessingInfo } }>(http, `${X_API}/media/upload/${encodeURIComponent(mediaId)}/finalize`,
      bearer(token, { method: 'POST' }), 'X media upload (finish)')).data?.processing_info;
    const deadline = Date.now() + (opts.maxProcessingMs ?? 5 * 60_000);
    while (info && ['pending', 'in_progress'].includes(info.state)) {
      if (Date.now() > deadline) throw new PlatformError('X did not finish processing the media in time.', true);
      await sleep(Math.max(1, info.check_after_secs ?? 3) * 1000);
      info = (await requestJson<{ data?: { processing_info?: ProcessingInfo } }>(http, `${X_API}/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
        bearer(token, { method: 'GET' }), 'X media status')).data?.processing_info;
    }
    if (info?.state === 'failed') throw new PlatformError(`X could not process the media: ${info.error?.message || 'unknown reason'}.`);
    return mediaId;
  }

  async function publishOAuth2(input: PublishInput, creds: Credentials): Promise<PublishResult> {
    const token = creds.accessToken;
    const mediaIds: string[] = [];
    for (const path of picturesOf(input)) mediaIds.push(await uploadV2(path, token, 'tweet_image'));
    if (input.mediaType === 'VIDEO' && input.videoPath) mediaIds.push(await uploadV2(input.videoPath, token, 'tweet_video'));
    const body = { text: input.text, ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) };
    const res = await requestJson<{ data: { id: string } }>(http, `${X_API}/tweets`,
      bearer(token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), 'X post', { safeToRetry: false });
    return { externalId: res.data.id, url: `https://x.com/i/web/status/${res.data.id}` };
  }

  /** Signed request. Only query and form-encoded parameters are part of the signature. */
  function signed(method: string, url: string, keys: OAuth1Keys, signedParams: Record<string, string>, init: RequestInit): RequestInit {
    return { ...init, method, headers: { ...(init.headers as Record<string, string> || {}), Authorization: oauth1Header(method, url, keys, signedParams) } };
  }

  async function uploadImage(path: string, keys: OAuth1Keys): Promise<string> {
    const data = await fs.promises.readFile(path);
    const form = new FormData();
    form.append('media', new Blob([data], { type: mimeFor(path) }), 'image');
    const res = await requestJson<{ media_id_string: string }>(http, UPLOAD, signed('POST', UPLOAD, keys, {}, { body: form }), 'X image upload');
    return res.media_id_string;
  }

  async function uploadVideo(path: string, keys: OAuth1Keys): Promise<string> {
    const data = await fs.promises.readFile(path);
    const init = { command: 'INIT', total_bytes: String(data.length), media_type: mimeFor(path), media_category: 'tweet_video' };
    const started = await requestJson<{ media_id_string: string }>(http, UPLOAD, signed('POST', UPLOAD, keys, init, { body: formBody(init) }), 'X video upload (start)');
    const mediaId = started.media_id_string;

    for (let offset = 0, index = 0; offset < data.length; offset += CHUNK_BYTES, index++) {
      const form = new FormData();
      form.append('command', 'APPEND');
      form.append('media_id', mediaId);
      form.append('segment_index', String(index));
      form.append('media', new Blob([data.subarray(offset, offset + CHUNK_BYTES)]), 'chunk');
      const response = await http(UPLOAD, signed('POST', UPLOAD, keys, {}, { body: form })).catch((e: any) => {
        throw new PlatformError(`X video upload could not reach the platform (${e?.message || 'network error'}).`, true);
      });
      if (!response.ok) throw new PlatformError(`X video upload (part ${index + 1}) failed (${response.status}).`, response.status === 429 || response.status >= 500);
    }

    const finalize = { command: 'FINALIZE', media_id: mediaId };
    let state = await requestJson<{ processing_info?: { state: string; check_after_secs?: number; error?: { message?: string } } }>(
      http, UPLOAD, signed('POST', UPLOAD, keys, finalize, { body: formBody(finalize) }), 'X video upload (finish)');
    const deadline = Date.now() + (opts.maxProcessingMs ?? 5 * 60_000);
    while (state.processing_info && ['pending', 'in_progress'].includes(state.processing_info.state)) {
      if (Date.now() > deadline) throw new PlatformError('X did not finish processing the video in time.', true);
      await sleep(Math.max(1, state.processing_info.check_after_secs ?? 3) * 1000);
      const statusUrl = `${UPLOAD}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`;
      state = await requestJson(http, statusUrl, signed('GET', statusUrl, keys, {}, {}), 'X video status');
    }
    if (state.processing_info?.state === 'failed') {
      throw new PlatformError(`X could not process the video: ${state.processing_info.error?.message || 'unknown reason'}.`);
    }
    return mediaId;
  }

  return {
    id: 'X',
    name: 'X',
    capabilities: {
      maxChars: 280, urlCharCount: 23, supportsImage: true, supportsVideo: true, requiresMedia: false,
      aspectRatios: ['16:9', '1:1'], maxVideoMb: 200, maxImageMb: 5, linkPreview: true,
    },
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true, help: 'developer.x.com → your project → app → Keys and tokens → API Key and Secret.' },
      { key: 'apiSecret', label: 'API key secret', secret: true, help: 'Shown together with the API key.' },
      { key: 'accessToken', label: 'Access token', secret: true, help: 'Same page → Access Token and Secret. Generate it AFTER setting app permissions to "Read and write".' },
      { key: 'accessSecret', label: 'Access token secret', secret: true, help: 'Shown together with the access token.' },
    ],

    async test(creds: Credentials, config: PublicConfig = {}): Promise<TestResult> {
      if (config.mode === 'oauth2') {
        try {
          const me = await requestJson<{ data?: { username?: string } }>(http, `${X_API}/users/me`, bearer(creds.accessToken || '', { method: 'GET' }), 'X account check');
          return { ok: true, label: me.data?.username ? `@${me.data.username}` : 'X account', config };
        } catch (e: any) {
          return { ok: false, error: e instanceof PlatformError && !e.retryable ? 'X no longer accepts this connection. Click Reconnect.' : e.message };
        }
      }
      const keys = keysFrom(creds);
      const missing = (['apiKey', 'apiSecret', 'accessToken', 'accessSecret'] as const).find((k) => !(creds[k] || '').trim());
      if (missing) return { ok: false, field: missing, error: 'All four keys are needed.' };
      const url = `${API}/users/me`;
      try {
        const me = await requestJson<{ data?: { username?: string } }>(http, url, signed('GET', url, keys, {}, {}), 'X account check');
        return { ok: true, label: me.data?.username ? `@${me.data.username}` : 'X account' };
      } catch (e: any) {
        if (e instanceof PlatformError && !e.retryable) {
          return { ok: false, field: 'accessToken', error: 'X rejected these keys. Check all four, and that the app has "Read and write" permission (regenerate the access token after changing it).' };
        }
        return { ok: false, error: e.message };
      }
    },

    async publish(input: PublishInput, creds: Credentials, config: PublicConfig = {}): Promise<PublishResult> {
      if (config.mode === 'oauth2') return publishOAuth2(input, creds);
      const keys = keysFrom(creds);
      const mediaIds: string[] = [];
      for (const path of picturesOf(input)) mediaIds.push(await uploadImage(path, keys));
      if (input.mediaType === 'VIDEO' && input.videoPath) mediaIds.push(await uploadVideo(input.videoPath, keys));

      const url = `${API}/tweets`;
      const body = { text: input.text, ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) };
      const res = await requestJson<{ data: { id: string } }>(http, url,
        signed('POST', url, keys, {}, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), 'X post', { safeToRetry: false });
      return { externalId: res.data.id, url: `https://x.com/i/web/status/${res.data.id}` };
    },
  };
}
