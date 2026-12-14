import { ASPECTS, POST_FORMATS, type Aspect, type Tone } from './postFormats';
import { MAX_SLIDES } from './platforms/slides';
import { aboutMe, LINKEDIN_MAX_CHARS, LINKEDIN_RULES, type Persona } from './prompts';

/** One post in a bulk plan, from a spreadsheet, pasted table or PDF. */
export interface BulkRow {
  id: string;
  day: number;
  /** A date given in the sheet itself (YYYY-MM-DD), used instead of the automatic one. */
  date?: string;
  format?: string;
  title: string;
  content: string;
  imageIdea?: string;
  /** The post's pictures in order (or one PDF). Absent = none. */
  imageUrls?: string[];
}

type Field = Exclude<keyof BulkRow, 'id'>;

const HEADERS: Record<Field, string[]> = {
  day: ['day', 'daynumber', 'dayno', 'no', 'number', 'postnumber', 'post'],
  date: ['date', 'publishdate', 'scheduleddate', 'postdate'],
  format: ['format', 'type', 'posttype', 'category'],
  title: ['title', 'headline', 'topic', 'subject', 'hook'],
  content: ['posttext', 'content', 'text', 'body', 'caption', 'copy', 'linkedinpost', 'fullpost', 'post'],
  imageIdea: ['imageidea', 'imageprompt', 'image', 'visual', 'imagedescription', 'visualidea'],
  imageUrls: ['imageurl', 'imageurls', 'imagelink', 'imagelinks', 'mediaurl', 'mediaurls'],
};

const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const cell = (v: unknown) => String(v ?? '').replace(/\\n/g, '\n').replace(/\r\n?/g, '\n').trim();

/** Maps a header row to column indexes. "Post" means the text unless a separate text column exists. */
export function mapHeaders(header: unknown[]): Partial<Record<Field, number>> {
  const keys = header.map(norm);
  const out: Partial<Record<Field, number>> = {};
  const order: Field[] = ['content', 'imageIdea', 'imageUrls', 'date', 'format', 'title', 'day'];
  const used = new Set<number>();
  for (const field of order) {
    for (const alias of HEADERS[field]) {
      const i = keys.findIndex((k, idx) => k === alias && !used.has(idx));
      if (i >= 0) { out[field] = i; used.add(i); break; }
    }
  }
  return out;
}

/** One or more https links in a cell, separated by spaces, new lines, | ; or commas. */
function linksIn(value: string): string[] | undefined {
  const links = value.split(/[\s|;]+|,(?=\s*https:)/i).map((l) => l.replace(/,$/, '')).filter((l) => /^https:\/\/\S+$/i.test(l)).slice(0, MAX_SLIDES);
  return links.length ? links : undefined;
}

function isoDate(value: unknown): string | undefined {
  if (value instanceof Date && !isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const s = String(value ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return undefined;
}

/**
 * Turns a sheet (rows of cells, header first) into posts. Accepts the CSV the AI prompt asks
 * for, and most hand-made sheets: header names are matched loosely ("Post text", "Caption"…).
 */
export function parseTable(table: unknown[][]): { rows: BulkRow[]; error?: string } {
  const headerIndex = table.findIndex((r) => Array.isArray(r) && mapHeaders(r).content !== undefined);
  if (headerIndex < 0) return { rows: [], error: 'Couldn’t find a column with the post text. Name it “Post”, “Content” or “Text”.' };
  const map = mapHeaders(table[headerIndex]);
  const rows: BulkRow[] = [];
  for (const raw of table.slice(headerIndex + 1)) {
    if (!Array.isArray(raw)) continue;
    const content = cell(raw[map.content!]);
    if (!content) continue;
    const n = rows.length + 1;
    const dayNum = map.day !== undefined ? parseInt(cell(raw[map.day]).replace(/\D/g, ''), 10) : NaN;
    const title = (map.title !== undefined && cell(raw[map.title])) || content.split('\n')[0];
    rows.push({
      id: `row-${n}-${Math.random().toString(36).slice(2, 7)}`,
      day: Number.isFinite(dayNum) && dayNum > 0 ? dayNum : n,
      date: map.date !== undefined ? isoDate(raw[map.date]) : undefined,
      format: map.format !== undefined ? cell(raw[map.format]) || undefined : undefined,
      title: title.slice(0, 60),
      content: content.slice(0, LINKEDIN_MAX_CHARS),
      imageIdea: map.imageIdea !== undefined ? cell(raw[map.imageIdea]) || undefined : undefined,
      imageUrls: map.imageUrls !== undefined ? linksIn(cell(raw[map.imageUrls])) : undefined,
    });
  }
  if (!rows.length) return { rows: [], error: 'The sheet has a post column but no posts in it.' };
  return { rows };
}

export interface ScheduleOptions {
  /** First day, YYYY-MM-DD in the user's local time. */
  startDate: string;
  /** Times of day, "HH:MM", one per post on each day. */
  times: string[];
  skipWeekends: boolean;
}

/**
 * Local date-times for each row, in order: `times.length` posts per day from the start date,
 * skipping Saturday/Sunday when asked. A date written in the sheet wins for that row.
 */
export function assignDates(rows: BulkRow[], opts: ScheduleOptions): Date[] {
  const times = opts.times.length ? opts.times : ['09:00'];
  const [y, m, d] = opts.startDate.split('-').map(Number);
  const day = new Date(y, (m || 1) - 1, d || 1);
  const out: Date[] = [];
  let slot = 0;
  const advanceToAllowed = () => { while (opts.skipWeekends && (day.getDay() === 0 || day.getDay() === 6)) day.setDate(day.getDate() + 1); };
  advanceToAllowed();
  for (const row of rows) {
    const [hh, mm] = times[slot].split(':').map(Number);
    if (row.date) {
      const [ry, rm, rd] = row.date.split('-').map(Number);
      out.push(new Date(ry, rm - 1, rd, hh || 9, mm || 0));
    } else {
      out.push(new Date(day.getFullYear(), day.getMonth(), day.getDate(), hh || 9, mm || 0));
    }
    slot += 1;
    if (slot >= times.length) { slot = 0; day.setDate(day.getDate() + 1); advanceToAllowed(); }
  }
  return out;
}

export interface FileSlot { day: number; slide: number | null; /** Only a number, without "day" or "post" before it. */ bare: boolean }

/** The day and, when given, the slide number in a file name: "day3-2.png", "Day 03 slide 2.jpg", "3_2.png", "day3 (2).png", "day3b.png". */
export function slotFromFilename(name: string): FileSlot | null {
  const base = name.replace(/\.[a-z0-9]+$/i, '');
  const word = base.match(/(?:day|post|(?:^|[^a-z0-9])d)[\s_-]*0*(\d{1,3})(?!\d)/i);
  // "3f2a91.png" is a random name, not day 3.
  const m = word || base.match(/^0*(\d{1,3})(?=[a-j]?(?:[^a-z0-9]|$))/i);
  if (!m) return null;
  const rest = base.slice(m.index! + m[0].length);
  const number = rest.match(/^[\s_.-]*(?:slide|picture|pic|image|img|page|part|s|p)?[\s_.(-]*0*(\d{1,2})(?=\D|$)/i);
  const letter = rest.match(/^[\s_-]?([a-j])(?=[^a-z0-9]|$)/i);
  return { day: parseInt(m[1], 10), slide: number ? parseInt(number[1], 10) : letter ? letter[1].toLowerCase().charCodeAt(0) - 96 : null, bare: !word };
}

/** "day3.png", "Day 03 - hook.jpg", "post-12.webp", "7.png" → 3, 3, 12, 7. */
export const dayFromFilename = (name: string): number | null => slotFromFilename(name)?.day ?? null;

const isPdfUrl = (url: string | undefined) => /\.pdf(\?|$)/i.test(url || '');
export const rowHasPdf = (row: Pick<BulkRow, 'imageUrls'>) => isPdfUrl(row.imageUrls?.[0]);

/** A row's pictures after new ones arrive. A PDF is never mixed with pictures: the newest kind wins. */
export function joinPictures(current: string[] | undefined, added: string[], max: number): string[] {
  const pdf = added.find(isPdfUrl);
  if (pdf) return [pdf];
  if (!added.length) return current || [];
  const base = max === 1 || isPdfUrl(current?.[0]) ? [] : current || [];
  return [...base, ...added].slice(0, max);
}

export interface FileMatch<T> { rowId: string; files: T[] }

/**
 * Pairs uploaded files with rows. A day number in the file name decides the post, and a second
 * number the place in it. Other files fill the posts without pictures in order, `perPost` to each.
 * With several pictures per post, files named just 1, 2, 3… are one running count, not days.
 * `max` is the most pictures a post can hold (1 for LinkedIn-only account calendars).
 */
export function matchFilesToRows<T extends { name: string }>(files: T[], rows: BulkRow[], { perPost = 1, max = 1 }: { perPost?: number; max?: number } = {}): { matches: FileMatch<T>[]; left: T[] } {
  const byDay = new Map<number, string>();
  for (const r of rows) if (!byDay.has(r.day)) byDay.set(r.day, r.id);
  const named = new Map<string, { file: T; slide: number; at: number }[]>();
  const unnamed: T[] = [];
  const left: T[] = [];
  const counted: { file: T; n: number }[] = [];
  files.forEach((file, at) => {
    const slot = slotFromFilename(file.name);
    if (perPost > 1 && slot?.bare && slot.slide === null) { counted.push({ file, n: slot.day }); return; }
    const rowId = slot ? byDay.get(slot.day) : undefined;
    const list = rowId ? named.get(rowId) || [] : [];
    if (!rowId || (max === 1 && list.length)) { unnamed.push(file); return; }
    named.set(rowId, [...list, { file, slide: slot!.slide ?? 0, at }]);
  });

  unnamed.unshift(...counted.sort((a, b) => a.n - b.n).map((c) => c.file));

  const matches: FileMatch<T>[] = [];
  for (const row of rows) {
    const list = named.get(row.id);
    if (!list) continue;
    const ordered = list.sort((a, b) => a.slide - b.slide || a.at - b.at).map((x) => x.file);
    const room = max === 1 || rowHasPdf(row) ? max : max - (row.imageUrls?.length || 0);
    if (room > 0) matches.push({ rowId: row.id, files: ordered.slice(0, room) });
    left.push(...ordered.slice(Math.max(0, room)));
  }
  const free = rows.filter((r) => !named.has(r.id) && !r.imageUrls?.length);
  const size = Math.min(Math.max(1, perPost), max);
  free.forEach((row, i) => {
    const group = unnamed.slice(i * size, (i + 1) * size);
    if (group.length) matches.push({ rowId: row.id, files: group });
  });
  left.push(...unnamed.slice(free.length * size));
  return { matches, left };
}

export interface PlanBrief { days: number; perDay: number; themes: string; audience: string; tone: Tone }

/** Prompt for a whole content calendar, returned as a CSV this page can read back. */
export function buildPlanPrompt(b: PlanBrief, persona?: Persona): string {
  const total = b.days * b.perDay;
  return `Create a ${b.days}-day LinkedIn content calendar for me: ${total} posts in total (${b.perDay} per day).
${aboutMe(persona)}
${b.themes.trim() ? `Topics and themes to cover: ${b.themes.trim()}\n` : ''}${b.audience.trim() ? `Audience: ${b.audience.trim()}\n` : persona?.targetAudience ? `Audience: ${persona.targetAudience}\n` : ''}Tone: ${b.tone}

Mix these formats across the month so it never feels repetitive: ${POST_FORMATS.map((f) => f.name).join(', ')}.
Each post must be complete and ready to publish (600–1,500 characters), not an outline.

${LINKEDIN_RULES}

OUTPUT FORMAT (important, so I can upload it):
Give me a CSV file to download with exactly these columns:
Day,Format,Title,Post,Image idea
- Day: 1 to ${total}
- Title: a short internal title (max 8 words)
- Post: the full post text. Keep line breaks inside the quoted cell.
- Image idea: one sentence describing a matching visual (no text in the image unless short).
If you can’t create a file, put the whole CSV in a single code block so I can copy it.`;
}

/** Shared look, so images made in separate chats still match. */
export const IMAGE_STYLE = 'Style: clean modern flat illustration, white background with soft green and navy accents, simple icons, plenty of white space.';

const IMAGE_RULES = 'No logos of real companies, no watermarks. Text in the image only if very short (max 6 words) and perfectly spelled.';

/**
 * One chat, one image per reply. Image tools tend to merge a list into a single collage, so the
 * prompt asks for Day 1 only and waits for "next" before each following image.
 */
export function buildBulkImagePrompt(rows: BulkRow[], aspect: Aspect, perPost = 1): string {
  const a = ASPECTS[aspect];
  const list = rows.map((r) => `Day ${r.day}: ${r.imageIdea || r.title}`).join('\n');
  const first = rows[0]?.day ?? 1;
  if (perPost > 1) {
    return `I need swipeable slides for ${rows.length} social media posts: ${perPost} slides for each post, ${rows.length * perPost} separate images in total, ${a.size} (${a.ratio}) each.

VERY IMPORTANT:
- Make exactly ONE image per reply. Never a grid, collage, contact sheet or several images in one picture.
- Order: every slide of Day ${first} first (slide 1 to ${perPost}), then every slide of the next day, and so on.
- Start now with Day ${first}, slide 1 only. Then stop and wait.
- Each time I type "next", make the next slide in exactly the same style.
- Above each image, write which one it is, for example "day${first}-1", so I can name the file. Don't write it inside the image.

The slides of one post belong together: slide 1 is a cover with a bold title, the slides after it give one point each, and slide ${perPost} ends with a short call to action.

${IMAGE_STYLE}
No logos of real companies, no watermarks. At most 12 words on a slide, large, high contrast and perfectly spelled.

The list:
${list}`;
  }
  return `I need ${rows.length} separate images for LinkedIn posts, ${a.size} (${a.ratio}) each.

VERY IMPORTANT:
- Make exactly ONE image per reply. Never a grid, collage, contact sheet or several images in one picture.
- Start now with Day ${first} only. Then stop and wait.
- Each time I type "next", make the next day's image in exactly the same style.
- Don't write "Day N" inside the images.

${IMAGE_STYLE}
${IMAGE_RULES}

The list:
${list}`;
}

/** Prompt for a single row's image (a fresh chat), with the shared style so it matches the rest. */
export function buildRowImagePrompt(row: BulkRow, aspect: Aspect, perPost = 1): string {
  const a = ASPECTS[aspect];
  if (perPost > 1) {
    return `Create ${perPost} swipeable slides for one social media post, ${a.size} (${a.ratio}) each. ${row.imageIdea ? `Idea: ${row.imageIdea}.` : ''}
Make exactly ONE image per reply, never a collage. Start with slide 1 only, then wait. Each time I type "next", make the next slide in the same style.
Slide 1 is a cover with a bold title, the slides after it give one point each, and slide ${perPost} ends with a short call to action.
They go with this post:
"""
${row.content.slice(0, 1200)}
"""
${IMAGE_STYLE}
No logos of real companies, no watermarks. At most 12 words on a slide, large, high contrast and perfectly spelled.`;
  }
  return `Create ONE image (not a collage) for a LinkedIn post, ${a.size} (${a.ratio}). ${row.imageIdea ? `Idea: ${row.imageIdea}.` : ''}
It goes with this post:
"""
${row.content.slice(0, 1200)}
"""
${IMAGE_STYLE}
${IMAGE_RULES}`;
}

/** A starter sheet for people who prefer to write the posts themselves. */
export const TEMPLATE_CSV = 'Day,Format,Title,Post,Image idea\n1,Tips list,3 data checks,"Most lead lists go stale in 90 days.\n\nHere are the 3 checks we run first:\n→ ...\n\nWhat do you check?\n#sales #b2b",A clean checklist graphic\n2,Personal story,Our first campaign,"Write your post here.",A photo-style scene of a team meeting\n';
