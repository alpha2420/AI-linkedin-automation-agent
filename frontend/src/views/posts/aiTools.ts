export type ToolTask = 'research' | 'write' | 'image';
export type ToolId = 'chatgpt' | 'claude' | 'gemini' | 'perplexity' | 'grok';

export interface AiTool {
  id: ToolId;
  name: string;
  /** Tile colours, close to each product's own. */
  tile: string;
  glyph: string;
  tasks: ToolTask[];
  /** Best pick per task, shown as a "Best for" tag. */
  bestFor?: ToolTask;
  /** Opens the tool; returns the URL to use. Tools without prefill open empty and rely on the clipboard. */
  url: (prompt: string) => string;
  prefills: boolean;
  /** Shown when the tool can't do a task. */
  notes?: Partial<Record<ToolTask, string>>;
}

// Above this many characters the prompt isn't put in the URL (some services reject very long
// links); the tool opens empty and the user pastes from the clipboard instead.
const MAX_URL_PROMPT = 6000;
const withQuery = (base: string, prompt: string) =>
  prompt.length <= MAX_URL_PROMPT ? `${base}${encodeURIComponent(prompt)}` : base.replace(/[?&]q=$/, '');

export const AI_TOOLS: AiTool[] = [
  {
    id: 'chatgpt', name: 'ChatGPT', tile: 'bg-black text-white', glyph: '✺', tasks: ['research', 'write', 'image'], bestFor: 'image',
    url: (p) => withQuery('https://chatgpt.com/?q=', p), prefills: true,
  },
  {
    id: 'claude', name: 'Claude', tile: 'bg-[#D97757] text-white', glyph: '✳', tasks: ['research', 'write'], bestFor: 'write',
    url: (p) => withQuery('https://claude.ai/new?q=', p), prefills: true,
    notes: { image: 'Claude writes text but doesn’t create images.' },
  },
  {
    id: 'gemini', name: 'Gemini', tile: 'bg-[#131314] text-white', glyph: '✦', tasks: ['research', 'write', 'image'],
    url: () => 'https://gemini.google.com/app', prefills: false,
  },
  {
    id: 'perplexity', name: 'Perplexity', tile: 'bg-[#20808D] text-white', glyph: '✱', tasks: ['research', 'write'], bestFor: 'research',
    url: (p) => withQuery('https://www.perplexity.ai/search?q=', p), prefills: true,
    notes: { image: 'Image creation in Perplexity needs a paid plan; use ChatGPT or Gemini.' },
  },
  {
    id: 'grok', name: 'Grok', tile: 'bg-black text-white', glyph: '⌀', tasks: ['research', 'write', 'image'],
    url: (p) => withQuery('https://grok.com/?q=', p), prefills: true,
  },
];

export const TASK_COPY: Record<ToolTask, { title: string; after: string }> = {
  research: { title: 'Research the topic', after: 'Read the facts it finds, then add the best ones to “What’s it about?”.' },
  write: { title: 'Write the post', after: 'Copy the post it writes and paste it into the editor on the right.' },
  image: { title: 'Create the image', after: 'Download the image it creates, then drop it into “Add an image” below.' },
};

/**
 * Copies the prompt (always, so it can be pasted if the tool doesn't prefill) and opens the
 * tool in a new tab. Returns whether the clipboard copy worked.
 */
export async function openInTool(tool: AiTool, prompt: string): Promise<boolean> {
  let copied = false;
  try {
    await navigator.clipboard.writeText(prompt);
    copied = true;
  } catch { /* clipboard can be blocked; the URL prefill still works for most tools */ }
  window.open(tool.url(prompt), '_blank', 'noopener,noreferrer');
  return copied;
}
