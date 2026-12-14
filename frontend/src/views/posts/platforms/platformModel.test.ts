import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAPABILITIES as CAPS, aggregateStatus, buildTargets, bulkProblems, bulkTargets, charLimit, classifyFile, countChars, earliest,
  mediaTypeOf, mergeIssues, postPlatforms, ratioAdvice, rescheduleTargets, submitBlockers, defaultConnectionIds, isInFlight, summaryLine, validateLocal, type Target, type TargetDraft,
} from './platformModel';

const codes = (issues: { code: string }[]) => issues.map((i) => i.code);
const ok = { connected: true, mediaType: 'NONE' as const };

describe('countChars / charLimit', () => {
  it('counts every link as 23 characters on X only', () => {
    const t = 'Read this https://example.com/a/very/long/path/that/goes/on/and/on';
    expect(countChars(t, 'X')).toBe('Read this '.length + 23);
    expect(countChars(t, 'LINKEDIN')).toBe(t.length);
  });
  it('counts emoji as one character', () => {
    expect(countChars('🚀🚀', 'LINKEDIN')).toBe(2);
  });
  it('uses the shorter Telegram caption limit when media is attached', () => {
    expect(charLimit('TELEGRAM', CAPS.TELEGRAM, 'NONE')).toBe(4096);
    expect(charLimit('TELEGRAM', CAPS.TELEGRAM, 'IMAGE')).toBe(1024);
  });
});

describe('validateLocal', () => {
  it('blocks text over the platform limit', () => {
    expect(codes(validateLocal('X', CAPS.X, { ...ok, text: 'a'.repeat(281) }))).toContain('TOO_LONG');
    expect(validateLocal('X', CAPS.X, { ...ok, text: 'a'.repeat(280) })).toEqual([]);
  });
  it('requires media on Instagram', () => {
    expect(codes(validateLocal('INSTAGRAM', CAPS.INSTAGRAM, { ...ok, text: 'hi' }))).toContain('MEDIA_REQUIRED');
    expect(codes(validateLocal('INSTAGRAM', CAPS.INSTAGRAM, { ...ok, text: 'hi', mediaType: 'IMAGE', aspect: 0.8 }))).toEqual([]);
  });
  it('refuses video on LinkedIn and PDFs outside LinkedIn', () => {
    expect(codes(validateLocal('LINKEDIN', CAPS.LINKEDIN, { ...ok, text: 'hi', mediaType: 'VIDEO' }))).toContain('VIDEO_UNSUPPORTED');
    expect(codes(validateLocal('X', CAPS.X, { ...ok, text: 'hi', mediaType: 'DOCUMENT' }))).toContain('DOCUMENT_UNSUPPORTED');
    expect(codes(validateLocal('LINKEDIN', CAPS.LINKEDIN, { ...ok, text: 'hi', mediaType: 'DOCUMENT' }))).toEqual([]);
  });
  it('flags oversized video per platform', () => {
    expect(codes(validateLocal('DISCORD', CAPS.DISCORD, { ...ok, text: 'hi', mediaType: 'VIDEO', videoBytes: 30 * 1024 * 1024 }))).toContain('VIDEO_TOO_LARGE');
  });
  it('warns (does not block) when the media shape will be cropped', () => {
    const issues = validateLocal('INSTAGRAM', CAPS.INSTAGRAM, { ...ok, text: 'hi', mediaType: 'IMAGE', aspect: 16 / 9 });
    expect(issues).toEqual([expect.objectContaining({ level: 'warning', code: 'ASPECT' })]);
  });
  it('reports a disconnected platform and an empty post', () => {
    expect(codes(validateLocal('X', CAPS.X, { connected: false, mediaType: 'NONE', text: '' }))).toEqual(['NOT_CONNECTED', 'EMPTY']);
  });
});

describe('mergeIssues', () => {
  it('lets the server replace a local issue with the same code and keeps the rest', () => {
    const local = [{ level: 'error' as const, code: 'TOO_LONG', message: 'local' }, { level: 'warning' as const, code: 'ASPECT', message: 'shape' }];
    const server = [{ level: 'error' as const, code: 'TOO_LONG', message: 'server' }];
    expect(mergeIssues(local, server).map((i) => i.message)).toEqual(['server', 'shape']);
  });
});

describe('submitBlockers / summaryLine', () => {
  const future = '2099-01-01T09:00';
  const d = (platform: TargetDraft['platform'], time = future): TargetDraft => ({ platform, connectionId: null, contentOverride: null, time });
  const errX = { X: [{ level: 'error' as const, code: 'TOO_LONG', message: 'Too long' }] };
  it('blocks publishing while a selected platform has an error', () => {
    expect(submitBlockers([d('LINKEDIN'), d('X')], errX, 'now')).toEqual(['X: Too long']);
    expect(submitBlockers([d('LINKEDIN')], errX, 'now')).toEqual([]);
  });
  it('needs a future time per platform to schedule', () => {
    expect(submitBlockers([d('LINKEDIN', '')], {}, 'schedule')).toEqual(['LinkedIn: pick a time.']);
    expect(submitBlockers([d('LINKEDIN', '2000-01-01T09:00')], {}, 'schedule')).toEqual(['LinkedIn: pick a time in the future.']);
  });
  it('always allows saving a draft, and needs a platform for anything else', () => {
    expect(submitBlockers([d('X')], errX, 'draft')).toEqual([]);
    expect(submitBlockers([], {}, 'now')).toEqual(['Choose at least one platform.']);
  });
  it('summarises how many platforms need attention', () => {
    expect(summaryLine([d('LINKEDIN'), d('X')], errX)).toBe('2 platforms · 1 needs attention');
    expect(summaryLine([d('LINKEDIN')], {})).toBe('1 platform · ready');
  });
});

describe('buildTargets / earliest', () => {
  it('sends an override only when it differs from the post text, and stamps "now"', () => {
    const now = new Date('2026-12-08T10:00:00Z');
    const t = buildTargets([
      { platform: 'LINKEDIN', connectionId: null, contentOverride: 'Same', time: '2026-12-09T09:00' },
      { platform: 'X', connectionId: 'c1', contentOverride: 'Short one', time: '2026-12-09T08:00' },
    ], 'Same', 'now', now);
    expect(t).toEqual([
      { platform: 'LINKEDIN', connectionId: null, contentOverride: null, scheduledTime: now.toISOString() },
      { platform: 'X', connectionId: 'c1', contentOverride: 'Short one', scheduledTime: now.toISOString() },
    ]);
  });
  it('uses each platform\'s own time when scheduling, and the earliest for the post', () => {
    const t = buildTargets([
      { platform: 'LINKEDIN', connectionId: null, contentOverride: null, time: '2026-12-09T09:00' },
      { platform: 'X', connectionId: null, contentOverride: null, time: '2026-12-09T08:00' },
    ], 'x', 'schedule');
    expect(earliest(t, new Date()).toISOString()).toBe(new Date('2026-12-09T08:00').toISOString());
  });
});

describe('aggregateStatus', () => {
  const s = (...xs: Target['status'][]) => aggregateStatus(xs.map((status) => ({ status })));
  it('follows the backend rules', () => {
    expect(s()).toBe('DRAFT');
    expect(s('PUBLISHED', 'PUBLISHED')).toBe('PUBLISHED');
    expect(s('PUBLISHED', 'PROCESSING')).toBe('PROCESSING');
    expect(s('SCHEDULED', 'FAILED')).toBe('SCHEDULED');
    expect(s('FAILED', 'CANCELLED', 'MISSED')).toBe('FAILED');
    expect(s('PUBLISHED', 'FAILED')).toBe('PARTIAL');
    expect(s('DRAFT', 'DRAFT')).toBe('DRAFT');
  });
});

describe('rescheduleTargets', () => {
  const t = (platform: Target['platform'], status: Target['status'], at: string): Target => ({
    id: platform, platform, connectionId: null, contentOverride: null, scheduledTime: at, status, attempts: 0, lastError: null, externalUrl: null, publishedAt: null,
  });
  it('moves editable targets by the same amount and leaves live ones to the server', () => {
    const out = rescheduleTargets([
      t('LINKEDIN', 'SCHEDULED', '2026-12-09T09:00:00Z'),
      t('X', 'SCHEDULED', '2026-12-09T08:00:00Z'),
      t('TELEGRAM', 'PUBLISHED', '2026-12-09T09:00:00Z'),
      t('DISCORD', 'CANCELLED', '2026-12-09T09:00:00Z'),
    ], '2026-12-09T08:00:00Z', new Date('2026-12-10T08:00:00Z'));
    expect(out.map((x) => [x.platform, x.scheduledTime])).toEqual([
      ['LINKEDIN', '2026-12-10T09:00:00.000Z'],
      ['X', '2026-12-10T08:00:00.000Z'],
    ]);
  });
});

describe('bulk helpers', () => {
  it('gives every post of a batch the chosen platforms, at suggested times when asked', () => {
    const day = new Date(2026, 11, 9, 9, 0);
    const same = bulkTargets(day, ['LINKEDIN', 'X'], 'same', { X: '12:15' });
    expect(same.map((t) => t.scheduledTime)).toEqual([day.toISOString(), day.toISOString()]);
    const sug = bulkTargets(day, ['LINKEDIN', 'X'], 'suggested', { X: '12:15' });
    expect(sug[0].scheduledTime).toBe(day.toISOString());
    expect(sug[1].scheduledTime).toBe(new Date(2026, 11, 9, 12, 15).toISOString());
  });
  it('sends the connection for every platform except LinkedIn (the server requires it)', () => {
    const t = bulkTargets(new Date(2026, 11, 9, 9, 0), ['LINKEDIN', 'TELEGRAM', 'X'], 'same', {}, { TELEGRAM: 'c-tg', X: 'c-x', LINKEDIN: 'ignored' });
    expect(t.map((x) => x.connectionId)).toEqual([null, 'c-tg', 'c-x']);
    expect(defaultConnectionIds([
      { id: 'TELEGRAM', connections: [{ id: 'c1' } as any, { id: 'c2' } as any] },
      { id: 'X', connections: [] },
    ])).toEqual({ TELEGRAM: 'c1' });
  });
  it('counts posts that cannot go to a platform', () => {
    const rows = [{ content: 'a'.repeat(300) }, { content: 'short' }, { content: 'b', imageUrls: ['https://x/img.png'] }];
    const p = bulkProblems(rows, ['X', 'INSTAGRAM', 'LINKEDIN'], {});
    expect(p.X?.count).toBe(1);
    expect(p.INSTAGRAM?.count).toBe(2);
    expect(p.LINKEDIN).toBeUndefined();
  });
});

describe('media helpers', () => {
  it('classifies files and enforces sizes', () => {
    expect(classifyFile({ type: 'video/mp4', size: 10, name: 'a.mp4' })).toEqual({ kind: 'VIDEO' });
    expect(classifyFile({ type: '', size: 10, name: 'clip.MOV' })).toEqual({ kind: 'VIDEO' });
    expect(classifyFile({ type: 'video/mp4', size: 201 * 1024 * 1024, name: 'a.mp4' })).toHaveProperty('error');
    expect(classifyFile({ type: 'image/png', size: 41 * 1024 * 1024, name: 'a.png' })).toHaveProperty('error');
    expect(classifyFile({ type: 'application/pdf', size: 10, name: 'a.pdf' })).toEqual({ kind: 'DOCUMENT' });
    expect(classifyFile({ type: 'text/plain', size: 10, name: 'a.txt' })).toHaveProperty('error');
  });
  it('derives the media type', () => {
    expect(mediaTypeOf('', '')).toBe('NONE');
    expect(mediaTypeOf('/uploads/a.pdf', '')).toBe('DOCUMENT');
    expect(mediaTypeOf('/uploads/a.png', '/uploads/v.mp4')).toBe('VIDEO');
  });
  it('explains how a shape suits the chosen platforms', () => {
    const advice = ratioAdvice(0.8, [{ id: 'INSTAGRAM', capabilities: CAPS.INSTAGRAM }, { id: 'X', capabilities: CAPS.X }]);
    expect(advice).toBe('4:5 fits Instagram · X prefers 16:9, 1:1');
  });
  it('treats old posts without targets as LinkedIn posts', () => {
    expect(postPlatforms({})).toEqual(['LINKEDIN']);
    expect(postPlatforms({ targets: [{ platform: 'X' }, { platform: 'LINKEDIN' }] })).toEqual(['LINKEDIN', 'X']);
  });
});

describe('isInFlight', () => {
  it('treats queued and auto-retrying destinations as still on their way after Publish now', () => {
    expect(isInFlight([{ status: 'PUBLISHED' }, { status: 'SCHEDULED' }])).toBe(true);
    expect(isInFlight([{ status: 'PROCESSING' }])).toBe(true);
    expect(isInFlight([{ status: 'PUBLISHED' }, { status: 'FAILED' }])).toBe(false);
    expect(isInFlight(undefined)).toBe(false);
  });
});
