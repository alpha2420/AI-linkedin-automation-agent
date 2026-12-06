import prisma from '../../db';
import { launchBrowser } from '../automation';
import { analyzeProfileState } from './analyzer';
import { clickMoreDropdown, clickConnectButton } from './finder';
import { clickAddNote, clickSendWithoutNote, clickSend, typeMessage } from './actions';
import { checkSentInstantly, checkIsNowPending } from './verifier';
import { captureDiagnostics } from './debugger';
import { selectors } from './selectorEngine';
import type { ExecutionErrorCode, ExecutionResult } from './executor';
import { persistWithRetry } from '../persistOutcome';
import { isLoggedOutPage } from './recovery';
import { isSameLinkedInProfile } from './notePreparation';
import { pollCondition, verifyMessageTextMatches } from './verificationEngine';
import { getInvitationEditor, isConnectInvitationDialog } from './invitationDialog';
import { fitNoteToLimit, noteLimitFor, renderTemplate } from './outreachSafety';

// A Prospect-flavored twin of executor.ts's executeLinkedinConnection, composed from the same
// generic low-level primitives (analyzeProfileState, clickMoreDropdown/clickConnectButton,
// clickAddNote/clickSend/typeMessage) but deliberately NOT using withRecovery/logOutreachEvent —
// both require a non-optional campaignId (OutreachEvent.campaignId is a required FK to
// Campaign), which a notification-discovered Prospect doesn't have. This trades the campaign
// engine's 6-tier automatic recovery + persisted event timeline for a simpler console/throw
// model — acceptable for Phase 1 per the plan; revisit only if a persisted per-prospect
// timeline becomes a real need.

/**
 * Sends a connection request to an already-qualified, human-approved Prospect via their known
 * profile URL. Only ever called after a human has approved the prospect (queued via the
 * SEND_PROSPECT_CONNECT job), never automatically.
 */
export async function executeProspectConnection(prospectId: string): Promise<ExecutionResult> {
  const prospect = await prisma.prospect.findUnique({ where: { id: prospectId } });
  if (!prospect) {
    return { status: 'FAILED', errorCode: 'UNKNOWN_ERROR', errorMessage: 'Prospect record not found.' };
  }

  const userId = prospect.userId;
  const profileUrl = prospect.linkedinUrl;

  if (profileUrl.includes('/company/') || profileUrl.includes('/school/') || profileUrl.includes('/groups/')) {
    const errorMessage = 'Company or school pages cannot receive connection requests.';
    await prisma.prospect.update({ where: { id: prospectId }, data: { status: 'FAILED', errorMessage } }).catch(() => {});
    return { status: 'SKIPPED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage };
  }

  // Prospect notes are stored text (AI/human drafted at approval). Still refuse leftover
  // {{placeholders}} and fit LinkedIn's note limit (no premium flag stored → free limit 200).
  let finalMessage = (prospect.connectMessage || '').trim();
  if (finalMessage) {
    const rendered = renderTemplate(finalMessage, {});
    if (/\{\{|\}\}/.test(finalMessage)) {
      const errorMessage = `Connection note contains unresolved placeholders (${rendered.unresolved.join(', ') || 'braces'}). Nothing was sent.`;
      await prisma.prospect.update({ where: { id: prospectId }, data: { status: 'FAILED', errorMessage } }).catch(() => {});
      return { status: 'SKIPPED', errorCode: 'TEMPLATE_UNRESOLVED', errorMessage };
    }
    const fitted = fitNoteToLimit(finalMessage, noteLimitFor(null));
    if (fitted.truncated) {
      console.warn(`[ProspectExecutor] Note for prospect ${prospectId} truncated from ${fitted.originalLength} to ${fitted.text.length} characters.`);
    }
    finalMessage = fitted.text;
  }
  const expectedName = (prospect.name || '').trim();

  let browser: any;
  try {
    browser = await launchBrowser(userId);
  } catch (err: any) {
    console.error(`[ProspectExecutor] Failed to get browser session for ${userId}:`, err.message);
    const errorMessage = 'Browser could not be launched.';
    await prisma.prospect.update({ where: { id: prospectId }, data: { status: 'FAILED', errorMessage } }).catch(() => {});
    return { status: 'FAILED', errorCode: 'NO_BROWSER_SESSION', errorMessage };
  }

  let page: any = null;
  let isNewPage = false;
  let attempts = 0;
  const maxAttempts = 3;
  // Once any Send control has been clicked, the outcome can only be confirmed or reviewed —
  // never retried, never clicked again (a second click can duplicate the invitation).
  let sendAttempted = false;
  const consoleErrors: string[] = [];

  // Persists every terminal outcome, not just success — without this, any non-SENT result
  // (CONNECTED, PENDING, SKIPPED, BLOCKED) would leave the row stuck at whatever status
  // routes/prospects.ts's approve handler set it to before queueing, forever.
  const statusForOutcome: Record<ExecutionResult['status'], string> = {
    SENT: 'INVITED',
    CONNECTED: 'ACCEPTED', // already 1st-degree — no invite needed, and functionally the same end state
    PENDING: 'INVITED', // an invite is already outstanding (not necessarily from this run) — track it the same way
    SKIPPED: 'FAILED',
    FAILED: 'FAILED',
    BLOCKED: 'BLOCKED'
  };
  // Send clicked but not confirmed → REVIEW_REQUIRED (an operator checks LinkedIn). Never
  // FAILED, which routes/prospects.ts allows to be re-approved and therefore re-sent.
  const statusFor = (res: ExecutionResult) => res.errorCode === 'SEND_UNCONFIRMED' ? 'REVIEW_REQUIRED' : statusForOutcome[res.status];

  const handleOutcome = async (res: ExecutionResult): Promise<ExecutionResult> => {
    if ((res.status === 'FAILED' || res.status === 'BLOCKED') && page) {
      const state = await analyzeProfileState(page).catch(() => null);
      await captureDiagnostics(page, prospect.name || 'Unknown Prospect', prospectId, attempts, state, consoleErrors, []);
    }

    const now = new Date();
    // A real outcome (often a real send, e.g. 'SENT') has already happened by the time this
    // runs — persist it with retries to ride out transient SQLite lock contention, and if it's
    // still failing after retries, log it loudly ([RECONCILIATION NEEDED], via persistWithRetry)
    // instead of the silent .catch(console.error) this used to be. This function still returns
    // `res` either way — unlike automation.ts's sendSuggestedReply/sendCommentReply, nothing
    // upstream of this call site ever rethrew on a persist failure (queueWorker.ts's
    // SEND_PROSPECT_CONNECT case only throws when `res.status` itself is FAILED/BLOCKED), so no
    // additional no-rethrow handling is needed here beyond fixing the silence.
    await persistWithRetry(
      () => prisma.prospect.update({
        where: { id: prospectId },
        data: {
          status: statusFor(res),
          ...(res.status === 'SENT' ? { sentAt: now } : {}),
          ...(res.status === 'CONNECTED' ? { acceptedAt: now } : {}),
          ...(res.errorMessage ? { errorMessage: res.errorMessage } : {})
        }
      }),
      { context: `Prospect ${prospectId} outcome persisted as ${statusFor(res)} after a connection attempt that ended with result '${res.status}'` }
    ).catch(() => {
      // Already logged loudly by persistWithRetry above — nothing further to do here.
    });

    if (isNewPage && page) {
      try { await page.close(); } catch (_) {}
    }
    return res;
  };

  while (attempts < maxAttempts) {
    attempts++;
    isNewPage = false;
    let detachListeners: () => void = () => {};

    try {
      if (attempts > 1) {
        console.log(`[ProspectExecutor] Retrying connection for prospect ${prospectId} (attempt ${attempts}/${maxAttempts})...`);
      }

      const existingPages = await browser.pages();
      let reuseCandidate = existingPages.find((p: any) => {
        const u = p.url();
        return u === 'about:blank' || (u.includes('linkedin.com') && !u.includes('messaging'));
      });
      if (!reuseCandidate) {
        reuseCandidate = await browser.newPage();
        isNewPage = true;
      }
      page = reuseCandidate;

      const onPageError = (err: any) => { consoleErrors.push(`[Page Error] ${err.message}`); };
      const onConsole = (msg: any) => { if (msg.type() === 'error') consoleErrors.push(`[Console Error] ${msg.text()}`); };
      page.on('pageerror', onPageError);
      page.on('console', onConsole);
      const listenedPage = page;
      detachListeners = () => {
        try { listenedPage.off('pageerror', onPageError); listenedPage.off('console', onConsole); } catch (_) {}
      };

      try {
        await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      } catch (navErr: any) {
        const msg = navErr.message || '';
        if (msg.includes('ERR_ABORTED') || msg.includes('frame was detached')) {
          await page.waitForFunction(() => window.location.href !== 'about:blank', { timeout: 5000 }).catch(() => {});
          if (!page.url() || page.url() === 'about:blank') {
            throw new Error(`Navigation aborted to ${profileUrl}. Retrying...`);
          }
        } else {
          throw navErr;
        }
      }

      await page.waitForSelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"], main', { timeout: 10000 }).catch(() => {});

      if (await isLoggedOutPage(page).catch(() => false)) {
        return handleOutcome({ status: 'FAILED', errorCode: 'SESSION_LOGGED_OUT', sessionExpired: true, errorMessage: 'LinkedIn session expired. Please log back in.' });
      }
      if (!isSameLinkedInProfile(page.url(), profileUrl)) {
        throw new Error(`Navigation did not land on the target profile (now on ${page.url()}).`);
      }

      let pageState = await analyzeProfileState(page, { expectedName });
      let loadWaitAttempts = 0;
      while ((!pageState.loadingState.isLoaded || pageState.loadingState.isSpinnerVisible) && loadWaitAttempts < 4) {
        loadWaitAttempts++;
        await new Promise((r) => setTimeout(r, 1500));
        pageState = await analyzeProfileState(page, { expectedName });
      }

      if (!pageState.loadingState.isLoaded) {
        throw new Error('LinkedIn profile page did not finish loading.');
      }

      if (pageState.overlayState.hasCaptcha) {
        console.error(`[ProspectExecutor] CAPTCHA detected for prospect ${prospectId}. Manual verification needed.`);
        return handleOutcome({ status: 'BLOCKED', errorCode: 'CAPTCHA_TRIGGERED', errorMessage: 'Captcha triggered.' });
      }

      if (pageState.overlayState.hasWeeklyLimit) {
        return handleOutcome({ status: 'BLOCKED', errorCode: 'WEEKLY_LIMIT_REACHED', errorMessage: 'Weekly invitation limit indicator detected on Connect button.' });
      }

      if (pageState.profileType === 'company' || pageState.profileType === 'school' || pageState.profileType === 'group') {
        return handleOutcome({ status: 'SKIPPED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage: 'This profile is a company, school, or group page.' });
      }

      if (pageState.relationship === '1st') {
        return handleOutcome({ status: 'CONNECTED' });
      }

      if (pageState.availableActions.includes('pending')) {
        return handleOutcome({ status: 'PENDING', alreadyPending: true });
      }

      if (pageState.connectLocation === 'none') {
        return handleOutcome({ status: 'FAILED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage: 'Connect button unavailable.' });
      }

      let clicked = false;
      if (pageState.connectLocation === 'more') {
        try { await page.keyboard.press('Escape'); } catch (_) {}
        await new Promise((r) => setTimeout(r, 300));
        const moreBtnFound = await clickMoreDropdown(page, userId);
        if (moreBtnFound) {
          await page.waitForSelector(selectors.dropdown.fallbacks.join(', '), { timeout: 3000 }).catch(() => {});
          clicked = await clickConnectButton(page, userId, undefined, undefined, expectedName);
        }
      } else {
        clicked = await clickConnectButton(page, userId, undefined, undefined, expectedName);
      }

      if (!clicked) {
        const recheck = await analyzeProfileState(page, { expectedName });
        if (recheck.relationship === '1st') {
          return handleOutcome({ status: 'CONNECTED' });
        }
        throw new Error('Could not find and click the Connect button.');
      }

      await page.waitForSelector(selectors.dialog.fallbacks.join(', '), { timeout: 5000 }).catch(() => {});

      const sentInstantly = await checkSentInstantly(page, expectedName);
      if (sentInstantly) {
        return handleOutcome({ status: 'SENT', message: 'Sent instantly', sentThisRun: true });
      }

      const dialogState = await analyzeProfileState(page, { expectedName });
      if (!dialogState.dialogState.isOpen && !dialogState.dialogState.hasSend) {
        throw new Error('No connection dialog appeared after clicking Connect.');
      }
      if (!(await isConnectInvitationDialog(page))) {
        try { await page.keyboard.press('Escape'); } catch (_) {}
        return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: 'An unrelated LinkedIn modal appeared instead of the connection invitation composer. Nothing was sent.' });
      }

      if (finalMessage) {
        if (!(await getInvitationEditor(page))) {
          await clickAddNote(page, userId);
          await pollCondition(async () => !!(await getInvitationEditor(page)), 5000);
        }
        await typeMessage(page, finalMessage);
        if (!(await verifyMessageTextMatches(page, finalMessage))) {
          // Nothing sent yet — refuse rather than sending a garbled/partial note.
          try { await page.keyboard.press('Escape'); } catch (_) {}
          return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: 'MESSAGE_INPUT_FAILED: the typed note could not be verified; no invitation was sent.' });
        }
        // Exactly one Send click. Mark attempted BEFORE the click: a click that throws (e.g. a
        // navigation) may still have been accepted by LinkedIn.
        sendAttempted = true;
        const clicked = await clickSend(page, userId);
        if (!clicked) {
          sendAttempted = false; // clickSend returns false only when it clicked nothing
          return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: 'Send button not found in the verified invitation composer. Nothing was sent.' });
        }
      } else {
        sendAttempted = true;
        const clicked = await clickSendWithoutNote(page);
        if (!clicked) {
          sendAttempted = false;
          return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: 'No enabled "Send without a note" button was found. Nothing was sent.' });
        }
      }

      // Confirm: composer closed AND top-card Pending for this prospect (or an explicit
      // "invitation sent" toast) on this prospect's profile. Otherwise → review, never resend.
      const confirmed = await pollCondition(async () =>
        isSameLinkedInProfile(page.url(), profileUrl) && await checkIsNowPending(page, expectedName), 10000, 400);
      if (confirmed) {
        return handleOutcome({ status: 'SENT', message: finalMessage || undefined, sentThisRun: true });
      }
      const finalState = await analyzeProfileState(page, { expectedName }).catch(() => null);
      if (finalState?.overlayState.hasWeeklyLimit) {
        return handleOutcome({ status: 'BLOCKED', errorCode: 'WEEKLY_LIMIT_REACHED', errorMessage: 'LinkedIn weekly connection limit reached.' });
      }
      const signedOut = await isLoggedOutPage(page).catch(() => false);
      return handleOutcome({
        status: 'SKIPPED',
        errorCode: 'SEND_UNCONFIRMED',
        sessionExpired: signedOut || undefined,
        errorMessage: 'Send was clicked, but LinkedIn did not show Pending or an invitation-sent confirmation. Check the profile before retrying.'
      });
    } catch (err: any) {
      console.error(`[ProspectExecutor] Attempt ${attempts} failed for prospect ${prospectId}:`, err.message);
      // After a Send click nothing proves the request failed — review, never re-run the loop.
      if (sendAttempted) {
        return handleOutcome({ status: 'SKIPPED', errorCode: 'SEND_UNCONFIRMED', errorMessage: `Send outcome could not be confirmed: ${err.message}. Check LinkedIn before retrying.` });
      }
      if ((err.message || '').startsWith('SESSION_LOGGED_OUT')) {
        return handleOutcome({ status: 'FAILED', errorCode: 'SESSION_LOGGED_OUT', sessionExpired: true, errorMessage: 'LinkedIn session expired mid-action. Please log back in.' });
      }
      if (attempts >= maxAttempts) {
        const errorMessage = err.message || 'Unknown error during connection execution.';
        return handleOutcome({ status: 'FAILED', errorCode: 'UNKNOWN_ERROR' as ExecutionErrorCode, errorMessage });
      }

      // Not the final attempt — close this page (if we opened it) so the next retry starts
      // clean, mirroring executor.ts's executeLinkedinConnection. Without this, every retried
      // attempt leaked an extra open tab in the shared per-account browser (the loop just
      // reassigns `page` next iteration and never revisits this one to close it).
      if (isNewPage && page) {
        try { await page.close(); } catch (_) {}
      }
      page = null;

      await new Promise((r) => setTimeout(r, 2000));
    } finally {
      detachListeners();
    }
  }

  return handleOutcome({ status: 'FAILED', errorCode: 'UNKNOWN_ERROR', errorMessage: 'Exceeded max attempts.' });
}
