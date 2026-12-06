import { clean, headerKey, isLinkedin } from './format';

export type FieldKey = 'firstName' | 'lastName' | 'fullName' | 'company' | 'jobTitle' | 'email' | 'phone' | 'linkedinUrl' | 'city' | 'state' | 'country' | 'zipcode' | 'website' | 'industry' | 'source';
export type Mapping = Partial<Record<FieldKey, string>>;
export type SourceRow = Record<string, unknown>;

export const IMPORT_FIELDS: Array<{ key: FieldKey; label: string; aliases: string[] }> = [
  { key: 'fullName', label: 'Person name', aliases: ['person name', 'full name', 'contact name', 'name'] },
  { key: 'firstName', label: 'First name', aliases: ['first name', 'firstname', 'fname'] },
  { key: 'lastName', label: 'Last name', aliases: ['last name', 'lastname', 'lname', 'surname'] },
  { key: 'company', label: 'Company', aliases: ['company', 'company name', 'organization'] },
  { key: 'jobTitle', label: 'Job title', aliases: ['title', 'job title', 'position', 'designation'] },
  { key: 'email', label: 'Email', aliases: ['email', 'email address', 'work email'] },
  { key: 'phone', label: 'Phone', aliases: ['phone', 'phone number', 'mobile', 'telephone'] },
  { key: 'linkedinUrl', label: 'LinkedIn profile', aliases: ['linkedin', 'linkedin url', 'linkedin profile', 'profile url'] },
  { key: 'city', label: 'City', aliases: ['city'] },
  { key: 'state', label: 'State / region', aliases: ['state', 'region', 'province'] },
  { key: 'country', label: 'Country', aliases: ['country'] },
  { key: 'zipcode', label: 'ZIP / postal code', aliases: ['zip', 'zipcode', 'zip code', 'postal code'] },
  { key: 'website', label: 'Website', aliases: ['website', 'company website', 'url'] },
  { key: 'industry', label: 'Industry', aliases: ['industry', 'vertical'] },
  { key: 'source', label: 'Source', aliases: ['from', 'source', 'lead source'] }
];

export function suggestMapping(headers: string[]): Mapping {
  const suggested: Mapping = {};
  IMPORT_FIELDS.forEach((field) => {
    const match = headers.find((header) => field.aliases.includes(headerKey(header)));
    if (match) suggested[field.key] = match;
  });
  return suggested;
}

/** Turns a spreadsheet grid (first row = headers) into unique headers and non-empty rows. */
export function gridToRows(grid: unknown[]): { headers: string[]; rows: SourceRow[] } {
  const firstRow = Array.isArray(grid[0]) ? grid[0] as unknown[] : [];
  const headers = firstRow
    .map((value, index) => clean(value) || `Column ${index + 1}`)
    .map((header, index, all) => all.indexOf(header) === index ? header : `${header} (${index + 1})`);
  const rows = grid.slice(1)
    .filter((row) => Array.isArray(row) && row.some((value) => clean(value)))
    .map((row) => Object.fromEntries(headers.map((header, index) => [header, (row as unknown[])[index] ?? ''])));
  return { headers, rows };
}

export function mapRows(rows: SourceRow[], mapping: Mapping): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const lead: Record<string, unknown> = { rawData: row };
    IMPORT_FIELDS.forEach((field) => { if (mapping[field.key]) lead[field.key] = clean(row[mapping[field.key]!]); });
    if (!clean(lead.fullName)) lead.fullName = [clean(lead.firstName), clean(lead.lastName)].filter(Boolean).join(' ');
    return lead;
  });
}

export function previewImport(mappedRows: Array<Record<string, unknown>>) {
  const seen = new Set<string>();
  let blank = 0; let duplicate = 0; let needsLinkedin = 0;
  mappedRows.forEach((row) => {
    if (![row.fullName, row.company, row.email, row.phone, row.linkedinUrl].some((value) => clean(value))) { blank++; return; }
    const key = isLinkedin(row.linkedinUrl)
      ? `linkedin:${clean(row.linkedinUrl).toLowerCase()}`
      : clean(row.email)
        ? `email:${clean(row.email).toLowerCase()}`
        : `identity:${[row.fullName, row.company, row.phone, row.city].map(clean).join('|').toLowerCase()}`;
    if (seen.has(key)) duplicate++; else seen.add(key);
    if (!isLinkedin(row.linkedinUrl)) needsLinkedin++;
  });
  return { ready: Math.max(0, mappedRows.length - blank - duplicate), blank, duplicate, needsLinkedin };
}
