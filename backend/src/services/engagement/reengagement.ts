// Re-engagement run: find conversations that went quiet, decide (rules + AI) whether the person is
// worth contacting again, and write a message for Review — or, opted in, send it. Each person has
// one ledger row (unique per thread) that carries the cooldown, so nobody is messaged twice within
// the cooldown and someone who said no is never contacted again.
// The caller holds the account lock.

import prisma from '../../db';
import type { MemoryContext } from '../ai/prompts';
import { assessReengagementFit, writeReengagementMessage } from '../ai/engagementAi';
import { defaultAccount, reengageBudget } from './budget';
import { getSettingsRow, profileReadiness } from './settings';
import { NOT_FIT_RECHECK_DAYS, isPaused, pauseEngagement } from './state';
import { addDays, formatConversation, theyDeclined, threadEligibility, type ThreadRow } from './rules';
import { EngagementBlockedError, type OpenThread, type ProfileInfo } from './linkedinEngagement';

export const REENGAGE_PER_RUN = { profiles: 15, assessments: 6, sends: 5 } as const;
export const DRAFT_FAILED_RECHECK_DAYS = 7;

export interface ReengageBrowser {
  threadList(limit: number): Promise<ThreadRow[]>;
  openThread(threadUrl: string): Promise<OpenThread>;
  profile(profileUrl: string): Promise<ProfileInfo | null>;
}

export interface SendOutcome { sent: boolean; cancelled?: boolean; error?: string }

export interface ReengageDeps {
  browserRunning(userId: string): Promise<boolean>;
  withBrowser<T>(userId: string, fn: (b: ReengageBrowser) => Promise<T>): Promise<T>;
  aiConfigured(): boolean;
  assessFit: typeof assessReengagementFit;
  writeMessage: typeof writeReengagementMessage;
  /** Sends an APPROVED→PROCESSING REENGAGE draft (rechecks the thread first). */
  sendDraft(draftId: string): Promise<SendOutcome>;
  sleep(min: number, max: number): Promise<void>;
  now(): Date;
}

export interface ReengageRunResult {
  ran: boolean;
  reason?: string;
  scanned: number;
  checked: number;
  drafted: number;
  sent: number;
  declined: number;
  notFit: number;
  cancelled: number;
  aborted?: string;
}

const OPEN_DRAFT = ['PENDING', 'APPROVED', 'PROCESSING'];

function cleanMemory(m: any): MemoryContext {
  return Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k, v === null ? undefined : v])) as MemoryContext;
}

function monthYear(d: Date | null): string | null {
  return d ? d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : null;
}

export async function runReengagement(userId: string, opts: { manual?: boolean } = {}, deps: ReengageDeps): Promise<ReengageRunResult> {
  const result: ReengageRunResult = { ran: false, scanned: 0, checked: 0, drafted: 0, sent: 0, declined: 0, notFit: 0, cancelled: 0 };
  const now = deps.now();
  const settings = await getSettingsRow(userId);
  if (!settings.reengageEnabled) return { ...result, reason: 'Re-engagement is off.' };
  if (isPaused(settings, now)) return { ...result, reason: settings.pauseReason || 'Engagement is paused.' };
  const memoryRow = await prisma.aIMemory.findUnique({ where: { userId } });
  if (!profileReadiness(memoryRow).profileReady) return { ...result, reason: 'Fill in About you first.' };
  if (!deps.aiConfigured()) return { ...result, reason: 'AI is not configured.' };
  if (!(await deps.browserRunning(userId))) return { ...result, reason: 'Start the browser first.' };

  const memory = cleanMemory(memoryRow);
  const tz = (await defaultAccount(userId))?.timezone || 'UTC';
  const budget = await reengageBudget(userId, settings, tz, now);
  let draftsLeft = budget.drafted.remaining;
  let sendsLeft = settings.reengageMode === 'AUTO' ? Math.min(budget.sent.remaining, REENGAGE_PER_RUN.sends) : 0;
  let profilesLeft: number = REENGAGE_PER_RUN.profiles;
  let assessmentsLeft: number = REENGAGE_PER_RUN.assessments;
  result.ran = true;

  const ledger = (threadUrl: string, personName: string, data: Record<string, any>) =>
    prisma.reengagementContact.upsert({
      where: { userId_threadUrl: { userId, threadUrl } },
      create: { userId, threadUrl, personName: personName || 'Unknown', checkedAt: deps.now(), ...data } as any,
      update: { personName: personName || undefined, checkedAt: deps.now(), ...data },
    });

  try {
    await deps.withBrowser(userId, async (b) => {
      const rows = await b.threadList(settings.reengageScanLimit);
      result.scanned = rows.length;
      const urls = rows.map((r) => r.threadUrl);
      const contacts = new Map((await prisma.reengagementContact.findMany({ where: { userId, threadUrl: { in: urls } } })).map((c) => [c.threadUrl, c]));
      await settleFinishedDrafts(userId, [...contacts.values()], settings.reengageCooldownDays, now);
      const openDrafts = new Set((await prisma.suggestedReply.findMany({
        where: { userId, kind: 'REENGAGE', status: { in: OPEN_DRAFT }, linkedinUrl: { in: urls } }, select: { linkedinUrl: true },
      })).map((d) => d.linkedinUrl));

      for (const row of rows) {
        if (draftsLeft <= 0 || profilesLeft <= 0 || assessmentsLeft <= 0) break;
        const contact = contacts.get(row.threadUrl);
        const elig = threadEligibility(row, { silentDays: settings.reengageSilentDays, now, ledger: contact ?? null, openDraft: openDrafts.has(row.threadUrl) });
        if (!elig.ok) continue;

        await deps.sleep(4000, 10_000);
        const thread = await b.openThread(row.threadUrl);
        const name = thread.partnerName || row.names[0] || 'Unknown';
        const base = { personName: name, profileUrl: thread.profileUrl, lastActivityAt: row.lastActivityAt, lastFromThem: thread.messages.length ? thread.messages[thread.messages.length - 1].fromThem : null };
        result.checked++;

        if (!thread.messages.length) {
          await ledger(row.threadUrl, name, { ...base, verdict: 'UNREACHABLE', reason: 'Could not read this conversation.', nextEligibleAt: addDays(now, NOT_FIT_RECHECK_DAYS) });
          continue;
        }
        if (theyDeclined(thread.messages)) {
          await ledger(row.threadUrl, name, { ...base, verdict: 'DECLINED', reason: 'They said they were not interested — never contacted again.', nextEligibleAt: null });
          result.declined++;
          continue;
        }
        if (!thread.messages.some((m) => m.fromThem)) {
          await ledger(row.threadUrl, name, { ...base, verdict: 'NOT_FIT', reason: 'They never replied in this conversation.', nextEligibleAt: addDays(now, NOT_FIT_RECHECK_DAYS) });
          result.notFit++;
          continue;
        }

        let profile: ProfileInfo | null = null;
        if (thread.profileUrl) {
          profilesLeft--;
          await deps.sleep(3000, 8000);
          profile = await b.profile(thread.profileUrl);
        }
        const person = { name, headline: profile?.headline ?? null, role: profile?.role ?? null, company: profile?.company ?? null };
        const conversation = formatConversation(thread.messages, name);
        const when = monthYear(row.lastActivityAt);

        assessmentsLeft--;
        const fit = await deps.assessFit(memory, person, conversation, when).catch(() => null);
        const who = { ...base, currentRole: person.role, currentCompany: person.company };
        if (!fit) continue; // AI hiccup: look again next run
        if (fit.declined) {
          await ledger(row.threadUrl, name, { ...who, verdict: 'DECLINED', reason: fit.reason || 'They said no earlier.', nextEligibleAt: null });
          result.declined++;
          continue;
        }
        if (!fit.fit) {
          await ledger(row.threadUrl, name, { ...who, verdict: 'NOT_FIT', reason: fit.reason || 'Not a fit right now.', nextEligibleAt: addDays(now, NOT_FIT_RECHECK_DAYS) });
          result.notFit++;
          continue;
        }

        const draft = await deps.writeMessage(memory, person, conversation, when).catch(() => ({ text: null, problems: ['ai_error'] }));
        if (!draft.text) {
          await ledger(row.threadUrl, name, { ...who, verdict: 'FIT', reason: `Message draft failed checks (${draft.problems.join(', ') || 'no text'}).`, nextEligibleAt: addDays(now, DRAFT_FAILED_RECHECK_DAYS) });
          continue;
        }

        const autoSend = sendsLeft > 0;
        const reply = await prisma.suggestedReply.create({
          data: {
            userId, kind: 'REENGAGE', linkedinUrl: row.threadUrl, senderName: name, conversationText: conversation,
            replyCategory: 'Networking', suggestedText: draft.text, status: autoSend ? 'APPROVED' : 'PENDING',
            lastActivityAt: row.lastActivityAt, personProfileUrl: thread.profileUrl, company: person.company,
            summary: fit.reason || null,
          },
        });
        await ledger(row.threadUrl, name, { ...who, verdict: 'PENDING_DRAFT', reason: fit.reason, draftId: reply.id, nextEligibleAt: null });
        draftsLeft--;
        result.drafted++;

        if (autoSend) {
          const claimed = await prisma.suggestedReply.updateMany({ where: { id: reply.id, status: 'APPROVED' }, data: { status: 'PROCESSING' } });
          if (claimed.count !== 1) continue;
          await deps.sleep(120_000, 300_000);
          let outcome: SendOutcome;
          try { outcome = await deps.sendDraft(reply.id); } catch (e: any) {
            if (e instanceof EngagementBlockedError) throw e;
            outcome = { sent: false, error: e?.message || String(e) };
          }
          if (outcome.sent) { sendsLeft--; result.sent++; }
          else if (outcome.cancelled) result.cancelled++;
          else {
            // Never resend automatically: leave it FAILED in the Inbox for the user to check, and
            // keep the person out for the cooldown (the message may have gone out).
            await prisma.suggestedReply.updateMany({ where: { id: reply.id, status: { in: OPEN_DRAFT } }, data: { status: 'FAILED' } });
            await ledger(row.threadUrl, name, { verdict: 'FIT', draftId: reply.id, reason: `Sending failed (${outcome.error || 'unknown'}) — check the conversation; not retried.`, nextEligibleAt: addDays(now, settings.reengageCooldownDays) });
          }
        }
      }
    });
  } catch (err) {
    if (err instanceof EngagementBlockedError) {
      await pauseEngagement(userId, err.kind, tz, deps.now());
      result.aborted = err.message;
    } else {
      throw err;
    }
  } finally {
    await prisma.engagementSettings.updateMany({ where: { userId }, data: { lastReengageRunAt: deps.now() } });
  }
  return result;
}

/**
 * Ledger rows still waiting on a draft that is no longer open (the user rejected it, sending
 * failed, or it was sent but the cooldown write was lost): set their next look so the person is
 * not drafted or messaged again right away. Mutates `contacts` to match the database.
 */
async function settleFinishedDrafts(userId: string, contacts: Array<{ id: string; verdict: string; draftId: string | null; nextEligibleAt: Date | null; contactedAt?: Date | null }>, cooldownDays: number, now: Date) {
  const waiting = contacts.filter((c) => c.verdict === 'PENDING_DRAFT' && c.draftId);
  if (!waiting.length) return;
  const drafts = new Map((await prisma.suggestedReply.findMany({
    where: { userId, id: { in: waiting.map((c) => c.draftId!) } }, select: { id: true, status: true },
  })).map((d) => [d.id, d.status]));
  for (const c of waiting) {
    const status = drafts.get(c.draftId!);
    if (status && OPEN_DRAFT.includes(status)) continue;
    const data = status === 'REPLIED'
      ? { verdict: 'CONTACTED', contactedAt: c.contactedAt ?? now, nextEligibleAt: addDays(now, cooldownDays), reason: 'Re-engagement message sent.' }
      : { verdict: 'FIT', nextEligibleAt: addDays(now, cooldownDays), reason: status === 'REJECTED' ? 'You rejected the draft.' : status === 'FAILED' ? 'Sending failed — check the conversation; not retried.' : 'The draft was removed.' };
    await prisma.reengagementContact.update({ where: { id: c.id }, data });
    Object.assign(c, data);
  }
}
