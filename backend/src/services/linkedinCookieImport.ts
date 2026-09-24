import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { createSecretRedisConnection } from '../queue/connection';
import { launchBrowser } from './automation';

const PREFIX = 'linkedin:session-import:';
const TTL_SECONDS = 15 * 60;
type Cookie = { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; expires?: number; sameSite?: 'Strict' | 'Lax' | 'None' };

function encryptionKey(): Buffer {
  const key = process.env.LINKEDIN_COOKIE_IMPORT_KEY || '';
  const decoded = Buffer.from(key, 'base64');
  if (decoded.length !== 32 || decoded.toString('base64') !== key) {
    throw new Error('Cookie import is unavailable until LINKEDIN_COOKIE_IMPORT_KEY is configured on both services.');
  }
  return decoded;
}

export function cookieImportAvailable(): boolean {
  try { encryptionKey(); return true; } catch { return false; }
}

// Cookie-Editor exports JSON objects. Never accept arbitrary cookie domains or URLs.
export function parseLinkedinCookies(input: unknown): Cookie[] {
  if (typeof input !== 'string' || input.length > 100_000) throw new Error('Paste a LinkedIn cookie JSON export under 100 KB.');
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { throw new Error('The cookie export is not valid JSON.'); }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 80) throw new Error('The export must contain 1–80 cookies.');
  const cookies = parsed.map((item: any): Cookie => {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || typeof item.value !== 'string') throw new Error('A cookie is missing its name or value.');
    const domain = String(item.domain || '').trim().toLowerCase();
    if (!['linkedin.com', '.linkedin.com', 'www.linkedin.com', '.www.linkedin.com'].includes(domain)) throw new Error('The export contains a cookie outside linkedin.com.');
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(item.name) || !item.value || item.value.length > 8192) throw new Error('A cookie has an invalid name or value.');
    const path = typeof item.path === 'string' && item.path.startsWith('/') && item.path.length <= 200 ? item.path : '/';
    const rawExpiry = Number(item.expirationDate ?? item.expires);
    const sameSite = ['Strict', 'Lax', 'None'].includes(item.sameSite) ? item.sameSite : undefined;
    return { name: item.name, value: item.value, domain, path, secure: item.secure !== false, httpOnly: Boolean(item.httpOnly), ...(Number.isFinite(rawExpiry) && rawExpiry > 0 ? { expires: rawExpiry } : {}), ...(sameSite ? { sameSite } : {}) };
  });
  if (!cookies.some(cookie => cookie.name === 'li_at')) throw new Error('This export has no LinkedIn li_at session cookie.');
  return cookies;
}

export async function storeLinkedinCookies(cookies: Cookie[], accountId: string): Promise<string> {
  const key = encryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(accountId));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(cookies)), cipher.final()]);
  const token = randomBytes(24).toString('hex');
  const redis = createSecretRedisConnection();
  try {
    await redis.connect();
    await redis.set(PREFIX + token, Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64'), 'EX', TTL_SECONDS);
  } finally { redis.disconnect(); }
  return token;
}

export async function discardLinkedinCookies(token: string): Promise<void> {
  const redis = createSecretRedisConnection();
  try { await redis.connect(); await redis.del(PREFIX + token); } finally { redis.disconnect(); }
}

async function consumeLinkedinCookies(token: string, accountId: string): Promise<Cookie[]> {
  if (!/^[a-f0-9]{48}$/.test(token)) throw new Error('Cookie import token is invalid.');
  const redis = createSecretRedisConnection();
  let stored: string | null;
  try { await redis.connect(); stored = await redis.getdel(PREFIX + token); } finally { redis.disconnect(); }
  if (!stored) throw new Error('The one-time cookie import expired. Paste a fresh export.');
  try {
    const data = Buffer.from(stored, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), data.subarray(0, 12));
    decipher.setAAD(Buffer.from(accountId));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')) as Cookie[];
  } catch { throw new Error('The one-time cookie import could not be decrypted.'); }
}

export async function importLinkedinCookies(userId: string, accountId: string, token: string): Promise<void> {
  const cookies = await consumeLinkedinCookies(token, accountId);
  const browser = await launchBrowser(userId, accountId);
  const pages = await browser.pages();
  const page = pages[0] || await browser.newPage();
  await page.setCookie(...cookies);
  await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await page.waitForSelector('#global-nav', { timeout: 20_000 }).catch(() => {});
  if (!page.url().startsWith('https://www.linkedin.com/feed/') || !await page.$('#global-nav')) {
    throw new Error('LinkedIn did not confirm the imported session. Open the browser to finish sign-in.');
  }
}
