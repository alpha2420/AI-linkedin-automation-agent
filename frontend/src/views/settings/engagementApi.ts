// Typed client for /api/engagement (Settings → Autopilot). One place for paths and shapes.

import { ApiError, apiRequest } from '../../lib/apiClient';
import {
  DEFAULT_LIMITS, type ActivityPage, type ActivityType, type EngagementSettings, type EngagementStats,
  type FeedActivity, type ReengageActivity, type SettingsResponse,
} from './engagementModel';

/** A 400 `{ error, field }` from the server, so the form can show it under the right input. */
export class EngagementFieldError extends Error {
  field?: string;
  constructor(message: string, field?: string) { super(message); this.field = field; }
}

function toFieldError(e: unknown): never {
  if (e instanceof ApiError && e.status === 400) throw new EngagementFieldError(e.message, typeof e.data?.field === 'string' ? e.data.field : undefined);
  throw e;
}

/** Server sends keywords/competitors as arrays; tolerate a newline string from an older build. */
function normalizeSettings(raw: any): EngagementSettings {
  const list = (v: unknown): string[] => Array.isArray(v) ? v.map(String) : String(v || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
  return { ...raw, feedKeywords: list(raw?.feedKeywords), competitors: list(raw?.competitors) } as EngagementSettings;
}

export const engagementApi = {
  async getSettings(): Promise<SettingsResponse> {
    const d = await apiRequest<any>('/api/engagement/settings');
    return {
      settings: normalizeSettings(d.settings),
      profileReady: d.profileReady !== false,
      missingProfile: Array.isArray(d.missingProfile) ? d.missingProfile : [],
      aiConfigured: d.aiConfigured !== false,
      limits: { ...DEFAULT_LIMITS, ...(d.limits || {}) },
    };
  },

  async saveSettings(patch: Partial<EngagementSettings>): Promise<EngagementSettings> {
    const d = await apiRequest<{ settings: any }>('/api/engagement/settings', { method: 'PUT', body: patch }).catch(toFieldError);
    return normalizeSettings(d.settings);
  },

  stats: () => apiRequest<EngagementStats>('/api/engagement/stats'),

  activity<T extends ActivityType>(type: T, cursor?: string | null, limit = 30): Promise<ActivityPage<T extends 'feed' ? FeedActivity : ReengageActivity>> {
    const qs = new URLSearchParams({ type, limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);
    return apiRequest(`/api/engagement/activity?${qs.toString()}`);
  },

  run: (feature: ActivityType) => apiRequest<{ jobId: string }>('/api/engagement/run', { method: 'POST', body: { feature } }),

  async resume(): Promise<EngagementSettings> {
    const d = await apiRequest<{ settings: any }>('/api/engagement/resume', { method: 'POST' });
    return normalizeSettings(d.settings);
  },

  skipContact: (contactId: string) => apiRequest<{ ok: boolean }>(`/api/engagement/reengage/${encodeURIComponent(contactId)}/skip`, { method: 'POST' }),
};
