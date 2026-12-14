import { describe, expect, it } from 'vitest';
import { assignDates, buildBulkImagePrompt, buildPlanPrompt, dayFromFilename, joinPictures, mapHeaders, matchFilesToRows, parseTable, slotFromFilename, type BulkRow } from './bulkModel';

describe('bulk sheet parsing', () => {
  it('reads the CSV columns the AI prompt asks for', () => {
    const { rows, error } = parseTable([
      ['Day', 'Format', 'Title', 'Post', 'Image idea'],
      ['1', 'Tips list', 'Data checks', 'Line one\\n\\nLine two?', 'A checklist'],
      ['2', 'Story', '', 'Second post', ''],
      ['', '', '', '', ''],
    ]);
    expect(error).toBeUndefined();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ day: 1, format: 'Tips list', title: 'Data checks', content: 'Line one\n\nLine two?', imageIdea: 'A checklist' });
    expect(rows[1].title).toBe('Second post');
  });

  it('matches loose header names and finds a header row below a title', () => {
    expect(mapHeaders(['Post number', 'Post text', 'Caption'])).toMatchObject({ day: 0, content: 1 });
    const { rows } = parseTable([['My content plan'], ['Date', 'Caption'], ['2027-01-05', 'Hello']]);
    expect(rows[0]).toMatchObject({ date: '2027-01-05', content: 'Hello', day: 1 });
  });

  it('explains what is missing', () => {
    expect(parseTable([['Name', 'Email']]).error).toMatch(/post text/);
    expect(parseTable([['Post'], ['']]).error).toMatch(/no posts/);
  });
});

const rows = (n: number): BulkRow[] => Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, day: i + 1, title: `T${i + 1}`, content: `P${i + 1}` }));

describe('scheduling', () => {
  it('gives one post per day from the start date at the chosen time', () => {
    const d = assignDates(rows(3), { startDate: '2027-03-01', times: ['09:30'], skipWeekends: false });
    expect(d.map((x) => [x.getDate(), x.getHours(), x.getMinutes()])).toEqual([[1, 9, 30], [2, 9, 30], [3, 9, 30]]);
  });
  it('supports several posts a day and skips weekends', () => {
    // 2027-03-05 is a Friday.
    const d = assignDates(rows(3), { startDate: '2027-03-05', times: ['09:00', '17:00'], skipWeekends: true });
    expect(d.map((x) => [x.getDate(), x.getHours()])).toEqual([[5, 9], [5, 17], [8, 9]]);
  });
  it('uses a date written in the sheet', () => {
    const r = rows(1); r[0].date = '2027-04-10';
    expect(assignDates(r, { startDate: '2027-03-01', times: ['08:00'], skipWeekends: false })[0].getDate()).toBe(10);
  });
});

describe('image matching', () => {
  const match = (names: string[], r: BulkRow[], opts?: { perPost?: number; max?: number }) => {
    const m = matchFilesToRows(names.map((name) => ({ name })), r, opts);
    return { put: Object.fromEntries(m.matches.map((x) => [x.rowId, x.files.map((f) => f.name)])), left: m.left.map((f) => f.name) };
  };
  it('reads day numbers from common file names', () => {
    expect(dayFromFilename('day3.png')).toBe(3);
    expect(dayFromFilename('Day 07 - hook.jpg')).toBe(7);
    expect(dayFromFilename('post-12.webp')).toBe(12);
    expect(dayFromFilename('5.png')).toBe(5);
    expect(dayFromFilename('sunset.png')).toBeNull();
  });
  it('matches by day number first, then fills the rest in order', () => {
    expect(match(['day2.png', 'a.png', 'b.png'], rows(3)).put).toEqual({ r1: ['a.png'], r2: ['day2.png'], r3: ['b.png'] });
  });
  it('reads the slide number', () => {
    const slot = (n: string) => { const s = slotFromFilename(n); return s && [s.day, s.slide]; };
    for (const n of ['day3-2.png', 'Day 03 slide 2.jpg', '3_2.png', 'day3 (2).png', 'day3b.png', 'post3_img2.webp']) expect(slot(n), n).toEqual([3, 2]);
    expect(slot('day3-hook.png')).toEqual([3, null]);
    expect(slot('day3-1080x1350.png')).toEqual([3, null]);
    expect(slot('3f2a91.png')).toBeNull();
    expect(slot('card5.png')).toBeNull();
  });
  it('collects the slides of a day in number order, up to ten', () => {
    expect(match(['day1-10.png', 'day1-2.png', 'day2-1.png', 'day1-1.png'], rows(2), { max: 10 }).put).toEqual({ r1: ['day1-1.png', 'day1-2.png', 'day1-10.png'], r2: ['day2-1.png'] });
    const many = match(Array.from({ length: 12 }, (_, i) => `day1-${i + 1}.png`), rows(1), { max: 10 });
    expect(many.put.r1).toHaveLength(10);
    expect(many.left).toEqual(['day1-11.png', 'day1-12.png']);
  });
  it('adds to the pictures a post already has', () => {
    const r = rows(2); r[0].imageUrls = Array(9).fill('/uploads/a.jpg');
    const m = match(['day1-1.png', 'day1-2.png', 'x.png'], r, { max: 10 });
    expect(m.put).toEqual({ r1: ['day1-1.png'], r2: ['x.png'] });
    expect(m.left).toEqual(['day1-2.png']);
  });
  it('deals other files out in groups', () => {
    expect(match(['a', 'b', 'c', 'd', 'e'].map((x) => `${x}x.png`), rows(2), { perPost: 2, max: 10 })).toEqual({ put: { r1: ['ax.png', 'bx.png'], r2: ['cx.png', 'dx.png'] }, left: ['ex.png'] });
    // 1.png … 4.png with two slides each is a running count, not days.
    expect(match(['1.png', '10.png', '2.png', '3.png'], rows(2), { perPost: 2, max: 10 }).put).toEqual({ r1: ['1.png', '2.png'], r2: ['3.png', '10.png'] });
  });
  it('keeps one picture per post for account calendars', () => {
    expect(match(['day1-1.png', 'day1-2.png'], rows(2)).put).toEqual({ r1: ['day1-1.png'], r2: ['day1-2.png'] });
    expect(joinPictures(['old'], ['new'], 1)).toEqual(['new']);
  });
  it('never mixes a PDF with pictures', () => {
    expect(joinPictures(['a.jpg'], ['b.pdf'], 10)).toEqual(['b.pdf']);
    expect(joinPictures(['b.pdf'], ['a.jpg'], 10)).toEqual(['a.jpg']);
    expect(joinPictures(['a.jpg'], ['c.jpg'], 10)).toEqual(['a.jpg', 'c.jpg']);
  });
  it('reads several image links from one cell', () => {
    const t = parseTable([['Day', 'Post', 'Image URL'], ['1', 'Hello', 'https://x.co/a.png, https://x.co/b.png'], ['2', 'Hi', 'https://x.co/c.png?s=1,2'], ['3', 'Yo', 'none']]);
    expect(t.rows.map((r) => r.imageUrls)).toEqual([['https://x.co/a.png', 'https://x.co/b.png'], ['https://x.co/c.png?s=1,2'], undefined]);
  });
});

describe('prompts', () => {
  it('plan prompt asks for the exact CSV columns and the right count', () => {
    const p = buildPlanPrompt({ days: 30, perDay: 1, themes: 'data quality', audience: '', tone: 'Friendly' }, { name: 'Asha' });
    expect(p).toContain('Day,Format,Title,Post,Image idea');
    expect(p).toContain('30 posts in total');
    expect(p).toContain('data quality');
  });
  it('bulk image prompt lists every day', () => {
    expect(buildBulkImagePrompt(rows(2), 'square')).toMatch(/Day 1: T1\nDay 2: T2/);
    expect(buildBulkImagePrompt(rows(2), 'square')).toMatch(/ONE image per reply/);
    expect(buildBulkImagePrompt(rows(2), 'portrait', 4)).toMatch(/4 slides for each post, 8 separate images/);
  });
});
