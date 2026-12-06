import { LINKEDIN_MAX_CHARS, SEE_MORE_CHARS } from './prompts';

export interface PostCheck { id: string; ok: boolean; label: string; tip: string }

/** The part of the post LinkedIn shows before "…see more". */
export function visiblePart(text: string): string {
  const trimmed = text.trim();
  const lines = trimmed.split('\n');
  // LinkedIn cuts at ~3 lines or ~210 characters, whichever comes first.
  const firstLines = lines.slice(0, 3).join('\n');
  return firstLines.length > SEE_MORE_CHARS ? firstLines.slice(0, SEE_MORE_CHARS) : firstLines;
}

/** Quick, honest checks based on what performs on LinkedIn. Pure function, no AI call. */
export function checkPost(text: string): PostCheck[] {
  const t = text.trim();
  const hook = t.split('\n').find((l) => l.trim()) || '';
  const hashtags = (t.match(/(^|\s)#[\p{L}\p{N}_]+/gu) || []).length;
  const longParas = t.split(/\n\s*\n/).filter((p) => p.length > 300).length;
  return [
    { id: 'length', ok: t.length > 0 && t.length <= LINKEDIN_MAX_CHARS, label: `Under ${LINKEDIN_MAX_CHARS.toLocaleString()} characters`, tip: 'LinkedIn won’t accept longer posts.' },
    { id: 'hook', ok: hook.length > 0 && hook.length <= 150, label: 'Short first line (hook)', tip: 'Keep the first line under ~150 characters so it reads in one glance.' },
    { id: 'markdown', ok: !/\*\*|__|^#{1,6}\s/m.test(t), label: 'No markdown symbols', tip: 'LinkedIn shows **, __ and # headings as plain symbols. Remove them.' },
    { id: 'paragraphs', ok: t.length > 0 && longParas === 0, label: 'Short paragraphs', tip: 'Break paragraphs longer than ~300 characters into smaller ones.' },
    { id: 'question', ok: /\?\s*(\n|#|$)/.test(t), label: 'Ends with a question', tip: 'A question near the end invites comments, which boosts reach.' },
    { id: 'hashtags', ok: hashtags >= 1 && hashtags <= 5, label: '1–5 hashtags', tip: hashtags > 5 ? 'Too many hashtags look spammy. Keep 3–5.' : 'Add 3–5 relevant hashtags on the last line.' },
    { id: 'links', ok: !/https?:\/\//.test(t), label: 'No links in the post', tip: 'Posts with links get less reach. Put the link in the first comment.' },
  ];
}
