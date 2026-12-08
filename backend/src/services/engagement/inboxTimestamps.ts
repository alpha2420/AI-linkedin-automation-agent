// Turns the date LinkedIn prints next to a conversation ("10:42 AM", "Yesterday", "Tue", "Mar 4",
// "Jan 12, 2025", "2w") into a Date. Day precision is all re-engagement needs ("quiet for 30+
// days"), so times of day are kept only for "today" values. null when the text is not a date.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_MS = 86_400_000;

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function parseInboxTimestamp(text: string | null | undefined, now: Date = new Date()): Date | null {
  const t = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');
  if (!t) return null;
  const today = startOfDay(now);

  if (/^(now|just now|today)$/.test(t)) return now;
  if (t === 'yesterday') return new Date(today.getTime() - DAY_MS);

  // "10:42 AM", "22:05" → today
  const clock = t.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/);
  if (clock) {
    let h = Number(clock[1]) % 24;
    if (clock[3] === 'pm' && h < 12) h += 12;
    if (clock[3] === 'am' && h === 12) h = 0;
    return new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, Number(clock[2]));
  }

  // "2w", "3d", "5mo", "1yr", "4h", "15m", also "2 weeks", "3 days ago"
  const rel = t.match(/^(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|wks|weeks?|mo|mos|months?|y|yr|yrs|years?)(?: ago)?$/);
  if (rel) {
    const n = Number(rel[1]);
    const u = rel[2];
    if (/^(m|min|mins|minute|minutes)$/.test(u)) return new Date(now.getTime() - n * 60_000);
    if (/^h/.test(u)) return new Date(now.getTime() - n * 3_600_000);
    if (/^d/.test(u)) return new Date(today.getTime() - n * DAY_MS);
    if (/^w/.test(u)) return new Date(today.getTime() - n * 7 * DAY_MS);
    if (/^mo/.test(u)) return new Date(today.getFullYear(), today.getMonth() - n, today.getDate());
    return new Date(today.getFullYear() - n, today.getMonth(), today.getDate());
  }

  // "tue", "tuesday" → the most recent such day before today
  const wd = WEEKDAYS.findIndex((w) => t === w || t === `${w}day` || (t.startsWith(w) && /^[a-z]+$/.test(t) && t.length <= 9 && /day$/.test(t)));
  if (wd >= 0) {
    let diff = (today.getDay() - wd + 7) % 7;
    if (diff === 0) diff = 7;
    return new Date(today.getTime() - diff * DAY_MS);
  }

  // "mar 4", "mar 4, 2025", "4 mar", "4 mar 2025"
  const md = t.match(/^([a-z]{3})[a-z]*\.? (\d{1,2})(?:,? (\d{4}))?$/) || null;
  const dm = md ? null : t.match(/^(\d{1,2}) ([a-z]{3})[a-z]*\.?(?:,? (\d{4}))?$/);
  if (md || dm) {
    const monthName = md ? md[1] : dm![2];
    const day = Number(md ? md[2] : dm![1]);
    const yearText = md ? md[3] : dm![3];
    const month = MONTHS.indexOf(monthName);
    if (month < 0 || day < 1 || day > 31) return null;
    if (yearText) return new Date(Number(yearText), month, day);
    const thisYear = new Date(today.getFullYear(), month, day);
    // No year shown = within the last 12 months; a date "in the future" is from last year.
    return thisYear.getTime() > today.getTime() ? new Date(today.getFullYear() - 1, month, day) : thisYear;
  }

  // "12/03/2025" (ambiguous order) — not used by LinkedIn's English UI; refuse rather than guess.
  return null;
}

/** Whole days between `then` and `now` (0 = today). */
export function daysSince(then: Date, now: Date = new Date()): number {
  return Math.floor((startOfDay(now).getTime() - startOfDay(then).getTime()) / DAY_MS);
}
