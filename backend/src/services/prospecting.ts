import prisma from '../db';
import { launchBrowser, sendMessageAtUrl } from './automation';
import { findPostReactors, scrapeProfileContent } from './linkedin/scrapers';
import { qualifyProspect } from './ai/service';
import { callGemini } from './ai/client';
import { broadcastToUser } from './websocket';
import { reserveProspect, releaseProspect } from './queueManager';
import { withAccountLock } from './accountLock';
import { withPage } from './withPage';
import {
  MAX_FOLLOWUP_ATTEMPTS, FOLLOWUP_GAVE_UP_PREFIX, FOLLOWUP_UNCONFIRMED_PREFIX,
  parseFollowUpAttempts, formatFollowUpError, followUpBackoffMs
} from './linkedin/outreachSafety';

// Prospect has no attempt/next-at columns. The attempt count is persisted inside followUpError
// ("[followup attempt n/3] …", survives restarts); the backoff time is in-memory only (resets
// on restart — at worst one earlier retry, still capped by the persisted count).
const followUpNextAt = new Map<string, number>();

// How often a discovery sweep is allowed to actually run for a given user — self-throttled off
// the most recent Prospect.discoveredAt, the same idiom autoPostToLinkedIn already uses off
// ScheduledPost.updatedAt, rather than a separate setInterval. Not user-configurable in Phase 1
// (kept as a constant, same as autopilot.ts's DAILY_CAP), since sequential profile visits are
// exactly the pattern LinkedIn's abuse detection watches for and this shouldn't be tunable down
// to something aggressive without more safeguards.
const DISCOVERY_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Discovers new prospects from reactions on the configured source post, scrapes each one's
 * profile, and gets an AI qualification verdict. Never sends anything — qualified prospects
 * wait in the Prospects review queue for human approval (see routes/prospects.ts).
 */
export async function discoverAndQualifyProspects(userId: string): Promise<{ discovered: number; qualified: number }> {
  const config = await prisma.autopilotConfig.findUnique({ where: { userId } });
  if (!config?.prospectingEnabled || !config.prospectingSourcePostUrl) {
    return { discovered: 0, qualified: 0 };
  }
  // Narrowed to a plain string here (straight-line code); config.prospectingSourcePostUrl
  // itself can't be used inside the withPage callback below — TS doesn't carry a property
  // narrowing across a closure boundary the way it does a local variable's own type.
  const sourcePostUrl = config.prospectingSourcePostUrl;

  const lastProspect = await prisma.prospect.findFirst({ where: { userId }, orderBy: { discoveredAt: 'desc' } });
  if (lastProspect && Date.now() - lastProspect.discoveredAt.getTime() < DISCOVERY_INTERVAL_MS) {
    return { discovered: 0, qualified: 0 };
  }

  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const discoveredToday = await prisma.prospect.count({ where: { userId, discoveredAt: { gte: since24h } } });
  if (discoveredToday >= config.prospectingDailyLimit) {
    console.log(`[Prospecting] Daily discovery limit reached (${discoveredToday}/${config.prospectingDailyLimit}) for user ${userId}.`);
    return { discovered: 0, qualified: 0 };
  }

  let browser: any;
  try {
    browser = await launchBrowser(userId);
  } catch (err: any) {
    console.log(`[Prospecting] Browser not available for user ${userId}: ${err.message}`);
    return { discovered: 0, qualified: 0 };
  }

  let discovered = 0;
  let qualified = 0;

  await withPage(browser, async (page) => {
    const remainingCapacity = config.prospectingDailyLimit - discoveredToday;
    const reactors = await findPostReactors(page, sourcePostUrl, Math.min(20, remainingCapacity));
    console.log(`[Prospecting] Found ${reactors.length} reactor(s) on the source post for user ${userId}.`);

    const memory = await prisma.aIMemory.findUnique({ where: { userId } });
    const memCtx = memory
      ? (Object.fromEntries(Object.entries(memory).map(([k, v]) => [k, v === null ? undefined : v])) as any)
      : {};

    for (const reactor of reactors) {
      const existing = await prisma.prospect.findUnique({
        where: { userId_linkedinUrl: { userId, linkedinUrl: reactor.linkedinUrl } }
      });
      if (existing) continue;

      // Jittered delay between profile visits — same +/-20%-style pacing already used for
      // between-prospect delays elsewhere (campaignRunner.ts, retry.ts's getRetryDelay), since
      // rapid sequential profile visits is exactly the pattern LinkedIn's abuse detection targets.
      await new Promise((r) => setTimeout(r, 3000 + Math.random() * 4000));

      let profileContent;
      try {
        profileContent = await scrapeProfileContent(page, reactor.linkedinUrl);
      } catch (e: any) {
        console.log(`[Prospecting] Failed to scrape profile ${reactor.linkedinUrl}: ${e.message}`);
        if ((e.message || '').includes('CAPTCHA')) break; // stop the whole sweep, not just this one
        continue;
      }
      if (!profileContent) continue;

      const prospect = await prisma.prospect.create({
        data: {
          userId,
          linkedinUrl: reactor.linkedinUrl,
          sourcePostUrl,
          name: reactor.name,
          headline: profileContent.headline || reactor.headline,
          currentTitle: profileContent.currentTitle,
          currentCompany: profileContent.currentCompany,
          aboutText: profileContent.aboutText
        }
      });
      discovered++;
      broadcastToUser(userId, 'prospect.discovered', { prospect });

      try {
        const verdict = await qualifyProspect(memCtx, {
          name: prospect.name || reactor.name,
          headline: prospect.headline,
          currentTitle: prospect.currentTitle,
          currentCompany: prospect.currentCompany,
          aboutText: prospect.aboutText,
          sourceContext: 'liked your LinkedIn post'
        });

        const updated = await prisma.prospect.update({
          where: { id: prospect.id },
          data: {
            qualification: verdict.isGoodLead ? 'QUALIFIED' : 'UNQUALIFIED',
            qualificationReason: verdict.reason,
            connectMessage: verdict.suggestedConnectMessage,
            status: verdict.isGoodLead ? 'QUALIFIED' : 'UNQUALIFIED'
          }
        });
        broadcastToUser(userId, 'prospect.qualified', { prospect: updated });
        if (verdict.isGoodLead) qualified++;
      } catch (e: any) {
        console.error(`[Prospecting] Qualification failed for prospect ${prospect.id}:`, e.message);
      }
    }
  });

  console.log(`[Prospecting] User ${userId}: discovered ${discovered}, qualified ${qualified}.`);
  return { discovered, qualified };
}

const MAX_PROSPECT_FOLLOWUPS_PER_TICK = 5;

/**
 * Drafts a short opening message for a prospect who just accepted the connection. Same ad-hoc
 * callGemini + plain-string-fallback shape as executor.ts's generateAiFollowUp (the campaign
 * equivalent) rather than the prompts.ts/service.ts builder pattern — this is a single simple
 * one-shot generation, not a reusable multi-caller prompt.
 */
async function generateProspectFollowUpMessage(userId: string, prospect: { name: string | null; currentTitle: string | null; currentCompany: string | null }): Promise<string> {
  const name = prospect.name || 'there';
  const memory = await prisma.aIMemory.findUnique({ where: { userId } });

  const contextPrompt = `Write a short, friendly LinkedIn follow-up message (under 500 characters STRICT LIMIT) to someone who just accepted my connection request.
Prospect: ${name}, ${prospect.currentTitle || 'a professional'} at ${prospect.currentCompany || 'their company'}.
My role: ${memory?.jobTitle || 'Founder'} at ${memory?.companyName || 'my company'}.
Value: ${memory?.companyDesc || 'Building useful products'}.
Tone: ${memory?.preferredTone || 'Friendly, professional, concise'}.
Do not ask for a meeting immediately — thank them for connecting and open a light, relevant conversation.
Return ONLY the message text, no quotes.`;

  try {
    const text = await callGemini(
      'You are an expert sales outreach assistant. Write ultra-concise, authentic LinkedIn follow-up messages.',
      contextPrompt
    );
    let result = text.trim();
    if (result.length > 495) result = result.slice(0, 490) + '...';
    return result;
  } catch (e: any) {
    console.warn('[Prospecting] Follow-up generation failed, using fallback template.', e.message);
    return `Hi ${name}, thanks for connecting! Looking forward to staying in touch.`;
  }
}

/**
 * Sends a follow-up to any prospect (across all users) whose connection was genuinely accepted
 * (per verifyProspectConnections) at least their configured delay ago. Same shape as
 * campaignRunner.ts's processFollowUps() — called from the same global 10s tick, not scoped to
 * one user, since it isn't part of the per-user autopilot sweep.
 */
export async function processProspectFollowUps() {
  try {
    const configs = await prisma.autopilotConfig.findMany({ where: { prospectingEnabled: true } });
    let sentThisTick = 0;

    for (const config of configs) {
      if (sentThisTick >= MAX_PROSPECT_FOLLOWUPS_PER_TICK) break;

      const delayCutoff = new Date(Date.now() - config.prospectingFollowUpDelayDays * 24 * 60 * 60 * 1000);
      const due = await prisma.prospect.findMany({
        where: {
          userId: config.userId,
          status: 'ACCEPTED',
          followUpSentAt: null,
          acceptedAt: { lte: delayCutoff },
          // Gave up after MAX_FOLLOWUP_ATTEMPTS failures → never revisited automatically.
          NOT: { followUpError: { startsWith: FOLLOWUP_GAVE_UP_PREFIX } }
        },
        orderBy: { acceptedAt: 'asc' },
        take: MAX_PROSPECT_FOLLOWUPS_PER_TICK - sentThisTick
      });

      for (const prospect of due) {
        if ((followUpNextAt.get(prospect.id) || 0) > Date.now()) continue;
        if (parseFollowUpAttempts(prospect.followUpError) >= MAX_FOLLOWUP_ATTEMPTS) continue;
        // Same in-memory lock the campaign connect/follow-up flow uses — IDs are globally
        // unique UUIDs, so sharing the lock set across CampaignProspect and Prospect is safe.
        if (!reserveProspect(prospect.id)) continue;
        sentThisTick++;

        try {
          // Claim before sending, not after — mirrors processFollowUps()'s own reasoning: if
          // the process crashes mid-send, this staying set (not null) is what stops the next
          // tick from sending a duplicate. A genuine failure reverts it below.
          await prisma.prospect.update({ where: { id: prospect.id }, data: { followUpSentAt: new Date() } });

          const messageText = await generateProspectFollowUpMessage(config.userId, prospect);

          let result: { sent: boolean; error?: string; sendAttempted?: boolean };
          try {
            result = await withAccountLock(config.userId, () => sendMessageAtUrl(config.userId, prospect.linkedinUrl, messageText));
          } catch (sendErr: any) {
            // sendMessageAtUrl only throws before any browser send action happens (launchBrowser/
            // newPage failing) — every failure past that point is caught internally and returned
            // as { sent: false, error } — so it's safe to fold this into the same graceful-failure
            // shape handled below. Previously uncaught here, this left followUpSentAt permanently
            // set (this prospect's follow-up silently never retried again, since the query above
            // only selects followUpSentAt: null) and aborted this whole tick's remaining
            // prospects/users via the outer catch at the top of this function.
            result = { sent: false, error: sendErr.message || 'Unknown follow-up error' };
          }

          if (result.sent) {
            const updated = await prisma.prospect.update({
              where: { id: prospect.id },
              data: { followUpMessage: messageText, followUpError: null }
            });
            console.log(`[Prospecting] Follow-up sent to ${prospect.name || prospect.linkedinUrl}.`);
            broadcastToUser(config.userId, 'prospect.updated', { prospect: updated });
          } else if ((result as any).sendAttempted) {
            // Send was clicked but delivery could not be verified: keep the claim (no automatic
            // resend → no duplicate message) and flag it for a human to check.
            await prisma.prospect.update({
              where: { id: prospect.id },
              data: { followUpMessage: messageText, followUpError: `${FOLLOWUP_UNCONFIRMED_PREFIX} ${result.error || 'delivery not verified'}` }
            });
            followUpNextAt.delete(prospect.id);
            console.warn(`[Prospecting] Follow-up for prospect ${prospect.id} was attempted but not verified — left for review.`);
          } else {
            const attempt = parseFollowUpAttempts(prospect.followUpError) + 1;
            await prisma.prospect.update({
              where: { id: prospect.id },
              data: { followUpSentAt: null, followUpError: formatFollowUpError(attempt, result.error || 'Unknown follow-up error') }
            });
            followUpNextAt.set(prospect.id, Date.now() + followUpBackoffMs(attempt));
            console.log(`[Prospecting] Follow-up attempt ${attempt}/${MAX_FOLLOWUP_ATTEMPTS} failed for prospect ${prospect.id}: ${result.error}`);
          }
        } finally {
          releaseProspect(prospect.id);
        }

        // Same human-pacing delay range as the campaign follow-up flow (campaignRunner.ts's
        // randomDelay, +/-20% jitter) applied between sends here too.
        const actualDelay = 60 * (0.8 + Math.random() * 0.4);
        await new Promise((r) => setTimeout(r, actualDelay * 1000));
      }
    }
  } catch (e) {
    console.error('[Prospecting] Failed to process prospect follow-ups:', e);
  }
}
