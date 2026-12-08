import { describe, expect, it } from 'vitest';
import { HELP_TOPICS, STARTER_QUESTIONS, findTopic } from './helpModel';
import { navItems, resolveNavTarget } from '../layout/navConfig';

const id = (q: string) => findTopic(q)?.id ?? null;

describe('help guide matching', () => {
  it('answers the common questions with the right topic', () => {
    expect(id('How do I get started?')).toBe('start');
    expect(id('how to connect my linkedin account')).toBe('connect-linkedin');
    expect(id('How do I create a campaign?')).toBe('campaign-create');
    expect(id('upload csv')).toBe('campaign-create');
    expect(id('What are the sending limits?')).toBe('limits');
    expect(id('how many invites per week is safe')).toBe('limits');
    expect(id('Why is my campaign waiting?')).toBe('waiting');
    expect(id('can I send invite without note')).toBe('note');
    expect(id('where do I reply to messages')).toBe('inbox');
    expect(id('reply to comment on my post')).toBe('comments');
    expect(id('schedule a post')).toBe('posts');
    expect(id('what does the co-pilot do')).toBe('copilot');
    expect(id('can it like posts and comment on posts for me')).toBe('autopilot');
    expect(id('message old conversations that went quiet')).toBe('autopilot');
    expect(id('how do I turn on autopilot')).toBe('autopilot');
    expect(id('re-engage dead conversations')).toBe('autopilot');
    expect(id('linkedin logged out captcha')).toBe('signed-out');
    expect(id('do I need a proxy')).toBe('proxy');
  });

  it('returns null for empty or unrelated questions', () => {
    expect(id('')).toBeNull();
    expect(id('what is the weather in paris')).toBeNull();
  });

  it('every suggested question leads to an answer', () => {
    const suggestions = [...STARTER_QUESTIONS, ...HELP_TOPICS.flatMap((t) => t.next || [])];
    for (const s of suggestions) expect(findTopic(s), s).not.toBeNull();
  });

  it('every "Take me there" link opens a real page', () => {
    const views = new Set(navItems.map((n) => n.id));
    for (const t of HELP_TOPICS) {
      if (t.goTo) expect(views.has(resolveNavTarget(t.goTo.view).view), t.goTo.view).toBe(true);
    }
  });
});

describe('engagement topics', () => {
  it('answers warm-up and post-number questions', async () => {
    const { findTopic } = await import('./helpModel');
    expect(findTopic('how does warm up work?')?.id).toBe('warmup');
    expect(findTopic('can it like their posts before inviting?')?.id).toBe('warmup');
    expect(findTopic('where do I see post views')?.id).toBe('posts');
    expect(findTopic('How do I create a campaign?')?.id).toBe('campaign-create');
  });
});

describe('multi-platform topic', () => {
  it('answers questions about other platforms and best times', async () => {
    const { findTopic } = await import('./helpModel');
    expect(findTopic('Can I post to Instagram and X too?')?.id).toBe('platforms');
    expect(findTopic('how do I connect telegram')?.id).toBe('platforms');
    expect(findTopic('what is the best time to post on facebook')?.id).toBe('platforms');
  });
});
