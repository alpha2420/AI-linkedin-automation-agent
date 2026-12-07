/** Most posts one bulk request may touch (a year of 2–3 posts a day, with room to spare). */
export const BULK_POST_MAX = 1000;

/**
 * Reads `{ ids: string[] }` from a bulk request: trimmed, de-duplicated, non-empty strings.
 * Returns an error message instead when the list is missing, empty or too long.
 */
export function parseBulkIds(body: unknown): { ids: string[] } | { error: string } {
  const raw = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(raw)) return { error: 'Send the posts to change as a list of ids.' };
  const ids = [...new Set(raw.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter((v) => v && v.length <= 64))];
  if (!ids.length) return { error: 'Choose at least one post.' };
  if (ids.length > BULK_POST_MAX) return { error: `Choose at most ${BULK_POST_MAX} posts at a time.` };
  return { ids };
}
