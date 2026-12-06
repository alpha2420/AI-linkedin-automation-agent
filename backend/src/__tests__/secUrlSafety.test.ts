import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'http';
import zlib from 'zlib';
import { AddressInfo } from 'net';
import { safeFetch, isBlockedAddress, __setUrlSafetyTestHooks } from '../services/urlSafety';

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.31.255.255', '192.168.0.1', '169.254.169.254',
    '0.1.2.3', '100.64.0.1', '100.100.100.200', '198.18.0.1', '198.19.255.255', '192.0.0.8',
    '192.0.2.1', '203.0.113.9', '224.0.0.1', '255.255.255.255',
    '::', '::1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd12:3456::1', 'ff02::1', 'fec0::1',
    // IPv4-mapped in hex and dotted notation
    '::ffff:7f00:1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '::ffff:0a00:0001',
    // IPv4-compatible / SIIT
    '::127.0.0.1', '::7f00:1', '::ffff:0:7f00:1',
    // NAT64 / 6to4 / Teredo embedding internal targets
    '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '2002:7f00:1::1', '2002:a9fe:a9fe::', '2001::1',
    '2001:db8::1', '[::1]', 'not-an-ip', ''
  ])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::808:808', '2002:808:808::1'])(
    'allows public %s', (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    }
  );
});

describe('safeFetch literal-address bypasses (no network needed)', () => {
  it.each([
    'http://[::ffff:7f00:1]:5000/x', 'http://[::ffff:a9fe:a9fe]/latest/meta-data/', 'http://[::127.0.0.1]/',
    'http://[64:ff9b::7f00:1]/', 'http://[2002:7f00:1::]/', 'http://100.100.100.200/', 'http://0x7f000001/',
    'http://2130706433/', 'http://198.18.0.1/', 'http://192.0.0.170/'
  ])('rejects %s', async (url) => {
    await expect(safeFetch(url)).rejects.toThrow(/private\/internal address/i);
  });

  it('rejects URLs with embedded credentials', async () => {
    await expect(safeFetch('http://user:pass@8.8.8.8/')).rejects.toThrow(/credentials/i);
  });
});

describe('safeFetch pinning, redirects, timeout and size cap', () => {
  let server: http.Server;
  let port: number;
  const seenHosts: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seenHosts.push(String(req.headers.host));
      if (req.url === '/ok') return res.end('hello');
      if (req.url === '/gzip') {
        res.setHeader('content-encoding', 'gzip');
        return res.end(zlib.gzipSync(Buffer.from('compressed hello')));
      }
      if (req.url === '/bomb') {
        res.setHeader('content-encoding', 'gzip');
        return res.end(zlib.gzipSync(Buffer.alloc(200_000)));
      }
      if (req.url === '/big') return res.end(Buffer.alloc(5000, 97));
      if (req.url === '/redirect-internal') {
        res.statusCode = 302;
        res.setHeader('location', `http://internal.test:${port}/ok`);
        return res.end();
      }
      if (req.url === '/redirect-literal') {
        res.statusCode = 302;
        res.setHeader('location', 'http://169.254.169.254/latest/meta-data/');
        return res.end();
      }
      if (req.url === '/redirect-ok') {
        res.statusCode = 301;
        res.setHeader('location', '/ok');
        return res.end();
      }
      if (req.url === '/hang') return; // never respond
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    __setUrlSafetyTestHooks(null);
    seenHosts.length = 0;
  });

  // 127.0.0.1 stands in for "a public address" in these tests; 10.0.0.1 stays blocked.
  function hooks(table: Record<string, string[]>, calls: string[] = []) {
    __setUrlSafetyTestHooks({
      allowAddress: (ip) => ip === '127.0.0.1',
      resolve: async (host) => {
        calls.push(host);
        const answers = table[host];
        if (!answers) throw new Error('ENOTFOUND');
        const next = answers.length > 1 ? answers.shift()! : answers[0];
        return [{ address: next, family: 4 }];
      }
    });
  }

  it('connects to the validated address only (one resolution per hop, no re-resolve)', async () => {
    const calls: string[] = [];
    // A rebinding resolver: first answer public, every later answer internal.
    hooks({ 'rebind.test': ['127.0.0.1', '10.0.0.1'] }, calls);
    const { response, finalUrl } = await safeFetch(`http://rebind.test:${port}/ok`);
    expect(await response.text()).toBe('hello');
    expect(finalUrl).toBe(`http://rebind.test:${port}/ok`);
    expect(calls).toEqual(['rebind.test']);
    expect(seenHosts).toEqual([`rebind.test:${port}`]);
  });

  it('re-validates every redirect hop', async () => {
    hooks({ 'public.test': ['127.0.0.1'], 'internal.test': ['10.0.0.1'] });
    await expect(safeFetch(`http://public.test:${port}/redirect-internal`)).rejects.toThrow(/private\/internal address/i);
    await expect(safeFetch(`http://public.test:${port}/redirect-literal`)).rejects.toThrow(/private\/internal address/i);
    const { response, finalUrl } = await safeFetch(`http://public.test:${port}/redirect-ok`);
    expect(await response.text()).toBe('hello');
    expect(finalUrl).toBe(`http://public.test:${port}/ok`);
  });

  it('rejects a host when any resolved address is internal', async () => {
    __setUrlSafetyTestHooks({
      allowAddress: (ip) => ip === '127.0.0.1',
      resolve: async () => [{ address: '127.0.0.1', family: 4 }, { address: '10.0.0.1', family: 4 }]
    });
    await expect(safeFetch(`http://mixed.test:${port}/ok`)).rejects.toThrow(/private\/internal address/i);
  });

  it('enforces the response byte cap, including after decompression', async () => {
    hooks({ 'public.test': ['127.0.0.1'] });
    await expect(safeFetch(`http://public.test:${port}/big`, undefined, 0, { maxBytes: 1000 })).rejects.toThrow(/size limit/i);
    await expect(safeFetch(`http://public.test:${port}/bomb`, undefined, 0, { maxBytes: 10_000 })).rejects.toThrow(/size limit/i);
    const { response } = await safeFetch(`http://public.test:${port}/gzip`);
    expect(await response.text()).toBe('compressed hello');
  });

  it('times out a server that never responds', async () => {
    hooks({ 'public.test': ['127.0.0.1'] });
    await expect(safeFetch(`http://public.test:${port}/hang`, undefined, 0, { timeoutMs: 200 })).rejects.toThrow();
  });
});
