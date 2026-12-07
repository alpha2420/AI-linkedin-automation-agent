// Local-calendar-day helpers shared by the campaign runner, the Co-Pilot and the invite budget.

// Date boundaries must follow the campaign's configured timezone, not the worker host's
// timezone. Using a YYYY-MM-DD key also sidesteps DST-length days without trying to manually
// calculate a local-midnight UTC offset.
export function campaignDayKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

// Milliseconds the given timezone's wall clock is ahead of UTC at `date`.
function timezoneOffsetMs(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(date);
  const v = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const wallClockAsUtc = Date.UTC(Number(v.year), Number(v.month) - 1, Number(v.day), Number(v.hour), Number(v.minute), Number(v.second));
  return wallClockAsUtc - (date.getTime() - date.getUTCMilliseconds());
}

function localMidnightUtc(year: number, month: number, day: number, timezone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  // Second pass corrects for a DST change between UTC midnight and local midnight.
  const first = guess - timezoneOffsetMs(new Date(guess), timezone);
  return new Date(guess - timezoneOffsetMs(new Date(first), timezone));
}

/**
 * UTC instants bounding the local calendar day that contains `now` in `timezone`
 * ([start, end)). Lets daily counts run as an indexed range query instead of loading every
 * historical send and formatting each one.
 */
export function dayBoundsInTimezone(now: Date, timezone: string): { start: Date; end: Date } {
  const [year, month, day] = campaignDayKey(now, timezone).split('-').map(Number);
  return { start: localMidnightUtc(year, month, day, timezone), end: localMidnightUtc(year, month, day + 1, timezone) };
}
