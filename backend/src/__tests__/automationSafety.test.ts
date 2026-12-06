import { describe, it, expect } from 'vitest';
import {
  parseDegreeBadge, decideConnectCandidate, renderTemplate, fitNoteToLimit, noteLimitFor,
  isSignedOut, guardAutoReply, parseFollowUpAttempts, formatFollowUpError, FOLLOWUP_GAVE_UP_PREFIX,
  isFullNameMatch, nameTokens
} from '../services/linkedin/outreachSafety';

describe('degree badge (finding 1)', () => {
  it('matches exact badges only', () => {
    expect(parseDegreeBadge('1st')).toBe('1st');
    expect(parseDegreeBadge('· 2nd')).toBe('2nd');
    expect(parseDegreeBadge('3rd+')).toBe('3rd');
    expect(parseDegreeBadge('1st degree connection')).toBe('1st');
    expect(parseDegreeBadge('Senior Editor · 21st Century Fox')).toBeNull();
    expect(parseDegreeBadge('Bob Mutual • 1st connection posted')).toBeNull();
  });
});

describe('connect candidate decision (findings 2/3)', () => {
  const c = (label: string, text = 'Connect', visible = true) => ({ label, text, visible });
  it('picks the candidate naming the prospect', () => {
    const d = decideConnectCandidate([c('Invite Sam Stranger to connect'), c('Invite Jane Target to connect')], 'Jane Target');
    expect(d.index).toBe(1);
  });
  it('refuses when candidates name only other people', () => {
    expect(decideConnectCandidate([c('Invite Sam Stranger to connect'), c('Invite Ann Other to connect')], 'Jane Target').index).toBeNull();
    expect(decideConnectCandidate([c('Invite Sam Stranger to connect')], 'Jane Target')).toEqual({ index: null, reason: 'name_mismatch' });
  });
  it('collapses duplicate action bars and accepts a single unnamed control', () => {
    const d = decideConnectCandidate([c('', 'Connect', false), c('', 'Connect', true)], 'Jane Target');
    expect(d).toEqual({ index: 1, nameVerified: false, reason: 'single_unnamed_candidate' });
  });
  it('refuses several distinct controls when the name is unknown (placeholder)', () => {
    expect(nameTokens('LinkedIn Member')).toEqual([]);
    expect(decideConnectCandidate([c('Invite Jane Target to connect'), c('Invite Sam Stranger to connect')], 'LinkedIn Member').index).toBeNull();
  });
  it('refuses an ambiguous first-name-only match between two people', () => {
    expect(decideConnectCandidate([c('Invite Jane Smith to connect'), c('Invite Jane Doe to connect')], 'Jane').index).toBeNull();
  });
});

describe('templates and note limits (finding 9)', () => {
  it('handles regex-special field names and $& literally', () => {
    const r = renderTemplate('Hi {{firstName}}, {{C++ Skills}} {{x}}', { firstName: '$&Ann', customFields: JSON.stringify({ 'C++ Skills': 'Go', x: '$1' }) });
    expect(r).toEqual({ text: 'Hi $&Ann, Go $1', unresolved: [] });
  });
  it('reports leftover placeholders', () => {
    expect(renderTemplate('Hi {{firstName}} at {{unknownField}}', { firstName: 'A' }).unresolved).toEqual(['unknownField']);
    expect(renderTemplate('Hi {{firstName}', { firstName: 'A' }).unresolved.length).toBe(1);
  });
  it('truncates on a word boundary without "..." and never splits emoji', () => {
    const f = fitNoteToLimit('word '.repeat(60), 200);
    expect(f.truncated).toBe(true);
    expect(f.text.length).toBeLessThanOrEqual(200);
    expect(f.text.endsWith('...')).toBe(false);
    expect(f.text.endsWith('word')).toBe(true);
    const e = fitNoteToLimit('a'.repeat(199) + '👍👍', 200);
    expect(e.text).toBe('a'.repeat(199));
    expect(fitNoteToLimit('short', 200)).toEqual({ text: 'short', truncated: false, originalLength: 5 });
  });
  it('uses 300 only when premium is known', () => {
    expect(noteLimitFor(null)).toBe(200);
    expect(noteLimitFor(true)).toBe(300);
  });
});

describe('sign-in detection (finding 11)', () => {
  it('treats a login form without global nav as signed out even with li_at', () => {
    expect(isSignedOut({ hasGlobalNav: false, hasPasswordField: true }, true)).toBe(true);
    expect(isSignedOut({ hasGlobalNav: false, hasPasswordField: false, hasLoginForm: true }, true)).toBe(true);
    expect(isSignedOut({ hasGlobalNav: true, hasPasswordField: false, url: 'https://www.linkedin.com/in/x/' }, true)).toBe(false);
    expect(isSignedOut({ hasGlobalNav: false, hasPasswordField: false, url: 'https://www.linkedin.com/authwall?x' }, true)).toBe(true);
    expect(isSignedOut(null, false)).toBe(true);
  });
});

describe('auto-reply guard (finding 15)', () => {
  const kb = 'Our proprietary pricing model charges enterprise clients a base retainer plus a success fee tied to qualified meetings booked each month.';
  it('allows a plain reply and the configured scheduling link', () => {
    expect(guardAutoReply('Thanks! Book here: https://cal.com/me/30min.', { schedulingLink: 'https://cal.com/me/30min', knowledgeBase: kb }).ok).toBe(true);
  });
  it('rejects foreign URLs, over-long replies and verbatim knowledge-base chunks', () => {
    expect(guardAutoReply('See evil.example.com/x', { schedulingLink: null }).reasons).toContain('unapproved_url');
    expect(guardAutoReply('x'.repeat(1001), {}).reasons).toContain('too_long');
    expect(guardAutoReply(`Sure: ${kb}`, { knowledgeBase: kb }).reasons).toContain('knowledge_base_verbatim');
  });
});

describe('follow-up attempts (finding 10)', () => {
  it('counts attempts and gives up at the cap', () => {
    const e1 = formatFollowUpError(1, 'boom');
    expect(parseFollowUpAttempts(e1)).toBe(1);
    expect(formatFollowUpError(3, e1).startsWith(FOLLOWUP_GAVE_UP_PREFIX)).toBe(true);
  });
  it('full-name matching for search results (finding 6)', () => {
    expect(isFullNameMatch('Jane Target', 'jane target')).toBe(true);
    expect(isFullNameMatch('Jane Smith', 'Jane Target')).toBe(false);
  });
});
