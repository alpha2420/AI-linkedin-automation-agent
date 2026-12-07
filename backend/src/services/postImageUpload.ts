import type { Request } from 'express';
import { saveOwnedUpload } from './uploadMedia';

/** Largest single post image accepted (LinkedIn's own limit for feed images is far larger). */
export const POST_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

const SIGNATURES: Array<{ ext: string; test: (b: Buffer) => boolean }> = [
  { ext: 'png', test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'jpg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', test: (b) => b.length > 6 && (b.subarray(0, 6).toString('ascii') === 'GIF87a' || b.subarray(0, 6).toString('ascii') === 'GIF89a') },
  // A PDF becomes a swipeable LinkedIn document ("carousel"); the publisher picks the
  // document upload recipe from the .pdf extension.
  { ext: 'pdf', test: (b) => b.length > 5 && b.subarray(0, 5).toString('ascii') === '%PDF-' },
  { ext: 'webp', test: (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];

export class PostImageError extends Error {}

/** Detects the real image type from the file's first bytes; the filename is never trusted. */
export function detectImageType(data: Buffer): string | null {
  return SIGNATURES.find((s) => s.test(data))?.ext ?? null;
}

/**
 * Validates a base64 image from the post editor and stores it in the owner's private upload
 * folder. Returns the absolute URL the publisher and the preview use (same shape as the
 * PDF scheduler's media URLs).
 */
export function savePostImage(req: Request, ownerId: string, body: unknown): { imageUrl: string; bytes: number; type: string } {
  const { base64 } = (body || {}) as { base64?: unknown };
  if (typeof base64 !== 'string' || !base64) throw new PostImageError('Choose an image to upload.');
  const cleaned = base64.replace(/^data:[^;]+;base64,/, '');
  // Reject before decoding anything clearly over the limit (base64 is ~4/3 the size).
  if (cleaned.length > Math.ceil(POST_IMAGE_MAX_BYTES * 4 / 3) + 4) throw new PostImageError('Files must be 8 MB or smaller.');
  const data = Buffer.from(cleaned, 'base64');
  if (!data.length) throw new PostImageError('That file is empty.');
  if (data.length > POST_IMAGE_MAX_BYTES) throw new PostImageError('Files must be 8 MB or smaller.');
  const type = detectImageType(data);
  if (!type) throw new PostImageError('Use a PNG, JPG, GIF or WebP image, or a PDF for a carousel.');
  const name = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_post.${type}`;
  const uploadUrl = saveOwnedUpload(ownerId, name, data);
  const proxyPrefix = (req as any).proxyPrefix || '';
  const protocol = proxyPrefix ? 'https' : req.protocol;
  return { imageUrl: `${protocol}://${req.get('host')}${proxyPrefix}${uploadUrl}`, bytes: data.length, type };
}
