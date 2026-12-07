/** Fields a campaign understands, in the order the "match columns" card shows them. */
export const FIELDS: Array<{ key: string; label: string; required?: boolean; hint: string }> = [
  { key: 'linkedinUrl', label: 'LinkedIn profile link', required: true, hint: 'linkedin.com/in/…' },
  { key: 'firstName', label: 'First name', hint: 'Used in “Hi {{firstName}}”' },
  { key: 'lastName', label: 'Last name', hint: '' },
  { key: 'company', label: 'Company', hint: '' },
  { key: 'jobTitle', label: 'Job title', hint: '' },
  { key: 'location', label: 'Location', hint: '' },
  { key: 'email', label: 'Email', hint: 'Kept for your records' },
];

/** The CSV column currently feeding `field`, if any. */
export function headerFor(mapping: Record<string, string>, field: string): string {
  return Object.entries(mapping).find(([, f]) => f === field)?.[0] || '';
}

/**
 * Points `field` at `header` (or at nothing when header is ''). The column that used to feed
 * the field, and any field the new column used to feed, go back to being extra (custom) columns.
 */
export function assignField(mapping: Record<string, string>, field: string, header: string): Record<string, string> {
  const next = { ...mapping };
  for (const [h, f] of Object.entries(next)) if (f === field) next[h] = 'CUSTOM';
  if (header) next[header] = field;
  return next;
}

/** Columns not tied to a known field; usable as {{variables}} in a note. */
export function extraColumns(mapping: Record<string, string>): string[] {
  return Object.entries(mapping).filter(([, f]) => f === 'CUSTOM').map(([h]) => h);
}

export type Safety = 'safe' | 'moderate' | 'risky';
export function limitSafety(perDay: number): Safety {
  return perDay <= 15 ? 'safe' : perDay <= 20 ? 'moderate' : 'risky';
}

/** Date the last invite goes out when sending `perDay` on the given weekdays, starting today. */
export function finishDate(people: number, perDay: number, workingDays: string[], from = new Date()): { workDays: number; date: Date } | null {
  if (people <= 0 || perDay <= 0 || workingDays.length === 0) return null;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const workDays = Math.ceil(people / perDay);
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  let left = workDays;
  for (let guard = 0; guard < 3660; guard++) {
    if (workingDays.includes(names[d.getDay()])) { left -= 1; if (left === 0) break; }
    d.setDate(d.getDate() + 1);
  }
  return { workDays, date: d };
}

/** "09:00" < "17:00" and at least one hour apart. */
export function validHours(start: string, end: string): boolean {
  const m = (t: string) => { const [h, mm] = t.split(':').map(Number); return h * 60 + (mm || 0); };
  return !!start && !!end && m(end) - m(start) >= 60;
}

/** LinkedIn's note limit for free accounts. The sender cuts longer notes to this (backend FREE_NOTE_LIMIT). */
export const NOTE_LIMIT = 200;

/** The extra (CUSTOM) columns of one CSV row, as sent to the server for {{Column}} blanks. */
export function customFieldsFor(row: Record<string, unknown>, mapping: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const header of extraColumns(mapping)) {
    const v = row[header];
    out[header] = v == null ? '' : String(v).trim();
  }
  return out;
}

/** Fills {{blanks}} like the sender does: built-in fields, then extra columns (case-insensitive). Unknown blanks stay as they are. */
export function fillTemplate(template: string, person: Record<string, any>): string {
  const values = new Map<string, string>();
  for (const k of ['firstName', 'lastName', 'company', 'jobTitle', 'location']) values.set(k.toLowerCase(), person?.[k] == null ? '' : String(person[k]));
  const custom = person?.customFields;
  if (custom && typeof custom === 'object') for (const [k, v] of Object.entries(custom)) values.set(k.trim().toLowerCase(), v == null ? '' : String(v));
  return (template || '').replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (whole, key: string) => {
    const v = values.get(key.trim().toLowerCase());
    return v === undefined ? whole : v;
  });
}
