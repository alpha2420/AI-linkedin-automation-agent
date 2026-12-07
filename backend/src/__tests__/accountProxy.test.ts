import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-proxy-'));
vi.mock('../services/dataPaths', () => ({
  accountsRootDir: () => path.join(root, 'accounts'),
  accountDataDir: (id: string) => path.join(root, 'accounts', id),
}));
import { decryptSecret, deleteAccountProfile, describeProxy, encryptSecret, normalizeProxyServer, parseProxyInput, resolveProxy } from '../services/accountProxy';

describe('account proxy', () => {
  it('normalises proxy servers and rejects credentials or paths in them', () => {
    expect(normalizeProxyServer('123.45.67.89:8000')).toBe('http://123.45.67.89:8000');
    expect(normalizeProxyServer('SOCKS5://Proxy.Example.com:1080')).toBe('socks5://proxy.example.com:1080');
    expect(normalizeProxyServer('http://user:pass@host:80')).toBeNull();
    expect(normalizeProxyServer('host')).toBeNull();
    expect(normalizeProxyServer('ftp://host:21')).toBeNull();
    expect(normalizeProxyServer('http://host:80/path')).toBeNull();
    expect(normalizeProxyServer('host:99999')).toBeNull();
    expect(parseProxyInput({ server: 'socks5://h:1', username: 'u' })).toHaveProperty('error');
  });

  it('encrypts the password per account and never describes it', () => {
    const secret = encryptSecret('p@ss', 'acct-1');
    expect(secret).not.toContain('p@ss');
    expect(decryptSecret(secret, 'acct-1')).toBe('p@ss');
    expect(decryptSecret(secret, 'acct-2')).toBeNull();
    const account = { id: 'acct-1', proxyServer: 'http://h:80', proxyUsername: 'u', proxySecret: secret };
    expect(resolveProxy(account)).toEqual({ server: 'http://h:80', username: 'u', password: 'p@ss', source: 'account' });
    expect(JSON.stringify(describeProxy(account))).not.toMatch(/p@ss|proxySecret/);
    expect(describeProxy(account)).toMatchObject({ source: 'account', hasPassword: true, passwordReadable: true });
  });

  it('deletes only the account profile folder', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const dir = path.join(root, 'accounts', id, 'Default');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Cookies'), 'x');
    const sibling = path.join(root, 'accounts', 'keep-me-please');
    fs.mkdirSync(sibling, { recursive: true });
    expect(deleteAccountProfile(id)).toBe(true);
    expect(fs.existsSync(path.join(root, 'accounts', id))).toBe(false);
    expect(fs.existsSync(sibling)).toBe(true);
    expect(deleteAccountProfile(id)).toBe(false);
    expect(() => deleteAccountProfile('../x')).toThrow();
    expect(() => deleteAccountProfile('')).toThrow();
  });
});
