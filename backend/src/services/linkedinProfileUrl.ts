/** Accept only member profile URLs before allowing browser navigation. */
export function normalizeLinkedinProfileUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!['http:', 'https:'].includes(url.protocol) ||
      (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) ||
      url.username || url.password || url.port ||
      !/^\/in\/[^/]+\/?$/i.test(url.pathname)) return null;
  // One canonical percent-encoding per slug: "jos%C3%A9", "jos%c3%a9" and "josé" all become
  // "jos%C3%A9". The slug's letter case is kept for navigation; profileUrlKey() folds it.
  const rawSlug = url.pathname.replace(/^\/in\//i, '').replace(/\/$/, '');
  let slug: string;
  try {
    slug = encodeURIComponent(decodeURIComponent(rawSlug));
  } catch {
    return null; // Malformed percent-encoding.
  }
  if (!slug) return null;
  return `https://www.linkedin.com/in/${slug}/`;
}

/**
 * Comparison key for duplicate detection. LinkedIn member slugs are case-insensitive, so two
 * imports that differ only by case or encoding must be treated as the same person.
 */
export function profileUrlKey(value: unknown): string | null {
  const normalized = normalizeLinkedinProfileUrl(value);
  if (!normalized) return null;
  const slug = decodeURIComponent(normalized.slice('https://www.linkedin.com/in/'.length, -1)).toLowerCase();
  return `https://www.linkedin.com/in/${encodeURIComponent(slug)}/`;
}
