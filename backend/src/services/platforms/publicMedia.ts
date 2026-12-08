// Short-lived public links to an uploaded file, for platforms that download media themselves
// (Instagram). Uploads are private (/uploads needs sign-in); a signed token names exactly one
// file in its owner's folder and expires after a couple of hours.

import { createHmac, hkdfSync, timingSafeEqual } from 'crypto';
import { JWT_SECRET } from '../../routes/auth';
import { uploadPath, uploadUrlPath } from '../uploadMedia';

export const PUBLIC_MEDIA_TTL_MINUTES = 120;
const SAFE_PART = /^[a-zA-Z0-9._-]+$/;

function key(): Buffer {
  return Buffer.from(hkdfSync('sha256', JWT_SECRET, 'public-media-link', 'v1', 32));
}

function sign(payload: string): string {
  return createHmac('sha256', key()).update(payload).digest('base64url');
}

/** PUBLIC_BASE_URL without a trailing slash, or null when not configured. */
export function publicBaseUrl(): string | null {
  const raw = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(raw) ? raw : null;
}

export function publicMediaAvailable(): boolean {
  return publicBaseUrl() !== null;
}

/** Token for one owned upload, or null when the URL is not an owned upload. */
export function signMediaToken(uploadUrl: string, ttlMinutes = PUBLIC_MEDIA_TTL_MINUTES, now = Date.now()): string | null {
  const parsed = uploadUrlPath(uploadUrl);
  if (!parsed || !parsed.ownerId) return null;
  const payload = Buffer.from(JSON.stringify({ o: parsed.ownerId, f: parsed.filename, e: now + ttlMinutes * 60_000 })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** Absolute public URL for the media, or null without PUBLIC_BASE_URL or for a foreign file. */
export function signMediaUrl(uploadUrl: string, ttlMinutes = PUBLIC_MEDIA_TTL_MINUTES): string | null {
  const base = publicBaseUrl();
  const token = signMediaToken(uploadUrl, ttlMinutes);
  if (!base || !token) return null;
  // Keep the extension visible: some platforms sniff the media type from the URL.
  const ext = (uploadUrlPath(uploadUrl)?.filename.match(/\.[a-z0-9]{2,5}$/i)?.[0] || '').toLowerCase();
  return `${base}/media/p/${token}${ext}`;
}

/** File path for a valid, unexpired token; null when tampered, expired or malformed. */
export function verifyMediaToken(rawToken: string, now = Date.now()): { ownerId: string; filename: string; filePath: string } | null {
  // "<payload>.<signature>" plus an optional ".<ext>" (base64url never contains a dot).
  const parts = String(rawToken || '').split('.');
  if (parts.length < 2 || parts.length > 3 || (parts[2] !== undefined && !/^[a-z0-9]{2,5}$/i.test(parts[2]))) return null;
  const [payload, signature] = parts;
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { o?: string; f?: string; e?: number };
    if (!data.o || !data.f || typeof data.e !== 'number' || data.e < now) return null;
    if (!SAFE_PART.test(data.o) || !SAFE_PART.test(data.f) || data.f === '.' || data.f === '..') return null;
    return { ownerId: data.o, filename: data.f, filePath: uploadPath(data.o, data.f) };
  } catch {
    return null;
  }
}
