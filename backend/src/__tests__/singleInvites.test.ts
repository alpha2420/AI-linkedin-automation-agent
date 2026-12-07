import { describe, expect, it, vi } from 'vitest';
vi.mock('../services/ai/client', () => ({ callGemini: vi.fn() }));
import { draftInviteNote, failureReasons, fallbackNote, firstNameOf, parsePerson, plainReason } from '../services/singleInvites';
import { FREE_NOTE_LIMIT } from '../services/linkedin/outreachSafety';

describe('single invites', () => {
  it('validates a person and normalises an optional profile link', () => {
    const ok = parsePerson({ name: ' Asha Rao ', title: 'COO', company: '', linkedinUrl: 'linkedin.com/in/asha-rao' });
    expect(ok).toEqual({ person: { name: 'Asha Rao', title: 'COO', company: null, linkedinUrl: expect.stringContaining('linkedin.com/in/asha-rao') } });
    expect(parsePerson({ name: 'A', linkedinUrl: 'https://www.linkedin.com/company/acme' })).toHaveProperty('error');
    expect(parsePerson({ name: '' })).toHaveProperty('error');
    expect(parsePerson({ name: 'A', title: 'x'.repeat(201) })).toHaveProperty('error');
  });

  it('greets by first name and keeps the template within the limit', () => {
    expect(firstNameOf('Asha Rao')).toBe('Asha');
    const note = fallbackNote({ name: 'Asha Rao', title: 'x'.repeat(150), company: 'y'.repeat(150) }, { companyName: 'Go4Database' });
    expect(note.startsWith('Hi Asha,')).toBe(true);
    expect(note.length).toBeLessThanOrEqual(FREE_NOTE_LIMIT);
  });

  it('fits AI notes to the limit and falls back when the AI fails', async () => {
    const p = { name: 'Asha Rao', title: 'COO', company: 'Acme', linkedinUrl: null };
    const long = await draftInviteNote(p, {}, null, async () => `"${'word '.repeat(80)}"`);
    expect(long.length).toBeLessThanOrEqual(FREE_NOTE_LIMIT);
    const failed = await draftInviteNote(p, {}, null, async () => { throw new Error('down'); });
    expect(failed).toContain('Hi Asha');
  });

  it('explains failures in plain words, newest job wins', () => {
    expect(plainReason('3 different profiles match the requested name; refusing to guess.')).toMatch(/profile link/);
    expect(plainReason('SESSION_LOGGED_OUT: LinkedIn session expired.')).toMatch(/sign-in expired/);
    const reasons = failureReasons([
      { payload: JSON.stringify({ draftId: 'a' }), error: 'Already connected (1st degree).' },
      { payload: JSON.stringify({ draftId: 'a' }), error: 'old' },
      { payload: 'not json', error: 'x' },
    ]);
    expect(reasons).toEqual({ a: 'You are already connected with this person.' });
  });
});
