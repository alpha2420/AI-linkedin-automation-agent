// Checks one post against one platform's capabilities. Pure: used by the API (/validate), by
// the dispatcher right before publishing, and mirrored in the frontend for live feedback.

import type { Capabilities, MediaType, ValidationIssue } from './types';

export interface ValidationInput {
  platformName: string;
  text: string;
  mediaType: MediaType;
  /** Size of the attached image/video in bytes (the largest picture), when known. */
  mediaBytes?: number | null;
  /** File types of the attached images ("jpg", "png" …), when known. */
  imageTypes?: string[];
  /** PUBLIC_BASE_URL is configured, so platforms that download media by URL can be used. */
  publicMediaAvailable: boolean;
  /** The destination is connected (or, for LinkedIn, the OAuth token exists). */
  connected?: boolean;
}

const URL_PATTERN = /https?:\/\/[^\s]+/gi;

/** Characters as the platform counts them: X counts every link as 23 characters. */
export function countChars(text: string, caps: Pick<Capabilities, 'urlCharCount'>): number {
  const chars = Array.from(text || '').length;
  if (!caps.urlCharCount) return chars;
  const urls = (text || '').match(URL_PATTERN) || [];
  return urls.reduce((total, url) => total - Array.from(url).length + caps.urlCharCount!, chars);
}

/** The character limit that applies to this post (Telegram captions are shorter). */
export function effectiveMaxChars(caps: Capabilities, mediaType: MediaType): number {
  return mediaType !== 'NONE' && caps.maxCharsWithMedia ? caps.maxCharsWithMedia : caps.maxChars;
}

export function validateForPlatform(caps: Capabilities, input: ValidationInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const name = input.platformName;
  const text = (input.text || '').trim();

  if (input.connected === false) {
    issues.push({ level: 'error', code: 'NOT_CONNECTED', message: `${name} is not connected yet.` });
  }
  if (!text && input.mediaType === 'NONE') {
    issues.push({ level: 'error', code: 'EMPTY', message: 'Write something or attach media.' });
  }

  const limit = effectiveMaxChars(caps, input.mediaType);
  const used = countChars(text, caps);
  if (used > limit) {
    issues.push({
      level: 'error', code: 'TOO_LONG',
      message: `${used.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} characters. ${name} allows ${limit.toLocaleString('en-US')}${limit !== caps.maxChars ? ' with media attached' : ''}.`,
    });
  }

  if (caps.requiresMedia && input.mediaType === 'NONE') {
    issues.push({ level: 'error', code: 'MEDIA_REQUIRED', message: `${name} needs an image or a video.` });
  }
  if (input.mediaType === 'VIDEO' && !caps.supportsVideo) {
    issues.push({ level: 'error', code: 'VIDEO_UNSUPPORTED', message: `Video not supported on ${name} in this version.` });
  }
  if (input.mediaType === 'IMAGE' && !caps.supportsImage) {
    issues.push({ level: 'error', code: 'IMAGE_UNSUPPORTED', message: `Images are not supported on ${name}.` });
  }
  if (input.mediaType === 'DOCUMENT' && !caps.supportsDocument) {
    issues.push({ level: 'error', code: 'DOCUMENT_UNSUPPORTED', message: `PDF carousels only work on LinkedIn. Use an image or video for ${name}.` });
  }

  if (input.mediaBytes && input.mediaType !== 'NONE') {
    const limitMb = input.mediaType === 'VIDEO' ? caps.maxVideoMb : caps.maxImageMb;
    if (limitMb > 0 && input.mediaBytes > limitMb * 1024 * 1024) {
      issues.push({ level: 'error', code: 'MEDIA_TOO_LARGE', message: `${name} accepts files up to ${limitMb} MB.` });
    }
  }

  // Only a warning: converting is automatic in the composer, so this is an older or bulk image.
  if (input.mediaType === 'IMAGE' && caps.imageFormats && input.imageTypes?.some((t) => !caps.imageFormats!.includes(t))) {
    issues.push({ level: 'warning', code: 'IMAGE_FORMAT', message: `${name} may refuse this file type. Remove the picture and add it again: it is converted to JPG.` });
  }

  if (caps.requiresPublicMedia && input.mediaType !== 'NONE' && !input.publicMediaAvailable) {
    issues.push({ level: 'error', code: 'PUBLIC_MEDIA_UNAVAILABLE', message: `${name} needs PUBLIC_BASE_URL set by the admin.` });
  }

  if (input.mediaType !== 'NONE' && caps.aspectRatios.length && caps.aspectRatios[0] !== 'any') {
    issues.push({ level: 'warning', code: 'ASPECT_RATIO', message: `Best shapes for ${name}: ${caps.aspectRatios.join(', ')}.` });
  }
  if (input.mediaType === 'NONE' && /https?:\/\//i.test(text) && !caps.linkPreview) {
    issues.push({ level: 'warning', code: 'NO_LINK_PREVIEW', message: `${name} will not show a preview card for links.` });
  }
  return issues;
}

export function hasErrors(issues: ValidationIssue[]): boolean {
  return issues.some((issue) => issue.level === 'error');
}
