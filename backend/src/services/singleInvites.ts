import { callGemini } from './ai/client';
import { FREE_NOTE_LIMIT, fitNoteToLimit } from './linkedin/outreachSafety';
import { normalizeLinkedinProfileUrl } from './linkedinProfileUrl';

/**
 * Single invites (ConnectionRequest rows): input checks, the invite note, and failure reasons.
 * The sender (automation.sendInvite) refuses notes over FREE_NOTE_LIMIT, so every note made
 * here is fitted to it.
 */

export const FIELD_MAX = 200;
export const AI_NOTE_TIMEOUT_MS = 20_000;

export interface InvitePerson {
  name: string;
  title: string | null;
  company: string | null;
  linkedinUrl: string | null;
}

/** Validates one person. A profile link is optional, but when given it must be a real /in/ profile. */
export function parsePerson(raw: any): { person: InvitePerson } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Each person must be an object.' };
  for (const key of ['name', 'title', 'company'] as const) {
    const v = raw[key];
    if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > FIELD_MAX)) {
      return { error: `Each person's ${key} must be text of at most ${FIELD_MAX} characters.` };
    }
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return { error: 'A name is required.' };
  let linkedinUrl: string | null = null;
  if (typeof raw.linkedinUrl === 'string' && raw.linkedinUrl.trim()) {
    linkedinUrl = normalizeLinkedinProfileUrl(raw.linkedinUrl);
    if (!linkedinUrl) return { error: `"${raw.linkedinUrl.slice(0, 80)}" is not a LinkedIn profile link (expected linkedin.com/in/…).` };
  }
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return { person: { name, title: clean(raw.title), company: clean(raw.company), linkedinUrl } };
}

export function firstNameOf(name: string): string {
  return (name || '').trim().split(/\s+/)[0] || 'there';
}

interface Memory { companyName?: string | null; jobTitle?: string | null; companyDesc?: string | null; preferredTone?: string | null }

/** Short template note, always within the LinkedIn limit. Used when the AI is unavailable. */
export function fallbackNote(p: Pick<InvitePerson, 'name' | 'title' | 'company'>, memory: Memory = {}, hint?: string | null): string {
  const first = firstNameOf(p.name);
  const mine = memory.companyName || 'Go4Database';
  const text = hint?.trim()
    ? `Hi ${first}, noticed your focus on ${hint.trim()}. I'm at ${mine} and would love to connect and swap notes.`
    : `Hi ${first}, came across your profile${p.company ? ` and your work at ${p.company}` : ''}. I'm at ${mine} and would love to connect.`;
  return fitNoteToLimit(text, FREE_NOTE_LIMIT).text;
}

/** AI-written note (fitted to the limit); falls back to the template on any error or timeout. */
export async function draftInviteNote(p: InvitePerson, memory: Memory = {}, hint?: string | null, ai: typeof callGemini = callGemini): Promise<string> {
  const prompt = `Write a LinkedIn connection note under ${FREE_NOTE_LIMIT - 20} characters (STRICT LIMIT).
Person: ${p.name}${p.title ? `, ${p.title}` : ''}${p.company ? ` at ${p.company}` : ''}.
${hint?.trim() ? `Mention: ${hint.trim()}.\n` : ''}Me: ${memory.jobTitle || 'Founder'} at ${memory.companyName || 'Go4Database'}. ${memory.companyDesc ? `What we do: ${memory.companyDesc}.` : ''}
Tone: ${memory.preferredTone || 'friendly, professional, short'}.
Greet them by first name. No hashtags, no emojis, no sales pitch. Return ONLY the note text.`;
  try {
    const text = await Promise.race([
      ai('You write short, genuine LinkedIn connection notes.', prompt),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), AI_NOTE_TIMEOUT_MS))
    ]);
    const cleaned = (text || '').trim().replace(/^["“]|["”]$/g, '').trim();
    if (!cleaned) return fallbackNote(p, memory, hint);
    return fitNoteToLimit(cleaned, FREE_NOTE_LIMIT).text;
  } catch {
    return fallbackNote(p, memory, hint);
  }
}

/** Plain-language version of a send error, for the "Needs attention" list. */
export function plainReason(error: string | null | undefined): string {
  const e = (error || '').replace(/^SESSION_LOGGED_OUT:\s*/, '');
  if (/SESSION_LOGGED_OUT|session expired/i.test(error || '')) return 'Your LinkedIn sign-in expired. Reconnect LinkedIn, then try again.';
  if (/different profiles match/i.test(e)) return 'Several people on LinkedIn have this name. Add their profile link so the right person gets it.';
  if (/No search result exactly matches/i.test(e)) return 'No one with exactly this name was found on LinkedIn. Add their profile link and try again.';
  if (/Already connected/i.test(e)) return 'You are already connected with this person.';
  if (/already pending/i.test(e)) return 'An invite to this person is already waiting on LinkedIn.';
  if (/CAPTCHA/i.test(e)) return 'LinkedIn asked for a security check. Open LinkedIn, complete it, then try again.';
  if (/weekly invitation limit/i.test(e)) return 'LinkedIn’s weekly invite limit was reached. Try again in a few days.';
  if (/Interrupted/i.test(e)) return 'The send was interrupted. Check LinkedIn before trying again.';
  return e || 'The invite could not be sent.';
}

/** Latest failure reason per invite, from failed SEND_CONNECT jobs (newest first). */
export function failureReasons(jobs: Array<{ payload: string; error: string | null }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const job of jobs) {
    let id: unknown;
    try { id = JSON.parse(job.payload)?.draftId; } catch { continue; }
    if (typeof id === 'string' && !(id in out)) out[id] = plainReason(job.error);
  }
  return out;
}
