import prisma from '../../db';
import { callGemini } from '../ai/client';
import { launchBrowser, sendFollowUpMessage } from '../automation';
import { sendNotification } from '../notificationCenter';
import { logOutreachEvent } from './logger';
import { analyzeProfileState, isCheckpointUrl } from './analyzer';
import { clickMoreDropdown, clickConnectButton } from './finder';
import { safeClick } from './humanEngine';
import { clickSend, typeMessage } from './actions';
import { prepareCampaignNote, sendCampaignWithoutNote } from './notePreparation';
import { sameFullName } from './replyDetection';
import { markNoteAllowanceUsedUp, noteAllowanceKey, noteAllowanceUsedUp } from '../inviteBudget';
import { checkSentInstantly, checkIsNowPending, verifyModalClosedAndLimits } from './verifier';
import { classifyError, getRetryDelay } from './retry';
import { captureDiagnostics } from './debugger';
import { withRecovery } from './recovery';
import { ExecutionTracker } from './replayEngine';
import * as verifyEngine from './verificationEngine';
import { selectors } from './selectorEngine';
import { withAccountLock } from '../accountLock';
import { normalizeLinkedinProfileUrl } from '../linkedinProfileUrl';
import { getInvitationEditor, getInvitationNoteButton, getMessageInputState, isConnectInvitationDialog } from './invitationDialog';
import { isProxyFailure } from '../accountCampaignSafety';
import { isSameLinkedInProfile } from './notePreparation';
import { isLoggedOutPage } from './recovery';
import { renderTemplate, fitNoteToLimit, noteLimitFor, isSignedOut, isAuthWallUrl } from './outreachSafety';
import {
  StepResult, StepContext,
  makeStepResult, createSkipResult,
  logStep, logFinalSummary, safeGetUrl,
} from './executionStateMachine';

export type ExecutionErrorCode = 
  | 'NO_BROWSER_SESSION'
  | 'SESSION_LOGGED_OUT'
  | 'PROFILE_NOT_FOUND'
  | 'ALREADY_CONNECTED'
  | 'PENDING_INVITATION'
  | 'CONNECT_BUTTON_MISSING'
  | 'DAILY_LIMIT_REACHED'
  | 'WEEKLY_LIMIT_REACHED'
  | 'CAPTCHA_TRIGGERED'
  | 'TEMP_RESTRICTION'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'PROXY_FAILURE'
  | 'UI_INTERACTION_ERROR'
  | 'SEND_UNCONFIRMED'
  // A message template still contains {{placeholders}} after substitution (unknown custom
  // field, malformed braces). Nothing was sent; the lead needs its data or the template fixed.
  | 'TEMPLATE_UNRESOLVED'
  | 'UNKNOWN_ERROR';

export interface ExecutionResult {
  status: 'SENT' | 'CONNECTED' | 'PENDING' | 'FAILED' | 'SKIPPED' | 'BLOCKED';
  message?: string;
  errorCode?: ExecutionErrorCode;
  errorMessage?: string;
  // A session can expire after Send was attempted. Keep SEND_UNCONFIRMED for
  // invitation reconciliation while also disconnecting the managed account.
  sessionExpired?: boolean;
  // status 'PENDING' means LinkedIn ALREADY showed a pending invitation for this prospect
  // BEFORE this run clicked anything. alreadyPending is always true in that case: callers must
  // track the row as invited but must NOT set sentAt / count it toward today's send budget.
  alreadyPending?: boolean;
  // true only on status 'SENT': this run clicked Connect/Send and LinkedIn confirmed it
  // (composer closed AND top-card Pending, or an explicit "invitation sent" toast).
  sentThisRun?: boolean;
}

// A campaign is bound to one managed account. When that account has a saved Company Persona,
// use it for AI notes and follow-ups; otherwise retain the owner's existing profile as the
// backwards-compatible default for legacy/unassigned campaigns.
async function campaignMemory(userId: string, accountId?: string | null): Promise<any> {
  if (accountId) {
    const persona = await prisma.accountAiPersona.findUnique({ where: { accountId } });
    if (persona) return persona;
  }
  return prisma.aIMemory.findUnique({ where: { userId } });
}

/**
 * Replace variables in custom templates. Function replacer with no user-controlled RegExp:
 * a custom field named "C++ Skills" no longer throws, and "$&" in lead data stays literal.
 * Returns the unresolved placeholders so the caller can refuse to send.
 */
async function compileMessage(template: string, prospect: any, userId?: string, campaignId?: string): Promise<{ text: string; unresolved: string[] }> {
  let parseError: Error | null = null;
  const rendered = renderTemplate(template, prospect, err => { parseError = err; });
  if (parseError && userId && campaignId) {
    await logOutreachEvent(userId, campaignId, prospect.id, 'WARNING', `Failed to parse customFields for message template: ${(parseError as Error).message}`);
  }
  return rendered;
}

/**
 * Generate AI personalized invite note using Gemini
 */
async function generateAiNote(userId: string, prospect: any, campaignId: string, accountId?: string | null): Promise<string> {
  const fullName = `${prospect.firstName || ''} ${prospect.lastName || ''}`.trim() || 'LinkedIn Professional';
  await logOutreachEvent(userId, campaignId, prospect.id, 'MESSAGE_GENERATING', `Drafting personalized invite note for ${fullName}...`);

  const userMemory = await campaignMemory(userId, accountId);

  const contextPrompt = `Write a short LinkedIn connection message (under 200 characters STRICT LIMIT).
Prospect: ${fullName}, ${prospect.jobTitle || 'Professional'} at ${prospect.company || 'their company'}.
My role: ${userMemory?.jobTitle || 'Founder'} at ${userMemory?.companyName || 'Go4Database'}.
Value: ${userMemory?.companyDesc || 'Building B2B platforms'}.
Tone: ${userMemory?.preferredTone || 'Friendly, professional, concise'}.
Return ONLY the message text, no quotes.`;

  try {
    const text = await callGemini(
      "You are an expert sales outreach assistant. Write ultra-concise, authentic LinkedIn connection notes.",
      contextPrompt
    );
    // Length is enforced once, by the caller (fitNoteToLimit on a word/grapheme boundary).
    const result = text.trim();
    await logOutreachEvent(userId, campaignId, prospect.id, 'MESSAGE_GENERATED', `Personalized message drafted successfully.`);
    return result;
  } catch (error: any) {
    await logOutreachEvent(userId, campaignId, prospect.id, 'MESSAGE_ERROR', `Gemini unavailable. Using fallback template.`);
    return `Hi ${prospect.firstName || 'there'}, came across your profile and would love to connect and share insights in ${prospect.company || 'your industry'}!`;
  }
}

/**
 * Generate an AI follow-up message for a prospect who already accepted the connection.
 */
async function generateAiFollowUp(userId: string, prospect: any, campaignId: string, accountId?: string | null): Promise<string> {
  const fullName = `${prospect.firstName || ''} ${prospect.lastName || ''}`.trim() || 'LinkedIn Professional';
  await logOutreachEvent(userId, campaignId, prospect.id, 'FOLLOWUP_GENERATING', `Drafting follow-up message for ${fullName}...`);

  const userMemory = await campaignMemory(userId, accountId);

  const contextPrompt = `Write a short, friendly LinkedIn follow-up message (under 500 characters STRICT LIMIT) to someone who just accepted my connection request.
Prospect: ${fullName}, ${prospect.jobTitle || 'Professional'} at ${prospect.company || 'their company'}.
My role: ${userMemory?.jobTitle || 'Founder'} at ${userMemory?.companyName || 'Go4Database'}.
Value: ${userMemory?.companyDesc || 'Building B2B platforms'}.
Tone: ${userMemory?.preferredTone || 'Friendly, professional, concise'}.
Do not ask for a meeting immediately — thank them for connecting and open a light, relevant conversation.
Return ONLY the message text, no quotes.`;

  try {
    const text = await callGemini(
      "You are an expert sales outreach assistant. Write ultra-concise, authentic LinkedIn follow-up messages.",
      contextPrompt
    );
    const fitted = fitNoteToLimit(text.trim(), 500);
    const result = fitted.text;
    if (fitted.truncated) {
      await logOutreachEvent(userId, campaignId, prospect.id, 'WARNING', `AI follow-up truncated from ${fitted.originalLength} to ${result.length} characters.`);
    }
    await logOutreachEvent(userId, campaignId, prospect.id, 'FOLLOWUP_GENERATED', `Follow-up message drafted successfully.`);
    return result;
  } catch (error: any) {
    await logOutreachEvent(userId, campaignId, prospect.id, 'FOLLOWUP_ERROR', `Gemini unavailable. Using fallback template.`);
    return `Hi ${prospect.firstName || 'there'}, thanks for connecting! Looking forward to staying in touch.`;
  }
}

/**
 * Main execution function — drives this account's isolated Puppeteer browser from automation.ts.
 * Each logical phase is a numbered state-machine step with an explicit pre-condition, action,
 * and post-condition. Every step emits an EXEC_STEP Timeline entry. A final EXEC_SUMMARY entry
 * is emitted on every exit path so the complete numbered report is always available.
 */
export async function executeLinkedinConnection(prospectId: string): Promise<ExecutionResult> {
  const prospect = await prisma.campaignProspect.findUnique({
    where: { id: prospectId },
    include: { campaign: true }
  });

  if (!prospect) {
    return { status: 'FAILED', errorCode: 'UNKNOWN_ERROR', errorMessage: 'Prospect record not found.' };
  }

  const campaignId = prospect.campaignId;
  const userId = prospect.campaign.userId;
  const fullName = `${prospect.firstName || ''} ${prospect.lastName || ''}`.trim() || 'LinkedIn Member';
  // The REAL name (empty when unknown) — used to verify on-page controls belong to this person.
  // Never the 'LinkedIn Member' display placeholder.
  const expectedName = `${prospect.firstName || ''} ${prospect.lastName || ''}`.trim();

  // Detect company pages — skip immediately, cannot Connect to a company
  const profileUrl = prospect.linkedinUrl || '';
  if (!normalizeLinkedinProfileUrl(profileUrl)) {
    return { status: 'SKIPPED', errorCode: 'PROFILE_NOT_FOUND', errorMessage: 'Invalid LinkedIn member profile URL.' };
  }
  if (profileUrl.includes('/company/') || profileUrl.includes('/school/') || profileUrl.includes('/groups/')) {
    await logOutreachEvent(userId, campaignId, prospectId, 'PROFILE_SKIPPED', `Skipping company/school page — Connect not available: ${profileUrl}`);
    return { status: 'SKIPPED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage: 'Company or school pages cannot receive connection requests.' };
  }

  // Pre-generate the outreach message BEFORE touching the browser
  let finalMessage = '';
  if (prospect.campaign.messageOption === 'CUSTOM' && prospect.campaign.messageTemplate) {
    const compiled = await compileMessage(prospect.campaign.messageTemplate, prospect, userId, campaignId);
    if (compiled.unresolved.length > 0) {
      const errorMessage = `Invitation note template has unresolved placeholders (${compiled.unresolved.map(k => `{{${k}}}`).join(', ')}). Nothing was sent; fix the lead's fields or the template.`;
      await logOutreachEvent(userId, campaignId, prospectId, 'WARNING', errorMessage);
      return { status: 'SKIPPED', errorCode: 'TEMPLATE_UNRESOLVED', errorMessage };
    }
    finalMessage = compiled.text;
  } else if (prospect.campaign.messageOption === 'AI') {
    finalMessage = await generateAiNote(userId, prospect, campaignId, prospect.campaign.accountId);
  }

  // LinkedIn's hard note limit: 200 characters for free accounts (confirmed live via the
  // "238/200" counter), 300 for Premium. No premium flag is stored for managed accounts, so the
  // conservative free limit applies. Truncate on a word/grapheme boundary — never append "..."
  // (which itself costs characters) and never split an emoji.
  // No premium flag exists on LinkedInAccount today → null → conservative free limit (200).
  const noteLimit = noteLimitFor(null);
  if (finalMessage) {
    const fitted = fitNoteToLimit(finalMessage, noteLimit);
    if (fitted.truncated) {
      await logOutreachEvent(userId, campaignId, prospectId, 'WARNING', `Invitation note truncated from ${fitted.originalLength} to ${fitted.text.length} characters (limit ${noteLimit}).`);
    }
    finalMessage = fitted.text;
  }

  await logOutreachEvent(userId, campaignId, prospectId, 'PROFILE_OPENING', `Connecting to global browser session to open profile for ${fullName}...`);

  // Get this account's isolated Puppeteer browser (auto-launches if not running)
  let browser: any;
  try {
    browser = await launchBrowser(userId, prospect.campaign.accountId || undefined);
  } catch (err: any) {
    await logOutreachEvent(userId, campaignId, prospectId, 'CONNECTION_ERROR', `Failed to get browser session: ${err.message}`);
    return { status: 'FAILED', errorCode: 'NO_BROWSER_SESSION', errorMessage: 'Browser could not be launched.' };
  }

  let page: any = null;
  let pageState: any = null;
  let isNewPage = false;
  let attempts = 0;
  let sendAttempted = false;
  const maxAttempts = 3;
  const consoleErrors: string[] = [];

  const tracker = new ExecutionTracker(userId, campaignId, prospectId, fullName);
  const initialDbCount = await verifyEngine.getDbInvitationCount(userId, campaignId);

  // ── State Machine Context ─────────────────────────────────────────────────
  const smCtx: StepContext = { userId, campaignId, prospectId, prospectName: fullName };
  const allSteps: StepResult[] = [];

  /**
   * Record a step, push it to tracker, and emit the EXEC_STEP log.
   * Single place where all three side-effects happen so they can never drift apart.
   */
  const emitStep = async (result: StepResult): Promise<void> => {
    allSteps.push(result);
    tracker.recordStep(result);
    await logStep(smCtx, result);
  };

  const handleOutcome = async (res: ExecutionResult): Promise<ExecutionResult> => {
    // A UI-interaction skip is just as useful to diagnose as a hard failure:
    // it means we deliberately refused to click because LinkedIn's state was
    // not verified.  Persist the screenshot and DOM evidence for that case,
    // too, so a new LinkedIn dialog variant is actionable rather than only
    // leaving an error string in the campaign table.
    if (res.status === 'FAILED' || res.status === 'BLOCKED' || res.errorCode === 'SEND_UNCONFIRMED' ||
        (res.status === 'SKIPPED' && res.errorCode === 'UI_INTERACTION_ERROR')) {
      if (page) {
        await captureDiagnostics(page, fullName, prospectId, attempts, pageState, consoleErrors, tracker.getEvents());
      }
    }
    // Translate ExecutionResult status → state machine final status label
    const finalStatus: 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'BLOCKED' =
      (res.status === 'SENT' || res.status === 'CONNECTED' || res.status === 'PENDING') ? 'SUCCESS' :
      res.status === 'BLOCKED' ? 'BLOCKED' :
      res.status === 'SKIPPED' ? 'SKIPPED' : 'FAILED';
    await logFinalSummary(smCtx, allSteps, finalStatus, res.errorCode);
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
        await logOutreachEvent(userId, campaignId, prospectId, 'RETRY_SEQUENCE', `Retrying campaign invitation (Attempt ${attempts}/${maxAttempts})...`);
      }

      // ══════════════════════════════════════════════════════════════════════
      // [01] OPEN_PROFILE
      // Pre:  browser available
      // Act:  navigate to prospect's LinkedIn profile URL
      // Post: page loaded, URL is not about:blank
      // On fail → throw (outer loop retries from step 1)
      // ══════════════════════════════════════════════════════════════════════

      // Reuse an existing page (inherits all cookies) rather than opening a new incognito-like tab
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

      // Listeners are per attempt and removed in this iteration's finally — a reused tab used to
      // accumulate one pair per attempt/prospect for the life of the browser.
      const onPageError = (err: any) => { consoleErrors.push(`[Page Error] ${err.message}`); };
      const onConsole = (msg: any) => { if (msg.type() === 'error') consoleErrors.push(`[Console Error] ${msg.text()}`); };
      page.on('pageerror', onPageError);
      page.on('console', onConsole);
      const listenedPage = page;
      detachListeners = () => {
        try { listenedPage.off('pageerror', onPageError); listenedPage.off('console', onConsole); } catch (_) {}
      };
      // Keep the user agent that Chromium used when this persistent profile signed in.
      // Launching starts at LinkedIn's feed and restores the account's saved session; changing
      // the UA only when a campaign opens its first prospect profile makes one browser session
      // suddenly appear to LinkedIn as a different device. That fingerprint drift can trigger
      // an auth-wall redirect or invalidate the saved session mid-campaign. In particular,
      // never force a Mac/Chrome version header from the worker when the running browser is
      // actually a different Chromium build or platform.

      tracker.record('navigation', 'navigate_profile', { url: prospect.linkedinUrl });
      let navError: string | null = null;
      try {
        await withRecovery(page, 'navigate_profile', async () => {
          try {
            await page.goto(prospect.linkedinUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
          } catch (navErr: any) {
            const msg = navErr.message || '';
            if (msg.includes('ERR_ABORTED') || msg.includes('frame was detached')) {
              // LinkedIn did a client-side redirect — page may still have loaded
              await page.waitForFunction(() => window.location.href !== 'about:blank', { timeout: 5000 }).catch(() => {});
              const currentUrl = page.url();
              if (!currentUrl || currentUrl === 'about:blank') {
                throw new Error(`Navigation aborted to ${prospect.linkedinUrl}. Retrying...`);
              }
            } else if (msg.includes('ERR_INTERNET_DISCONNECTED') || msg.includes('ERR_NAME_NOT_RESOLVED')) {
              throw navErr;
            } else {
              throw navErr;
            }
          }
        }, { userId, campaignId, prospectId });
        await page.waitForSelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"], main', { timeout: 10000 }).catch(() => {});
      } catch (err: any) {
        navError = err.message || 'Navigation failed';
      }

      // A reused tab still shows the PREVIOUS profile when this navigation fails/aborts; never
      // analyze that. Require the loaded URL to be this prospect's profile (auth wall handled
      // by step 2 below, so a login redirect still reaches the SESSION_LOGGED_OUT path).
      if (!navError) {
        const landedUrl = safeGetUrl(page) || '';
        if (!isSameLinkedInProfile(landedUrl, prospect.linkedinUrl) && !isAuthWallUrl(landedUrl) && !(await isLoggedOutPage(page).catch(() => false))) {
          navError = `Navigation did not land on the target profile (expected ${prospect.linkedinUrl}, got ${landedUrl || 'unknown'}).`;
        }
      }
      const step1Url = safeGetUrl(page);
      const step1Passed = !navError && !!step1Url && step1Url !== 'about:blank';
      await emitStep(makeStepResult(1, 'OPEN_PROFILE', {
        passed: step1Passed,
        currentUrl: step1Url,
        actionExecuted: true,
        domCaptured: step1Passed,
        error: navError || undefined,
        details: { expected_url: prospect.linkedinUrl }
      }));
      if (!step1Passed) {
        throw new Error(navError || 'Profile navigation failed — page is about:blank');
      }

      // ══════════════════════════════════════════════════════════════════════
      // [02] AUTH_CHECK
      // Pre:  page navigated
      // Act:  check li_at session cookie; capture DOM signals (single evaluate)
      // Post: user is authenticated (li_at present OR #global-nav visible without login form)
      // On fail → return SESSION_LOGGED_OUT (never retried — logging back in is required)
      // ══════════════════════════════════════════════════════════════════════

      const allPagesForCookies = await browser.pages();
      let liAtFound = false;
      let liAtCookie: any = null;
      for (const p of allPagesForCookies) {
        try {
          const pageCookies = await p.cookies('https://www.linkedin.com');
          const found = pageCookies.find((c: any) => c.name === 'li_at');
          if (found) { liAtFound = true; liAtCookie = found; break; }
        } catch (_) {}
      }
      // Also check current page cookies after navigation
      if (!liAtFound) {
        try {
          const navCookies = await page.cookies('https://www.linkedin.com');
          const found = navCookies.find((c: any) => c.name === 'li_at');
          if (found) { liAtFound = true; liAtCookie = found; }
        } catch (_) {}
      }

      // DOM signals captured ONCE and reused for both the login decision and the diagnostic
      // snapshot — previously two separate evaluate() calls taken at different moments
      // produced a race where the decision said LOGGED_IN but the snapshot showed login_form=true.
      // Fail safe: if evaluate times out (login overlay hanging JS context), treat as logged out.
      let domSignals: { hasGlobalNav: boolean; hasPasswordField: boolean; hasLoginForm: boolean; hasGuestCopy: boolean; hasProfileTopcard: boolean; title: string } | null = null;
      let domSignalsFailed = false;
      try {
        domSignals = await page.evaluate(() => {
          const hasGlobalNav = !!document.querySelector('#global-nav');
          const hasPasswordField = !!document.querySelector('input[type="password"]');
          const hasLoginForm = !!document.querySelector('form[action*="login"], form[action*="checkpoint/lg"], form.login__form, #username[name="session_key"], input[name="session_password"]');
          const text = (document.body?.innerText || '').toLowerCase();
          const hasGuestCopy = ['join linkedin', 'agree & join', 'sign in to access', 'may be private', 'already on linkedin']
            .some(phrase => text.includes(phrase));
          const hasProfileTopcard = !!document.querySelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"]');
          return { hasGlobalNav, hasPasswordField, hasLoginForm, hasGuestCopy, hasProfileTopcard, title: document.title };
        });
      } catch (_) {
        // Evaluate failed or timed out — fail SAFE toward logged-out, not logged-in.
        // The old .catch(() => false) on isLoggedOutGuestPage did the opposite and caused
        // the bot to spend ~30 minutes clicking buttons on a login page (confirmed live).
        domSignalsFailed = true;
      }

      // A revoked session keeps its li_at cookie, so the cookie alone is never proof of sign-in:
      // a password field / login form with no signed-in #global-nav means signed out regardless
      // (previously skipped whenever the cookie existed → CONNECT_BUTTON_MISSING instead of
      // SESSION_LOGGED_OUT). Without a cookie, guest copy / unreadable DOM is signed out too.
      const hadLiAtCookie = liAtFound;
      liAtFound = !isSignedOut(
        domSignalsFailed || !domSignals ? null : { ...domSignals, url: safeGetUrl(page) || '' },
        hadLiAtCookie
      );

      // SESSION_CHECK diagnostic log (kept for historical consistency and external tooling)
      try {
        const currentUrl = page.url();
        const expiresInHours = liAtCookie?.expires
          ? Math.round((liAtCookie.expires * 1000 - Date.now()) / 3600000)
          : null;
        const fields = Object.entries({
          url: currentUrl,
          li_at_present: liAtFound && !!liAtCookie,
          li_at_domain: liAtCookie?.domain ?? null,
          li_at_expires_in_hours: expiresInHours,
          page_title: domSignals?.title ?? null,
          global_nav: domSignals?.hasGlobalNav ?? null,
          login_form: domSignals?.hasPasswordField ?? null,
          profile_topcard: domSignals?.hasProfileTopcard ?? null,
          authwall_url: /\/authwall|\/login|\/uas\/login|\/signup/i.test(currentUrl),
          dom_eval_failed: domSignalsFailed,
        }).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`).join(' ');
        await logOutreachEvent(userId, campaignId, prospectId, 'SESSION_CHECK', `${fields} result=${liAtFound ? 'LOGGED_IN' : 'LOGGED_OUT'}`);
      } catch (_) {}

      await emitStep(makeStepResult(2, 'AUTH_CHECK', {
        passed: liAtFound,
        currentUrl: safeGetUrl(page),
        domCaptured: !domSignalsFailed,
        domEvalFailed: domSignalsFailed,
        elementFound: liAtFound && !!liAtCookie,
        details: {
          li_at_present: liAtFound && !!liAtCookie,
          global_nav: domSignals?.hasGlobalNav ?? null,
          login_form: domSignals?.hasPasswordField ?? null,
          dom_eval_failed: domSignalsFailed,
          AUTHENTICATED: liAtFound,
        },
        error: liAtFound ? undefined : 'li_at cookie absent and page shows login/guest state'
      }));

      if (!liAtFound) {
        tracker.record('error', 'session_expired');
        await logOutreachEvent(userId, campaignId, prospectId, 'SESSION_EXPIRED', `LinkedIn session not active. Please log in to LinkedIn in the browser.`);
        await sendNotification(userId, campaignId, 'SESSION_EXPIRED', `LinkedIn session expired. Please log in to LinkedIn.`);
        return handleOutcome({ status: 'FAILED', errorCode: 'SESSION_LOGGED_OUT', errorMessage: 'Not logged into LinkedIn. Please open the browser and log in.' });
      }

      // ══════════════════════════════════════════════════════════════════════
      // [03] PROFILE_DOM_VALIDATED
      // Pre:  authenticated
      // Act:  analyzeProfileState; wait for LinkedIn SPA hydration to clear spinner
      // Post: profile fully loaded, no captcha, no weekly limit, it's a person profile
      // On fail (load timeout) → throw (outer loop retries)
      // On fail (captcha/limit) → return BLOCKED (never retried)
      // ══════════════════════════════════════════════════════════════════════

      await logOutreachEvent(userId, campaignId, prospectId, 'STATE_CHECKING', `Checking relationship status...`);
      pageState = await analyzeProfileState(page, { expectedName });
      tracker.record('state_check', 'analyze_profile', pageState);

      // LinkedIn's SPA can still be rendering (spinner visible) when we snapshot the page —
      // isLoaded alone only checks that the topcard selector exists, not that the SPA has
      // finished hydrating. Clicking while the spinner is still up was producing stale element
      // handles and low-confidence selector misses.
      let loadWaitAttempts = 0;
      while ((!pageState.loadingState.isLoaded || pageState.loadingState.isSpinnerVisible) && loadWaitAttempts < 4) {
        loadWaitAttempts++;
        await new Promise(r => setTimeout(r, 1500));
        pageState = await analyzeProfileState(page, { expectedName });
        tracker.record('state_check', `analyze_profile_recheck_${loadWaitAttempts}`, pageState);
      }

      if (!pageState.loadingState.isLoaded) {
        tracker.record('error', 'profile_not_loaded');
        await emitStep(makeStepResult(3, 'PROFILE_DOM_VALIDATED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          error: 'Profile page did not finish loading after retries'
        }));
        await logOutreachEvent(userId, campaignId, prospectId, 'PROFILE_NOT_FOUND', `Profile page did not finish loading after retries.`);
        throw new Error('LinkedIn profile page did not finish loading.');
      }

      if (pageState.overlayState.hasCaptcha) {
        tracker.record('error', 'captcha_detected');
        await emitStep(makeStepResult(3, 'PROFILE_DOM_VALIDATED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          error: 'CAPTCHA overlay detected', details: { captcha: true }
        }));
        await logOutreachEvent(userId, campaignId, prospectId, 'CAPTCHA_DETECTED', `LinkedIn Captcha detected. Manual verification needed.`);
        return handleOutcome({ status: 'BLOCKED', errorCode: 'CAPTCHA_TRIGGERED', errorMessage: 'Captcha triggered.' });
      }

      if (pageState.overlayState.hasWeeklyLimit) {
        tracker.record('error', 'weekly_limit_detected');
        await emitStep(makeStepResult(3, 'PROFILE_DOM_VALIDATED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          error: 'Weekly invitation limit detected', details: { weeklyLimit: true }
        }));
        await logOutreachEvent(userId, campaignId, prospectId, 'RESTRICTION_DETECTED', `Weekly invitation limit indicator detected on Connect button.`);
        return handleOutcome({ status: 'BLOCKED', errorCode: 'WEEKLY_LIMIT_REACHED', errorMessage: 'Weekly invitation limit indicator detected on Connect button.' });
      }

      if (pageState.profileType === 'company' || pageState.profileType === 'school' || pageState.profileType === 'group') {
        tracker.record('state_check', 'profile_skipped_non_member');
        await emitStep(makeStepResult(3, 'PROFILE_DOM_VALIDATED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          error: `Profile is not a person (type: ${pageState.profileType})`,
          details: { profileType: pageState.profileType }
        }));
        await logOutreachEvent(userId, campaignId, prospectId, 'PROFILE_SKIPPED', `Profile redirected to company/school/group page — Connect not available.`);
        return handleOutcome({ status: 'SKIPPED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage: 'This profile is a company, school, or group page.' });
      }

      await emitStep(makeStepResult(3, 'PROFILE_DOM_VALIDATED', {
        passed: true, currentUrl: safeGetUrl(page), domCaptured: true,
        details: {
          PROFILE_DOM_VALID: true,
          isLoaded: pageState.loadingState.isLoaded,
          relationship: pageState.relationship,
          profileType: pageState.profileType,
          connectLocation: pageState.connectLocation,
          availableActions: pageState.availableActions,
        }
      }));

      // Early exits for already-connected / pending states (no further steps needed)
      if (pageState.relationship === '1st') {
        tracker.record('state_check', 'relationship_1st_degree');
        await logOutreachEvent(userId, campaignId, prospectId, 'CONNECTED_DETECTED', `Already connected (1st degree).`);
        return handleOutcome({ status: 'CONNECTED' });
      }
      if (pageState.availableActions.includes('pending')) {
        tracker.record('state_check', 'relationship_pending');
        await logOutreachEvent(userId, campaignId, prospectId, 'PENDING_DETECTED', `Invitation already pending (before this run acted — not a new send).`);
        return handleOutcome({ status: 'PENDING', alreadyPending: true });
      }

      // ══════════════════════════════════════════════════════════════════════
      // [04] CONNECT_FOUND
      // Pre:  valid profile DOM, not already connected/pending
      // Act:  determine Connect button location; verify it is actionable
      // Post: connectLocation is reachable ('card' or 'more'), not 'none'
      // On fail → return FAILED immediately (not retried — same DOM on retry)
      // ══════════════════════════════════════════════════════════════════════

      await logOutreachEvent(userId, campaignId, prospectId, 'BUTTON_SEARCHING', `Searching for Connect button...`);

      // verifyConnectButtonActionable is diagnostic — does not gate execution; a false
      // result means the element wasn't confirmed visible but we still attempt the click.
      const connectActionable = await verifyEngine.verifyConnectButtonActionable(page, pageState.connectLocation);
      const connectFound = pageState.connectLocation !== 'none';

      await emitStep(makeStepResult(4, 'CONNECT_FOUND', {
        passed: connectFound,
        currentUrl: safeGetUrl(page),
        domCaptured: true,
        expectedElement: 'Connect button',
        elementFound: connectFound,
        elementVisible: connectActionable,
        elementEnabled: connectActionable,
        details: { connectLocation: pageState.connectLocation, CONNECT_BUTTON_FOUND: connectFound }
      }));

      if (!connectFound) {
        tracker.record('error', 'connect_button_missing');
        await logOutreachEvent(userId, campaignId, prospectId, 'BUTTON_MISSING', `Connect button not found on this profile.`);
        return handleOutcome({ status: 'FAILED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage: 'Connect button unavailable.' });
      }

      // ══════════════════════════════════════════════════════════════════════
      // [05] CONNECT_CLICKED
      // Pre:  connect button found and reachable
      // Act:  click Connect (via More dropdown or directly on card)
      // Post: connection invitation dialog opened, OR invite sent instantly
      // On fail → throw (let existing catch classify and handle)
      // ══════════════════════════════════════════════════════════════════════

      // noteTextarea is declared here so it is accessible in both the note steps (7-9)
      // and the send step (10), which run in the same try-block scope.
      let noteTextarea: any = null;

      if (pageState.connectLocation === 'more') {
        tracker.record('action', 'open_more_and_click_connect');
        await logOutreachEvent(userId, campaignId, prospectId, 'OVERFLOW_OPENING', `Opening "More..." dropdown and clicking Connect atomically...`);

        try {
          const clicked = await withRecovery(page, 'open_more_and_click_connect', async () => {
            // Dismiss any previously open dropdown before we start
            try { await page.keyboard.press('Escape'); } catch (_) {}
            await new Promise(r => setTimeout(r, 300));
            await logOutreachEvent(userId, campaignId, prospectId, 'URL_TRACE', `phase=before_more_click url=${page.url()}`);
            const moreBtnFound = await clickMoreDropdown(page, userId, campaignId, prospectId);
            if (!moreBtnFound) {
              throw new Error('More button not found on profile card.');
            }
            await logOutreachEvent(userId, campaignId, prospectId, 'URL_TRACE', `phase=after_more_click url=${page.url()}`);
            await page.waitForSelector('[role="menu"], .artdeco-dropdown__content--is-open, [class*="dropdown__content"]', { timeout: 3000 }).catch(() => {});
            await logOutreachEvent(userId, campaignId, prospectId, 'URL_TRACE', `phase=before_connect_click url=${page.url()}`);
            const connectClicked = await clickConnectButton(page, userId, campaignId, prospectId, expectedName);
            if (!connectClicked) {
              const recheck = await analyzeProfileState(page, { expectedName });
              if (recheck.relationship === '1st') throw new Error('ALREADY_CONNECTED_1ST_DEGREE');
              throw new Error('Connect item not found inside the More dropdown.');
            }
            await logOutreachEvent(userId, campaignId, prospectId, 'URL_TRACE', `phase=after_connect_click url=${page.url()}`);
            await new Promise(r => setTimeout(r, 1000));
            return true;
          }, {
            userId,
            campaignId,
            prospectId,
            profileUrl: prospect.linkedinUrl,
            verifySucceeded: async () => {
              const ok = await verifyEngine.verifyDialogOpened(page, expectedName);
              // Diagnostic only, no behavior change — clickConnectButton already ran its own
              // inline modal/pending check. When THIS check disagrees, dump the page state.
              if (!ok) {
                const snapshot = await page.evaluate((selConfig: any) => {
                  const dialogEl = (() => {
                    for (const sel of selConfig.dialog.fallbacks) {
                      const el = document.querySelector(sel);
                      if (el) return el;
                    }
                    return null;
                  })();
                  const rect = dialogEl ? dialogEl.getBoundingClientRect() : null;
                  const pendingBtnsAnywhere = Array.from(document.querySelectorAll('button'))
                    .filter(b => ['Pending', 'Invited', 'Withdraw'].includes((b.textContent || '').trim()));
                  return {
                    url: window.location.href,
                    dialogFoundInDom: !!dialogEl,
                    dialogVisible: !!rect && rect.width > 0 && rect.height > 0,
                    pendingButtonCountAnywhere: pendingBtnsAnywhere.length,
                  };
                }, selectors).catch((e: any) => ({ error: e.message }));
                await logOutreachEvent(
                  userId, campaignId, prospectId, 'WARNING',
                  `Outer post-Connect-click check found no dialog/pending state (clickConnectButton's own inline check had reported success). Snapshot: ${JSON.stringify(snapshot)}`
                );
              }
              return ok;
            },
            verifyOutcomeAfterPossibleNavigation: async () => (await checkSentInstantly(page, expectedName)) || (await checkIsNowPending(page, expectedName))
          });

          if (!clicked) {
            // withRecovery returned false (not an exception) — do a late-relationship recheck
            const recheckState = await analyzeProfileState(page, { expectedName });
            if (recheckState.relationship === '1st') {
              tracker.record('state_check', 'relationship_1st_degree_late');
              await logOutreachEvent(userId, campaignId, prospectId, 'CONNECTED_DETECTED', `Already connected (1st degree) — detected after More dropdown check.`);
              await emitStep(createSkipResult(5, 'CONNECT_CLICKED', 'already 1st degree'));
              return handleOutcome({ status: 'CONNECTED' });
            }
            tracker.record('error', 'connect_button_missing');
            await emitStep(makeStepResult(5, 'CONNECT_CLICKED', {
              passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
              expectedElement: 'Connect item inside More dropdown',
              elementFound: false, actionExecuted: true,
              error: 'Connect not found inside More dropdown',
              details: { connectLocation: 'more', CONNECT_BUTTON_FOUND: false }
            }));
            await logOutreachEvent(userId, campaignId, prospectId, 'BUTTON_MISSING', `Connect not found inside "More" dropdown.`);
            return handleOutcome({ status: 'FAILED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage: 'Connect button is not available in More dropdown.' });
          }
        } catch (err: any) {
          if ((err.message || '').includes('ALREADY_CONNECTED_1ST_DEGREE')) {
            tracker.record('state_check', 'relationship_1st_degree_late');
            await logOutreachEvent(userId, campaignId, prospectId, 'CONNECTED_DETECTED', `Already connected (1st degree) — confirmed after dropdown inspection.`);
            await emitStep(createSkipResult(5, 'CONNECT_CLICKED', 'already 1st degree'));
            return handleOutcome({ status: 'CONNECTED' });
          }
          // All other errors (SESSION_LOGGED_OUT, CAPTCHA, recovery exhausted, etc.) re-throw
          // so the outer catch classifies them with the correct errorCode.
          await emitStep(makeStepResult(5, 'CONNECT_CLICKED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: 'Connect via More dropdown', actionExecuted: true,
            error: err.message, details: { connectLocation: 'more' }
          }));
          throw err;
        }
      } else {
        // Direct Connect button on main card
        await logOutreachEvent(userId, campaignId, prospectId, 'BUTTON_FOUND', `Clicking Connect...`);
        tracker.record('action', 'click_connect_button');
        await logOutreachEvent(userId, campaignId, prospectId, 'URL_TRACE', `phase=before_direct_connect_click url=${page.url()}`);
        try {
          const clicked = await withRecovery(page, 'click_connect_button', async () => {
            return clickConnectButton(page, userId, campaignId, prospectId, expectedName);
          }, {
            userId,
            campaignId,
            prospectId,
            profileUrl: prospect.linkedinUrl,
            verifySucceeded: async () => {
              return verifyEngine.verifyDialogOpened(page, expectedName);
            },
            verifyOutcomeAfterPossibleNavigation: async () => (await checkSentInstantly(page, expectedName)) || (await checkIsNowPending(page, expectedName))
          });
          if (!clicked) throw new Error('Could not find and click the Connect button.');
          await logOutreachEvent(userId, campaignId, prospectId, 'URL_TRACE', `phase=after_direct_connect_click url=${page.url()}`);
        } catch (err: any) {
          await emitStep(makeStepResult(5, 'CONNECT_CLICKED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: 'Connect button (direct on card)', actionExecuted: true,
            error: err.message, details: { connectLocation: 'card' }
          }));
          throw err;
        }
      }

      // Wait for the dialog OR a Pending button to appear after the click
      await page.waitForFunction((sel: string) => {
        const getElement = (s: string) => {
          const el = document.querySelector(s);
          if (el) return el;
          const outlet = document.querySelector('#interop-outlet');
          return outlet && outlet.shadowRoot ? outlet.shadowRoot.querySelector(s) : null;
        };
        const modal = getElement(sel);
        const isMainCard = (el: HTMLElement) => {
          let p = el.parentElement;
          while (p && p !== document.body) {
            const cls = (p.className || '').toLowerCase();
            const tag = p.tagName.toLowerCase();
            const aria = (p.getAttribute('aria-label') || '').toLowerCase();
            if (cls.includes('recommend') || cls.includes('people-also') || cls.includes('suggested') || tag === 'aside' || aria.includes('people similar to') || aria.includes('people you may know') || aria.includes('people also viewed')) return false;
            p = p.parentElement;
          }
          return true;
        };
        const isNowPending = Array.from(document.querySelectorAll('button'))
          .filter(isMainCard)
          .some(b => ['Pending', 'Invited', 'Withdraw'].includes(b.textContent?.trim() || ''));
        return !!modal || isNowPending;
      }, { timeout: 5000 }, selectors.dialog.fallbacks.join(', ')).catch(() => {});

      // Check if LinkedIn sent the invite instantly (no dialog shown)
      tracker.record('state_check', 'check_sent_instantly');
      const sentInstantly = await checkSentInstantly(page, expectedName);

      if (sentInstantly) {
        tracker.record('action', 'invite_sent_instantly');
        // Emit step 5 as PASS, then mark steps 6-10 as SKIPPED (not applicable)
        await emitStep(makeStepResult(5, 'CONNECT_CLICKED', {
          passed: true, currentUrl: safeGetUrl(page), domCaptured: true,
          actionExecuted: true, postActionState: 'SENT_INSTANTLY',
          details: { sentInstantly: true, connectLocation: pageState.connectLocation }
        }));
        await emitStep(createSkipResult(6, 'POST_CONNECT_VALIDATED', 'invite sent instantly — no dialog'));
        await emitStep(createSkipResult(7, 'ADD_NOTE_FOUND', 'invite sent instantly'));
        await emitStep(createSkipResult(8, 'NOTE_INPUT_VALIDATED', 'invite sent instantly'));
        await emitStep(createSkipResult(9, 'NOTE_ENTERED', 'invite sent instantly'));
        await emitStep(createSkipResult(10, 'SEND_CLICKED', 'invite sent instantly'));
        await emitStep(makeStepResult(11, 'SEND_CONFIRMED', {
          passed: true, currentUrl: safeGetUrl(page), domCaptured: true,
          postActionState: 'SENT_INSTANTLY',
          details: { SEND_COMPLETED: true, sentInstantly: true }
        }));
        await logOutreachEvent(userId, campaignId, prospectId, 'INVITE_SENT', `Sent instantly (no dialog shown).`);
        return handleOutcome({ status: 'SENT', message: 'Sent instantly', sentThisRun: true });
      }

      await emitStep(makeStepResult(5, 'CONNECT_CLICKED', {
        passed: true, currentUrl: safeGetUrl(page), domCaptured: true,
        actionExecuted: true, postActionState: 'DIALOG_EXPECTED',
        details: { connectLocation: pageState.connectLocation }
      }));

      // ══════════════════════════════════════════════════════════════════════
      // [06] POST_CONNECT_VALIDATED
      // Pre:  Connect clicked, invite not sent instantly
      // Act:  analyze dialog state; verify correct profile URL; confirm invitation dialog
      // Post: dialog is open and confirmed as a connection invitation composer
      // ══════════════════════════════════════════════════════════════════════

      let dialogState = await analyzeProfileState(page, { expectedName });
      tracker.record('state_check', 'dialog_analysis', dialogState);

      // URL slug guard — confirmed live: browser silently navigated to homepage mid-action;
      // selectors.dialog.fallbacks then matched an unrelated interest-picker modal there.
      const currentSlug = (page.url() || '').match(/\/in\/([^/?]+)/i)?.[1]?.toLowerCase();
      const expectedSlug = (prospect.linkedinUrl || '').match(/\/in\/([^/?]+)/i)?.[1]?.toLowerCase();
      if (expectedSlug && currentSlug !== expectedSlug) {
        tracker.record('error', 'unexpected_navigation');
        await emitStep(makeStepResult(6, 'POST_CONNECT_VALIDATED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          error: `Unexpected navigation: expected /in/${expectedSlug}, got ${page.url()}`,
          details: { URL_VALID: false, expectedSlug, currentSlug }
        }));
        await logOutreachEvent(
          userId, campaignId, prospectId, 'WARNING',
          `Unexpected navigation away from the target profile — expected .../in/${expectedSlug}, currently on ${page.url()}. Any dialog found here can't be trusted as the Connect dialog; retrying will re-navigate back.`
        );
        throw new Error(`Navigated away from target profile unexpectedly (now on ${page.url()}).`);
      }

      // Unrelated modal guard — LinkedIn's learning/topic-picker uses the same broad selectors
      if (dialogState.dialogState.isOpen && !(await isConnectInvitationDialog(page))) {
        tracker.record('error', 'unrelated_modal_detected');
        await emitStep(makeStepResult(6, 'POST_CONNECT_VALIDATED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          expectedElement: 'Connection invitation composer',
          elementFound: true, elementVisible: true, elementEnabled: false,
          error: 'Visible modal is not a verified connection invitation composer'
        }));
        await logOutreachEvent(
          userId, campaignId, prospectId, 'UNRELATED_MODAL_DETECTED',
          `A visible modal is not a verified connection invitation composer. Dismissing it and skipping this prospect without sending anything.`
        );
        try { await page.keyboard.press('Escape'); } catch (_) {}
        return handleOutcome({
          status: 'SKIPPED',
          errorCode: 'UI_INTERACTION_ERROR',
          errorMessage: 'An unrelated LinkedIn modal appeared instead of the connection invitation composer.'
        });
      }

      if (!dialogState.dialogState.isOpen && !dialogState.dialogState.hasSend) {
        await emitStep(makeStepResult(6, 'POST_CONNECT_VALIDATED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          expectedElement: 'Connection invitation dialog',
          elementFound: false,
          error: 'No connection dialog appeared after clicking Connect'
        }));
        throw new Error('No connection dialog appeared after clicking Connect.');
      }

      // Skeleton-state guard — LinkedIn opens the dialog shell immediately but streams its
      // content (buttons + textarea) in via an async API call. Poll up to 8s for real content.
      if (dialogState.dialogState.isOpen && dialogState.dialogState.step === 'none' && !dialogState.dialogState.hasTextarea && !dialogState.dialogState.hasSend) {
        const captureDialogSnapshot = async (): Promise<Record<string, any>> => {
          try {
            return await page.evaluate((selConfig: any) => {
              const getElementByPriority = (list: string[]) => {
                for (const sel of list) { const el = document.querySelector(sel); if (el) return el; }
                const outlet = document.querySelector('#interop-outlet');
                if (outlet && outlet.shadowRoot) { for (const sel of list) { const el = outlet.shadowRoot.querySelector(sel); if (el) return el; } }
                return null;
              };
              const dialogEl = getElementByPriority(selConfig.dialog.fallbacks) as HTMLElement | null;
              if (!dialogEl) return { dialog_exists: false, url: window.location.href };
              const rect = dialogEl.getBoundingClientRect();
              const buttons = Array.from(dialogEl.querySelectorAll('button')) as HTMLElement[];
              return {
                dialog_exists: true,
                dialog_visible: rect.width > 0 && rect.height > 0,
                dialog_text: (dialogEl.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 200),
                buttons_inside_dialog: buttons.map(b => (b.textContent || '').trim()).filter(Boolean).slice(0, 10),
                aria_labels_inside_dialog: buttons.map(b => b.getAttribute('aria-label')).filter(Boolean).slice(0, 10),
                spinner_present: !!dialogEl.querySelector('.loader, [class*="spinner"], .artdeco-loader, .spinner'),
                send_button_present: buttons.some(b => /send/i.test(b.textContent || '')),
                add_note_present: buttons.some(b => /note/i.test(b.textContent || '')),
                url: window.location.href,
              };
            }, selectors);
          } catch (e: any) { return { error: e.message }; }
        };

        const beforeSnapshot = await captureDialogSnapshot();
        await logOutreachEvent(
          userId, campaignId, prospectId, 'CONNECT_DIALOG_STATE',
          `phase=before_wait ${Object.entries(beforeSnapshot).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}`
        );
        await logOutreachEvent(userId, campaignId, prospectId, 'STATE_CHECKING', `Connect dialog in skeleton/loading state — waiting up to 8s for content...`);

        const skeletonWaitStart = Date.now();
        while (
          dialogState.dialogState.step === 'none' &&
          !dialogState.dialogState.hasTextarea &&
          !dialogState.dialogState.hasSend &&
          Date.now() - skeletonWaitStart < 8000
        ) {
          await new Promise(r => setTimeout(r, 500));
          dialogState = await analyzeProfileState(page, { expectedName });
        }

        const afterSnapshot = await captureDialogSnapshot();
        await logOutreachEvent(
          userId, campaignId, prospectId, 'CONNECT_DIALOG_STATE',
          `phase=after_wait ${Object.entries(afterSnapshot).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}`
        );

        if (dialogState.dialogState.step === 'none' && !dialogState.dialogState.hasTextarea && !dialogState.dialogState.hasSend) {
          tracker.record('error', 'dialog_skeleton_timeout');
          await emitStep(makeStepResult(6, 'POST_CONNECT_VALIDATED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: 'Dialog content (buttons + textarea)',
            elementFound: true, elementVisible: true, elementEnabled: false,
            error: 'Connection dialog remained in skeleton/loading state after 8s',
            details: afterSnapshot
          }));
          await logOutreachEvent(userId, campaignId, prospectId, 'WARNING',
            `Connect invitation dialog remained in a loading state after 8s. Closing it and skipping this prospect; no fallback send will be attempted.`);
          await captureDiagnostics(page, fullName, prospectId, attempts, dialogState, consoleErrors, tracker.getEvents());
          try { await page.keyboard.press('Escape'); } catch (_) {}
          return handleOutcome({
            status: 'SKIPPED',
            errorCode: 'UI_INTERACTION_ERROR',
            errorMessage: 'LinkedIn connection invitation dialog remained in a loading state. No fallback send was attempted.'
          });
        }
      }

      await emitStep(makeStepResult(6, 'POST_CONNECT_VALIDATED', {
        passed: true, currentUrl: safeGetUrl(page), domCaptured: true,
        expectedElement: 'Connection invitation composer',
        elementFound: true, elementVisible: true, elementEnabled: true,
        postActionState: 'DIALOG_OPEN',
        details: {
          POST_CONNECT_DOM_CAPTURED: true,
          dialogStep: dialogState.dialogState.step,
          hasTextarea: dialogState.dialogState.hasTextarea,
          hasSend: dialogState.dialogState.hasSend,
        }
      }));

      // ══════════════════════════════════════════════════════════════════════
      // [07] ADD_NOTE_FOUND  [08] NOTE_INPUT_VALIDATED  [09] NOTE_ENTERED
      // Pre:  connection dialog confirmed open
      // Only run when a personalised message is configured.
      // All three are SKIPPED when no message is set (no-note path).
      // ══════════════════════════════════════════════════════════════════════

      let noteUnavailable = false;
      const noteAccountKey = await noteAllowanceKey(userId, prospect.campaign.accountId || null);
      if (finalMessage && noteAllowanceUsedUp(noteAccountKey)) {
        // LinkedIn already said this month's free notes are used up: don't click Add Note and
        // hit the Premium popup again, go straight to Send without a note.
        noteUnavailable = true;
        finalMessage = '';
        await logOutreachEvent(userId, campaignId, prospectId, 'NOTE_FALLBACK',
          'Free custom notes are used up for this month on this LinkedIn account. Sending without a note.');
      }
      if (finalMessage) {
        try {
          noteTextarea = await prepareCampaignNote(page, {
            userId, campaignId, prospectId, profileUrl: prospect.linkedinUrl,
            onNoteAllowanceReached: () => markNoteAllowanceUsedUp(noteAccountKey),
          });
        } catch (error: any) {
          await emitStep(makeStepResult(7, 'ADD_NOTE_FOUND', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: 'Note editor or an enabled Send without a note button',
            elementFound: false, error: error.message
          }));
          throw error;
        }
        if (!noteTextarea) {
          noteUnavailable = true;
          finalMessage = '';
          tracker.record('state_check', 'note_unavailable_fallback');
          await logOutreachEvent(userId, campaignId, prospectId, 'NOTE_FALLBACK',
            'Add Note is unavailable. Using the verified Send without a note option.');
        }
      }

      if (!finalMessage) {
        const reason = noteUnavailable ? 'Add Note unavailable; sending without a note' : 'no message configured';
        await emitStep(createSkipResult(7, 'ADD_NOTE_FOUND', reason));
        await emitStep(createSkipResult(8, 'NOTE_INPUT_VALIDATED', reason));
        await emitStep(createSkipResult(9, 'NOTE_ENTERED', reason));
      } else {
        const textareaFoundAfterNote = await verifyEngine.verifyTextareaExists(page);
        await emitStep(makeStepResult(7, 'ADD_NOTE_FOUND', {
          passed: textareaFoundAfterNote, currentUrl: safeGetUrl(page), domCaptured: true,
          expectedElement: 'Note textarea',
          elementFound: textareaFoundAfterNote,
          elementVisible: textareaFoundAfterNote,
          elementEnabled: textareaFoundAfterNote,
          details: {
            ADD_NOTE_FOUND: textareaFoundAfterNote,
            ADD_NOTE_VISIBLE: textareaFoundAfterNote,
            ADD_NOTE_ENABLED: textareaFoundAfterNote,
            dialogStep: dialogState.dialogState.step,
          }
        }));

        // ── [08] NOTE_INPUT_VALIDATED ─────────────────────────────────────
        // Pre:  textarea confirmed present
        // Act:  get a live element handle to the textarea
        // Post: textarea element is interactive
        noteTextarea = await getInvitationEditor(page);

        if (!noteTextarea) {
          const inputState = await getMessageInputState(page);
          await emitStep(makeStepResult(8, 'NOTE_INPUT_VALIDATED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: 'Note textarea / contenteditable input',
            elementFound: false,
            error: 'No editable input found inside the invitation composer',
            details: { NOTE_INPUT_FOUND: false, ...inputState }
          }));
          await logOutreachEvent(userId, campaignId, prospectId, 'MESSAGE_INPUT_STATE',
            Object.entries(inputState).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' '));
          return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: 'MESSAGE_INPUT_FAILED: No editable input was found inside the invitation composer.' });
        }

        await emitStep(makeStepResult(8, 'NOTE_INPUT_VALIDATED', {
          passed: true, currentUrl: safeGetUrl(page), domCaptured: true,
          expectedElement: 'Note textarea / contenteditable input',
          elementFound: true, elementVisible: true, elementEnabled: true,
          details: { NOTE_INPUT_FOUND: true }
        }));

        // ── [09] NOTE_ENTERED ─────────────────────────────────────────────
        // Pre:  textarea found and validated
        // Act:  type the personalised message
        // Post: textarea content matches the expected message text

        tracker.record('action', 'type_message', { messageLength: finalMessage.length });
        await logOutreachEvent(userId, campaignId, prospectId, 'MESSAGE_TYPING', `Typing personalized note...`);
        try {
          await withRecovery(page, 'type_message', async () => {
            await typeMessage(page, finalMessage, { userId, campaignId, prospectId });
          }, {
            userId,
            campaignId,
            prospectId,
            profileUrl: prospect.linkedinUrl,
            verifySucceeded: async () => {
              return verifyEngine.verifyMessageTextMatches(page, finalMessage);
            }
          });
        } catch (err: any) {
          await emitStep(makeStepResult(9, 'NOTE_ENTERED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            actionExecuted: true, error: err.message,
            details: { NOTE_TEXT_LENGTH: finalMessage.length }
          }));
          throw err;
        }

        const noteVerified = await verifyEngine.verifyMessageTextMatches(page, finalMessage);
        await emitStep(makeStepResult(9, 'NOTE_ENTERED', {
          passed: noteVerified, currentUrl: safeGetUrl(page), domCaptured: true,
          actionExecuted: true,
          details: {
            NOTE_TEXT_PRESENT: noteVerified,
            NOTE_TEXT_LENGTH: finalMessage.length,
            NOTE_TEXT_VERIFIED: noteVerified,
          },
          error: noteVerified ? undefined : 'Text typed but could not be verified in textarea'
        }));
      }

      // ══════════════════════════════════════════════════════════════════════
      // [10] SEND_CLICKED
      // Pre:  note entered (message path) OR no-note path confirmed
      // Act:  click Send (with note) or Send without a note
      // Post: dialog dismisses, or invite transitions to pending state
      // ══════════════════════════════════════════════════════════════════════

      // verifySendButtonReady is diagnostic — does not gate execution; result
      // is logged as SEND_BUTTON_FOUND/VISIBLE/ENABLED evidence fields.
      const noNoteButton = finalMessage ? null : await getInvitationNoteButton(page, 'sendWithoutNote');
      const sendReady = finalMessage ? await verifyEngine.verifySendButtonReady(page) : !!noNoteButton;
      if (noNoteButton) await noNoteButton.dispose();
      let sent = false;

      if (finalMessage && noteTextarea) {
        // Message path — Send the connection request with the typed note
        await logOutreachEvent(userId, campaignId, prospectId, 'INVITE_SENDING', `Dispatching connection request to ${fullName}...`);
        tracker.record('action', 'click_send_invitation');
        sendAttempted = true;
        try {
          // Send is not safe to replay: a slow response can look like a failed click
          // even after LinkedIn has accepted the invitation.
          sent = await clickSend(page, userId, campaignId, prospectId);
        } catch (err: any) {
          await emitStep(makeStepResult(10, 'SEND_CLICKED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: 'Send button',
            elementFound: sendReady, elementEnabled: sendReady,
            actionExecuted: true, error: err.message,
            details: { hasNote: true, SEND_BUTTON_FOUND: sendReady, SEND_BUTTON_ENABLED: sendReady }
          }));
          throw err;
        }
        if (!sent) {
          await emitStep(makeStepResult(10, 'SEND_CLICKED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: 'Send button',
            elementFound: sendReady, actionExecuted: true,
            error: 'Send button not found in connection dialog',
            details: { hasNote: true }
          }));
          throw new Error('Send button not found in connection dialog.');
        }
      } else if (!finalMessage) {
        // No-note path — Send without a note
        tracker.record('action', 'click_send_without_note');
        sendAttempted = true;
        try {
          await sendCampaignWithoutNote(page, prospect.linkedinUrl);
          sent = true;
        } catch (err: any) {
          await emitStep(makeStepResult(10, 'SEND_CLICKED', {
            passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
            expectedElement: '"Send without a note" button',
            elementFound: sendReady, elementEnabled: sendReady,
            actionExecuted: true, error: err.message,
            details: { hasNote: false, SEND_BUTTON_FOUND: sendReady }
          }));
          throw err;
        }
      } else {
        throw new Error('MESSAGE_INPUT_FAILED: No verified note editor available for sending.');
      }

      await emitStep(makeStepResult(10, 'SEND_CLICKED', {
        passed: sent, currentUrl: safeGetUrl(page), domCaptured: true,
        expectedElement: finalMessage ? 'Send button' : '"Send without a note" button',
        elementFound: sendReady, elementVisible: sendReady, elementEnabled: sendReady,
        actionExecuted: true, postActionState: 'SEND_EXECUTED',
        details: {
          hasNote: !!finalMessage,
          SEND_BUTTON_FOUND: sendReady,
          SEND_BUTTON_VISIBLE: sendReady,
          SEND_BUTTON_ENABLED: sendReady,
        }
      }));

      // ══════════════════════════════════════════════════════════════════════
      // [11] SEND_CONFIRMED
      // Pre:  Send was clicked
      // Act:  wait for dialog to close; check for weekly limit; confirm pending state
      // Post: dialog dismissed, no limits hit, prospect is in pending/sent state
      // ══════════════════════════════════════════════════════════════════════

      await page.waitForFunction((sel: string) => {
        const getElement = (s: string) => {
          const el = document.querySelector(s);
          if (el) return el;
          const outlet = document.querySelector('#interop-outlet');
          return outlet && outlet.shadowRoot ? outlet.shadowRoot.querySelector(s) : null;
        };
        const modal = getElement(sel);
        if (!modal) return true;
        const txt = (modal.textContent || '').toLowerCase();
        const hasLimit = txt.includes('limit') && !txt.includes('unlimited');
        return hasLimit || txt.includes('weekly limit') || txt.includes('reached the weekly') || txt.includes('out of invitations') || txt.includes('try again');
      }, { timeout: 5000 }, selectors.dialog.fallbacks.join(', ')).catch(() => {});

      // The no-note path already confirmed Pending and must not repeat Send.
      const verification = finalMessage
        ? await verifyModalClosedAndLimits(page, isNewPage, userId, campaignId, prospectId)
        : { modalStillOpen: false };
      tracker.record('state_check', 'verify_modal_closed', verification);

      if (verification.modalStillOpen) {
        await emitStep(makeStepResult(11, 'SEND_CONFIRMED', {
          passed: false, currentUrl: safeGetUrl(page), domCaptured: true,
          postActionState: verification.isBlocked ? 'WEEKLY_LIMIT_HIT' : 'MODAL_STILL_OPEN',
          error: verification.error,
          details: { SEND_COMPLETED: false, MODAL_CLOSED: false }
        }));
        if (verification.isBlocked) {
          return handleOutcome({ status: 'BLOCKED', errorCode: 'WEEKLY_LIMIT_REACHED', errorMessage: verification.error });
        }
        return handleOutcome({ status: 'SKIPPED', errorCode: 'SEND_UNCONFIRMED', errorMessage: verification.error });
      }

      // SENT requires the composer closed AND (top-card Pending for this prospect OR an explicit
      // "invitation sent" toast) on THIS prospect's profile — for both the note and no-note
      // paths. Anything else is SEND_UNCONFIRMED → REVIEW_REQUIRED. Send is never clicked again.
      const isNowPending = await verifyEngine.pollCondition(async () =>
        isSameLinkedInProfile(page.url(), prospect.linkedinUrl) && await checkIsNowPending(page, expectedName), 8000, 400);
      if (!isNowPending) {
        if (await isLoggedOutPage(page).catch(() => false)) {
          return handleOutcome({ status: 'SKIPPED', errorCode: 'SEND_UNCONFIRMED', sessionExpired: true, errorMessage: 'Send was clicked, then LinkedIn signed the account out before Pending could be confirmed. Check the profile before retrying.' });
        }
        return handleOutcome({ status: 'SKIPPED', errorCode: 'SEND_UNCONFIRMED', errorMessage: 'Send was clicked, but LinkedIn did not show Pending or an invitation-sent confirmation. Check the profile before retrying.' });
      }
      await logOutreachEvent(userId, campaignId, prospectId, 'INVITE_SENT', `Connection request sent to ${fullName} successfully.`);

      const isPendingBtnVisible = await verifyEngine.verifyPendingButtonAppears(page, expectedName);
      if (!isPendingBtnVisible) {
        await logOutreachEvent(userId, campaignId, prospectId, 'WARNING', `Pending state button did not appear on main card.`);
      } else {
        await logOutreachEvent(userId, campaignId, prospectId, 'STATE_CHECKING', `Verified Pending button successfully rendered.`);
      }

      await emitStep(makeStepResult(11, 'SEND_CONFIRMED', {
        passed: true, currentUrl: safeGetUrl(page), domCaptured: true,
        postActionState: isNowPending ? 'PENDING' : 'SENT',
        details: {
          SEND_COMPLETED: true,
          MODAL_CLOSED: true,
          PENDING_STATE: isNowPending,
          PENDING_BUTTON_VISIBLE: isPendingBtnVisible,
        }
      }));

      // Audit log
      await prisma.auditLog.create({
        data: {
          userId, campaignId, prospectId,
          action: 'SEND_CONNECTION_REQUEST',
          ip: null,
          browserVersion: 'Puppeteer Chromium',
          executorVersion: 'Executor v3.1'
        }
      });

      // Verify invitation count updated in DB
      const finalDbCount = await verifyEngine.getDbInvitationCount(userId, campaignId);
      if (finalDbCount <= initialDbCount) {
        await logOutreachEvent(userId, campaignId, prospectId, 'WARNING', `Invitation count in database did not update. Initial: ${initialDbCount}, Final: ${finalDbCount}`);
      } else {
        await logOutreachEvent(userId, campaignId, prospectId, 'STATE_CHECKING', `Verified database invitation count updated successfully. Count: ${finalDbCount}`);
      }

      return handleOutcome({ status: 'SENT', message: finalMessage, sentThisRun: true });

    } catch (error: any) {
      tracker.record('error', 'exception_thrown', { message: error.message });
      await logOutreachEvent(userId, campaignId, prospectId, 'INTERRUPTION', `Error: ${error.message}`);

      // After Send is attempted, even a timeout or logout cannot prove the request
      // failed. Never run the outer retry loop against this prospect automatically.
      if (sendAttempted) {
        return handleOutcome({ status: 'SKIPPED', errorCode: 'SEND_UNCONFIRMED', sessionExpired: (error.message || '').startsWith('SESSION_LOGGED_OUT'), errorMessage: `Send outcome could not be confirmed: ${error.message}. Check LinkedIn before retrying.` });
      }

      // SESSION_LOGGED_OUT sentinel — thrown by recovery.ts when it detects the browser is on
      // LinkedIn's login/auth-wall page mid-action. classifyError() doesn't recognise this
      // message and falls through to UI_INTERACTION_ERROR, which retries unnecessarily.
      // Intercept here and return immediately so the campaign runner can pause the campaign.
      if ((error.message || '').startsWith('SESSION_LOGGED_OUT')) {
        tracker.record('error', 'session_expired_mid_recovery');
        await logOutreachEvent(userId, campaignId, prospectId, 'SESSION_EXPIRED', `LinkedIn session not active. Please log in to LinkedIn in the browser.`);
        await sendNotification(userId, campaignId, 'SESSION_EXPIRED', `LinkedIn session expired. Please log in to LinkedIn.`);
        return handleOutcome({ status: 'FAILED', errorCode: 'SESSION_LOGGED_OUT', errorMessage: 'LinkedIn session expired mid-action. Please log back in.' });
      }

      if (isProxyFailure(error.message)) {
        return handleOutcome({ status: 'FAILED', errorCode: 'PROXY_FAILURE', errorMessage: 'Proxy connection or authentication failed. Verify proxy server, username, and password before resuming.' });
      }

      // A CAPTCHA detected mid-action is an account-level restriction, not a transient UI glitch
      if ((error.message || '').includes('CAPTCHA triggered')) {
        tracker.record('error', 'captcha_detected_mid_action');
        await logOutreachEvent(userId, campaignId, prospectId, 'CAPTCHA_DETECTED', `LinkedIn Captcha detected mid-action. Manual verification needed.`);
        return handleOutcome({ status: 'BLOCKED', errorCode: 'CAPTCHA_TRIGGERED', errorMessage: 'Captcha triggered.' });
      }

      if ((error.message || '').startsWith('NO_NOTE_SEND_UNCONFIRMED')) {
        return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: error.message });
      }

      // Message-editor failures are deterministic DOM-state failures — no value in replaying
      if ((error.message || '').includes('MESSAGE_INPUT_FAILED') || (error.message || '').includes('Typed text verification failed')) {
        const inputState = await getMessageInputState(page).catch((e: any) => ({ error: e.message }));
        await logOutreachEvent(userId, campaignId, prospectId, 'MESSAGE_INPUT_STATE',
          Object.entries(inputState).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' '));
        return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: 'MESSAGE_INPUT_FAILED: invitation note editor could not be verified; no invitation was sent.' });
      }

      // These two only surface after withRecovery's own 5-strategy ladder is exhausted —
      // retrying the outer sequence up to 2 more times doesn't help and hammers the same
      // profile, which is exactly the erratic non-human pattern that preceded real logouts.
      if (
        (error.message || '').includes('Connect item not found inside the More dropdown') ||
        (error.message || '').includes('More button not found on profile card')
      ) {
        tracker.record('error', 'connect_unreachable_after_recovery');
        await logOutreachEvent(userId, campaignId, prospectId, 'BUTTON_MISSING',
          `Connect option not reachable on this profile after full recovery attempt — skipping rather than repeating the same interaction against it.`);
        return handleOutcome({ status: 'SKIPPED', errorCode: 'CONNECT_BUTTON_MISSING', errorMessage: error.message });
      }

      // Generalises the fix above to every action withRecovery drives — its final throw
      // always carries this prefix once its full 5-strategy ladder is exhausted.
      if ((error.message || '').startsWith('Recovery engine could not restore state for')) {
        tracker.record('error', 'recovery_ladder_exhausted');
        await logOutreachEvent(userId, campaignId, prospectId, 'BUTTON_MISSING',
          `Recovery attempts exhausted for this step — skipping rather than repeating the same interaction against it (repeated retries risk LinkedIn treating the pattern as automated and forcing a re-login). ${error.message}`);
        return handleOutcome({ status: 'SKIPPED', errorCode: 'UI_INTERACTION_ERROR', errorMessage: error.message });
      }

      const { isTimeout, isDisconnect, errorCode } = classifyError(error);

      if (attempts >= maxAttempts) {
        await logOutreachEvent(userId, campaignId, prospectId, 'INVITE_FAILED', `Failed after ${maxAttempts} attempts.`);
        // Let handleOutcome capture diagnostics (screenshot, dialog HTML) off the still-live
        // page before closing it — closing page here first would make that capture a no-op.
        return handleOutcome({ status: 'FAILED', errorCode, errorMessage: error.message });
      }

      // Not the final attempt — close this page (if we opened it) so the next retry starts clean
      if (isNewPage && page) {
        try { await page.close(); } catch (_) {}
      }
      page = null;

      const sleepMs = getRetryDelay(isTimeout);
      await logOutreachEvent(userId, campaignId, prospectId, 'RETRY_SCHEDULED', `Retrying in ${sleepMs / 1000}s...`);
      await new Promise(r => setTimeout(r, sleepMs));
    } finally {
      detachListeners();
    }
  }

  return handleOutcome({ status: 'FAILED', errorCode: 'UNKNOWN_ERROR', errorMessage: 'Execution loop ended unexpectedly.' });
}

export async function checkRelationshipAtUrl(userId: string, linkedinUrl: string, accountId?: string): Promise<{ relationship: string } | null> {
  let browser: any;
  try {
    browser = await launchBrowser(userId, accountId);
  } catch (err: any) {
    console.error(`[Verify] Could not get browser session for user ${userId}:`, err.message);
    return null;
  }

  let page: any = null;
  let isNewPage = false;
  try {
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

    // A failed navigation used to be swallowed and the reused tab's PREVIOUS profile analyzed,
    // producing wrong ACCEPTED/IGNORED verdicts. Any doubt about what is on screen → null
    // ("could not check"), which every caller treats as "leave status untouched".
    try {
      await page.goto(linkedinUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (navErr: any) {
      const msg = navErr?.message || '';
      if (!(msg.includes('ERR_ABORTED') || msg.includes('frame was detached'))) throw navErr;
      await page.waitForFunction(() => window.location.href !== 'about:blank', { timeout: 5000 }).catch(() => {});
    }
    if (isCheckpointUrl(page.url()) || await isLoggedOutPage(page).catch(() => true)) {
      console.warn('[Verify] Relationship check skipped: LinkedIn is showing a sign-in/checkpoint page.');
      return null;
    }
    if (!isSameLinkedInProfile(page.url(), linkedinUrl)) {
      console.warn('[Verify] Relationship check skipped: the loaded page is not the requested profile.');
      return null;
    }
    const state = await analyzeProfileState(page);
    if (!state.loadingState.isLoaded) return null;
    return { relationship: state.relationship };
  } catch (err: any) {
    console.error(`[Verify] Failed to verify relationship at ${linkedinUrl}:`, err.message);
    return null;
  } finally {
    if (isNewPage && page) {
      try { await page.close(); } catch (_) {}
    }
  }
}

/**
 * Revisit a campaign prospect's profile and check their REAL current relationship degree.
 * Used to verify whether a sent invitation was actually accepted — never guessed or randomized.
 */
export async function verifyProspectRelationship(prospectId: string): Promise<{ relationship: string } | null> {
  const prospect = await prisma.campaignProspect.findUnique({
    where: { id: prospectId },
    include: { campaign: true }
  });
  if (!prospect) return null;

  return checkRelationshipAtUrl(prospect.campaign.userId, prospect.linkedinUrl, prospect.campaign.accountId || undefined);
}

const CONNECTION_REQUEST_VERIFY_COOLDOWN_HOURS = 24;
const CONNECTION_REQUEST_MAX_VERIFICATIONS_PER_TICK = 5;

/**
 * The manual-draft equivalent of the campaign engine's verifyInvitedProspects — revisits a
 * bounded batch of SENT (non-campaign) connection requests and checks their REAL relationship
 * status via checkRelationshipAtUrl, flipping to ACCEPTED only on a genuine 1st-degree match.
 * Intentionally simpler than the campaign path: no expiry/auto-fail, since that's not the bug
 * being fixed here.
 */
export async function verifySentConnectionRequests() {
  const cooldownCutoff = new Date(Date.now() - CONNECTION_REQUEST_VERIFY_COOLDOWN_HOURS * 60 * 60 * 1000);
  const dueForCheck = await prisma.connectionRequest.findMany({
    where: {
      status: 'SENT',
      linkedinUrl: { not: null },
      OR: [
        { lastVerifiedAt: null },
        { lastVerifiedAt: { lte: cooldownCutoff } }
      ]
    },
    orderBy: { lastVerifiedAt: 'asc' },
    take: CONNECTION_REQUEST_MAX_VERIFICATIONS_PER_TICK
  });

  for (const draft of dueForCheck) {
    const linkedinUrl = draft.linkedinUrl;
    if (!linkedinUrl) continue;

    const result = await withAccountLock(draft.userId, () => checkRelationshipAtUrl(draft.userId, linkedinUrl));
    if (!result) {
      // Couldn't load the profile this time (network/browser issue) — leave status untouched.
      await prisma.connectionRequest.update({ where: { id: draft.id }, data: { lastVerifiedAt: new Date() } });
      continue;
    }

    if (result.relationship === '1st') {
      await prisma.connectionRequest.update({
        where: { id: draft.id },
        data: { status: 'ACCEPTED', acceptedAt: new Date(), lastVerifiedAt: new Date() }
      });
      console.log(`[Verify] ${draft.name} accepted a manually-sent connection request.`);
    } else {
      await prisma.connectionRequest.update({ where: { id: draft.id }, data: { lastVerifiedAt: new Date() } });
    }
  }
}

/**
 * The Prospect equivalent of verifySentConnectionRequests above — same shape (24h cooldown, 5
 * per tick, checkRelationshipAtUrl-based, no expiry/auto-fail), just against prisma.prospect.
 * Deliberately a third near-identical twin rather than a generalization of either existing one:
 * CampaignProspect's version has 21-day auto-expiry tied to Campaign state, ConnectionRequest's
 * has neither — each already differs enough that this codebase duplicates rather than forces a
 * shared abstraction across them.
 */
export async function verifyProspectConnections() {
  const cooldownCutoff = new Date(Date.now() - CONNECTION_REQUEST_VERIFY_COOLDOWN_HOURS * 60 * 60 * 1000);
  const dueForCheck = await prisma.prospect.findMany({
    where: {
      status: 'INVITED',
      OR: [
        { lastVerifiedAt: null },
        { lastVerifiedAt: { lte: cooldownCutoff } }
      ]
    },
    orderBy: { lastVerifiedAt: 'asc' },
    take: CONNECTION_REQUEST_MAX_VERIFICATIONS_PER_TICK
  });

  for (const prospect of dueForCheck) {
    const result = await withAccountLock(prospect.userId, () => checkRelationshipAtUrl(prospect.userId, prospect.linkedinUrl));
    if (!result) {
      await prisma.prospect.update({ where: { id: prospect.id }, data: { lastVerifiedAt: new Date() } });
      continue;
    }

    if (result.relationship === '1st') {
      await prisma.prospect.update({
        where: { id: prospect.id },
        data: { status: 'ACCEPTED', acceptedAt: new Date(), lastVerifiedAt: new Date() }
      });
      console.log(`[Verify] ${prospect.name || prospect.linkedinUrl} accepted a prospecting connection request.`);
    } else {
      await prisma.prospect.update({ where: { id: prospect.id }, data: { lastVerifiedAt: new Date() } });
    }
  }
}

export interface FollowUpResult {
  /** REPLIED: the person already wrote to us, so no follow-up was (or will be) sent. */
  status: 'SENT' | 'FAILED' | 'REPLIED';
  message?: string;
  errorMessage?: string;
  /** FAILED after Send was clicked but delivery could not be verified — do not auto-resend. */
  unconfirmed?: boolean;
  /** FAILED because the template still had {{placeholders}}; nothing was sent. */
  templateUnresolved?: boolean;
}

/**
 * Sends the follow-up message for an already-ACCEPTED prospect, via this account's
 * isolated Puppeteer browser.
 */
/** An Inbox message from this person arrived after we invited them. Matched by full name. */
async function prospectMessagedUs(userId: string, prospect: { firstName: string | null; lastName: string | null; sentAt: Date | null; acceptedAt: Date | null }): Promise<boolean> {
  const fullName = `${prospect.firstName || ''} ${prospect.lastName || ''}`.trim();
  const since = prospect.sentAt || prospect.acceptedAt;
  if (!since || fullName.split(/\s+/).length < 2) return false;
  // REENGAGE rows are our own outgoing drafts, not messages from them.
  const recent = await prisma.suggestedReply.findMany({
    where: { userId, createdAt: { gte: since }, kind: { not: 'REENGAGE' } },
    select: { senderName: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  return recent.some((r) => sameFullName(r.senderName, fullName));
}

export async function executeFollowUpMessage(prospectId: string): Promise<FollowUpResult> {
  const prospect = await prisma.campaignProspect.findUnique({
    where: { id: prospectId },
    include: { campaign: true }
  });
  if (!prospect) {
    return { status: 'FAILED', errorMessage: 'Prospect record not found.' };
  }

  const campaignId = prospect.campaignId;
  const userId = prospect.campaign.userId;

  // Cheap check first: their message may already be in the Inbox.
  if (await prospectMessagedUs(userId, prospect)) {
    await logOutreachEvent(userId, campaignId, prospectId, 'FOLLOWUP_SKIPPED', 'They already replied (message found in the Inbox). No follow-up sent.');
    return { status: 'REPLIED' };
  }

  let finalMessage = '';
  if (prospect.campaign.followUpOption === 'CUSTOM' && prospect.campaign.followUpTemplate) {
    const compiled = await compileMessage(prospect.campaign.followUpTemplate, prospect, userId, campaignId);
    if (compiled.unresolved.length > 0) {
      const errorMessage = `[TEMPLATE_UNRESOLVED] Follow-up template has unresolved placeholders (${compiled.unresolved.map(k => `{{${k}}}`).join(', ')}). Nothing was sent.`;
      await logOutreachEvent(userId, campaignId, prospectId, 'FOLLOWUP_ERROR', errorMessage);
      return { status: 'FAILED', errorMessage, templateUnresolved: true };
    }
    finalMessage = compiled.text;
  } else if (prospect.campaign.followUpOption === 'AI') {
    finalMessage = await generateAiFollowUp(userId, prospect, campaignId, prospect.campaign.accountId);
  } else {
    return { status: 'FAILED', errorMessage: 'Follow-up is enabled but no message option (CUSTOM/AI) is configured.' };
  }

  try {
    const result = await sendFollowUpMessage(prospectId, finalMessage);
    if (result.theyReplied) {
      await logOutreachEvent(userId, campaignId, prospectId, 'FOLLOWUP_SKIPPED', 'They already wrote in the LinkedIn conversation. No follow-up sent.');
      return { status: 'REPLIED' };
    }
    if (result.sent) {
      await logOutreachEvent(userId, campaignId, prospectId, 'FOLLOWUP_SENT', `Follow-up message sent successfully.`);
      return { status: 'SENT', message: finalMessage };
    }
    await logOutreachEvent(userId, campaignId, prospectId, 'FOLLOWUP_ERROR', result.error || 'Unknown error sending follow-up.');
    // unconfirmed: Send WAS clicked in the prospect's conversation but the message could not be
    // seen in the thread afterwards. Callers must NOT clear the claim and resend automatically.
    return { status: 'FAILED', message: finalMessage, errorMessage: result.error, unconfirmed: result.sendAttempted === true };
  } catch (err: any) {
    await logOutreachEvent(userId, campaignId, prospectId, 'FOLLOWUP_ERROR', `Follow-up send failed: ${err.message}`);
    return { status: 'FAILED', message: finalMessage, errorMessage: err.message };
  }
}
