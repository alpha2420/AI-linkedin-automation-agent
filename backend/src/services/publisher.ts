import prisma from '../db';
import { safeFetch } from './urlSafety';
import { readOwnedUpload, uploadUrlPath } from './uploadMedia';
import { persistWithRetry } from './persistOutcome';
import { slidesPdf } from './platforms/slides';

// LinkedIn's newer /rest/ API surface requires an explicit Linkedin-Version header on every
// call, unlike the legacy /v2/ endpoint this file still uses for text-only posts. LinkedIn
// versions expire on a rolling schedule, so keep an environment override for a future API
// migration while defaulting to the currently supported release.
const LINKEDIN_API_VERSION = process.env.LINKEDIN_API_VERSION || '202609';

const LINKEDIN_IMAGE_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif']);
const MEDIA_PROCESSING_TIMEOUT_MS = 60_000;
const MEDIA_PROCESSING_POLL_MS = 1_500;

export type LinkedInMediaType = 'image' | 'document';

export function normalizeLinkedInImageContentType(contentType: string | null): string {
  const normalized = (contentType || '').split(';', 1)[0].trim().toLowerCase();
  const canonical = normalized === 'image/jpg' ? 'image/jpeg' : normalized;
  if (!LINKEDIN_IMAGE_CONTENT_TYPES.has(canonical)) {
    throw new Error('The selected visual must be a JPG, PNG, or GIF image before LinkedIn can publish it.');
  }
  return canonical;
}

/**
 * The Posts API reads `commentary` as "little text": ( ) [ ] { } < > | @ # * _ ~ \ are markup and
 * must be escaped, or LinkedIn cuts the post at the first one. A hashtag is written plainly
 * (#word), so only its # stays as it is. (Text-only posts use another endpoint, with plain text.)
 */
export function linkedInCommentary(text: string): string {
  return text.replace(/[\\|{}@[\]()<>#*_~]/g, (found, at: number) =>
    (found === '#' && isHashtagStart(text, at) ? found : `\\${found}`));
}

function isHashtagStart(text: string, at: number): boolean {
  return !/[\p{L}\p{N}_&/#]$/u.test(text.slice(Math.max(0, at - 2), at)) && /^#[\p{N}_]*\p{L}/u.test(text.slice(at, at + 200));
}

export function buildMediaPostBody(
  mediaUrn: string,
  mediaType: LinkedInMediaType,
  title: string,
  content: string,
  personId: string
) {
  // LinkedIn represents image accessibility text as `altText`. `title` is retained for
  // document media, where it is displayed as the document title in the feed.
  const media = mediaType === 'image'
    ? { id: mediaUrn, altText: title.slice(0, 120) }
    : { id: mediaUrn, title };
  return postBody({ media }, content, personId);
}

/** A post with 2-20 pictures, shown as a photo grid. */
export function buildMultiImagePostBody(imageUrns: string[], altText: string, content: string, personId: string) {
  return postBody({ multiImage: { images: imageUrns.map((id, i) => ({ id, altText: `${altText} (${i + 1} of ${imageUrns.length})` })) } }, content, personId);
}

function postBody(media: Record<string, unknown>, content: string, personId: string) {
  return {
    author: `urn:li:person:${personId}`,
    commentary: linkedInCommentary(content),
    visibility: 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: []
    },
    content: media,
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false
  };
}

async function waitForMediaAvailable(mediaType: LinkedInMediaType, mediaUrn: string, accessToken: string): Promise<void> {
  const startedAt = Date.now();
  const endpoint = `https://api.linkedin.com/rest/${mediaType === 'image' ? 'images' : 'documents'}/${encodeURIComponent(mediaUrn)}`;

  while (Date.now() - startedAt < MEDIA_PROCESSING_TIMEOUT_MS) {
    const statusResponse = await fetch(endpoint, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'X-Restli-Protocol-Version': '2.0.0',
        'Linkedin-Version': LINKEDIN_API_VERSION
      }
    });

    if (statusResponse.ok) {
      const statusData = await statusResponse.json() as any;
      if (statusData.status === 'AVAILABLE') return;
      if (statusData.status === 'PROCESSING_FAILED') {
        throw new Error(`LinkedIn could not process the uploaded ${mediaType}. Please use a valid file and retry.`);
      }
    } else if (statusResponse.status >= 400 && statusResponse.status < 500) {
      const errorText = await statusResponse.text();
      throw new Error(`LinkedIn could not verify the uploaded ${mediaType} (${statusResponse.status}): ${errorText}`);
    }

    await new Promise(resolve => setTimeout(resolve, MEDIA_PROCESSING_POLL_MS));
  }

  throw new Error(`LinkedIn did not finish processing the ${mediaType} within ${MEDIA_PROCESSING_TIMEOUT_MS / 1000} seconds.`);
}

/**
 * Registers and uploads a binary image to LinkedIn via the current Images API (/rest/images).
 * Previously used the legacy Assets API (/v2/assets?action=registerUpload, feedshare-image
 * recipe) — that's exactly the same API LinkedIn already retired for documents on 2026-08-14
 * (see uploadLinkedInDocument below), rejecting uploads with a 403 while leaving the rest of
 * the post-publish flow to quietly fall back to text-only, so nothing crashed and nothing in
 * the UI ever said "the image failed." Reported symptom a month later (2026-09-16, only text
 * going out, images silently dropped) is the identical failure shape, now hitting images too —
 * LinkedIn rolling the same deprecation forward. Migrated to the same /rest/ surface documents
 * already use, matching LinkedIn's current documented Images API.
 */
async function uploadLinkedInImage(imageUrl: string, accessToken: string, personId: string, userId: string): Promise<string> {
  console.log(`[LinkedIn Publisher] Initializing image upload on LinkedIn for: ${imageUrl}`);

  const initResponse = await fetch('https://api.linkedin.com/rest/images?action=initializeUpload', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
      'Linkedin-Version': LINKEDIN_API_VERSION
    },
    body: JSON.stringify({ initializeUploadRequest: { owner: `urn:li:person:${personId}` } })
  });

  if (!initResponse.ok) {
    const errorText = await initResponse.text();
    throw new Error(`LinkedIn Image Initialize Error (${initResponse.status}): ${errorText}`);
  }

  const initData = await initResponse.json() as any;
  const uploadUrl = initData.value?.uploadUrl;
  const imageUrn = initData.value?.image;

  if (!uploadUrl || !imageUrn) {
    throw new Error(`Failed to retrieve upload URL or Image URN from LinkedIn. Response: ${JSON.stringify(initData)}`);
  }

  console.log(`[LinkedIn Publisher] Uploading image binary to: ${uploadUrl}`);

  const localImage = uploadUrlPath(imageUrl);
  const imgRes = localImage ? null : (await safeFetch(imageUrl)).response;
  if (imgRes && !imgRes.ok) throw new Error(`Failed to fetch the image binary (${imgRes.status}).`);
  const imageContentType = normalizeLinkedInImageContentType(
    localImage
      ? localImage.filename.toLowerCase().endsWith('.png') ? 'image/png' : localImage.filename.toLowerCase().endsWith('.gif') ? 'image/gif' : 'image/jpeg'
      : imgRes!.headers.get('content-type')
  );
  const imgBuffer = localImage
    ? await readOwnedUpload(imageUrl, userId)
    : Buffer.from(await imgRes!.arrayBuffer());
  if (!imgBuffer) throw new Error('This media file does not belong to this account.');
  if (imgBuffer.byteLength === 0) {
    throw new Error('The image file was empty. Generate a new visual and try again.');
  }

  const uploadResponse = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      // Use the source image's verified content type rather than assuming JPEG — a mismatch
      // (for example a PNG advertised as JPEG) can make LinkedIn reject or corrupt the upload.
      'Content-Type': imageContentType
    },
    body: Uint8Array.from(imgBuffer)
  });

  if (!uploadResponse.ok) {
    const errorText = await uploadResponse.text();
    throw new Error(`LinkedIn Image Binary Upload Error (${uploadResponse.status}): ${errorText}`);
  }

  await waitForMediaAvailable('image', imageUrn, accessToken);
  console.log(`[LinkedIn Publisher] Image upload completed and processed. Asset: ${imageUrn}`);
  return imageUrn;
}

async function readDocument(documentUrl: string, userId: string): Promise<Buffer | null> {
  if (uploadUrlPath(documentUrl)) return readOwnedUpload(documentUrl, userId);
  const { response } = await safeFetch(documentUrl);
  if (!response.ok) throw new Error(`Failed to fetch PDF binary from source URL: ${documentUrl}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Registers and uploads a PDF document to LinkedIn via the Documents API. Confirmed live
 * (2026-08-14) that the OLD Assets API used for images (feedshare-document digitalmediaRecipe)
 * is functionally retired for documents specifically — LinkedIn rejects it with a 403
 * ACCESS_DENIED naming "recipes/serviceRelationships", even though the same Assets API endpoint
 * still works fine for feedshare-image. This uses LinkedIn's current, documented Documents API
 * instead (/rest/documents), which is a genuinely different endpoint/response shape than the
 * Assets API — not a tweak of the same request.
 */
async function uploadLinkedInDocument(source: string | Buffer, accessToken: string, personId: string, userId: string): Promise<string> {
  console.log(`[LinkedIn Publisher] Initializing document upload on LinkedIn for: ${typeof source === 'string' ? source : 'picture slides'}`);

  const initRestHeaders = {
    'Authorization': `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'X-Restli-Protocol-Version': '2.0.0',
    'Linkedin-Version': LINKEDIN_API_VERSION
  };

  const initResponse = await fetch('https://api.linkedin.com/rest/documents?action=initializeUpload', {
    method: 'POST',
    headers: initRestHeaders,
    body: JSON.stringify({ initializeUploadRequest: { owner: `urn:li:person:${personId}` } })
  });

  if (!initResponse.ok) {
    const errorText = await initResponse.text();
    throw new Error(`LinkedIn Document Initialize Error (${initResponse.status}): ${errorText}`);
  }

  const initData = await initResponse.json() as any;
  const uploadUrl = initData.value?.uploadUrl;
  const documentUrn = initData.value?.document;

  if (!uploadUrl || !documentUrn) {
    throw new Error(`Failed to retrieve upload URL or Document URN from LinkedIn. Response: ${JSON.stringify(initData)}`);
  }

  console.log(`[LinkedIn Publisher] Uploading PDF binary to: ${uploadUrl}`);

  const docBuffer = typeof source === 'string' ? await readDocument(source, userId) : source;
  if (!docBuffer) throw new Error('This media file does not belong to this account.');

  const uploadResponse = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/pdf' },
    body: Uint8Array.from(docBuffer)
  });

  if (!uploadResponse.ok) {
    const errorText = await uploadResponse.text();
    throw new Error(`LinkedIn Document Binary Upload Error (${uploadResponse.status}): ${errorText}`);
  }

  // LinkedIn processes uploaded documents asynchronously. Do not create a post until it is
  // available, otherwise the attachment may be missing even when the text is published.
  await waitForMediaAvailable('document', documentUrn, accessToken);
  console.log(`[LinkedIn Publisher] Document upload completed and processed. Document: ${documentUrn}`);
  return documentUrn;
}

/**
 * Creates the actual LinkedIn post for a single uploaded media asset — image or document — via
 * the current Posts API (/rest/posts). Both share the exact same request shape (a `content.media`
 * object referencing the uploaded asset's own URN, whichever kind it is), a fundamentally
 * different shape than the legacy /v2/ugcPosts call used for the text-only fallback below (no
 * shareMediaCategory, no specificContent wrapper, no media array) — so one function serves both
 * media kinds, rather than either duplicating this or branching on media type internally.
 */
async function createMediaPost(body: ReturnType<typeof postBody>, accessToken: string): Promise<string | null> {
  const response = await fetch('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
      'Linkedin-Version': LINKEDIN_API_VERSION
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`LinkedIn Media Post Error (${response.status}): ${errorText}`);
  }

  console.log('[LinkedIn Publisher] Media post created successfully.');
  return response.headers.get('x-restli-id');
}

/**
 * Records a publish that already happened on LinkedIn. Never throws: a failure here must not
 * reach a caller that would mark the post FAILED and publish it a second time.
 */
export async function recordPublished(postId: string, userId: string, details: Record<string, unknown>): Promise<void> {
  try {
    await persistWithRetry(
      () => prisma.scheduledPost.update({ where: { id: postId }, data: { status: 'PUBLISHED', publishedAt: new Date(), lastError: null } }),
      { context: `ScheduledPost ${postId} marked PUBLISHED after a successful LinkedIn publish` }
    );
  } catch {
    // persistWithRetry already logged a RECONCILIATION NEEDED line.
  }
  try {
    await prisma.analyticsLog.create({ data: { userId, actionType: 'post_published', details: JSON.stringify(details) } });
  } catch (err: any) {
    console.error(`[LinkedIn Publisher] Post ${postId} was published, but its analytics entry could not be saved:`, err?.message || err);
  }
}

/** A selected image/PDF could not be attached. The post was NOT published (never text-only). */
export class LinkedInMediaError extends Error {}

/** 'image' | 'document' for a post's attachment, from the stored mediaType or the file extension. */
export function linkedInMediaKind(mediaType: string | null | undefined, imageUrl: string): LinkedInMediaType {
  const kind = (mediaType || '').toUpperCase();
  if (kind === 'DOCUMENT') return 'document';
  if (kind === 'IMAGE') return 'image';
  return imageUrl.toLowerCase().split('?')[0].endsWith('.pdf') ? 'document' : 'image';
}

export interface LinkedInPublishParams {
  accessToken: string;
  personId: string;
  userId: string;
  title: string;
  content: string;
  imageUrl?: string | null;
  mediaType?: string | null;
  /** Several pictures, in order (two or more). */
  imageUrls?: string[];
  /** How to show them: swipeable pages, or a photo grid. */
  layout?: 'SLIDES' | 'GRID';
}

export interface LinkedInPublishOutcome {
  /** urn:li:share/ugcPost id of the new post when LinkedIn returned one. */
  urn: string | null;
  mediaCategory: 'NONE' | 'IMAGE' | 'NATIVE_DOCUMENT';
}

/** Several pictures in one post: swipeable pages when asked for (and possible), else a photo grid. */
async function publishPictures(p: LinkedInPublishParams, imageUrls: string[]): Promise<LinkedInPublishOutcome> {
  // LinkedIn shows this to readers (document title, picture description), so it comes from the
  // post itself and never from the private title.
  const label = (p.content.trim().split('\n')[0] || 'Slides').slice(0, 90);
  if (p.layout !== 'GRID') {
    const pages = await Promise.all(imageUrls.map((url) => readOwnedUpload(url, p.userId)));
    if (pages.some((page) => !page)) throw new Error('This media file does not belong to this account.');
    const pdf = slidesPdf(pages as Buffer[]);
    if (pdf) {
      const urn = await uploadLinkedInDocument(pdf, p.accessToken, p.personId, p.userId);
      return { urn: await createMediaPost(buildMediaPostBody(urn, 'document', label, p.content, p.personId), p.accessToken), mediaCategory: 'NATIVE_DOCUMENT' };
    }
  }
  const urns: string[] = [];
  for (const url of imageUrls) urns.push(await uploadLinkedInImage(url, p.accessToken, p.personId, p.userId));
  return { urn: await createMediaPost(buildMultiImagePostBody(urns, label, p.content, p.personId), p.accessToken), mediaCategory: 'IMAGE' };
}

/**
 * Creates the post on LinkedIn (uploading the image/PDF first when there is one). No database
 * writes: used by the legacy publishPost below and by the multi-platform LinkedIn adapter.
 * Throws LinkedInMediaError when an attachment fails (nothing is posted in that case).
 */
export async function publishToLinkedIn(p: LinkedInPublishParams): Promise<LinkedInPublishOutcome> {
  if (p.accessToken.startsWith('mock_')) {
    console.log(`[LinkedIn Publisher] Sandbox Mock: Publishing post "${p.title}" with image "${p.imageUrl}" to author "urn:li:person:${p.personId}"`);
    return { urn: null, mediaCategory: p.imageUrl ? (linkedInMediaKind(p.mediaType, p.imageUrl) === 'document' ? 'NATIVE_DOCUMENT' : 'IMAGE') : 'NONE' };
  }

  if (p.imageUrls && p.imageUrls.length > 1) {
    try {
      return await publishPictures(p, p.imageUrls);
    } catch (mediaErr: any) {
      throw new LinkedInMediaError(`Pictures were not published: ${mediaErr.message || String(mediaErr)}`);
    }
  }

  if (p.imageUrl) {
    // Both media kinds publish through the current LinkedIn API (rest/images or rest/documents
    // to upload, then rest/posts to attach it). A selected attachment must either be present in
    // the resulting post or leave a visible failure record; it must never fall through to a
    // text-only publish.
    const mediaType = linkedInMediaKind(p.mediaType, p.imageUrl);
    let urn: string | null;
    try {
      const mediaUrn = mediaType === 'document'
        ? await uploadLinkedInDocument(p.imageUrl, p.accessToken, p.personId, p.userId)
        : await uploadLinkedInImage(p.imageUrl, p.accessToken, p.personId, p.userId);
      const defaultTitle = mediaType === 'document' ? 'Carousel' : 'AI Generated Visual';
      urn = await createMediaPost(buildMediaPostBody(mediaUrn, mediaType, p.title || defaultTitle, p.content, p.personId), p.accessToken);
    } catch (mediaErr: any) {
      throw new LinkedInMediaError(`${mediaType === 'document' ? 'Document' : 'Image'} was not published: ${mediaErr.message || String(mediaErr)}`);
    }
    return { urn, mediaCategory: mediaType === 'document' ? 'NATIVE_DOCUMENT' : 'IMAGE' };
  }

  // Text-only publish. Media posts return above on success and throw on failure, so this path
  // can never silently remove a user-selected attachment.
  const shareBody: any = {
    author: `urn:li:person:${p.personId}`,
    lifecycleState: 'PUBLISHED',
    specificContent: {
      'com.linkedin.ugc.ShareContent': {
        shareCommentary: {
          text: p.content
        },
        shareMediaCategory: 'NONE',
      }
    },
    visibility: {
      'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC'
    }
  };

  const response = await fetch('https://api.linkedin.com/v2/ugcPosts', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${p.accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0'
    },
    body: JSON.stringify(shareBody)
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`LinkedIn UGC API Error (${response.status}): ${errorText}`);
  }
  let urn = response.headers?.get?.('x-restli-id') || null;
  if (!urn) {
    try { urn = ((await response.json()) as any)?.id || null; } catch { /* keep null */ }
  }
  return { urn, mediaCategory: 'NONE' };
}

/** Checks the user's LinkedIn OAuth connection; returns the token and person id or throws. */
export function linkedInCredentials(user: { linkedinAccessToken: string | null; linkedinId: string | null; linkedinTokenExpiry?: Date | null } | null): { accessToken: string; personId: string } {
  if (!user || !user.linkedinAccessToken || !user.linkedinId) {
    throw new Error('Please connect your LinkedIn account via OAuth first.');
  }
  if (!user.linkedinAccessToken.startsWith('mock_') && user.linkedinTokenExpiry && user.linkedinTokenExpiry < new Date()) {
    // Caught here rather than left to surface as a raw "LinkedIn UGC API Error (401): ..."
    // once the real publish call inevitably fails with an expired token.
    throw new Error('Your LinkedIn connection has expired — please reconnect your account via OAuth to keep publishing.');
  }
  return { accessToken: user.linkedinAccessToken, personId: user.linkedinId };
}

/**
 * Publishes a scheduled post to LinkedIn using OAuth credentials (legacy single-destination path:
 * managed-account posts and personal posts without per-platform targets).
 */
export async function publishPost(postId: string, userId: string): Promise<{ success: boolean; message: string }> {
  const user = await prisma.user.findUnique({
    where: { id: userId }
  });

  if (!user || !user.linkedinAccessToken || !user.linkedinId) {
    throw new Error('Please connect your LinkedIn account via OAuth first.');
  }

  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId }
  });

  if (!post) {
    throw new Error('Post not found');
  }
  if (post.userId !== userId) {
    throw new Error('Unauthorized to publish this post');
  }
  if (post.status === 'PUBLISHED') {
    // Already published — a double-click or client retry hitting this again must not post
    // the same content to LinkedIn twice.
    return { success: true, message: 'Post was already published.' };
  }
  const { accessToken, personId } = linkedInCredentials(user);

  let outcome: LinkedInPublishOutcome;
  try {
    outcome = await publishToLinkedIn({
      accessToken, personId, userId, title: post.title, content: post.content, imageUrl: post.imageUrl, mediaType: (post as any).mediaType,
    });
  } catch (error) {
    if (error instanceof LinkedInMediaError) {
      // Preserve the post as FAILED with a useful error so the user can retry after correcting
      // the source or LinkedIn connection.
      await prisma.scheduledPost.update({ where: { id: postId }, data: { status: 'FAILED', lastError: error.message } });
    }
    throw error;
  }

  // Bookkeeping happens after the post is live: a DB hiccup must not relabel it FAILED.
  const mock = accessToken.startsWith('mock_');
  await recordPublished(postId, user.id, { title: post.title, source: mock ? 'mock_oauth' : 'official_oauth', ...(mock ? { hasImage: !!post.imageUrl } : { mediaCategory: outcome.mediaCategory }) });
  return mock
    ? { success: true, message: 'Published mock post successfully (Sandbox Mode).' }
    : { success: true, message: 'Post successfully published on LinkedIn!' };
}
