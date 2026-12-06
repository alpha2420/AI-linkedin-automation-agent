import { COMMON_TIME_ZONES } from '../../lib/timezone';

/** All IANA zones when the runtime supports Intl.supportedValuesOf, else the curated list. */
export function allTimeZones(): string[] {
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    const zones = intl.supportedValuesOf?.('timeZone');
    if (zones && zones.length) return zones.includes('UTC') ? zones : ['UTC', ...zones];
  } catch { /* fall through */ }
  return COMMON_TIME_ZONES.map((zone) => zone.value);
}

export function filterTimeZones(zones: string[], query: string, selected?: string): string[] {
  const needle = query.trim().toLowerCase().replace(/\s+/g, '_');
  const matches = needle ? zones.filter((zone) => zone.toLowerCase().includes(needle)) : zones;
  return selected && !matches.includes(selected) ? [selected, ...matches] : matches;
}
