import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import cron from 'node-cron';
import { getPostingRules, updatePostingRules, isPostingDayAllowed, resolveUserTimezone } from '../services/autopilot';
import { campaignDayKey, dayBoundsInTimezone } from '../services/campaignRunner';
import prisma from '../db';
import { queueJob } from '../queue/queue';
import { refreshExpiringConnections } from '../services/platforms/oauth/credentialRefresh';
import { saveOwnedUpload } from '../services/uploadMedia';
import { withAccountLock, LockBusyError } from '../services/accountLock';
import { isApprovedAccountPost } from '../services/accountPublishing';
import { publicErrorMessage } from '../services/httpErrors';
import { aiRateLimit } from '../services/aiGuards';
import { detectImageType, PostImageError, POST_IMAGE_MAX_BYTES, savePostImage } from '../services/postImageUpload';
import { safeFetch } from '../services/urlSafety';
import { parseBulkIds } from '../services/postBulk';
import { ownedUploadPath } from '../services/uploadMedia';
import { parseTargetsInput, refreshPostStatus, replaceTargets, serializeTarget, TargetInputError, TARGET_INCLUDE, FINAL_TARGET_STATUSES, isPossiblyLiveFailure } from '../services/platforms/targetStore';
import { claimDueTargets, effectiveMediaType } from '../services/platforms/targetDispatcher';
import { MEDIA_TYPES, type MediaType } from '../services/platforms/types';
import { MAX_POST_IMAGES } from '../services/platforms/slides';

const router = Router();

export const VALID_POST_STATUSES = ['DRAFT', 'SCHEDULED', 'PUBLISHED', 'FAILED', 'MISSED'];
/** Statuses a post can have. PARTIAL (some platforms published, some failed) is derived from targets only. */
export const POST_STATUSES = [...VALID_POST_STATUSES, 'PROCESSING', 'PARTIAL'];

interface MediaInput { mediaType?: MediaType; videoUrl?: string | null; imageUrl?: string | null; imageUrls?: string[] }

/** mediaType / videoUrl / imageUrls from a create or update body. Returns an error message for bad input. */
async function parseMedia(body: any, userId: string): Promise<MediaInput | { error: string }> {
  const out: MediaInput = {};
  if (body.imageUrls !== undefined && body.imageUrls !== null) {
    const urls: unknown = body.imageUrls;
    if (!Array.isArray(urls) || urls.some((u) => typeof u !== 'string' || !u)) return { error: 'imageUrls must be a list of uploaded images.' };
    if (urls.length > MAX_POST_IMAGES) return { error: `A post can have up to ${MAX_POST_IMAGES} pictures.` };
    if (urls.length > 1) {
      for (const url of urls) {
        if (!(await ownedUploadPath(url, userId)) || /\.pdf(\?|$)/i.test(url)) return { error: 'Upload the pictures first (imageUrls must be your uploaded images).' };
      }
    }
    // imageUrl always repeats the first picture; a list of one is an ordinary single image.
    out.imageUrl = urls[0] ?? null;
    out.imageUrls = urls.length > 1 ? urls : [];
  } else if (body.imageUrl !== undefined) {
    // A client that only knows one image replaced or removed it: the old slides are gone.
    out.imageUrls = [];
  }
  if (body.mediaType !== undefined) {
    if (!(MEDIA_TYPES as readonly string[]).includes(body.mediaType)) return { error: `mediaType must be one of: ${MEDIA_TYPES.join(', ')}` };
    out.mediaType = body.mediaType;
  }
  if (body.videoUrl !== undefined) {
    if (body.videoUrl === null || body.videoUrl === '') out.videoUrl = null;
    else if (typeof body.videoUrl !== 'string' || !(await ownedUploadPath(body.videoUrl, userId))) return { error: 'Upload the video first (videoUrl must be one of your uploads).' };
    else out.videoUrl = body.videoUrl;
  }
  return out;
}

const withTargets = (post: any) => ({ ...post, targets: (post.targets || []).map(serializeTarget) });

// Upload one image for a post (from the editor, or created in ChatGPT/Gemini and downloaded).
router.post('/upload-image', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.status(201).json(savePostImage(req, req.userId!, req.body));
  } catch (error) {
    if (error instanceof PostImageError) return res.status(400).json({ error: error.message });
    console.error('Post image upload error:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Could not upload the image.' });
  }
});

// Read an image from a link (or Co-Pilot's draft image) so the editor can size it like an upload.
// Nothing is stored here: the browser sends the finished picture to /upload-image.
router.post('/import-image', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const url = req.body?.url;
  if (typeof url !== 'string' || url.length > 2_000 || !/^https:\/\/\S+$/i.test(url.trim())) return res.status(400).json({ error: 'Paste a full image link starting with https://' });
  try {
    const { response } = await safeFetch(url.trim(), undefined, undefined, { maxBytes: POST_IMAGE_MAX_BYTES, timeoutMs: 45_000 });
    if (!response.ok) return res.status(400).json({ error: `That link did not open (${response.status}). Download the image and upload it instead.` });
    const data = Buffer.from(await response.arrayBuffer());
    const type = detectImageType(data);
    if (!type || type === 'pdf') return res.status(400).json({ error: 'That link is not an image. Open the image itself and copy its address.' });
    return res.json({ base64: data.toString('base64'), type: type === 'jpg' ? 'image/jpeg' : `image/${type}` });
  } catch (error) {
    console.error('Import image error:', error instanceof Error ? error.message : 'unknown error');
    return res.status(400).json({ error: 'Could not read an image from that link (8 MB at most). Download it and upload it instead.' });
  }
});

// Create / Schedule a post
router.post('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { title, content, imageUrl, scheduledTime, status } = req.body; // status: DRAFT or SCHEDULED

  if (!title || !content || !scheduledTime) {
    return res.status(400).json({ error: 'title, content, and scheduledTime are required' });
  }

  // Same enum check the PUT /:id route below already enforces — without it here too, a caller
  // could create a post with an arbitrary status string that the cron job's
  // `where: { status: 'SCHEDULED' }` query never matches, silently stranding the post forever.
  if (status !== undefined && !VALID_POST_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_POST_STATUSES.join(', ')}` });
  }

  const when = new Date(scheduledTime);
  if (isNaN(when.getTime())) return res.status(400).json({ error: 'scheduledTime must be a valid date' });
  const media = await parseMedia(req.body, req.userId!);
  if ('error' in media) return res.status(400).json({ error: media.error });
  const finalStatus = status || 'SCHEDULED';
  // Destinations: as sent, or (older clients) one LinkedIn target at the post's time.
  const wantsTargets = finalStatus === 'DRAFT' || finalStatus === 'SCHEDULED';
  let targets;
  try {
    targets = wantsTargets
      ? await parseTargetsInput(req.body.targets ?? [{ platform: 'LINKEDIN', scheduledTime: when }], req.userId!, when)
      : [];
    if (wantsTargets && !targets.length) return res.status(400).json({ error: 'Choose at least one place to post.' });
  } catch (error) {
    if (error instanceof TargetInputError) return res.status(error.status).json({ error: error.message });
    throw error;
  }

  try {
    const created = await prisma.scheduledPost.create({
      data: {
        userId: req.userId!,
        title,
        content,
        imageUrl: imageUrl || null,
        scheduledTime: when,
        status: finalStatus,
        ...media,
        mediaType: media.mediaType ?? effectiveMediaType({ imageUrl: media.imageUrl || imageUrl || null, videoUrl: media.videoUrl ?? null }),
      }
    });
    if (targets.length) await replaceTargets(created.id, targets, finalStatus as 'DRAFT' | 'SCHEDULED');
    const post = withTargets(await prisma.scheduledPost.findUnique({ where: { id: created.id }, include: { targets: { include: TARGET_INCLUDE, orderBy: { createdAt: 'asc' } } } }));

    // Log action to Analytics
    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'post_scheduled',
        details: JSON.stringify({ title, scheduledTime })
      }
    });

    return res.status(201).json(post);
  } catch (error) {
    console.error('Schedule post error:', error);
    return res.status(500).json({ error: 'Failed to schedule post' });
  }
});

// Get scheduled and draft posts. Optional ?limit=&offset= — omitted entirely (the default,
// and what the current frontend does today), this returns every post exactly as before; this
// is purely additive so existing callers expecting a plain array back aren't broken.
router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const offset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;

    const posts = await prisma.scheduledPost.findMany({
      where: { userId: req.userId, linkedInAccountId: null },
      orderBy: { scheduledTime: 'asc' },
      include: { targets: { include: TARGET_INCLUDE, orderBy: { createdAt: 'asc' } } },
      ...(limit !== undefined && !isNaN(limit) ? { take: limit } : {}),
      ...(offset !== undefined && !isNaN(offset) ? { skip: offset } : {})
    });
    return res.json(posts.map(withTargets));
  } catch (error) {
    console.error('Fetch scheduled posts error:', error);
    return res.status(500).json({ error: 'Failed to fetch scheduled posts' });
  }
});

// Update a post
router.put('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { title, content, imageUrl, scheduledTime, status } = req.body;

  if (status !== undefined && !VALID_POST_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_POST_STATUSES.join(', ')}` });
  }

  try {
    const existing = await prisma.scheduledPost.findFirst({ where: { id, userId: req.userId, linkedInAccountId: null }, include: { targets: true } });
    if (!existing) {
      return res.status(404).json({ error: 'Post not found' });
    }
    const when = scheduledTime ? new Date(scheduledTime) : undefined;
    if (when && isNaN(when.getTime())) return res.status(400).json({ error: 'scheduledTime must be a valid date' });
    const media = await parseMedia(req.body, req.userId!);
    if ('error' in media) return res.status(400).json({ error: media.error });

    let targets;
    if (req.body.targets !== undefined) {
      try {
        targets = await parseTargetsInput(req.body.targets, req.userId!, when || existing.scheduledTime);
        if (!targets.length) return res.status(400).json({ error: 'Choose at least one place to post.' });
      } catch (error) {
        if (error instanceof TargetInputError) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    }
    if (targets && !existing.targets.length && ['PUBLISHED', 'PROCESSING', 'PARTIAL'].includes(existing.status)) {
      // A legacy post that already went out on LinkedIn: adding destinations could post it twice.
      return res.status(409).json({ error: 'This post was already published. Create a new post to share it elsewhere.' });
    }
    const hasTargets = existing.targets.length > 0 || !!targets;

    await prisma.scheduledPost.update({
      where: { id },
      data: {
        title,
        content,
        imageUrl,
        scheduledTime: when,
        ...media,
        // With destinations the post status is derived from them, never set directly.
        ...(hasTargets ? {} : { status })
      }
    });

    if (targets) {
      const nextStatus = status === 'SCHEDULED' || status === 'DRAFT' ? status : (existing.status === 'DRAFT' ? 'DRAFT' : 'SCHEDULED');
      try {
        await replaceTargets(id, targets, nextStatus);
      } catch (error) {
        if (error instanceof TargetInputError) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    } else if (existing.targets.length && (status === 'SCHEDULED' || status === 'DRAFT' || when)) {
      // Older clients (no targets array): apply the new status/time to every unsent destination.
      const resettable = existing.targets.filter((t) => !isPossiblyLiveFailure(t)).map((t) => t.id);
      await prisma.postTarget.updateMany({
        where: { postId: id, id: { in: resettable }, status: { notIn: [...FINAL_TARGET_STATUSES, 'CANCELLED'] }, externalId: null },
        data: {
          ...(status === 'SCHEDULED' || status === 'DRAFT' ? { status, attempts: 0, nextAttemptAt: null, lastError: null } : {}),
          ...(when ? { scheduledTime: when } : {}),
        }
      });
      await refreshPostStatus(id);
    }
    const post = await prisma.scheduledPost.findUnique({ where: { id }, include: { targets: { include: TARGET_INCLUDE, orderBy: { createdAt: 'asc' } } } });
    return res.json(withTargets(post));
  } catch (error) {
    console.error('Update scheduled post error:', error);
    return res.status(500).json({ error: 'Failed to update post' });
  }
});

// Delete many posts at once (Drafts / All posts selection). Posts being published right now are kept.
router.post('/bulk-delete', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = parseBulkIds(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  try {
    const result = await prisma.scheduledPost.deleteMany({
      where: { id: { in: parsed.ids }, userId: req.userId, linkedInAccountId: null, status: { not: 'PROCESSING' } }
    });
    return res.json({ deleted: result.count, skipped: parsed.ids.length - result.count });
  } catch (error) {
    console.error('Bulk delete posts error:', error);
    return res.status(500).json({ error: 'Failed to delete the posts' });
  }
});

// Delete a post
router.delete('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  try {
    const existing = await prisma.scheduledPost.findFirst({ where: { id, userId: req.userId, linkedInAccountId: null } });
    if (!existing) {
      return res.status(404).json({ error: 'Post not found' });
    }

    await prisma.scheduledPost.delete({ where: { id } });
    return res.json({ success: true });
  } catch (error) {
    console.error('Delete scheduled post error:', error);
    return res.status(500).json({ error: 'Failed to delete post' });
  }
});

// Get post scheduler configuration
// Read views, reactions, comments and reposts of recent posts back from LinkedIn (read-only).
router.post('/stats/refresh', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const open = await prisma.job.findFirst({
      where: { type: 'SYNC_POST_STATS', status: { in: ['PENDING', 'PROCESSING'] }, userId: req.userId },
      select: { id: true },
    });
    if (open) return res.json({ jobId: open.id, alreadyRunning: true });
    const job = await queueJob('SYNC_POST_STATS', { userId: req.userId }, req.userId);
    return res.json({ jobId: job.id });
  } catch (error: any) {
    console.error('Post stats queue error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Could not start reading post numbers.' });
  }
});

router.get('/config', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await getPostingRules(req.userId!));
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to fetch scheduler config' });
  }
});

// Update post scheduler configuration
router.post('/config', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { postsPerDay, postingFrequency, allowedWeekDays, allowedMonthDay } = req.body;
  try {
    const updated = await updatePostingRules(req.userId!, {
      postsPerDay: postsPerDay !== undefined ? Number(postsPerDay) : 3,
      postingFrequency: postingFrequency || 'daily',
      allowedWeekDays: allowedWeekDays !== undefined ? String(allowedWeekDays) : undefined,
      allowedMonthDay: allowedMonthDay !== undefined ? Number(allowedMonthDay) : undefined
    });
    return res.json(updated);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to save scheduler config' });
  }
});

// Upload PDF, extract + schedule-compute posts, but don't persist yet — returns a draft for review
// Upload validation. The JSON body limit for this route (raised above the global default, and
// only after authentication) is set in server.ts; these bound what is inside it.
export const PDF_UPLOAD_MAX_IMAGES = 100;
const PDF_USER_FACING_ERRORS = [
  'Failed to parse PDF binary content. Make sure it is a valid PDF document.',
  'The PDF document appears to be empty or contains no extractable text.',
  'No posts could be extracted from the PDF.',
  'AI failed to structure the PDF content into valid JSON posts.'
];

router.post('/upload-pdf/preview', authenticateToken, aiRateLimit(), async (req: AuthenticatedRequest, res: Response) => {
  const { pdfBase64, images, startDateTime } = req.body; // images: Array<{ filename: string, base64: string }>
  if (!pdfBase64 || typeof pdfBase64 !== 'string') {
    return res.status(400).json({ error: 'pdfBase64 is required' });
  }
  if (images !== undefined && images !== null) {
    if (!Array.isArray(images) || images.length > PDF_UPLOAD_MAX_IMAGES) {
      return res.status(400).json({ error: `images must be an array of at most ${PDF_UPLOAD_MAX_IMAGES} files` });
    }
    for (const img of images) {
      if (!img || typeof img !== 'object' || typeof img.filename !== 'string' || typeof img.base64 !== 'string' || img.filename.length > 255) {
        return res.status(400).json({ error: 'Each image needs a filename (at most 255 characters) and base64 data' });
      }
    }
  }
  const startDate = startDateTime ? new Date(startDateTime) : null;
  if (!startDate || isNaN(startDate.getTime())) {
    return res.status(400).json({ error: 'A valid startDateTime is required' });
  }

  try {
    const pdfBuffer = Buffer.from(pdfBase64, 'base64');

    // Extract posts FIRST, before touching any image files — the actual post count is what
    // determines how many of the uploaded images can ever be used. Writing every uploaded
    // image to disk up front (the old order) meant any extras beyond the post count were
    // permanently orphaned there, unreferenced by anything.
    const { extractPostsFromPdf, buildDraftPosts } = require('../services/pdfParser');
    const extracted = await extractPostsFromPdf(pdfBuffer);

    // Save only as many media files (images OR carousel PDFs) as there are posts.
    const mediaItems: Array<{ url: string; mediaType: 'image' | 'document' }> = [];
    if (images && Array.isArray(images)) {
      for (const img of images.slice(0, extracted.posts.length)) {
        if (img.base64 && img.filename) {
          const imgBuffer = Buffer.from(img.base64, 'base64');
          // Clean filename and make unique
          const cleanName = img.filename.replace(/[^a-zA-Z0-9.-]/g, '_');
          const uniqueName = `${Date.now()}_${Math.random().toString(36).substring(2, 7)}_${cleanName}`;
          const uploadUrl = saveOwnedUpload(req.userId!, uniqueName, imgBuffer);

          const proxyPrefix = (req as any).proxyPrefix || '';
          const protocol = proxyPrefix ? 'https' : req.protocol;
          const publicUrl = `${protocol}://${req.get('host')}${proxyPrefix}${uploadUrl}`;

          // Detect whether this is a carousel PDF or a regular image so the
          // publisher can later pick the correct LinkedIn upload recipe.
          const isPdf = img.filename.toLowerCase().endsWith('.pdf');
          mediaItems.push({ url: publicUrl, mediaType: isPdf ? 'document' : 'image' });
        }
      }
    }

    const draft = buildDraftPosts(extracted, mediaItems, startDate);

    return res.json({ success: true, posts: draft });
  } catch (error: any) {
    console.error('PDF preview error:', error?.message || 'unknown error');
    const message = publicErrorMessage(error, 'Failed to extract posts from PDF', PDF_USER_FACING_ERRORS);
    return res.status(message === 'Failed to extract posts from PDF' ? 500 : 422).json({ error: message });
  }
});

// Commit a (possibly user-edited) draft returned by /upload-pdf/preview as scheduled posts
router.post('/upload-pdf/confirm', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { posts } = req.body; // Array<{ title, content, imageUrl?, scheduledTime }>
  if (!Array.isArray(posts) || posts.length === 0) {
    return res.status(400).json({ error: 'posts must be a non-empty array' });
  }
  if (posts.length > 500) {
    return res.status(400).json({ error: 'You can schedule at most 500 posts at a time' });
  }
  for (const post of posts) {
    if (!post || !post.title || !post.content || !post.scheduledTime) {
      return res.status(400).json({ error: 'Each post requires title, content, and scheduledTime' });
    }
  }

  try {
    const { commitScheduledPosts } = require('../services/pdfParser');
    const count = await commitScheduledPosts(req.userId!, posts);

    return res.json({ success: true, count, message: `Successfully scheduled ${count} posts!` });
  } catch (error: any) {
    console.error('PDF confirm/schedule error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to schedule posts' });
  }
});

function validTimezone(timezone: string | null | undefined): string {
  try {
    if (timezone) {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
      return timezone;
    }
  } catch { /* fall through */ }
  return 'UTC';
}

type PublishFn = (postId: string, userId: string) => Promise<unknown>;

// node-cron fires every minute whether or not the previous run finished; media uploads can take
// longer than that. One run at a time per process, plus an atomic SCHEDULED -> PROCESSING claim
// per post, keeps a post from being published twice.
let schedulerRunning = false;

export async function runScheduledPublishing(publishPost: PublishFn, now: Date = new Date()): Promise<void> {
  if (schedulerRunning) {
    console.log('[Scheduler] Previous publishing run is still in progress; skipping this minute.');
    return;
  }
  schedulerRunning = true;
  try {
    const pendingPosts = await prisma.scheduledPost.findMany({
      where: {
        status: 'SCHEDULED',
        scheduledTime: {
          lte: now
        },
        // Posts with per-platform targets are published by the target dispatcher instead.
        OR: [{ linkedInAccountId: { not: null } }, { targets: { none: {} } }]
      },
      include: {
        linkedInAccount: { select: { id: true, status: true, companyWorkspaceActive: true, timezone: true } }
      }
    });

    if (pendingPosts.length === 0) return;
    console.log(`[Scheduler] Found ${pendingPosts.length} posts due for publication.`);

    const userTimezoneCache = new Map<string, string>();
    const rulesCache = new Map<string, { postsPerDay: number; postingFrequency: string; allowedWeekDays: string; allowedMonthDay: number }>();
    const publishedTodayCache = new Map<string, number>();
    const accountRulesCache = new Map<string, { postsPerDay: number; postingFrequency: string; allowedWeekDays: string; allowedMonthDay: number }>();

    // "Today" is the account's (or, for the personal calendar, the user's) local day — not
    // the server's. Counts use publishedAt, falling back to updatedAt for older rows.
    const publishedInDay = (start: Date, end: Date) => ({
      status: 'PUBLISHED',
      OR: [
        { publishedAt: { gte: start, lt: end } },
        { publishedAt: null, updatedAt: { gte: start, lt: end } }
      ]
    });
    const claim = async (postId: string) => (await prisma.scheduledPost.updateMany({
      where: { id: postId, status: 'SCHEDULED' },
      data: { status: 'PROCESSING', publishAttempts: { increment: 1 }, lastError: null }
    })).count === 1;

    for (const post of pendingPosts) {
      let claimed = false;
      try {
        let timezone: string;
        if (post.linkedInAccountId) {
          timezone = validTimezone(post.linkedInAccount?.timezone);
        } else {
          if (!userTimezoneCache.has(post.userId)) userTimezoneCache.set(post.userId, await resolveUserTimezone(post.userId));
          timezone = userTimezoneCache.get(post.userId)!;
        }
        const { start, end } = dayBoundsInTimezone(now, timezone);

        if (campaignDayKey(post.scheduledTime, timezone) !== campaignDayKey(now, timezone)) {
          console.log(`[Scheduler] Post "${post.title}" missed — scheduled for ${post.scheduledTime.toDateString()}, which has passed.`);
          await prisma.scheduledPost.updateMany({
            where: { id: post.id, status: 'SCHEDULED' },
            data: { status: 'MISSED' }
          });
          continue;
        }

        // Account-workspace posts have their own publishing rules and counters. Legacy
        // user calendar posts retain the existing user-level behavior below.
        if (post.linkedInAccountId) {
          const account = post.linkedInAccount;
          if (!account || account.status === 'ARCHIVED') {
            await prisma.scheduledPost.updateMany({ where: { id: post.id, status: 'SCHEDULED' }, data: { status: 'FAILED' } });
            console.error(`[Scheduler] Cannot publish "${post.title}" because its managed account is archived or unavailable.`);
            continue;
          }
          // Manual Company mode reserves this browser/account for a human. Leave the post
          // scheduled and retry when the workspace is closed instead of racing the user.
          if (account.companyWorkspaceActive) {
            console.log(`[Scheduler] Deferring "${post.title}" while its account is in manual Company mode.`);
            continue;
          }
          if (!isApprovedAccountPost(post.reviewStatus)) {
            console.log(`[Scheduler] Deferring "${post.title}" until it has been approved.`);
            continue;
          }
          if (!accountRulesCache.has(post.linkedInAccountId)) {
            const config = await prisma.accountPublishingConfig.upsert({ where: { accountId: post.linkedInAccountId }, create: { accountId: post.linkedInAccountId }, update: {} });
            accountRulesCache.set(post.linkedInAccountId, config);
          }
          const rules = accountRulesCache.get(post.linkedInAccountId)!;
          if (!isPostingDayAllowed(rules.postingFrequency, now, rules.allowedWeekDays, rules.allowedMonthDay, timezone)) continue;

          const accountCacheKey = `account:${post.linkedInAccountId}`;
          if (!publishedTodayCache.has(accountCacheKey)) {
            publishedTodayCache.set(accountCacheKey, await prisma.scheduledPost.count({
              where: { linkedInAccountId: post.linkedInAccountId, ...publishedInDay(start, end) }
            }));
          }
          const publishedToday = publishedTodayCache.get(accountCacheKey)!;
          if (publishedToday >= rules.postsPerDay) continue;

          if (!await claim(post.id)) continue; // Another run or an admin publish got it first.
          claimed = true;
          try {
            await withAccountLock(account.id, () => publishPost(post.id, post.userId));
          } catch (lockErr) {
            if (lockErr instanceof LockBusyError) {
              // Nothing was published; release the claim and try again next minute.
              await prisma.scheduledPost.updateMany({ where: { id: post.id, status: 'PROCESSING' }, data: { status: 'SCHEDULED' } });
              continue;
            }
            throw lockErr;
          }
          publishedTodayCache.set(accountCacheKey, publishedToday + 1);
          continue;
        }

        if (!rulesCache.has(post.userId)) {
          rulesCache.set(post.userId, await getPostingRules(post.userId));
        }
        const rules = rulesCache.get(post.userId)!;

        if (!isPostingDayAllowed(rules.postingFrequency, now, rules.allowedWeekDays, rules.allowedMonthDay, timezone)) {
          console.log(`[Scheduler] Skipping post "${post.title}" — ${rules.postingFrequency} frequency doesn't allow posting today.`);
          continue;
        }

        if (!publishedTodayCache.has(post.userId)) {
          publishedTodayCache.set(post.userId, await prisma.scheduledPost.count({
            where: { userId: post.userId, ...publishedInDay(start, end) }
          }));
        }
        const publishedToday = publishedTodayCache.get(post.userId)!;

        if (publishedToday >= rules.postsPerDay) {
          console.log(`[Scheduler] Skipping post "${post.title}" — daily limit of ${rules.postsPerDay} already reached.`);
          continue;
        }

        if (!await claim(post.id)) continue;
        claimed = true;
        console.log(`[Scheduler] Triggering publication for post: "${post.title}"`);
        await publishPost(post.id, post.userId);
        publishedTodayCache.set(post.userId, publishedToday + 1);
        console.log(`[Scheduler] Published post successfully: "${post.title}"`);
      } catch (err: any) {
        console.error(`[Scheduler] Failed to publish post "${post.title}":`, err.message);
        // Mark as FAILED so it doesn't loop infinitely — but never over a recorded publish.
        await prisma.scheduledPost.updateMany({
          where: { id: post.id, status: { in: claimed ? ['SCHEDULED', 'PROCESSING'] : ['SCHEDULED'] } },
          data: { status: 'FAILED', lastError: err.message || String(err) }
        }).catch(() => {});
      }
    }
  } catch (error) {
    console.error('[Scheduler] Error running background publisher cron:', error);
  } finally {
    schedulerRunning = false;
  }
}

// Node-cron background task: Runs every minute to find and publish pending posts
export function initSchedulerCron() {
  const { publishPost } = require('../services/publisher');
  // Cron expression: '* * * * *' runs every minute
  cron.schedule('* * * * *', () => runScheduledPublishing(publishPost));
  // Multi-platform targets: claim the due ones and hand them to the worker.
  cron.schedule('* * * * *', () => {
    claimDueTargets().catch((error) => console.error('[Scheduler] Target dispatch failed:', error?.message || error));
  });
  // Renew Instagram sign-ins nearing their 60-day expiry, so posting never stops silently.
  cron.schedule('17 */6 * * *', () => {
    refreshExpiringConnections().catch((error) => console.error('[Scheduler] Token refresh sweep failed:', error?.message || error));
  });
}

export default router;
