import { BookOpen, CircleHelp, GalleryHorizontal, Lightbulb, ListChecks, Rocket, TrendingUp, Wrench, type LucideIcon } from 'lucide-react';
/**
 * LinkedIn post formats. Each one carries the structure that works for it, so the same
 * guidance drives Co-Pilot, the prompts copied into ChatGPT/Claude/Gemini/etc., and the
 * "how this format works" hint shown to the user.
 */
export type Aspect = 'square' | 'portrait' | 'landscape';

export const ASPECTS: Record<Aspect, { label: string; size: string; ratio: string; use: string }> = {
  square: { label: 'Square', size: '1080 × 1080 px', ratio: '1:1', use: 'Quotes, text cards, simple visuals' },
  portrait: { label: 'Portrait', size: '1080 × 1350 px', ratio: '4:5', use: 'Takes the most space in the mobile feed' },
  landscape: { label: 'Landscape', size: '1200 × 627 px', ratio: '1.91:1', use: 'Banners, announcements, diagrams' },
};

export interface PostFormat {
  id: string;
  name: string;
  /** Icon shown on the format tile. */
  icon: LucideIcon;
  /** One line, shown on the format card. */
  summary: string;
  /** The post's shape, top to bottom. */
  structure: string[];
  /** Kept compatible with the existing /api/posts/generate `postType` values. */
  generatorType: string;
  aspect: Aspect;
  /** What the visual should be for this format. */
  visual: string;
  /** Carousel: the image step produces slides exported as a PDF. */
  carousel?: boolean;
}

export const POST_FORMATS: PostFormat[] = [
  {
    id: 'opinion', name: 'Thought leadership', icon: Lightbulb, generatorType: 'Thought Leadership', aspect: 'square',
    summary: 'A clear point of view on your industry',
    structure: ['Bold one-line claim as the hook', 'Why most people see it differently', 'Your take, with 2–3 reasons', 'One practical takeaway', 'A question that invites replies'],
    visual: 'a clean quote card showing the single strongest line from the post',
  },
  {
    id: 'story', name: 'Personal story', icon: BookOpen, generatorType: 'Storytelling', aspect: 'portrait',
    summary: 'A real moment and the lesson from it',
    structure: ['Drop into the moment (time, place, feeling)', 'The problem or tension', 'The turning point', 'The lesson, in one sentence', 'Ask readers about their experience'],
    visual: 'an authentic, natural-looking photo-style scene that matches the story (no text needed)',
  },
  {
    id: 'tips', name: 'Tips list', icon: ListChecks, generatorType: 'Thought Leadership', aspect: 'portrait',
    summary: 'Practical, numbered tips people save',
    structure: ['Hook with a number and a promise ("7 ways to…")', 'One tip per line, each starting with a number', 'One line on why it matters', '"Save this for later" + a question'],
    visual: 'a tidy checklist infographic listing the tips in short phrases',
  },
  {
    id: 'carousel', name: 'Carousel', icon: GalleryHorizontal, generatorType: 'Carousel', aspect: 'portrait', carousel: true,
    summary: 'Swipeable slides, uploaded as a PDF',
    structure: ['Short post text that teases the slides', 'Slide 1: cover with a bold title', 'Slides 2–7: one idea per slide, few words', 'Last slide: summary + call to action'],
    visual: 'a set of 6–8 portrait slides with one short idea each, consistent style, exported together as a PDF',
  },
  {
    id: 'case', name: 'Case study', icon: TrendingUp, generatorType: 'Thought Leadership', aspect: 'landscape',
    summary: 'A result you achieved, and how',
    structure: ['Hook with the result number', 'The starting situation', 'What you did, in 3 steps', 'The outcome', 'The lesson + offer to share more'],
    visual: 'a before/after graphic highlighting the key result number',
  },
  {
    id: 'launch', name: 'Announcement', icon: Rocket, generatorType: 'Product Launch', aspect: 'landscape',
    summary: 'News, a launch, an event or a hire',
    structure: ['The news in the first line', 'What it is, in plain words', 'Who it helps', '3 short benefits', 'Call to action (link in the first comment)'],
    visual: 'a professional banner announcing the news with a short headline',
  },
  {
    id: 'howto', name: 'How-to', icon: Wrench, generatorType: 'Technical', aspect: 'landscape',
    summary: 'Step-by-step help on one problem',
    structure: ['Name the problem readers have', 'The steps, numbered', 'A common mistake to avoid', 'The result they can expect', 'A question about their approach'],
    visual: 'a simple step-by-step diagram',
  },
  {
    id: 'question', name: 'Question', icon: CircleHelp, generatorType: 'Thought Leadership', aspect: 'square',
    summary: 'Start a conversation in the comments',
    structure: ['One sharp, slightly provocative question', 'Two sentences of context', '2–4 answer options to pick from', 'Ask people to answer in the comments'],
    visual: 'a bold text card showing just the question',
  },
];

export const TONES = ['Professional', 'Friendly', 'Bold', 'Inspiring', 'Educational'] as const;
export type Tone = typeof TONES[number];

export const LENGTHS = {
  short: { label: 'Short', chars: '400–800 characters' },
  medium: { label: 'Medium', chars: '800–1,500 characters' },
  long: { label: 'Long', chars: '1,500–2,500 characters' },
} as const;
export type Length = keyof typeof LENGTHS;

export function formatById(id: string): PostFormat {
  return POST_FORMATS.find((f) => f.id === id) || POST_FORMATS[0];
}
