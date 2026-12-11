// "Adapt for X / Instagram …": the AI rewrites a post for one platform's length and style.
// The user reviews the result before it is used; nothing is published from here.

import { callGemini } from '../ai/client';
import { countChars, effectiveMaxChars } from './validation';
import type { Capabilities, MediaType, PlatformId } from './types';

const STYLE: Record<PlatformId, string> = {
  LINKEDIN: 'Professional and insightful. Short paragraphs, a strong first line, at most 3 relevant hashtags at the end.',
  INSTAGRAM: 'Warm and visual. A hook in the first line, short lines with line breaks, a call to action, then 5-10 relevant hashtags at the end.',
  FACEBOOK: 'Friendly and conversational. A question or call to action to invite comments. Hashtags optional (at most 2).',
  X: 'Punchy and direct. One idea, no filler. At most 2 hashtags. Every link counts as 23 characters.',
  TELEGRAM: 'Clear channel announcement. A bold-feeling first line, short paragraphs, emojis sparingly. No hashtags.',
  DISCORD: 'Casual community update. Short, friendly, may use a few emojis. No hashtags.',
};

export function buildRewritePrompt(content: string, platformName: string, platform: PlatformId, limit: number, memory?: { name?: string | null; industry?: string | null; tone?: string | null } | null): { system: string; prompt: string } {
  const voice = [memory?.name && `Author: ${memory.name}.`, memory?.industry && `Industry: ${memory.industry}.`, memory?.tone && `Preferred tone: ${memory.tone}.`].filter(Boolean).join(' ');
  return {
    system: `You adapt social media posts for ${platformName}. Keep the author's meaning, facts, links and language. Never invent facts, numbers or quotes. Output only the final post text, no explanations, no quotes around it.`,
    prompt: [
      `Rewrite this post for ${platformName}.`,
      `Style: ${STYLE[platform]}`,
      `Hard limit: ${limit} characters including spaces and hashtags. Aim for well under it.`,
      voice,
      '',
      'Post:',
      content.slice(0, 20_000),
    ].filter((line) => line !== '').join('\n'),
  };
}

/** Trims to the limit on a word boundary, never mid-emoji. */
export function fitToLimit(text: string, limit: number, caps: Pick<Capabilities, 'urlCharCount'>): string {
  let out = text.trim().replace(/^["“]|["”]$/g, '').trim();
  if (countChars(out, caps) <= limit) return out;
  const chars = Array.from(out);
  while (chars.length && countChars(chars.join(''), caps) > limit - 1) chars.pop();
  out = chars.join('');
  const lastSpace = out.lastIndexOf(' ');
  if (lastSpace > limit * 0.6) out = out.slice(0, lastSpace);
  return `${out.trimEnd()}…`;
}

export async function rewriteForPlatform(
  content: string,
  platform: PlatformId,
  platformName: string,
  caps: Capabilities,
  mediaType: MediaType,
  memory?: { name?: string | null; industry?: string | null; tone?: string | null } | null,
  ai: (system: string, prompt: string) => Promise<string> = (s, p) => callGemini(s, p, { maxOutputTokens: 2048 }),
): Promise<{ text: string; chars: number; maxChars: number }> {
  const limit = effectiveMaxChars(caps, mediaType);
  const { system, prompt } = buildRewritePrompt(content, platformName, platform, limit, memory);
  const raw = await ai(system, prompt);
  const text = fitToLimit(raw || '', limit, caps);
  return { text, chars: countChars(text, caps), maxChars: limit };
}
