// Every multi-platform API call in one typed module (spec §3.4). Components never call fetch.

import { apiRequest, ApiError } from '../../../lib/apiClient';
import { API_BASE_URL } from '../../../config';
import type { AccessPlatform } from './accessGuide';
import { base64ToBlob } from './slides';
import { oauthStartPath, type PlatformApp, type PlatformAppId } from './connectGuides';
import type { BestTimes, Connection, MediaType, PlatformAccess, PlatformId, PlatformInfo, Target, TargetPayload, ValidationIssue } from './platformModel';

export class FieldError extends Error {
  field?: string;
  constructor(message: string, field?: string) { super(message); this.field = field; }
}

/** Turns an API 400 `{ error, field }` into a FieldError the form can attach to one input. */
function toFieldError(e: unknown): never {
  if (e instanceof ApiError) throw new FieldError(e.message, typeof e.data?.field === 'string' ? e.data.field : undefined);
  throw e;
}

export const platformsApi = {
  list: () => apiRequest<{ platforms: PlatformInfo[] }>('/api/platforms').then((d) => d.platforms || []),

  connect: (platform: PlatformId, fields: Record<string, string>) =>
    apiRequest<{ connection: Connection }>('/api/platforms/connections', { method: 'POST', body: { platform, fields }, timeoutMs: 60_000 })
      .then((d) => d.connection)
      .catch(toFieldError),

  /** The personal code the user posts in their Telegram chat to prove it is theirs. */
  telegramSharedCode: () => apiRequest<{ code: string; botUsername: string | null }>('/api/platforms/connections/telegram-shared/code'),

  /** Telegram through the admin's shared bot: only the channel is sent; the server checks the bot is an admin there. */
  connectSharedBot: (chatId: string) =>
    apiRequest<{ connection: Connection }>('/api/platforms/connections/telegram-shared', { method: 'POST', body: { chatId }, timeoutMs: 60_000 })
      .then((d) => d.connection)
      .catch(toFieldError),

  /** How far the user's request to connect has got; null when they can simply connect. */
  access: (platform: PlatformId) => apiRequest<{ access: PlatformAccess | null }>(`/api/platforms/access/${platform}`).then((d) => d.access),

  requestAccess: (platform: PlatformId, profile: string) =>
    apiRequest<{ access: PlatformAccess }>(`/api/platforms/access/${platform}`, { method: 'POST', body: { profile } }).then((d) => d.access).catch(toFieldError),

  /** Absolute URL for a top-level visit that starts a platform sign-in. */
  oauthStartUrl: (platform: PlatformId) => `${API_BASE_URL}${oauthStartPath(platform)}`,

  test: (id: string) =>
    apiRequest<{ ok: true; label: string } | { ok: false; error: string; field?: string }>(`/api/platforms/connections/${id}/test`, { method: 'POST', timeoutMs: 60_000 }),

  disconnect: (id: string) =>
    apiRequest<{ deleted: true; cancelledTargets: number }>(`/api/platforms/connections/${id}`, { method: 'DELETE' }),

  /** Signs out of LinkedIn publishing. Scheduled LinkedIn posts are kept (they need LinkedIn reconnected before they are due). */
  disconnectLinkedIn: () =>
    apiRequest<{ disconnected: true; scheduledPosts: number }>('/api/platforms/linkedin', { method: 'DELETE' }),

  validate: (body: { content: string; mediaType: MediaType; imageUrl?: string | null; imageUrls?: string[]; videoUrl?: string | null; targets: { platform: PlatformId; contentOverride?: string | null }[] }) =>
    apiRequest<{ results: { platform: PlatformId; issues: ValidationIssue[] }[] }>('/api/platforms/validate', { method: 'POST', body }),

  bestTimes: (platforms: PlatformId[], opts: { from?: string; days?: number } = {}) =>
    apiRequest<BestTimes>('/api/platforms/best-times', { method: 'POST', body: { platforms, ...opts } }),

  rewrite: (content: string, platform: PlatformId, mediaType: MediaType = 'NONE') =>
    apiRequest<{ text: string; chars: number; maxChars: number }>('/api/platforms/rewrite', { method: 'POST', body: { content, platform, mediaType }, timeoutMs: 90_000 }),

  uploadImage: (base64: string) =>
    apiRequest<{ imageUrl: string }>('/api/scheduler/upload-image', { method: 'POST', body: { base64 }, timeoutMs: 120_000 }),

  /** An image from a link, or one of the user's saved pictures, as a file the browser can work with. */
  readImage: async (url: string): Promise<Blob> => {
    if (/\/uploads\//.test(url)) {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error('This picture could not be opened. Add it again.');
      return res.blob();
    }
    const { base64, type } = await apiRequest<{ base64: string; type: string }>('/api/scheduler/import-image', { method: 'POST', body: { url }, timeoutMs: 60_000 });
    return base64ToBlob(base64, type);
  },

  uploadVideo: (base64: string, filename: string) =>
    apiRequest<{ videoUrl: string; bytes: number; type: string }>('/api/platforms/upload-video', { method: 'POST', body: { base64, filename }, timeoutMs: 600_000 }),

  publishNow: (postId: string, targetIds?: string[]) =>
    apiRequest<{ targets: Target[] }>(`/api/platforms/posts/${postId}/publish-now`, { method: 'POST', body: targetIds ? { targetIds } : {} }),

  /** `connectionId` is the user's pick when the old connection is gone and there are several (see retryChoicesFrom). */
  retry: (targetId: string, connectionId?: string) =>
    apiRequest<{ target: Target }>(`/api/platforms/targets/${targetId}/retry`, { method: 'POST', ...(connectionId ? { body: { connectionId } } : {}) }),

  cancel: (targetId: string) => apiRequest<{ target: Target }>(`/api/platforms/targets/${targetId}/cancel`, { method: 'POST' }),
};

export interface SavePostBody {
  title: string;
  content: string;
  imageUrl: string | null;
  /** Every picture in order, when there are several (imageUrl is the first). */
  imageUrls?: string[];
  videoUrl: string | null;
  mediaType: MediaType;
  scheduledTime: string;
  status: 'DRAFT' | 'SCHEDULED';
  targets: TargetPayload[];
}

/** POST /api/scheduler with targets; returns the saved post (with its id and targets). */
export const createPost = (body: SavePostBody) =>
  apiRequest<{ id: string; targets?: Target[] }>('/api/scheduler', { method: 'POST', body });

/** Admin only: the platform apps set up once for every user (spec Connect v2 §1). Secrets are write-only. */
export const platformAppsApi = {
  list: () => apiRequest<PlatformApp[] | { apps: PlatformApp[] }>('/api/admin/platform-apps').then((d) => (Array.isArray(d) ? d : d.apps || [])),
  save: (platform: PlatformAppId, body: { clientId?: string; secret?: string; extra?: Record<string, string> }) =>
    apiRequest<unknown>(`/api/admin/platform-apps/${platform}`, { method: 'PUT', body }).catch(toFieldError),
  test: (platform: PlatformAppId) =>
    apiRequest<{ ok: boolean; message: string }>(`/api/admin/platform-apps/${platform}/test`, { method: 'POST', timeoutMs: 30_000 }),
  remove: (platform: PlatformAppId) => apiRequest<unknown>(`/api/admin/platform-apps/${platform}`, { method: 'DELETE' }),
};

export interface AccessRequest extends PlatformAccess {
  id: string;
  platform: AccessPlatform;
  connected: boolean;
  user: { id: string; name: string; email: string };
}
export interface AccessReport {
  requests: AccessRequest[];
  apps: { platform: AccessPlatform; inviteOnly: boolean; canOpen: boolean; rolesUrl: string }[];
  testerLimit: number;
}

/** Admin only: people asking to be added as testers. Every change answers with the fresh list. */
export const platformAccessApi = {
  list: () => apiRequest<AccessReport>('/api/admin/platform-access'),
  /** `handle` is the ID the admin saw, so a late correction by the user is never skipped over. */
  setStatus: (r: Pick<AccessRequest, 'id' | 'handle'>, status: 'PENDING' | 'INVITED' | 'SENT_BACK') =>
    apiRequest<AccessReport>(`/api/admin/platform-access/${r.id}`, { method: 'PATCH', body: { status, handle: r.handle } }),
  remove: (id: string) => apiRequest<AccessReport>(`/api/admin/platform-access/${id}`, { method: 'DELETE' }),
  setMode: (platform: AccessPlatform, open: boolean) =>
    apiRequest<AccessReport>('/api/admin/platform-access/mode', { method: 'PUT', body: { platform, open } }),
};
