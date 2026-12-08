import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIMITS, addChips, capsFor, clampSettings, feedReason, formatWhen, headerInfo, isSkippedFeed, isSkippedReengage, lastRunText,
  meter, missingProfileText, parseChips, pauseReasonText, relevanceTone, runBlocker, settingsPatch, sourceLabel, suggestKeywords, validateSettings,
  type EngagementSettings, type FeedActivity, type SettingsResponse,
} from './engagementModel';

const NOW = new Date('2026-12-08T10:00:00Z').getTime();

const baseSettings = (over: Partial<EngagementSettings> = {}): EngagementSettings => ({
  feedEnabled: false, feedLikesEnabled: true, feedCommentMode: 'DRAFT', feedKeywords: ['cold email'], feedUseHomeFeed: true,
  competitors: [], minRelevance: 70, maxPostAgeDays: 7, dailyLikeLimit: 20, dailyCommentLimit: 5,
  reengageEnabled: false, reengageMode: 'DRAFT', reengageSilentDays: 60, reengageCooldownDays: 90, dailyReengageLimit: 5, reengageScanLimit: 40,
  lastFeedRunAt: null, lastReengageRunAt: null, pausedUntil: null, pauseReason: null, ...over,
});

const resp = (over: Partial<EngagementSettings> = {}, extra: Partial<SettingsResponse> = {}): SettingsResponse => ({
  settings: baseSettings(over), profileReady: true, missingProfile: [], aiConfigured: true, limits: DEFAULT_LIMITS, ...extra,
});

describe('limits', () => {
  it('Automatic modes have a lower cap', () => {
    expect(capsFor({ feedCommentMode: 'DRAFT', reengageMode: 'DRAFT' })).toEqual({ likes: 40, comments: 15, reengage: 15 });
    expect(capsFor({ feedCommentMode: 'AUTO', reengageMode: 'AUTO' })).toEqual({ likes: 40, comments: 5, reengage: 10 });
  });

  it('clamps to the caps and ranges like the server', () => {
    const c = clampSettings(baseSettings({ feedCommentMode: 'AUTO', dailyCommentLimit: 12, minRelevance: 20, reengageSilentDays: 3, dailyLikeLimit: NaN }));
    expect(c.dailyCommentLimit).toBe(5);
    expect(c.minRelevance).toBe(50);
    expect(c.reengageSilentDays).toBe(14);
    expect(c.dailyLikeLimit).toBe(0);
  });

  it('validates numbers with plain messages', () => {
    const e = validateSettings(baseSettings({ dailyLikeLimit: 41, reengageCooldownDays: 10 }));
    expect(e.dailyLikeLimit).toMatch(/between 0 and 40/);
    expect(e.reengageCooldownDays).toMatch(/between 30 and 365/);
    expect(validateSettings(baseSettings())).toEqual({});
  });

  it('needs a topic when the home feed is off, and something to do', () => {
    const e = validateSettings(baseSettings({ feedEnabled: true, feedUseHomeFeed: false, feedKeywords: [], feedLikesEnabled: false, feedCommentMode: 'OFF' }));
    expect(e.feedKeywords).toBeTruthy();
    expect(e.feedCommentMode).toBeTruthy();
    // Not enabled: no nagging.
    expect(validateSettings(baseSettings({ feedUseHomeFeed: false, feedKeywords: [] }))).toEqual({});
  });

  it('patch sends only changed, writable fields', () => {
    const a = baseSettings();
    expect(settingsPatch(a, { ...a, minRelevance: 80, pausedUntil: 'x', feedKeywords: ['cold email', 'b2b'] }))
      .toEqual({ minRelevance: 80, feedKeywords: ['cold email', 'b2b'] });
    expect(settingsPatch(a, { ...a })).toEqual({});
  });
});

describe('chips', () => {
  it('splits, trims, strips #, dedupes case-insensitively', () => {
    expect(parseChips('#ColdEmail, deliverability\n  B2B  leads ; coldemail')).toEqual(['ColdEmail', 'deliverability', 'B2B leads']);
    expect(addChips(['A'], 'a, b')).toEqual(['A', 'b']);
  });

  it('caps count and length', () => {
    const many = Array.from({ length: 30 }, (_, i) => `t${i}`).join(',');
    expect(parseChips(many)).toHaveLength(20);
    expect(parseChips('x'.repeat(100))[0]).toHaveLength(60);
  });

  it('suggests short phrases from About you, skipping chosen ones', () => {
    const memory = { products: 'Email verifier, B2B data and lead lists', industry: 'SaaS', targetAudience: 'Sales teams at agencies that run outbound every single day' };
    const s = suggestKeywords(memory, ['saas']);
    expect(s).toContain('Email verifier');
    expect(s).toContain('B2B data');
    expect(s).not.toContain('SaaS');
    expect(s.every((p) => p.split(' ').length <= 4)).toBe(true);
    expect(suggestKeywords(null)).toEqual([]);
  });
});

describe('status header', () => {
  it('orders reasons: profile, AI, paused, off, browser, on', () => {
    expect(headerInfo({ settings: null, stats: null, browserRunning: true }).state).toBe('loading');
    expect(headerInfo({ settings: resp({ feedEnabled: true }, { profileReady: false, missingProfile: ['products'] }), stats: null, browserRunning: true }).state).toBe('profile');
    expect(headerInfo({ settings: resp({ feedEnabled: true }, { aiConfigured: false }), stats: null, browserRunning: true }).state).toBe('ai');
    const paused = headerInfo({ settings: resp({ feedEnabled: true, pausedUntil: '2026-12-09T10:00:00Z', pauseReason: 'CAPTCHA_TRIGGERED' }), stats: null, browserRunning: true, now: NOW });
    expect(paused.state).toBe('paused');
    expect(paused.detail).toMatch(/security check/);
    expect(headerInfo({ settings: resp(), stats: null, browserRunning: false }).state).toBe('off');
    expect(headerInfo({ settings: resp({ reengageEnabled: true }), stats: null, browserRunning: false }).state).toBe('browser');
    const on = headerInfo({ settings: resp({ feedEnabled: true, reengageEnabled: true }), stats: null, browserRunning: true });
    expect(on.state).toBe('on');
    expect(on.detail).toMatch(/posts and bringing back/);
  });

  it('an expired pause does not count', () => {
    expect(headerInfo({ settings: resp({ feedEnabled: true, pausedUntil: '2026-12-01T00:00:00Z' }), stats: null, browserRunning: true, now: NOW }).state).toBe('on');
  });

  it('explains missing profile fields and pause reasons in words', () => {
    expect(missingProfileText(['products', 'targetAudience'])).toMatch(/your products and who your customers are/);
    expect(pauseReasonText('SESSION_LOGGED_OUT')).toMatch(/signed this account out/);
    expect(pauseReasonText(null)).toMatch(/Resume/);
  });
});

describe('labels and times', () => {
  it('meter tones', () => {
    expect(meter(5, 20)).toEqual({ pct: 25, tone: 'ok', label: '5 / 20' });
    expect(meter(17, 20).tone).toBe('near');
    expect(meter(20, 20).tone).toBe('full');
    expect(meter(3, 0)).toEqual({ pct: 0, tone: 'ok', label: '3 / 0' });
  });

  it('activity helpers', () => {
    const a = { action: 'SKIPPED', skipReason: 'COMPETITOR', reason: null } as FeedActivity;
    expect(feedReason(a)).toBe('Posted by a competitor');
    expect(isSkippedFeed(a)).toBe(true);
    expect(isSkippedFeed({ action: 'LIKED' })).toBe(false);
    expect(isSkippedReengage({ verdict: 'DECLINED' })).toBe(true);
    expect(isSkippedReengage({ verdict: 'PENDING_DRAFT' })).toBe(false);
    expect(sourceLabel('HOME_FEED')).toBe('Home feed');
    expect(sourceLabel('SEARCH:cold email')).toBe('Search: cold email');
    expect(relevanceTone(85)).toBe('success');
    expect(relevanceTone(null)).toBe('muted');
  });

  it('times', () => {
    expect(lastRunText(null)).toBe('Never run yet');
    expect(lastRunText(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe('Last run 5 min ago');
    expect(lastRunText(new Date(NOW - 2 * 86_400_000).toISOString(), NOW)).toBe('Last run 2 days ago');
    expect(formatWhen(new Date(NOW + 3_600_000).toISOString(), NOW)).toMatch(/^today /);
    expect(formatWhen('nonsense', NOW)).toBe('');
  });

  it('Run now explains why it is off', () => {
    const r = (o: Partial<EngagementSettings>, extra: Partial<SettingsResponse> = {}, browserRunning = true, running = false) =>
      runBlocker('feed', { settings: resp(o, extra), browserRunning, running, now: NOW });
    expect(r({})).toMatch(/Turn this on/);
    expect(r({ feedEnabled: true }, { profileReady: false })).toMatch(/About you/);
    expect(r({ feedEnabled: true, pausedUntil: '2026-12-09T00:00:00Z' })).toMatch(/Resume/);
    expect(r({ feedEnabled: true }, {}, false)).toMatch(/browser/);
    expect(r({ feedEnabled: true }, {}, true, true)).toMatch(/Already running/);
    expect(r({ feedEnabled: true })).toBeNull();
    expect(runBlocker('reengage', { settings: resp({ feedEnabled: true }), browserRunning: true, running: false })).toMatch(/Turn this on/);
  });
});

describe('backend contract labels', () => {
  it('labels every feed action and skip reason the backend writes, and matches the 30-day post-age limit', async () => {
    const m = await import('./engagementModel');
    expect(m.RANGES.maxPostAgeDays.max).toBe(30);
    expect(m.FEED_ACTION.PENDING.label).toBe('Working…');
    for (const r of ['LOW_RELEVANCE', 'COMPETITOR', 'AVOID_TOPIC', 'TOO_OLD', 'OWN_POST', 'PROMOTED', 'DUPLICATE', 'BUDGET', 'NO_TEXT', 'IN_CONVERSATION']) {
      expect(m.SKIP_REASON[r]).toBeTruthy();
    }
  });
});
