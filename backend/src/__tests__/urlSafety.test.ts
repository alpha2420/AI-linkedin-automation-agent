import { describe, it, expect } from 'vitest';
import { safeFetch } from '../services/urlSafety';

// These tests deliberately stick to inputs that don't require real DNS/network access:
// non-http(s) schemes are rejected before any lookup happens, and IP-literal URLs (127.0.0.1,
// 169.254.169.254, etc.) resolve to themselves instantly via dns.lookup with no actual network
// traffic — making these fast, deterministic, and safe to run offline/in CI. Verifying that a
// real public hostname is ALLOWED through would require an actual network call, which is an
// integration concern, not a unit test — not covered here.
describe('safeFetch (SSRF guard)', () => {
  it('rejects non-http(s) schemes before attempting any lookup', async () => {
    await expect(safeFetch('file:///etc/passwd')).rejects.toThrow(/non-http/i);
    await expect(safeFetch('ftp://example.com/file')).rejects.toThrow(/non-http/i);
  });

  it('rejects loopback addresses', async () => {
    await expect(safeFetch('http://127.0.0.1/')).rejects.toThrow(/private\/internal address/i);
    await expect(safeFetch('http://127.0.0.1:5050/health')).rejects.toThrow(/private\/internal address/i);
  });

  it('rejects the cloud-metadata link-local address', async () => {
    await expect(safeFetch('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(/private\/internal address/i);
  });

  it('rejects RFC1918 private ranges', async () => {
    await expect(safeFetch('http://10.0.0.1/')).rejects.toThrow(/private\/internal address/i);
    await expect(safeFetch('http://192.168.1.1/')).rejects.toThrow(/private\/internal address/i);
    await expect(safeFetch('http://172.16.0.1/')).rejects.toThrow(/private\/internal address/i);
  });

  it('rejects IPv6 loopback and link-local', async () => {
    await expect(safeFetch('http://[::1]/')).rejects.toThrow(/private\/internal address/i);
    await expect(safeFetch('http://[fe80::1]/')).rejects.toThrow(/private\/internal address/i);
  });

  it('rejects a malformed URL', async () => {
    await expect(safeFetch('not a url at all')).rejects.toThrow(/invalid url/i);
  });
});
