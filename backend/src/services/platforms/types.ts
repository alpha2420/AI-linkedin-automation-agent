// Shared types for multi-platform posting. The frontend mirrors these in
// frontend/src/views/posts/platforms/platformModel.ts; keep the field names identical.

export const PLATFORM_IDS = ['LINKEDIN', 'TELEGRAM', 'DISCORD', 'FACEBOOK', 'INSTAGRAM', 'X'] as const;
export type PlatformId = typeof PLATFORM_IDS[number];

export function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === 'string' && (PLATFORM_IDS as readonly string[]).includes(value);
}

export type MediaType = 'NONE' | 'IMAGE' | 'VIDEO' | 'DOCUMENT';
export const MEDIA_TYPES: readonly MediaType[] = ['NONE', 'IMAGE', 'VIDEO', 'DOCUMENT'];

export interface Capabilities {
  maxChars: number;
  supportsImage: boolean;
  supportsVideo: boolean;
  requiresMedia: boolean;
  aspectRatios: string[];
  maxVideoMb: number;
  maxImageMb: number;
  linkPreview: boolean;
  /** Text limit when an image/video is attached (Telegram captions: 1024). */
  maxCharsWithMedia?: number;
  /** Every URL counts as this many characters (X: 23). */
  urlCharCount?: number;
  /** The only image file types this platform documents, when it is picky (Instagram: JPG). */
  imageFormats?: string[];
  /** PDF "carousel" documents (LinkedIn only). */
  supportsDocument?: boolean;
  /** The platform downloads media from a public URL (Instagram), so PUBLIC_BASE_URL must be set. */
  requiresPublicMedia?: boolean;
}

export interface CredentialField { key: string; label: string; secret: boolean; help: string }

export interface PublishInput {
  text: string;
  title?: string;
  mediaType: MediaType;
  /** Absolute path of an uploaded image/PDF on this server. */
  imagePath?: string;
  /** Every picture of a post with several, in order (imagePath is the first). Unset for one image. */
  imagePaths?: string[];
  /** Absolute path of an uploaded video on this server. */
  videoPath?: string;
  /** Short-lived public URL of the media (image or video), when PUBLIC_BASE_URL is configured. */
  publicMediaUrl?: string;
  /** The same for every picture, when there are several. */
  publicMediaUrls?: string[];
  /** The original stored image URL (LinkedIn publisher reads owned uploads by URL). */
  imageUrl?: string;
  imageUrls?: string[];
  /** LinkedIn with several pictures: swipeable pages (default) or a photo grid. */
  mediaLayout?: string | null;
  /** Owner of the post (LinkedIn publisher checks upload ownership). */
  userId: string;
}

export interface PublishResult { externalId: string; url: string | null }

export type Credentials = Record<string, string>;
export type PublicConfig = Record<string, string>;

export type TestResult =
  | { ok: true; label: string; config?: PublicConfig }
  | { ok: false; field?: string; error: string };

export interface PlatformPublisher {
  id: PlatformId;
  name: string;
  capabilities: Capabilities;
  credentialFields: CredentialField[];
  test(creds: Credentials, config: PublicConfig): Promise<TestResult>;
  publish(input: PublishInput, creds: Credentials, config: PublicConfig): Promise<PublishResult>;
}

export type IssueLevel = 'error' | 'warning';
export interface ValidationIssue { level: IssueLevel; code: string; message: string }

export const TARGET_STATUSES = ['DRAFT', 'SCHEDULED', 'PROCESSING', 'PUBLISHED', 'FAILED', 'MISSED', 'CANCELLED'] as const;
export type TargetStatus = typeof TARGET_STATUSES[number];
