import { describe, expect, it } from 'vitest';
import { POST_FORMATS, formatById } from './postFormats';
import { buildImagePrompt, buildPostPrompt, buildResearchPrompt, type Brief } from './prompts';
import { AI_TOOLS } from './aiTools';
import { checkPost, visiblePart } from './postChecks';

const brief = (over: Partial<Brief> = {}): Brief => ({ format: formatById('tips'), topic: 'Cleaning B2B lead lists', audience: 'Sales leaders', tone: 'Friendly', length: 'short', extra: '', ...over });

describe('post prompts', () => {
  it('builds a writing prompt with format structure, persona and LinkedIn rules', () => {
    const p = buildPostPrompt(brief(), { name: 'Asha', jobTitle: 'Founder', companyName: 'Go4' });
    expect(p).toContain('"Tips list" format');
    expect(p).toContain('Cleaning B2B lead lists');
    expect(p).toContain('I am Asha, Founder at Go4.');
    expect(p).toMatch(/No markdown/);
    expect(p).toContain('400–800 characters');
  });

  it('asks for slide texts and one picture per slide only for carousels', () => {
    expect(buildPostPrompt(brief({ format: formatById('carousel') }))).toContain('Slide 1');
    expect(buildImagePrompt(brief({ format: formatById('carousel') }), 'portrait', '')).toMatch(/add them to my post in order/);
    expect(buildImagePrompt(brief(), 'landscape', 'My post text')).toContain('1200 × 627 px');
    expect(buildImagePrompt(brief(), 'landscape', 'My post text')).toContain('My post text');
  });

  it('research prompt asks for sources', () => {
    expect(buildResearchPrompt(brief())).toMatch(/source/i);
  });

  it('every format has a structure and a valid aspect', () => {
    for (const f of POST_FORMATS) {
      expect(f.structure.length).toBeGreaterThan(2);
      expect(['square', 'portrait', 'landscape']).toContain(f.aspect);
    }
  });
});

describe('AI tool links', () => {
  it('prefills the prompt where the tool supports it, and opens Gemini empty', () => {
    const byId = Object.fromEntries(AI_TOOLS.map((t) => [t.id, t]));
    expect(byId.chatgpt.url('hi there')).toBe('https://chatgpt.com/?q=hi%20there');
    expect(byId.claude.url('x')).toBe('https://claude.ai/new?q=x');
    expect(byId.perplexity.url('x')).toBe('https://www.perplexity.ai/search?q=x');
    expect(byId.grok.url('x')).toBe('https://grok.com/?q=x');
    expect(byId.gemini.url('x')).toBe('https://gemini.google.com/app');
    expect(byId.chatgpt.url('a'.repeat(7000))).toBe('https://chatgpt.com/');
  });
  it('only offers image creation in tools that can make images', () => {
    expect(AI_TOOLS.filter((t) => t.tasks.includes('image')).map((t) => t.id)).toEqual(['chatgpt', 'gemini', 'grok']);
  });
});

describe('post checks', () => {
  it('passes a well-formed post and flags common problems', () => {
    const good = 'Most lead lists go stale in 90 days.\n\nHere is what we check first.\n\nWhat do you check?\n#sales #b2b #data';
    expect(checkPost(good).every((c) => c.ok)).toBe(true);
    const bad = checkPost('**Big news** read https://x.com #a #b #c #d #e #f');
    const failed = bad.filter((c) => !c.ok).map((c) => c.id);
    expect(failed).toEqual(expect.arrayContaining(['markdown', 'question', 'hashtags', 'links']));
  });
  it('shows only the part before "see more"', () => {
    expect(visiblePart('a\nb\nc\nd\ne')).toBe('a\nb\nc');
    expect(visiblePart('x'.repeat(400)).length).toBe(210);
  });
});
