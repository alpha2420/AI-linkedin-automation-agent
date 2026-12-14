// Multi-platform posting: types mirrored from the backend contract (spec §2, §3.4) and the pure
// helpers the composer, calendar and library share. No React and no network calls here.

export type PlatformId = 'LINKEDIN' | 'TELEGRAM' | 'DISCORD' | 'FACEBOOK' | 'INSTAGRAM' | 'X';
export type MediaType = 'NONE' | 'IMAGE' | 'VIDEO' | 'DOCUMENT';
export type TargetStatus = 'DRAFT' | 'SCHEDULED' | 'PROCESSING' | 'PUBLISHED' | 'FAILED' | 'MISSED' | 'CANCELLED';

/** How LinkedIn shows several pictures: swipeable pages or a photo grid. */
export type SlideLayout = 'SLIDES' | 'GRID';

export interface Capabilities {
  maxChars: number;
  supportsImage: boolean;
  supportsVideo: boolean;
  requiresMedia: boolean;
  aspectRatios: string[];
  maxVideoMb: number;
  maxImageMb: number;
  linkPreview: boolean;
}

export interface CredentialField { key: string; label: string; secret: boolean; help: string }

export interface Connection {
  id: string;
  platform: PlatformId;
  label: string;
  secretHint: string;
  status: 'ACTIVE' | 'ERROR';
  lastError: string | null;
  lastCheckedAt: string | null;
  config: { chatId?: string; pageId?: string; igUserId?: string };
}

/** While Meta only lets invited testers sign in: the user's request to be added, and its progress. */
export interface PlatformAccess {
  status: 'NONE' | 'PENDING' | 'INVITED' | 'SENT_BACK';
  handle: string | null;
  profileUrl: string | null;
  requestedAt: string | null;
  invitedAt: string | null;
}

export interface PlatformInfo {
  id: PlatformId;
  name: string;
  capabilities: Capabilities;
  credentialFields: CredentialField[];
  connected: boolean;
  connections: Connection[];
  /** Ways this platform can be connected (Connect v2). Older servers omit it. */
  connectMethods?: ('oauth' | 'shared_bot' | 'paste')[];
  /** The admin has set up the platform app (one-click sign-in / shared bot). */
  appConfigured?: boolean;
  /** Telegram: the shared bot users add to their channel. */
  sharedBotUsername?: string | null;
  /** Present only when this user must be invited before connecting (Facebook, Instagram). */
  access?: PlatformAccess | null;
}

export interface ValidationIssue { level: 'error' | 'warning'; code: string; message: string }

/** A destination of a saved post, as GET /api/scheduler returns it. */
export interface Target {
  id: string;
  platform: PlatformId;
  connectionId: string | null;
  connectionLabel?: string | null;
  contentOverride: string | null;
  mediaLayout?: SlideLayout | null;
  scheduledTime: string;
  status: TargetStatus;
  attempts: number;
  lastError: string | null;
  externalUrl: string | null;
  publishedAt: string | null;
}

export interface SuggestedTime { at: string; score: number; reason: string }
export interface BestTimes { timezone: string; suggestions: { platform: PlatformId; times: SuggestedTime[] }[] }

/** One selected destination in the composer, before it is saved. */
export interface TargetDraft {
  platform: PlatformId;
  connectionId: string | null;
  /** null = use the shared post text. */
  contentOverride: string | null;
  /** datetime-local value ("2026-12-08T09:15"), local time. */
  time: string;
  /** LinkedIn with several pictures; unset = swipeable slides. */
  mediaLayout?: SlideLayout;
}

export const PLATFORM_ORDER: PlatformId[] = ['LINKEDIN', 'INSTAGRAM', 'FACEBOOK', 'X', 'TELEGRAM', 'DISCORD'];

export const PLATFORM_META: Record<PlatformId, { name: string; color: string; tagline: string }> = {
  LINKEDIN: { name: 'LinkedIn', color: '#0A66C2', tagline: 'Your professional feed' },
  INSTAGRAM: { name: 'Instagram', color: '#D62976', tagline: 'Business account posts and Reels' },
  FACEBOOK: { name: 'Facebook', color: '#1877F2', tagline: 'Posts on your Facebook Page' },
  X: { name: 'X', color: '#000000', tagline: 'Posts on your X account' },
  TELEGRAM: { name: 'Telegram', color: '#229ED9', tagline: 'Messages in your channel or group' },
  DISCORD: { name: 'Discord', color: '#5865F2', tagline: 'Messages in a server channel' },
};

/**
 * Used until GET /api/platforms answers, and as a fallback for local checks. Same numbers as the
 * backend table (spec §3.1); the server's own values always win when present.
 */
export const DEFAULT_CAPABILITIES: Record<PlatformId, Capabilities> = {
  LINKEDIN: { maxChars: 3000, supportsImage: true, supportsVideo: false, requiresMedia: false, aspectRatios: ['1.91:1', '1:1', '4:5'], maxVideoMb: 0, maxImageMb: 8, linkPreview: true },
  TELEGRAM: { maxChars: 4096, supportsImage: true, supportsVideo: true, requiresMedia: false, aspectRatios: [], maxVideoMb: 50, maxImageMb: 8, linkPreview: true },
  DISCORD: { maxChars: 2000, supportsImage: true, supportsVideo: true, requiresMedia: false, aspectRatios: [], maxVideoMb: 25, maxImageMb: 8, linkPreview: true },
  FACEBOOK: { maxChars: 63206, supportsImage: true, supportsVideo: true, requiresMedia: false, aspectRatios: ['1.91:1', '1:1', '4:5'], maxVideoMb: 200, maxImageMb: 8, linkPreview: true },
  INSTAGRAM: { maxChars: 2200, supportsImage: true, supportsVideo: true, requiresMedia: true, aspectRatios: ['4:5', '1:1', '9:16'], maxVideoMb: 200, maxImageMb: 8, linkPreview: false },
  X: { maxChars: 280, supportsImage: true, supportsVideo: true, requiresMedia: false, aspectRatios: ['16:9', '1:1'], maxVideoMb: 200, maxImageMb: 5, linkPreview: true },
};

/** Telegram captions on a photo or video are much shorter than plain messages. */
export const TELEGRAM_CAPTION_LIMIT = 1024;
/** X counts every link as 23 characters, however long it really is. */
export const X_URL_LENGTH = 23;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime'];

const URL_RE = /https?:\/\/[^\s]+/gi;

/** Characters as the platform counts them (X: links = 23; everything else: code points). */
export function countChars(text: string, platform: PlatformId): number {
  const t = text || '';
  if (platform === 'X') {
    const urls = t.match(URL_RE) || [];
    const withoutUrls = t.replace(URL_RE, '');
    return Array.from(withoutUrls).length + urls.length * X_URL_LENGTH;
  }
  return Array.from(t).length;
}

/** The limit that applies to this post (Telegram captions are shorter when media is attached). */
export function charLimit(platform: PlatformId, caps: Capabilities, mediaType: MediaType): number {
  if (platform === 'TELEGRAM' && mediaType !== 'NONE') return Math.min(caps.maxChars, TELEGRAM_CAPTION_LIMIT);
  return caps.maxChars;
}

/** "4:5" → 0.8, "1.91:1" → 1.91. NaN for anything unreadable. */
export function parseRatio(ratio: string): number {
  const [w, h] = ratio.split(':').map(Number);
  return w > 0 && h > 0 ? w / h : NaN;
}

/** Width ÷ height as a friendly label ("4:5", "16:9", or "1.33:1"). */
export function ratioLabel(aspect: number): string {
  const known = ['1:1', '4:5', '9:16', '16:9', '1.91:1', '2:3', '3:2', '4:3', '3:4'];
  const hit = known.find((r) => Math.abs(parseRatio(r) - aspect) / aspect < 0.03);
  return hit || `${aspect.toFixed(2)}:1`;
}

/** True when the media shape is within 5% of one of the platform's preferred ratios (or it has none). */
export function fitsRatio(aspect: number | null, caps: Capabilities): boolean {
  if (!aspect || !caps.aspectRatios.length) return true;
  return caps.aspectRatios.some((r) => Math.abs(parseRatio(r) - aspect) / parseRatio(r) <= 0.05);
}

export interface LocalCheckInput {
  text: string;
  mediaType: MediaType;
  /** Width ÷ height of the attached image or video, when known. */
  aspect?: number | null;
  videoBytes?: number | null;
  connected: boolean;
}

/**
 * Instant checks in the browser, mirroring the server's validation so the composer reacts while
 * typing. The server's answer (POST /api/platforms/validate) is merged on top when it arrives.
 */
export function validateLocal(platform: PlatformId, caps: Capabilities, input: LocalCheckInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const name = PLATFORM_META[platform].name;
  if (!input.connected) issues.push({ level: 'error', code: 'NOT_CONNECTED', message: `Connect ${name} first.` });
  if (!input.text.trim() && input.mediaType === 'NONE') issues.push({ level: 'error', code: 'EMPTY', message: 'Write something or add media.' });
  const limit = charLimit(platform, caps, input.mediaType);
  const used = countChars(input.text, platform);
  if (used > limit) {
    issues.push({
      level: 'error', code: 'TOO_LONG',
      message: platform === 'TELEGRAM' && limit === TELEGRAM_CAPTION_LIMIT
        ? `Too long by ${used - limit}. Telegram allows ${limit} characters with media.`
        : `Too long by ${(used - limit).toLocaleString()}. ${name} allows ${limit.toLocaleString()} characters.`,
    });
  }
  if (caps.requiresMedia && input.mediaType === 'NONE') issues.push({ level: 'error', code: 'MEDIA_REQUIRED', message: `${name} needs an image or a video.` });
  if (input.mediaType === 'VIDEO' && !caps.supportsVideo) issues.push({ level: 'error', code: 'VIDEO_UNSUPPORTED', message: `Video isn’t supported on ${name} in this version.` });
  if (input.mediaType === 'IMAGE' && !caps.supportsImage) issues.push({ level: 'error', code: 'IMAGE_UNSUPPORTED', message: `Images aren’t supported on ${name}.` });
  if (input.mediaType === 'DOCUMENT' && platform !== 'LINKEDIN') issues.push({ level: 'error', code: 'DOCUMENT_UNSUPPORTED', message: `PDF carousels only work on LinkedIn. Use an image for ${name}.` });
  if (input.mediaType === 'VIDEO' && caps.supportsVideo && input.videoBytes && input.videoBytes > caps.maxVideoMb * 1024 * 1024) {
    issues.push({ level: 'error', code: 'VIDEO_TOO_LARGE', message: `${name} accepts videos up to ${caps.maxVideoMb} MB.` });
  }
  if ((input.mediaType === 'IMAGE' || input.mediaType === 'VIDEO') && !fitsRatio(input.aspect ?? null, caps)) {
    issues.push({ level: 'warning', code: 'ASPECT', message: `${ratioLabel(input.aspect!)} may be cropped. ${name} prefers ${caps.aspectRatios.join(', ')}.` });
  }
  return issues;
}

/** Server issues replace local ones with the same code; others are added. */
export function mergeIssues(local: ValidationIssue[], server: ValidationIssue[] | undefined): ValidationIssue[] {
  if (!server?.length) return local;
  const codes = new Set(server.map((i) => i.code));
  return [...server, ...local.filter((i) => !codes.has(i.code))];
}

export const hasErrors = (issues: ValidationIssue[] | undefined) => !!issues?.some((i) => i.level === 'error');

/** Why a platform can't be chosen for this post at all (e.g. video on LinkedIn), or null. */
export function blockedReason(platform: PlatformId, caps: Capabilities, mediaType: MediaType): string | null {
  const name = PLATFORM_META[platform].name;
  if (mediaType === 'VIDEO' && !caps.supportsVideo) return `Video isn’t supported on ${name} in this version.`;
  if (mediaType === 'DOCUMENT' && platform !== 'LINKEDIN') return `PDF carousels only work on LinkedIn.`;
  return null;
}

/** Can the composer submit? Lists each selected platform that still has a blocking problem. */
export function submitBlockers(drafts: TargetDraft[], issues: Partial<Record<PlatformId, ValidationIssue[]>>, mode: 'now' | 'schedule' | 'draft', now = Date.now()): string[] {
  const out: string[] = [];
  if (!drafts.length) return mode === 'draft' ? [] : ['Choose at least one platform.'];
  for (const d of drafts) {
    const name = PLATFORM_META[d.platform].name;
    if (mode !== 'draft') {
      const first = issues[d.platform]?.find((i) => i.level === 'error');
      if (first) { out.push(`${name}: ${first.message}`); continue; }
    }
    if (mode === 'schedule') {
      const t = new Date(d.time).getTime();
      if (!d.time || isNaN(t)) out.push(`${name}: pick a time.`);
      else if (t < now + 60_000) out.push(`${name}: pick a time in the future.`);
    }
  }
  return out;
}

/** "3 platforms · 1 needs attention" */
export function summaryLine(drafts: TargetDraft[], issues: Partial<Record<PlatformId, ValidationIssue[]>>): string {
  if (!drafts.length) return 'No platform chosen yet';
  const bad = drafts.filter((d) => hasErrors(issues[d.platform])).length;
  const head = `${drafts.length} platform${drafts.length === 1 ? '' : 's'}`;
  return bad ? `${head} · ${bad} need${bad === 1 ? 's' : ''} attention` : `${head} · ready`;
}

export interface TargetPayload { platform: PlatformId; connectionId?: string | null; contentOverride?: string | null; scheduledTime: string; mediaLayout?: SlideLayout }

/** Request body `targets` for POST/PUT /api/scheduler. "now" stamps every target with `now`. */
export function buildTargets(drafts: TargetDraft[], content: string, mode: 'now' | 'schedule' | 'draft', now = new Date()): TargetPayload[] {
  return drafts.map((d) => {
    const override = d.contentOverride !== null && d.contentOverride.trim() !== content.trim() ? d.contentOverride : null;
    const when = mode === 'now' || !d.time || isNaN(new Date(d.time).getTime()) ? now : new Date(d.time);
    return { platform: d.platform, connectionId: d.connectionId, contentOverride: override, scheduledTime: when.toISOString(), ...(d.mediaLayout ? { mediaLayout: d.mediaLayout } : {}) };
  });
}

/** The post's own scheduledTime: the earliest of its targets. */
export function earliest(targets: TargetPayload[], fallback: Date): Date {
  const times = targets.map((t) => new Date(t.scheduledTime).getTime()).filter((n) => !isNaN(n));
  return times.length ? new Date(Math.min(...times)) : fallback;
}

export const TARGET_STATUS_META: Record<TargetStatus, { label: string; dot: string; text: string }> = {
  DRAFT: { label: 'Draft', dot: 'bg-slate-400', text: 'text-slate-600' },
  SCHEDULED: { label: 'Scheduled', dot: 'bg-sky-500', text: 'text-sky-700' },
  PROCESSING: { label: 'Publishing', dot: 'bg-indigo-500', text: 'text-indigo-700' },
  PUBLISHED: { label: 'Live', dot: 'bg-emerald-500', text: 'text-emerald-700' },
  FAILED: { label: 'Failed', dot: 'bg-rose-500', text: 'text-rose-700' },
  MISSED: { label: 'Missed', dot: 'bg-amber-500', text: 'text-amber-800' },
  CANCELLED: { label: 'Cancelled', dot: 'bg-slate-300', text: 'text-slate-500' },
};

/** Same rules as the backend's aggregateStatus (spec §2), for optimistic display. */
export function aggregateStatus(targets: Pick<Target, 'status'>[]): 'DRAFT' | 'SCHEDULED' | 'PROCESSING' | 'PUBLISHED' | 'FAILED' | 'PARTIAL' {
  if (!targets.length) return 'DRAFT';
  const s = targets.map((t) => t.status);
  if (s.every((x) => x === 'PUBLISHED')) return 'PUBLISHED';
  if (s.includes('PROCESSING')) return 'PROCESSING';
  if (s.includes('SCHEDULED')) return 'SCHEDULED';
  const ended = (x: TargetStatus) => x === 'FAILED' || x === 'MISSED' || x === 'CANCELLED';
  if (s.every(ended)) return 'FAILED';
  if (s.includes('PUBLISHED') && s.some(ended)) return 'PARTIAL';
  return 'DRAFT';
}

export const canRetry = (t: Pick<Target, 'status'>) => t.status === 'FAILED' || t.status === 'MISSED';

/** The old connection is gone and several could replace it: the user picks one. */
export interface RetryChoices { targetId: string; message: string; options: { id: string; label: string }[] }
export function retryChoicesFrom(targetId: string, error: unknown): RetryChoices | null {
  const options = (error as { data?: { choices?: RetryChoices['options'] } } | null)?.data?.choices;
  return Array.isArray(options) && options.length ? { targetId, message: (error as Error).message, options } : null;
}

export const canCancel = (t: Pick<Target, 'status'>) => t.status === 'DRAFT' || t.status === 'SCHEDULED';
export const isBusy = (targets: Pick<Target, 'status'>[] | undefined) => !!targets?.some((t) => t.status === 'PROCESSING');
/** After "Publish now": still on its way (queued, publishing, or waiting for an automatic retry). */
export const isInFlight = (targets: Pick<Target, 'status'>[] | undefined) => !!targets?.some((t) => t.status === 'PROCESSING' || t.status === 'SCHEDULED');

/** Platforms a list of posts uses, in display order (for the library filter). */
export function platformsUsed(posts: { targets?: Pick<Target, 'platform'>[] }[]): PlatformId[] {
  const seen = new Set<PlatformId>();
  for (const p of posts) for (const t of p.targets || []) seen.add(t.platform);
  return PLATFORM_ORDER.filter((id) => seen.has(id));
}

/** Old posts saved before multi-platform have no targets: they went to LinkedIn. */
export function postPlatforms(post: { targets?: Pick<Target, 'platform'>[] }): PlatformId[] {
  if (!post.targets?.length) return ['LINKEDIN'];
  return PLATFORM_ORDER.filter((id) => post.targets!.some((t) => t.platform === id));
}

/** "HH:MM" of a date, local time. */
export function timeOfDay(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Same date, another local time of day. */
export function atTimeOfDay(day: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h || 0, m || 0);
}

/** datetime-local value for a Date. */
export function toLocalValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "Tue 9 Dec, 09:15" */
export function shortWhen(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export interface PlatformHelp { steps: string[]; link?: { label: string; href: string } }

/** "Where do I find this?" steps shown in the connect drawer. */
export const CONNECT_HELP: Record<Exclude<PlatformId, 'LINKEDIN'>, PlatformHelp> = {
  TELEGRAM: {
    steps: [
      'In Telegram, open @BotFather and send /newbot. Pick a name; it replies with a bot token.',
      'Add your new bot to your channel or group as an admin with permission to post.',
      'Paste the bot token, and your channel as @channelname (or the numeric chat id for a private group).',
    ],
    link: { label: 'Open @BotFather', href: 'https://t.me/BotFather' },
  },
  DISCORD: {
    steps: [
      'In Discord, open the channel’s settings (gear icon) → Integrations → Webhooks.',
      'Click New Webhook, give it a name and picture, then Copy Webhook URL.',
      'Paste the URL here. Posts appear in that channel under the webhook’s name.',
    ],
  },
  FACEBOOK: {
    steps: [
      'You need a Facebook Page (not a personal profile) where you are an admin.',
      'In Meta for Developers, create an app and open the Graph API Explorer.',
      'Choose your Page, grant pages_manage_posts and pages_read_engagement, and generate a Page access token (make it long-lived).',
      'Paste the Page ID (Page → About → Page transparency) and the token.',
    ],
    link: { label: 'Open Graph API Explorer', href: 'https://developers.facebook.com/tools/explorer/' },
  },
  INSTAGRAM: {
    steps: [
      'Switch your Instagram to a Business or Creator account and link it to your Facebook Page.',
      'In the Graph API Explorer, generate a Page token with instagram_basic and instagram_content_publish.',
      'Call /me/accounts?fields=instagram_business_account to find your Instagram user id.',
      'Paste the Instagram user id and the token. Every Instagram post needs an image or a video.',
    ],
    link: { label: 'Open Graph API Explorer', href: 'https://developers.facebook.com/tools/explorer/' },
  },
  X: {
    steps: [
      'Sign in to the X Developer Portal and create a project and app.',
      'In User authentication settings, set app permissions to Read and write.',
      'Under Keys and tokens, copy the API key and secret, then generate an Access token and secret.',
      'Paste all four. Posting through the X API may need a paid X plan.',
    ],
    link: { label: 'Open X Developer Portal', href: 'https://developer.x.com/en/portal/dashboard' },
  },
};

/** PDFs are uploaded as they are. Pictures are made smaller in the browser first, so a large photo is fine. */
export const MAX_PDF_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** What a dropped file is, or why it can't be used. */
export function classifyFile(file: { type: string; size: number; name: string }): { kind: 'IMAGE' | 'VIDEO' | 'DOCUMENT' } | { error: string } {
  const type = file.type || (/\.mov$/i.test(file.name) ? 'video/quicktime' : /\.mp4$/i.test(file.name) ? 'video/mp4' : '');
  if (VIDEO_TYPES.includes(type)) {
    return file.size > MAX_VIDEO_BYTES ? { error: 'Videos can be up to 200 MB.' } : { kind: 'VIDEO' };
  }
  if (type === 'application/pdf') return file.size > MAX_PDF_BYTES ? { error: 'PDFs can be up to 8 MB.' } : { kind: 'DOCUMENT' };
  if (IMAGE_TYPES.includes(type)) return file.size > MAX_IMAGE_BYTES ? { error: 'Pictures can be up to 40 MB.' } : { kind: 'IMAGE' };
  return { error: 'Use a PNG, JPG, WebP or GIF image, an MP4 or MOV video, or a PDF.' };
}

/** Media type of a post from what is attached. */
export function mediaTypeOf(imageUrl: string | null | undefined, videoUrl: string | null | undefined): MediaType {
  if (videoUrl) return 'VIDEO';
  if (!imageUrl) return 'NONE';
  return /\.pdf(\?|$)/i.test(imageUrl) ? 'DOCUMENT' : 'IMAGE';
}

/** "4:5 fits Instagram and Facebook · X prefers 16:9, 1:1" for the media readout. */
export function ratioAdvice(aspect: number | null, platforms: { id: PlatformId; capabilities: Capabilities }[]): string | null {
  if (!aspect || !platforms.length) return null;
  const fits = platforms.filter((p) => p.capabilities.aspectRatios.length && fitsRatio(aspect, p.capabilities)).map((p) => PLATFORM_META[p.id].name);
  const misses = platforms.filter((p) => !fitsRatio(aspect, p.capabilities));
  const parts = [`${ratioLabel(aspect)}${fits.length ? ` fits ${fits.join(', ')}` : ''}`];
  for (const m of misses) parts.push(`${PLATFORM_META[m.id].name} prefers ${m.capabilities.aspectRatios.join(', ')}`);
  return parts.join(' · ');
}

/**
 * PUT body `targets` when a whole post moves to a new time: every target that can still change
 * keeps its offset from the post's time (so per-platform times survive a calendar drag).
 * Live or publishing targets are left out (the server keeps them); cancelled ones are dropped.
 */
export function rescheduleTargets(targets: Target[], oldPostTime: string, newPostTime: Date): TargetPayload[] {
  const delta = newPostTime.getTime() - new Date(oldPostTime).getTime();
  return targets
    .filter((t) => t.status !== 'PUBLISHED' && t.status !== 'PROCESSING' && t.status !== 'CANCELLED')
    .map((t) => {
      const shifted = new Date(new Date(t.scheduledTime).getTime() + delta);
      return { platform: t.platform, connectionId: t.connectionId, contentOverride: t.contentOverride, scheduledTime: (isNaN(shifted.getTime()) ? newPostTime : shifted).toISOString() };
    });
}

/** Targets for one post of a batch: same clock time as the plan, or each platform's suggested time of day. */
export function bulkTargets(
  day: Date,
  platforms: PlatformId[],
  timing: 'same' | 'suggested',
  suggestedTimeOfDay: Partial<Record<PlatformId, string>>,
  /** The connection to post through, per platform (the server requires one for all but LinkedIn). */
  connectionIds: Partial<Record<PlatformId, string | null>> = {},
): TargetPayload[] {
  return platforms.map((id) => {
    const hhmm = timing === 'suggested' ? suggestedTimeOfDay[id] : undefined;
    const when = hhmm ? atTimeOfDay(day, hhmm) : day;
    return { platform: id, connectionId: id === 'LINKEDIN' ? null : connectionIds[id] ?? null, contentOverride: null, scheduledTime: when.toISOString() };
  });
}

/** The first connection of each platform, the same default the composer picks. */
export function defaultConnectionIds(platforms: Pick<PlatformInfo, 'id' | 'connections'>[]): Partial<Record<PlatformId, string>> {
  const out: Partial<Record<PlatformId, string>> = {};
  for (const p of platforms) if (p.connections[0]) out[p.id] = p.connections[0].id;
  return out;
}

/** For a batch: per platform, how many posts can't go there and why (first reason). */
export function bulkProblems(
  rows: { content: string; imageUrls?: string[] }[],
  platforms: PlatformId[],
  caps: Partial<Record<PlatformId, Capabilities>>,
): Partial<Record<PlatformId, { count: number; reason: string }>> {
  const out: Partial<Record<PlatformId, { count: number; reason: string }>> = {};
  for (const id of platforms) {
    const c = caps[id] || DEFAULT_CAPABILITIES[id];
    let count = 0;
    let reason = '';
    for (const r of rows) {
      const err = validateLocal(id, c, { text: r.content, mediaType: mediaTypeOf(r.imageUrls?.[0], null), connected: true }).find((i) => i.level === 'error');
      if (err) { count++; reason ||= err.message; }
    }
    if (count) out[id] = { count, reason };
  }
  return out;
}
