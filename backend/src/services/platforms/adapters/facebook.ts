// Facebook Page: Graph API feed / photos / videos with a Page access token.

import type { Credentials, PlatformPublisher, PublicConfig, PublishInput, PublishResult, TestResult } from '../types';
import { PlatformError, fileBlob, requestJson, formBody, type HttpClient } from '../http';

export const GRAPH_VERSION = process.env.FACEBOOK_GRAPH_VERSION || 'v21.0';
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const GRAPH_VIDEO = `https://graph-video.facebook.com/${GRAPH_VERSION}`;
const ID_PATTERN = /^\d{5,30}$/;

const PERSONAL_TOKEN = 'This token is for a personal Facebook account. Facebook only lets apps post to Pages. Use "Connect Facebook" and tick your Page, or paste a Page access token.';
const PERSONAL_CONNECTION = 'This connection is a personal Facebook profile, and Facebook only lets apps post to Pages. Disconnect it, click "Connect Facebook", log in and tick your Page.';

/**
 * Facebook answers a post made to a personal profile (or with a personal token) with a
 * "publish_actions is deprecated" error. Say what to do instead, and flag the connection as
 * needing a reconnect: no retry can succeed.
 */
async function explainPersonal<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (e) {
    if (!(e instanceof PlatformError) || !/publish_actions/i.test(e.message)) throw e;
    const error = new PlatformError(PERSONAL_CONNECTION);
    error.authExpired = true;
    throw error;
  }
}

export function createFacebookPublisher(http: HttpClient): PlatformPublisher {
  return {
    id: 'FACEBOOK',
    name: 'Facebook',
    capabilities: {
      maxChars: 63206, supportsImage: true, supportsVideo: true, requiresMedia: false,
      aspectRatios: ['1.91:1', '1:1', '4:5'], maxVideoMb: 200, maxImageMb: 10, linkPreview: true,
    },
    credentialFields: [
      { key: 'pageId', label: 'Page ID', secret: false, help: 'On your Facebook Page: About → Page transparency, or Meta Business Suite → Settings. A number.' },
      { key: 'pageAccessToken', label: 'Page access token', secret: true, help: 'From Meta for Developers (Graph API Explorer): a Page token with pages_manage_posts and pages_read_engagement. Use a long-lived token.' },
    ],

    async test(creds: Credentials, config: PublicConfig): Promise<TestResult> {
      const pageId = (config.pageId || '').trim();
      const token = (creds.pageAccessToken || '').trim();
      if (!ID_PATTERN.test(pageId)) return { ok: false, field: 'pageId', error: 'The Page ID is a number (find it under About → Page transparency).' };
      if (token.length < 20) return { ok: false, field: 'pageAccessToken', error: 'Paste the full Page access token.' };
      try {
        // /me is whoever the token belongs to: the Page for a Page token, the person for a personal
        // one. Only Pages have a category, so asking for it fails on a personal account.
        const owner = await requestJson<{ id: string; name?: string; category?: string }>(http, `${GRAPH}/me?fields=id,name,category&access_token=${encodeURIComponent(token)}`, { method: 'GET' }, 'Facebook page check');
        if (!owner.category) return { ok: false, field: 'pageAccessToken', error: PERSONAL_TOKEN };
        if (owner.id !== pageId) {
          return { ok: false, field: 'pageId', error: `This token belongs to the Page "${owner.name || owner.id}", whose ID is ${owner.id}. Enter that ID, or paste the token of the Page you want.` };
        }
        return { ok: true, label: owner.name || `Page ${pageId}`, config: { pageId } };
      } catch (e: any) {
        if (e instanceof PlatformError && !e.retryable) {
          const personal = /nonexisting field|nonexistent field/i.test(e.message);
          return { ok: false, field: 'pageAccessToken', error: personal ? PERSONAL_TOKEN : 'Facebook rejected this access token (expired or missing permissions).' };
        }
        return { ok: false, error: e.message };
      }
    },

    async publish(input: PublishInput, creds: Credentials, config: PublicConfig): Promise<PublishResult> {
      const token = creds.pageAccessToken;
      const pageId = config.pageId;
      if (input.mediaType === 'IMAGE' && input.imagePaths && input.imagePaths.length > 1) {
        // Upload every photo unpublished, then one feed post that attaches them in order.
        const fields: Record<string, string> = { message: input.text || '', access_token: token };
        for (const [i, imagePath] of input.imagePaths.entries()) {
          const file = await fileBlob(imagePath);
          const form = new FormData();
          form.append('access_token', token);
          form.append('published', 'false');
          form.append('source', file.blob, file.name);
          const photo = await explainPersonal(requestJson<{ id: string }>(http, `${GRAPH}/${pageId}/photos`, { method: 'POST', body: form }, `Facebook photo ${i + 1}`));
          fields[`attached_media[${i}]`] = JSON.stringify({ media_fbid: photo.id });
        }
        const res = await explainPersonal(requestJson<{ id: string }>(http, `${GRAPH}/${pageId}/feed`, { method: 'POST', body: formBody(fields) }, 'Facebook post', { safeToRetry: false }));
        return { externalId: res.id, url: `https://www.facebook.com/${res.id}` };
      }
      if (input.mediaType === 'IMAGE' && input.imagePath) {
        const file = await fileBlob(input.imagePath);
        const form = new FormData();
        form.append('access_token', token);
        if (input.text) form.append('caption', input.text);
        form.append('source', file.blob, file.name);
        const res = await explainPersonal(requestJson<{ id: string; post_id?: string }>(http, `${GRAPH}/${pageId}/photos`, { method: 'POST', body: form }, 'Facebook photo post', { safeToRetry: false }));
        const id = res.post_id || res.id;
        return { externalId: id, url: `https://www.facebook.com/${id}` };
      }
      if (input.mediaType === 'VIDEO' && input.videoPath) {
        const file = await fileBlob(input.videoPath);
        const form = new FormData();
        form.append('access_token', token);
        if (input.text) form.append('description', input.text);
        form.append('source', file.blob, file.name);
        const res = await explainPersonal(requestJson<{ id: string }>(http, `${GRAPH_VIDEO}/${pageId}/videos`, { method: 'POST', body: form }, 'Facebook video post', { safeToRetry: false }));
        return { externalId: res.id, url: `https://www.facebook.com/${pageId}/videos/${res.id}` };
      }
      const res = await explainPersonal(requestJson<{ id: string }>(http, `${GRAPH}/${pageId}/feed`, { method: 'POST', body: formBody({ message: input.text, access_token: token }) }, 'Facebook post', { safeToRetry: false }));
      return { externalId: res.id, url: `https://www.facebook.com/${res.id}` };
    },
  };
}
