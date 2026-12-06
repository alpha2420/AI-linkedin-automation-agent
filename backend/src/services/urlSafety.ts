import dns from 'dns';
import net from 'net';
import http from 'http';
import https from 'https';
import zlib from 'zlib';
import { Readable } from 'stream';

const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 20_000;
// LinkedIn accepts document uploads up to 100 MB, but nothing this server fetches by URL
// (scraped articles, post images, carousel PDFs, webhook replies) needs more than this.
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Address classification
//
// Blocks SSRF targets: loopback, RFC1918, CGNAT, link-local (incl. 169.254.169.254, the cloud
// metadata endpoint), benchmarking/documentation/reserved/multicast ranges, and every IPv6 form
// that embeds or routes to an IPv4 address (IPv4-mapped/-compatible in any notation, NAT64,
// 6to4, Teredo). Checked against the address actually connected to, never the hostname text.
// ---------------------------------------------------------------------------------------------

const BLOCKED_IPV4 = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT (also some cloud metadata, e.g. Alibaba 100.100.100.200)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4] // reserved + broadcast
] as const) {
  BLOCKED_IPV4.addSubnet(network, prefix, 'ipv4');
}

function isBlockedIPv4(ip: string): boolean {
  if (net.isIP(ip) !== 4) return true; // malformed = reject
  return BLOCKED_IPV4.check(ip, 'ipv4');
}

/** Parses any textual IPv6 form (compressed, embedded dotted-quad tail, zone id) to 16 bytes. */
function parseIPv6(input: string): number[] | null {
  let ip = input.trim().toLowerCase();
  const zone = ip.indexOf('%');
  if (zone !== -1) ip = ip.slice(0, zone);
  if (net.isIP(ip) !== 6) return null;

  let tail: number[] = [];
  const lastColon = ip.lastIndexOf(':');
  const lastPart = ip.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    if (net.isIP(lastPart) !== 4) return null;
    tail = lastPart.split('.').map(Number);
    ip = ip.slice(0, lastColon + 1) + '0:0'; // placeholder for two groups
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part ? part.split(':').filter((g) => g.length > 0) : []);
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (groups.length !== 8) return null;

  const bytes: number[] = [];
  for (const group of groups) {
    const value = parseInt(group, 16);
    if (!/^[0-9a-f]{1,4}$/.test(group) || Number.isNaN(value)) return null;
    bytes.push(value >> 8, value & 0xff);
  }
  if (tail.length === 4) bytes.splice(12, 4, ...tail);
  return bytes;
}

const v4FromBytes = (b: number[], offset: number) => `${b[offset]}.${b[offset + 1]}.${b[offset + 2]}.${b[offset + 3]}`;
const allZero = (b: number[], from: number, to: number) => b.slice(from, to).every((x) => x === 0);

function isBlockedIPv6(ip: string): boolean {
  const b = parseIPv6(ip);
  if (!b) return true;

  // ::ffff:a.b.c.d (IPv4-mapped, in either dotted or hex notation) — judge the IPv4 address.
  if (allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return isBlockedIPv4(v4FromBytes(b, 12));
  // Everything else in ::/64 — ::, ::1, IPv4-compatible ::a.b.c.d, SIIT ::ffff:0:a.b.c.d.
  if (allZero(b, 0, 8)) return true;
  // 64:ff9b::/96 well-known NAT64 prefix — the gateway connects to the embedded IPv4 address.
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (allZero(b, 4, 12)) return isBlockedIPv4(v4FromBytes(b, 12));
    return true; // 64:ff9b:1::/48 local-use NAT64 and other non-standard forms
  }
  // 2002::/16 6to4 — bytes 2..5 are the IPv4 address the relay routes to.
  if (b[0] === 0x20 && b[1] === 0x02) return isBlockedIPv4(v4FromBytes(b, 2));
  // Only global unicast (2000::/3) is reachable; this alone excludes ULA fc00::/7, link-local
  // fe80::/10, site-local fec0::/10, multicast ff00::/8, discard 100::/64, etc.
  if ((b[0] & 0xe0) !== 0x20) return true;
  // 2001::/23 IETF protocol assignments (Teredo 2001::/32, benchmarking, ORCHID, ...).
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] < 0x02) return true;
  // 2001:db8::/32 documentation; 3fff::/20 documentation.
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;
  if (b[0] === 0x3f && b[1] === 0xff && (b[2] & 0xf0) === 0x00) return true;
  return false;
}

/** True when connecting to this literal IP address must be refused. Unparseable input is blocked. */
export function isBlockedAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) === 4) return isBlockedIPv4(bare);
  if (net.isIP(bare.split('%')[0]) === 6) return isBlockedIPv6(bare);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Resolution + pinning
// ---------------------------------------------------------------------------------------------

interface ResolvedAddress { address: string; family: 4 | 6 }
type Resolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const systemResolver: Resolver = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });
let resolver: Resolver = systemResolver;
let allowForTests: ((address: string) => boolean) | null = null;

/**
 * Test-only hooks: a fake resolver, and addresses to treat as public (so a local test server on
 * 127.0.0.1 can stand in for "the internet"). Refused outside NODE_ENV=test.
 */
export function __setUrlSafetyTestHooks(hooks: { resolve?: Resolver; allowAddress?: (address: string) => boolean } | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('urlSafety test hooks are only available in tests');
  resolver = hooks?.resolve || systemResolver;
  allowForTests = hooks?.allowAddress || null;
}

function blocked(address: string): boolean {
  if (allowForTests && allowForTests(address)) return false;
  return isBlockedAddress(address);
}

async function resolvePublicAddress(hostname: string): Promise<ResolvedAddress> {
  // WHATWG URL keeps brackets around IPv6 literals; dns/net want them stripped. Literal IPs are
  // checked directly — there is nothing to resolve (and Node connects to them without lookup).
  const bareHost = hostname.replace(/^\[|\]$/g, '');
  const literal = net.isIP(bareHost);
  if (literal) {
    if (blocked(bareHost)) {
      throw new Error(`Refusing to fetch ${hostname} — it is a private/internal address.`);
    }
    return { address: bareHost, family: literal as 4 | 6 };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await resolver(bareHost);
  } catch {
    throw new Error(`Could not resolve host: ${hostname}`);
  }
  if (!addresses || addresses.length === 0) {
    throw new Error(`Host resolved to no addresses: ${hostname}`);
  }
  // Any internal answer poisons the whole name: a host mixing public and private records is
  // either misconfigured or an attack.
  for (const { address } of addresses) {
    if (blocked(address)) {
      throw new Error(`Refusing to fetch ${hostname} — it resolves to a private/internal address (${address}).`);
    }
  }
  const chosen = addresses[0];
  return { address: chosen.address, family: net.isIP(chosen.address) === 6 ? 6 : 4 };
}

// ---------------------------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------------------------

function normalizeHeaders(init?: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init) return out;
  new Headers(init as any).forEach((value, key) => { out[key] = value; });
  return out;
}

function normalizeBody(body: RequestInit['body']): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  throw new TypeError('safeFetch only supports string, Buffer, Uint8Array, ArrayBuffer or URLSearchParams bodies');
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

interface RequestOnceOptions {
  method: string;
  headers: Record<string, string>;
  body?: Buffer;
  signal: AbortSignal;
  maxBytes: number;
}

/**
 * One HTTP request, connected to exactly the pre-validated address: the custom `lookup` hands
 * Node's socket the address we already checked, so the OS resolver is never consulted again
 * (closing the DNS-rebinding window between "check" and "connect"). TLS still verifies the
 * certificate against the hostname via SNI.
 */
function requestOnce(url: URL, pinned: ResolvedAddress, opts: RequestOnceOptions): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (opts.signal.aborted) return reject(abortReason(opts.signal));
    const isHttps = url.protocol === 'https:';
    const bareHost = url.hostname.replace(/^\[|\]$/g, '');
    const headers = { ...opts.headers };
    if (!Object.keys(headers).some((h) => h.toLowerCase() === 'user-agent')) {
      headers['user-agent'] = 'Mozilla/5.0 (compatible; LinkedInAssistant/1.0)';
    }
    if (opts.body && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(opts.body.byteLength);
    }

    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      opts.signal.removeEventListener('abort', onAbort);
      req.destroy();
      reject(err);
    };
    const onAbort = () => fail(abortReason(opts.signal));

    const requestOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: bareHost,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname || '/'}${url.search}`,
      method: opts.method,
      headers,
      agent: false,
      lookup: ((_host: string, options: any, callback: any) => {
        const cb = typeof options === 'function' ? options : callback;
        if (options && typeof options === 'object' && options.all) cb(null, [{ address: pinned.address, family: pinned.family }]);
        else cb(null, pinned.address, pinned.family);
      }) as any
    };
    if (isHttps && !net.isIP(bareHost)) requestOptions.servername = bareHost;

    const req = (isHttps ? https : http).request(requestOptions, (res) => {
      const status = res.statusCode || 0;
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) value.forEach((v) => responseHeaders.append(key, v));
        else responseHeaders.set(key, String(value));
      }
      const init = { status, statusText: res.statusMessage || '', headers: responseHeaders };

      // Redirects (handled by the caller) and bodiless responses: don't download anything.
      const isRedirect = status >= 300 && status < 400 && !!res.headers.location;
      if (isRedirect || NULL_BODY_STATUSES.has(status) || opts.method === 'HEAD') {
        res.resume();
        settled = true;
        opts.signal.removeEventListener('abort', onAbort);
        try {
          return resolve(new Response(null, init));
        } catch (err: any) {
          return reject(err);
        }
      }

      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > opts.maxBytes) {
        res.destroy();
        return fail(new Error(`Response from ${url.host} exceeds the ${opts.maxBytes}-byte size limit`));
      }

      // Decompress ourselves (Node's http does not), counting DECOMPRESSED bytes against the cap
      // so a small compressed bomb cannot expand past it.
      const encoding = String(res.headers['content-encoding'] || '').trim().toLowerCase();
      let stream: Readable = res;
      if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      if (stream !== res) {
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('content-length');
        res.on('error', (err) => fail(err));
      }

      const chunks: Buffer[] = [];
      let total = 0;
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > opts.maxBytes) {
          res.destroy();
          stream.destroy();
          fail(new Error(`Response from ${url.host} exceeds the ${opts.maxBytes}-byte size limit`));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', (err) => fail(err));
      res.on('aborted', () => fail(new Error(`Connection to ${url.host} closed before the response completed`)));
      stream.on('end', () => {
        if (settled) return;
        settled = true;
        opts.signal.removeEventListener('abort', onAbort);
        try {
          resolve(new Response(Buffer.concat(chunks), init));
        } catch (err: any) {
          reject(err);
        }
      });
    });

    opts.signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => fail(err));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

export interface SafeFetchResult {
  response: Response;
  finalUrl: string;
}

export interface SafeFetchOptions {
  /** Overall deadline across every redirect hop and the body download. Default 20 s. */
  timeoutMs?: number;
  /** Maximum (decompressed) response body size. Default 50 MiB. */
  maxBytes?: number;
}

/**
 * SSRF-safe fetch. For every hop (including each redirect, which is re-validated from scratch):
 * scheme must be http(s); the host is resolved once and EVERY returned address must be public;
 * the connection is then pinned to that validated address, so a second DNS answer cannot
 * redirect it (rebinding). The whole exchange is bounded by a timeout (combined with any
 * caller-supplied AbortSignal) and the body by a byte cap. Returns a standard WHATWG Response
 * whose body is already buffered.
 */
export async function safeFetch(targetUrl: string, init?: RequestInit, maxRedirects = MAX_REDIRECTS, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  const method = (init?.method || 'GET').toUpperCase();
  const headers = normalizeHeaders(init?.headers);
  const body = normalizeBody(init?.body);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  let currentUrl = targetUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      throw new Error(`Invalid URL: ${currentUrl}`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Refusing to fetch non-http(s) URL: ${currentUrl}`);
    }
    if (parsed.username || parsed.password) {
      throw new Error(`Refusing to fetch a URL with embedded credentials: ${parsed.host}`);
    }

    const pinned = await resolvePublicAddress(parsed.hostname);
    if (signal.aborted) throw abortReason(signal);

    const response = await requestOnce(parsed, pinned, { method, headers, body, signal, maxBytes });

    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      if (hop === maxRedirects) {
        throw new Error(`Too many redirects fetching ${targetUrl}`);
      }
      currentUrl = new URL(response.headers.get('location')!, currentUrl).toString();
      continue;
    }

    return { response, finalUrl: currentUrl };
  }

  throw new Error(`Too many redirects fetching ${targetUrl}`);
}
