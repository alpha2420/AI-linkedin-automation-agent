export interface GroupableReply {
  senderName: string;
  linkedinUrl: string | null;
  createdAt: string;
}

/** Canonical thread id from a LinkedIn /messaging/thread/<id>/ URL (query/hash/trailing slash
 *  ignored), or null for anything else (null, profile URLs, /feed/, garbage). */
export function threadIdFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /\/messaging\/thread\/([^/?#]+)/.exec(url);
  return match ? decodeURIComponent(match[1]) : null;
}

/** Collapses suggested-reply rows to the most recent row per conversation. Rows carrying a
 *  real thread URL are grouped by that thread, so two different people who share a display name
 *  stay separate. Rows with no thread URL (older rows / overlay-captured) fall back to the sender
 *  name and are folded into that person's thread when they have exactly one known thread. */
export function latestReplyPerConversation<T extends GroupableReply>(replies: readonly T[]): T[] {
  const threadsByName = new Map<string, Set<string>>();
  const nameKey = (r: GroupableReply) => r.senderName.trim().toLowerCase();
  for (const r of replies) {
    const thread = threadIdFromUrl(r.linkedinUrl);
    if (!thread) continue;
    const set = threadsByName.get(nameKey(r)) ?? new Set<string>();
    set.add(thread);
    threadsByName.set(nameKey(r), set);
  }

  const latest = new Map<string, T>();
  for (const r of replies) {
    const thread = threadIdFromUrl(r.linkedinUrl);
    const known = threadsByName.get(nameKey(r));
    const key = thread
      ? `t:${thread}`
      : known && known.size === 1
        ? `t:${[...known][0]}`
        : `n:${nameKey(r)}`;
    const existing = latest.get(key);
    if (!existing || new Date(r.createdAt).getTime() > new Date(existing.createdAt).getTime()) {
      latest.set(key, r);
    }
  }
  return Array.from(latest.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}
