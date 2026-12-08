// Engagement autopilot settings: defaults, validation (400 {error, field}), DTO mapping and the
// "is About you filled in enough to act on" check.

import prisma from '../../db';
import { HARD_LIMITS } from './budget';

export const COMMENT_MODES = ['OFF', 'DRAFT', 'AUTO'] as const;
export const REENGAGE_MODES = ['DRAFT', 'AUTO'] as const;

export interface EngagementSettingsDTO {
  feedEnabled: boolean;
  feedLikesEnabled: boolean;
  feedCommentMode: (typeof COMMENT_MODES)[number];
  feedKeywords: string[];
  feedUseHomeFeed: boolean;
  competitors: string[];
  minRelevance: number;
  maxPostAgeDays: number;
  dailyLikeLimit: number;
  dailyCommentLimit: number;
  reengageEnabled: boolean;
  reengageMode: (typeof REENGAGE_MODES)[number];
  reengageSilentDays: number;
  reengageCooldownDays: number;
  dailyReengageLimit: number;
  reengageScanLimit: number;
  lastFeedRunAt: string | null;
  lastReengageRunAt: string | null;
  pausedUntil: string | null;
  pauseReason: string | null;
}

/** The stored row shape (lists as newline-separated text). */
export type EngagementSettingsRow = {
  feedEnabled: boolean; feedLikesEnabled: boolean; feedCommentMode: string; feedKeywords: string; feedUseHomeFeed: boolean;
  competitors: string; minRelevance: number; maxPostAgeDays: number; dailyLikeLimit: number; dailyCommentLimit: number;
  reengageEnabled: boolean; reengageMode: string; reengageSilentDays: number; reengageCooldownDays: number;
  dailyReengageLimit: number; reengageScanLimit: number; keywordCursor: number;
  lastFeedRunAt: Date | null; lastReengageRunAt: Date | null; pausedUntil: Date | null; pauseReason: string | null;
};

export const DEFAULT_SETTINGS: EngagementSettingsRow = {
  feedEnabled: false, feedLikesEnabled: true, feedCommentMode: 'DRAFT', feedKeywords: '', feedUseHomeFeed: true,
  competitors: '', minRelevance: 70, maxPostAgeDays: 14, dailyLikeLimit: 25, dailyCommentLimit: 8,
  reengageEnabled: false, reengageMode: 'DRAFT', reengageSilentDays: 30, reengageCooldownDays: 90,
  dailyReengageLimit: 10, reengageScanLimit: 40, keywordCursor: 0,
  lastFeedRunAt: null, lastReengageRunAt: null, pausedUntil: null, pauseReason: null,
};

const MAX_LIST_ITEMS = 20;
const MAX_ITEM_LENGTH = 60;

/** "a, b\nc" or ["a","b"] → trimmed, de-duplicated (case-insensitive) list. */
export function parseList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(String) : String(value ?? '').split(/[\n,]/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const t = item.trim().replace(/\s+/g, ' ');
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

export function toDTO(row: EngagementSettingsRow): EngagementSettingsDTO {
  return {
    feedEnabled: row.feedEnabled,
    feedLikesEnabled: row.feedLikesEnabled,
    feedCommentMode: (COMMENT_MODES as readonly string[]).includes(row.feedCommentMode) ? row.feedCommentMode as any : 'DRAFT',
    feedKeywords: parseList(row.feedKeywords),
    feedUseHomeFeed: row.feedUseHomeFeed,
    competitors: parseList(row.competitors),
    minRelevance: row.minRelevance,
    maxPostAgeDays: row.maxPostAgeDays,
    dailyLikeLimit: row.dailyLikeLimit,
    dailyCommentLimit: row.dailyCommentLimit,
    reengageEnabled: row.reengageEnabled,
    reengageMode: row.reengageMode === 'AUTO' ? 'AUTO' : 'DRAFT',
    reengageSilentDays: row.reengageSilentDays,
    reengageCooldownDays: row.reengageCooldownDays,
    dailyReengageLimit: row.dailyReengageLimit,
    reengageScanLimit: row.reengageScanLimit,
    lastFeedRunAt: row.lastFeedRunAt?.toISOString() ?? null,
    lastReengageRunAt: row.lastReengageRunAt?.toISOString() ?? null,
    pausedUntil: row.pausedUntil?.toISOString() ?? null,
    pauseReason: row.pauseReason ?? null,
  };
}

export class SettingsValidationError extends Error {
  constructor(public field: string, message: string) { super(message); }
}

const BOOLEAN_FIELDS = ['feedEnabled', 'feedLikesEnabled', 'feedUseHomeFeed', 'reengageEnabled'] as const;
const INT_RANGES: Record<string, [number, number]> = {
  minRelevance: [50, 95],
  maxPostAgeDays: [1, 30],
  dailyLikeLimit: [0, HARD_LIMITS.likeMax],
  dailyCommentLimit: [0, HARD_LIMITS.commentMax],
  reengageSilentDays: [14, 365],
  reengageCooldownDays: [30, 365],
  dailyReengageLimit: [0, HARD_LIMITS.reengageMax],
  reengageScanLimit: [10, 100],
};

/**
 * Validates a partial settings body against the current row and returns the data to store.
 * Out-of-range numbers are refused (not silently changed) so the user sees why; automatic modes
 * are then clamped to their lower ceilings.
 */
export function validateSettingsPatch(body: any, current: EngagementSettingsRow): Partial<EngagementSettingsRow> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SettingsValidationError('body', 'Send the settings as a JSON object.');
  const data: Partial<EngagementSettingsRow> = {};
  for (const key of BOOLEAN_FIELDS) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') throw new SettingsValidationError(key, `${key} must be true or false.`);
    (data as any)[key] = body[key];
  }
  for (const [key, [min, max]] of Object.entries(INT_RANGES)) {
    if (body[key] === undefined) continue;
    const n = Number(body[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw new SettingsValidationError(key, `${key} must be a whole number from ${min} to ${max}.`);
    (data as any)[key] = n;
  }
  if (body.feedCommentMode !== undefined) {
    if (!(COMMENT_MODES as readonly string[]).includes(body.feedCommentMode)) throw new SettingsValidationError('feedCommentMode', 'feedCommentMode must be OFF, DRAFT or AUTO.');
    data.feedCommentMode = body.feedCommentMode;
  }
  if (body.reengageMode !== undefined) {
    if (!(REENGAGE_MODES as readonly string[]).includes(body.reengageMode)) throw new SettingsValidationError('reengageMode', 'reengageMode must be DRAFT or AUTO.');
    data.reengageMode = body.reengageMode;
  }
  for (const key of ['feedKeywords', 'competitors'] as const) {
    if (body[key] === undefined) continue;
    if (!Array.isArray(body[key]) && typeof body[key] !== 'string') throw new SettingsValidationError(key, `${key} must be a list.`);
    const list = parseList(body[key]);
    if (list.length > MAX_LIST_ITEMS) throw new SettingsValidationError(key, `Use at most ${MAX_LIST_ITEMS} entries.`);
    const tooLong = list.find((t) => t.length > MAX_ITEM_LENGTH);
    if (tooLong) throw new SettingsValidationError(key, `"${tooLong.slice(0, 20)}…" is too long (max ${MAX_ITEM_LENGTH} characters).`);
    data[key] = list.join('\n');
  }

  const merged = { ...current, ...data };
  if (merged.feedCommentMode === 'AUTO' && !merged.feedEnabled) {
    throw new SettingsValidationError('feedCommentMode', 'Turn on "Engage with relevant posts" before choosing automatic comments.');
  }
  if (merged.reengageMode === 'AUTO' && !merged.reengageEnabled) {
    throw new SettingsValidationError('reengageMode', 'Turn on "Bring back quiet conversations" before choosing automatic messages.');
  }
  if (merged.feedCommentMode === 'AUTO' && merged.dailyCommentLimit > HARD_LIMITS.commentAutoMax) data.dailyCommentLimit = HARD_LIMITS.commentAutoMax;
  if (merged.reengageMode === 'AUTO' && merged.dailyReengageLimit > HARD_LIMITS.reengageAutoMax) data.dailyReengageLimit = HARD_LIMITS.reengageAutoMax;
  return data;
}

export async function getSettingsRow(userId: string): Promise<EngagementSettingsRow> {
  const row = await prisma.engagementSettings.findUnique({ where: { userId } });
  return row ?? { ...DEFAULT_SETTINGS };
}

export async function saveSettings(userId: string, data: Partial<EngagementSettingsRow>): Promise<EngagementSettingsRow> {
  return prisma.engagementSettings.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}

/** The About you fields the autopilot needs. Missing = nothing runs. */
export function profileReadiness(memory: { companyDesc?: string | null; products?: string | null; services?: string | null; targetAudience?: string | null } | null) {
  const has = (v?: string | null) => !!v && v.trim().length > 0;
  const missing: string[] = [];
  if (!memory || !(has(memory.companyDesc) || has(memory.products) || has(memory.services))) missing.push('companyDesc');
  if (!memory || !has(memory.targetAudience)) missing.push('targetAudience');
  return { profileReady: missing.length === 0, missingProfile: missing };
}
