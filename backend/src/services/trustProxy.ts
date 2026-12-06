/**
 * Parses the TRUST_PROXY environment variable into an Express 'trust proxy' setting.
 *
 *   unset / ""                 -> 'loopback' (previous hard-coded behaviour: proxy on 127.0.0.1)
 *   "true" / "false"           -> boolean (true trusts EVERY hop — only behind a proxy that
 *                                 overwrites X-Forwarded-For; otherwise clients can spoof IPs)
 *   "1", "2", ...              -> trust that many hops
 *   "loopback, 172.16.0.0/12"  -> comma-separated names/addresses/CIDRs (Express syntax:
 *                                 loopback, linklocal, uniquelocal, IPs, subnets)
 */
export function parseTrustProxy(value: string | undefined): boolean | number | string | string[] {
  const raw = (value ?? '').trim();
  if (!raw) return 'loopback';
  const lower = raw.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length === 1 ? parts[0] : parts;
}
