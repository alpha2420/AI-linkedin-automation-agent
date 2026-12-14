// LinkedIn: adapter over the existing OAuth publisher (services/publisher.ts). Credentials come
// from the user's LinkedIn OAuth connection, not from a PlatformConnection row.

import type { Credentials, PlatformPublisher, PublishInput, PublishResult, TestResult } from '../types';
import { PlatformError } from '../http';
import type { LinkedInPublishOutcome, LinkedInPublishParams } from '../../publisher';

export type LinkedInPublishFn = (params: LinkedInPublishParams) => Promise<LinkedInPublishOutcome>;

export function createLinkedInPublisher(publishToLinkedIn: LinkedInPublishFn, isMediaError: (e: unknown) => boolean): PlatformPublisher {
  return {
    id: 'LINKEDIN',
    name: 'LinkedIn',
    capabilities: {
      maxChars: 3000, supportsImage: true, supportsVideo: false, requiresMedia: false, supportsDocument: true,
      aspectRatios: ['1.91:1', '1:1', '4:5'], maxVideoMb: 0, maxImageMb: 8, linkPreview: true,
    },
    credentialFields: [],

    async test(): Promise<TestResult> {
      return { ok: false, error: 'LinkedIn connects through "Connect LinkedIn" in Settings, not with pasted keys.' };
    },

    async publish(input: PublishInput, creds: Credentials): Promise<PublishResult> {
      if (!creds.accessToken || !creds.personId) throw new PlatformError('Please connect your LinkedIn account via OAuth first.');
      try {
        const outcome = await publishToLinkedIn({
          accessToken: creds.accessToken,
          personId: creds.personId,
          userId: input.userId,
          title: input.title || '',
          content: input.text,
          imageUrl: input.mediaType === 'IMAGE' || input.mediaType === 'DOCUMENT' ? input.imageUrl : null,
          mediaType: input.mediaType,
          ...(input.mediaType === 'IMAGE' && input.imageUrls && input.imageUrls.length > 1 ? { imageUrls: input.imageUrls, layout: input.mediaLayout === 'GRID' ? 'GRID' as const : 'SLIDES' as const } : {}),
        });
        const urn = outcome.urn;
        return { externalId: urn || `linkedin-${Date.now()}`, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : null };
      } catch (error: any) {
        if (isMediaError(error)) throw new PlatformError(error.message, false);
        throw error;
      }
    },
  };
}
