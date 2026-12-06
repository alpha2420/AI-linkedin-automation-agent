// Pure helpers (no DOM / chrome APIs) so they can be unit-tested in isolation.

const THREAD_PATH_RE = /^\/messaging\/thread\/([^/?#]+)\/?/;

/** True when `pathname` is a LinkedIn messaging thread page. */
export function isThreadPath(pathname: string): boolean {
  return THREAD_PATH_RE.test(pathname);
}

/** Returns a canonical `https://www.linkedin.com/messaging/thread/<id>/` URL
 *  when `href` (absolute, or relative to `base`) points at a LinkedIn
 *  messaging thread — otherwise null. Anything that is not a thread URL (the
 *  feed, a profile, a search page...) must never be used as a reply target. */
export function normalizeThreadUrl(href: string | null | undefined, base = 'https://www.linkedin.com/'): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'www.linkedin.com') return null;
  const match = THREAD_PATH_RE.exec(url.pathname);
  if (!match) return null;
  return `https://www.linkedin.com/messaging/thread/${match[1]}/`;
}
