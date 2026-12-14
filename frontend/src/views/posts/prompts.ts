import { ASPECTS, LENGTHS, type Aspect, type Length, type PostFormat, type Tone } from './postFormats';

/** Fields from Settings → About you that make the writing sound like the user. */
export interface Persona {
  name?: string;
  jobTitle?: string;
  companyName?: string;
  industry?: string;
  targetAudience?: string;
  brandVoice?: string;
  writingStyle?: string;
  avoidTopics?: string;
}

export interface Brief {
  format: PostFormat;
  topic: string;
  audience: string;
  tone: Tone;
  length: Length;
  extra: string;
}

/** LinkedIn's limit, and how much of a post shows before "…see more" in the feed. */
export const LINKEDIN_MAX_CHARS = 3000;
export const SEE_MORE_CHARS = 210;

export function aboutMe(p?: Persona): string {
  if (!p) return '';
  const who = [p.name, p.jobTitle && `${p.jobTitle}${p.companyName ? ` at ${p.companyName}` : ''}`].filter(Boolean).join(', ');
  const lines = [
    who && `I am ${who}.`,
    p.industry && `Industry: ${p.industry}.`,
    p.brandVoice && `My voice: ${p.brandVoice}.`,
    p.writingStyle && `My writing style: ${p.writingStyle}.`,
    p.avoidTopics && `Never mention: ${p.avoidTopics}.`,
  ].filter(Boolean);
  return lines.length ? `\nAbout me:\n${lines.join('\n')}\n` : '';
}

export const LINKEDIN_RULES = `LinkedIn rules to follow:
- The first 1–2 lines must hook the reader on their own (LinkedIn shows only about ${SEE_MORE_CHARS} characters before "…see more").
- Plain text only. No markdown: no **bold**, no # headings, no tables. Use line breaks, and "→" or "•" for lists.
- Very short paragraphs (1–2 sentences) with a blank line between them.
- Write in the first person, like a real person, not a brand. No clichés such as "In today's fast-paced world", "game-changer", "delve" or "unlock".
- Don't put links in the post; if a link is needed, say "Link in the first comment".
- End with one genuine question that invites comments, then 3–5 relevant hashtags on the last line.`;

/** Step 0 (optional): research the topic before writing. Best in Perplexity, Grok or ChatGPT search. */
export function buildResearchPrompt(brief: Brief, persona?: Persona): string {
  return `I'm preparing a LinkedIn post about: ${brief.topic.trim() || '(my topic)'}
${brief.audience ? `Audience: ${brief.audience}\n` : ''}${aboutMe(persona)}
Research this topic for me using current, reliable sources:
1. The 5 most useful recent facts or statistics (with the source and year for each).
2. 3 common myths or mistakes people make about it.
3. 3 angles that would make a strong "${brief.format.name}" post for this audience.
4. One surprising insight most people don't know.

Keep it concise, as bullet points, and include links to the sources.`;
}

/** Step 1: write the post text. Works in any chat assistant. */
export function buildPostPrompt(brief: Brief, persona?: Persona): string {
  const f = brief.format;
  return `Write a LinkedIn post in the "${f.name}" format.

Topic: ${brief.topic.trim() || '(my topic)'}
${brief.audience ? `Audience: ${brief.audience}\n` : persona?.targetAudience ? `Audience: ${persona.targetAudience}\n` : ''}Tone: ${brief.tone}
Length: ${LENGTHS[brief.length].chars} (LinkedIn's maximum is ${LINKEDIN_MAX_CHARS}).
${aboutMe(persona)}
Structure, top to bottom:
${f.structure.map((s, i) => `${i + 1}. ${s}`).join('\n')}
${f.carousel ? '\nAlso give me the text for each slide (6–8 slides, max 12 words per slide), labelled "Slide 1", "Slide 2"… after the post.\n' : ''}
${LINKEDIN_RULES}
${brief.extra.trim() ? `\nExtra instructions: ${brief.extra.trim()}\n` : ''}
Reply with only the final post text, ready to paste into LinkedIn${f.carousel ? ', followed by the slide texts' : ''}. Then give me 2 alternative first lines (hooks) I could swap in.`;
}

/** Step 2: create the matching visual. For tools that generate images (ChatGPT, Gemini, Grok). */
export function buildImagePrompt(brief: Brief, aspect: Aspect, postText: string): string {
  const f = brief.format;
  const a = ASPECTS[aspect];
  const context = postText.trim()
    ? `It goes with this post:\n"""\n${postText.trim().slice(0, 1500)}\n"""`
    : `The post is about: ${brief.topic.trim() || '(my topic)'}`;
  if (f.carousel) {
    return `Create a LinkedIn carousel: ${f.visual}.
${context}

Requirements:
- Each slide ${a.size} (${a.ratio}), the same clean, modern style on every slide.
- Slide 1 is a cover with a bold title; the last slide is a summary with a call to action.
- Large, highly readable text (max 12 words per slide), generous margins, high contrast.
- No logos of real companies, no watermarks, no fake people's names.

Make the slides one at a time, starting with slide 1. I'll download them and add them to my post in order.`;
  }
  return `Create an image for a LinkedIn post: ${f.visual}.
${context}

Requirements:
- Size ${a.size} (${a.ratio} aspect ratio, ${a.label.toLowerCase()}).
- Clean, modern, professional style that stands out in a busy feed; ${brief.tone.toLowerCase()} mood.
- If there is text in the image: at most 8 words, large and perfectly spelled, high contrast.
- No logos of real companies, no watermarks, no busy stock-photo clichés.`;
}
