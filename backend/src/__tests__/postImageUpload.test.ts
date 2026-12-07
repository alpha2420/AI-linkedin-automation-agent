import { describe, expect, it, vi } from 'vitest';

const saved: Array<{ owner: string; name: string; bytes: number }> = [];
vi.mock('../services/uploadMedia', () => ({
  saveOwnedUpload: (owner: string, name: string, data: Buffer) => { saved.push({ owner, name, bytes: data.length }); return `/uploads/${owner}/${name}`; }
}));

import { detectImageType, POST_IMAGE_MAX_BYTES, savePostImage } from '../services/postImageUpload';

const req: any = { protocol: 'https', get: () => 'go4database.in' };
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

describe('post image upload', () => {
  it('detects real image types from the bytes', () => {
    expect(detectImageType(png)).toBe('png');
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe('jpg');
    expect(detectImageType(Buffer.from('<svg onload=alert(1)>'))).toBeNull();
    expect(detectImageType(Buffer.from('%PDF-1.7 carousel'))).toBe('pdf');
  });

  it('saves a valid image under the owner with a server-chosen name and returns its URL', () => {
    const result = savePostImage(req, 'user-1', { base64: `data:image/png;base64,${png.toString('base64')}`, filename: '../../evil.html' });
    expect(result.type).toBe('png');
    expect(result.imageUrl).toMatch(/^https:\/\/go4database\.in\/uploads\/user-1\/\d+_[a-z0-9]+_post\.png$/);
    expect(saved.at(-1)).toMatchObject({ owner: 'user-1', bytes: png.length });
  });

  it('refuses non-images, empty files and anything over 8 MB', () => {
    expect(() => savePostImage(req, 'u', { base64: Buffer.from('<html>hi</html>').toString('base64') })).toThrow(/PNG, JPG/);
    expect(() => savePostImage(req, 'u', {})).toThrow(/Choose an image/);
    expect(() => savePostImage(req, 'u', { base64: 'A'.repeat(Math.ceil(POST_IMAGE_MAX_BYTES * 4 / 3) + 100) })).toThrow(/8 MB/);
  });
});
