import { describe, expect, it } from 'vitest';
import { buildMediaPostBody, normalizeLinkedInImageContentType } from '../services/publisher';

describe('LinkedIn media publishing payloads', () => {
  it('uses image alt text and retains the uploaded image URN in a post', () => {
    const body = buildMediaPostBody(
      'urn:li:image:abc',
      'image',
      'A clear image description',
      'Post content',
      'member-id'
    );

    expect(body.content.media).toEqual({
      id: 'urn:li:image:abc',
      altText: 'A clear image description'
    });
    expect(body.author).toBe('urn:li:person:member-id');
  });

  it('keeps a title for document posts and never labels a PNG as JPEG', () => {
    const body = buildMediaPostBody('urn:li:document:abc', 'document', 'September carousel', 'Post content', 'member-id');
    expect(body.content.media).toEqual({ id: 'urn:li:document:abc', title: 'September carousel' });
    expect(normalizeLinkedInImageContentType('image/png; charset=binary')).toBe('image/png');
    expect(normalizeLinkedInImageContentType('image/jpg')).toBe('image/jpeg');
  });

  it('rejects unsupported source formats before LinkedIn receives a corrupt upload', () => {
    expect(() => normalizeLinkedInImageContentType('image/webp')).toThrow(/JPG, PNG, or GIF/i);
    expect(() => normalizeLinkedInImageContentType(null)).toThrow(/JPG, PNG, or GIF/i);
  });
});
