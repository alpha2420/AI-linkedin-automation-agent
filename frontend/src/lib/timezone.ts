/** The user's IANA timezone as reported by the browser (e.g. "Asia/Kolkata"), or "UTC". */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Common campaign timezones, with accurate labels (an IANA zone, not a fixed abbreviation —
 *  e.g. America/New_York is EST *or* EDT depending on the date, and London is not UTC in summer). */
export const COMMON_TIME_ZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'UTC', label: 'UTC (Coordinated Universal Time)' },
  { value: 'Europe/London', label: 'London (GMT/BST)' },
  { value: 'Europe/Paris', label: 'Paris (CET/CEST)' },
  { value: 'Europe/Berlin', label: 'Berlin (CET/CEST)' },
  { value: 'Asia/Dubai', label: 'Dubai (GST)' },
  { value: 'Asia/Kolkata', label: 'India (IST)' },
  { value: 'Asia/Singapore', label: 'Singapore (SGT)' },
  { value: 'Asia/Tokyo', label: 'Tokyo (JST)' },
  { value: 'Australia/Sydney', label: 'Sydney (AEST/AEDT)' },
  { value: 'America/New_York', label: 'New York (ET: EST/EDT)' },
  { value: 'America/Chicago', label: 'Chicago (CT: CST/CDT)' },
  { value: 'America/Denver', label: 'Denver (MT: MST/MDT)' },
  { value: 'America/Los_Angeles', label: 'Los Angeles (PT: PST/PDT)' }
];

/** Timezone options for a picker, guaranteeing `selected` (e.g. the browser's own zone) is present. */
export function timeZoneOptions(selected: string): Array<{ value: string; label: string }> {
  const options = [...COMMON_TIME_ZONES];
  if (selected && !options.some(o => o.value === selected)) {
    options.unshift({ value: selected, label: `${selected.replaceAll('_', ' ')} (your timezone)` });
  }
  return options;
}

/** Label for the zone schedule hours are evaluated in. The server reports it when it can; until
 *  then the hours are interpreted in the server's clock, so say so instead of implying local time. */
export function scheduleTimeZoneLabel(serverTimeZone: string | null | undefined): string {
  return serverTimeZone ? serverTimeZone.replaceAll('_', ' ') : 'server time';
}
