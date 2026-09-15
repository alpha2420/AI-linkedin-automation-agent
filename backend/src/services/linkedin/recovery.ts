import { logOutreachEvent } from './logger';
import { analyzeProfileState } from './analyzer';
import { safeScroll } from './humanEngine';

export interface RecoveryOptions {
  userId: string;
  campaignId: string;
  prospectId: string;
  verifySucceeded?: () => Promise<boolean>;
  /** The original LinkedIn profile URL being visited. When provided, Strategy 4
   * will navigate back to this URL instead of calling page.reload() — which would
   * reload the LinkedIn auth-wall when the session has expired. */
  profileUrl?: string;
  /** Domain-specific "did the real-world action actually happen anyway" check (e.g.
   * checkSentInstantly/checkIsNowPending) — distinct from verifySucceeded because it's only
   * consulted as a last-chance recheck right before declaring SESSION_LOGGED_OUT, specifically
   * for the case where the previous attempt's failure was navigation-shaped (see
   * isNavigationShapedError below): LinkedIn's own click-triggered navigation can plausibly mean
   * the action already succeeded and the "failure" was just the page moving out from under the
   * verification step. Falls back to verifySucceeded when not supplied. */
  verifyOutcomeAfterPossibleNavigation?: () => Promise<boolean>;
  /** Overrides the default 5-attempt ladder. Use a smaller value for actions only ever
   * reached after a condition this codebase already treats as a rate-limit/throttle signal
   * (e.g. the Connect dialog stuck in a skeleton/loading state) — confirmed live, the full
   * ladder's Strategy 4 reload on exactly that condition triggered a real LinkedIn authwall
   * redirect (a genuine session check hitting the real /authwall URL, not a detection false
   * positive). Once already-throttled, more automated interaction — including a reload —
   * plausibly escalates rather than resolves it, so give it one retry instead of the full
   * four-strategy ladder. Defaults to 5, unchanged for every other call site. */
  maxAttempts?: number;
}

// Genuine guest/session-expired routes only — deliberately NOT /checkpoint or /challenge, which
// is CAPTCHA and already has its own distinct handling (Strategy 3's hasCaptcha check below,
// executor.ts's separate BLOCKED/CAPTCHA_TRIGGERED outcome). Folding checkpoint/challenge in
// here would misroute a CAPTCHA into the session-expired bucket and silently lose that path.
function isDefiniteAuthUrl(url: string): boolean {
  return /\/authwall|\/login|\/uas\/login|\/signup/i.test(url || '');
}

// The specific error shapes produced when a real LinkedIn-initiated navigation tore down the
// page mid-action (see withRecovery's attempt>1 guard for the full reasoning) — matched against
// the PREVIOUS attempt's error message to decide whether the extra settle-wait below is worth
// its latency, rather than applying it to every retry regardless of cause.
function isNavigationShapedError(message: string): boolean {
  return /execution context was destroyed|same javascript world|cannot find context with specified id/i.test(message || '');
}

/**
 * Returns true if the current page is LinkedIn's logged-out guest experience
 * (the auth-wall, sign-in page, or authwall interstitial).  Checks the URL first — cheap,
 * no page.evaluate() round-trip, and more confident than DOM text alone — then falls back to
 * the same dual-signal logic used in executor.ts: no #global-nav AND login-page copy visible.
 * A URL that doesn't match isDefiniteAuthUrl is NOT proof of "still logged in" either — the
 * "may be private, sign in to view" interstitial legitimately keeps the original /in/... URL —
 * so that case still falls through to the DOM-text check rather than short-circuiting to false.
 */
export async function isLoggedOutPage(
  page: any,
  // Diagnostic-only, optional — when supplied, logs the exact evidence behind a LOGGED_OUT
  // verdict (never the cookie value itself) so a real occurrence is diagnosable from the
  // Timeline afterward instead of just the bare "SESSION_LOGGED_OUT" sentinel this feeds.
  // Confirmed live: a freshly launched browser hit this same conclusion only ~47s after
  // launch, which is hard to explain from code reading alone — this makes the actual
  // page/cookie state at that moment visible instead of guessed at.
  logCtx?: { userId: string; campaignId: string; prospectId: string }
): Promise<boolean> {
  const logSessionCheck = async (reason: string, extra: Record<string, any> = {}) => {
    if (!logCtx) return;
    try {
      const url = page.url();
      const fields = Object.entries({ url, reason, ...extra })
        .map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`)
        .join(' ');
      await logOutreachEvent(
        logCtx.userId, logCtx.campaignId, logCtx.prospectId, 'SESSION_CHECK',
        `${fields} result=LOGGED_OUT`
      );
    } catch {}
  };

  try {
    const url = page.url();
    if (isDefiniteAuthUrl(url)) {
      await logSessionCheck('url_matched_authwall_pattern');
      return true;
    }
  } catch {}

  // Cookie-jar check first — render-timing-immune (unlike the DOM checks below, which can
  // misread a real logged-in session as logged out if caught mid-hydration right after a
  // navigation/reload) and the strongest signal available, mirroring executor.ts's own session
  // check. page.cookies(url) queries the browser context's cookie store directly — it does NOT
  // depend on the page's current render state, so it sidesteps the exact race that turned a
  // real session into a false SESSION_LOGGED_OUT after Strategy 4's reload in production.
  let liAtCookie: any = null;
  try {
    const cookies = await page.cookies('https://www.linkedin.com');
    liAtCookie = cookies.find((c: any) => c.name === 'li_at') || null;
    if (liAtCookie) return false;
  } catch {}

  // Was `return page.evaluate(...)` with no await — inside a try block, a promise that
  // later REJECTS (e.g. "Execution context was destroyed" from a racing navigation) isn't
  // caught by the surrounding catch, since the try body itself completed synchronously the
  // moment it returned the (still-pending) promise. That let a mid-navigation crash here
  // propagate as a raw, uncaught rejection through withRecovery's own catch, instead of the
  // intended safe default of "assume still logged in" — awaiting it is what actually lets
  // the catch block below do its job.
  try {
    const domCheck = await page.evaluate(() => {
      const hasGlobalNav = !!document.querySelector('#global-nav');
      const hasPasswordField = !!document.querySelector('input[type="password"]');
      const text = (document.body?.innerText || '').toLowerCase();
      // Aligned with executor.ts's hasGuestCopy list exactly. The two extra bare phrases this
      // list used to carry ('sign in', 'join now') are common substrings of perfectly ordinary
      // logged-in copy elsewhere on the page and made this check more false-positive-prone than
      // the equivalent one executor.ts actually trusts for the same decision.
      const loginPhrases = [
        'join linkedin',
        'agree & join',
        'sign in to access',
        'may be private',
        'already on linkedin',
      ];
      const matchedPhrase = loginPhrases.find(phrase => text.includes(phrase)) || null;
      return { hasGlobalNav, hasPasswordField, matchedPhrase, title: document.title };
    });
    if (domCheck.hasGlobalNav) return false; // Definitely logged in — stop here
    // A real password input is just as definitive a "this is a login page" signal as the
    // guest-copy phrases — confirmed live: LinkedIn's plain returning-user sign-in form ("Sign
    // in", "Sign in with Email", "Continue with google") matches none of loginPhrases, and this
    // check previously ignored the hasPasswordField signal it was already computing (and even
    // logging below) for exactly that reason, letting a genuinely logged-out session read as
    // still logged in. See executor.ts's matching isLoggedOutGuestPage fix for the same gap.
    const loggedOut = !!domCheck.matchedPhrase || domCheck.hasPasswordField;
    if (loggedOut) {
      await logSessionCheck(domCheck.matchedPhrase ? 'dom_matched_guest_copy' : 'dom_matched_password_field', {
        li_at_present: false,
        page_title: domCheck.title,
        login_form_present: domCheck.hasPasswordField,
        matched_guest_phrase: domCheck.matchedPhrase,
      });
    }
    return loggedOut;
  } catch {
    return false;
  }
}

/**
 * Executes a browser action function within an automatic 6-tier recovery stack
 * to resolve transient UI conditions (detached element, obscured overlay, closes dropdown, etc.)
 */
export async function withRecovery<T>(
  page: any,
  actionName: string,
  actionFn: () => Promise<T>,
  options: RecoveryOptions
): Promise<T> {
  const { userId, campaignId, prospectId, verifySucceeded, profileUrl, verifyOutcomeAfterPossibleNavigation } = options;
  let attempt = 0;
  // 4 named recovery strategies below, each meant to fix the page BEFORE the *next* call to
  // actionFn() — but that next call only happens if the while loop runs again. With
  // maxAttempts=4, attempt 4 is the one that triggers Strategy 4 (the ~20s full page reload) on
  // failure, and then the loop condition (4 < 4) is immediately false — so the reload ran but
  // actionFn() was never retried against the freshly-reloaded page. That made the single most
  // expensive recovery step (a full navigation reload) pure wasted time on every exhausted
  // failure. maxAttempts=5 gives that reload the one retry it was reloading for. See
  // RecoveryOptions.maxAttempts for why some call sites deliberately override this default.
  const maxAttempts = options.maxAttempts ?? 5;
  let lastErrorMessage = 'Unknown error';
  let lastResult: T | undefined;
  let haveLastResult = false;

  while (attempt < maxAttempts) {
    attempt++;
    try {
      // Guard: if the browser has been redirected to LinkedIn's login/auth-wall page
      // (session expired mid-campaign), there is nothing useful any recovery strategy
      // can do — they will all fail against a login form.  Throw a sentinel immediately
      // so the executor catches it, logs SESSION_EXPIRED, and pauses the campaign
      // instead of wasting ~90s across 5 attempts on buttons that don't exist.
      if (attempt > 1) {
        // "Execution context was destroyed"-shaped errors mean a REAL browser navigation just
        // tore down the page — confirmed live: clicking Send-without-note can trigger LinkedIn's
        // own instant-send navigation, and checking login state immediately afterward (with zero
        // settle time) can catch the new page mid-load and misread it as logged-out, the exact
        // same bug shape already fixed once tonight for fresh browser launches (automation.ts
        // now waits for #global-nav before trusting login state — this mirrors that here, mid-
        // action, with a shorter budget since it fires mid-ladder rather than once at launch).
        // Gated on the error shape so ordinary transient failures (disabled button, missing
        // selector, etc.) — the vast majority of retries — pay zero extra latency.
        if (isNavigationShapedError(lastErrorMessage)) {
          await page.waitForSelector('#global-nav', { timeout: 6000 }).catch(() => {});
        }

        const onLoginPage = await isLoggedOutPage(page, { userId, campaignId, prospectId });
        if (onLoginPage) {
          // Last chance before declaring the session dead: LinkedIn's own navigation may mean
          // the action already succeeded and this "failure" was just the page moving out from
          // under the verification step. Re-invoking actionFn here would risk a double-send
          // (e.g. a real Send click firing twice) — checking the real-world outcome instead.
          const recheck = verifyOutcomeAfterPossibleNavigation ?? verifySucceeded;
          if (recheck) {
            const actuallySucceeded = await recheck().catch(() => false);
            if (actuallySucceeded) {
              return (haveLastResult ? lastResult : (true as unknown)) as T;
            }
          }
          throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired during recovery. Please log back in.');
        }
      }

      // On a retry, a previous attempt may have actually already succeeded — a dialog that
      // just closes slowly (slow render, throttled machine) looks identical to a failed
      // verification, but re-invoking actionFn here for something like a real Send-button
      // click risks firing that real action a second time. Check first, before touching the
      // page again.
      if (attempt > 1 && verifySucceeded && haveLastResult) {
        const alreadySucceeded = await verifySucceeded();
        if (alreadySucceeded) {
          return lastResult as T;
        }
      }

      // Execute the action block
      const result = await actionFn();
      lastResult = result;
      haveLastResult = true;

      // Perform verification check if provided
      if (verifySucceeded) {
        const ok = await verifySucceeded();
        if (ok) {
          return result;
        }
        throw new Error(`Verification check failed after executing action`);
      }
      return result;
    } catch (error: any) {
      const errMsg = error.message || '';
      const previousErrorMessage = lastErrorMessage;
      lastErrorMessage = errMsg || lastErrorMessage;

      // Non-recoverable sentinels — rethrow immediately without logging a WARNING
      if (errMsg === 'ALREADY_CONNECTED_1ST_DEGREE') {
        throw error;
      }
      if (errMsg.startsWith('SESSION_LOGGED_OUT')) {
        // Session is dead — don't burn retries, propagate up so executor can handle it
        throw error;
      }
      if (errMsg.startsWith('NOTE_ALLOWANCE_REACHED')) {
        // This is LinkedIn's Premium upsell after clicking Add Note. Retrying or applying
        // generic recovery only keeps touching the same modal; the caller can close it and
        // use the explicitly verified no-note action if LinkedIn makes one available.
        throw error;
      }
      // "Connect item not found inside the More dropdown." reproducing byte-identically on
      // a second, freshly re-opened attempt (fresh More click, fresh dropdown, fresh search —
      // not a re-check of stale state) means the dropdown genuinely has no Connect item, not
      // that the page hasn't finished rendering yet. Confirmed live: 4 straight attempts on
      // the same profile produced the exact same "not found" with an identical candidate
      // list every time — none of Strategy 2/3/4 (scroll/escape/reload) had any chance of
      // changing that outcome, and Strategy 4's reload in particular is expensive page churn
      // for a condition that was already settled on attempt 1. One retry is still given (in
      // case attempt 1 caught the dropdown mid-render) — only an IDENTICAL repeat stops the
      // ladder early.
      if (errMsg === 'Connect item not found inside the More dropdown.' && errMsg === previousErrorMessage) {
        await logOutreachEvent(
          userId, campaignId, prospectId, 'WARNING',
          `"Connect item not found" reproduced identically on retry — dropdown has no Connect item, not a transient render delay. Stopping recovery early instead of burning the full ladder.`
        );
        throw error;
      }

      await logOutreachEvent(
        userId,
        campaignId,
        prospectId,
        'WARNING',
        `Transient UI failure on "${actionName}" (Attempt ${attempt}/${maxAttempts}): ${errMsg}`
      );

      if (attempt === 1) {
        // Recovery Strategy 1: Retry action after a brief sleep
        await logOutreachEvent(userId, campaignId, prospectId, 'RECOVERY', `Strategy 1: Retrying action "${actionName}" directly...`);
        await new Promise(r => setTimeout(r, 800));
        continue;
      }

      if (attempt === 2) {
        // Recovery Strategy 2: Scroll natural distance to clear overlays/force layouts
        await logOutreachEvent(userId, campaignId, prospectId, 'RECOVERY', `Strategy 2: Scrolling viewport naturally to solve blocking overlay / detached state...`);
        // Same risk as Strategy 3's Escape press, different mechanism: LinkedIn's "Add a note"
        // UI behaves like a popover anchored to the Connect button's position rather than a
        // true centered modal, so window.scrollBy (all safeScroll does — no clicks) can still
        // dismiss it by moving its anchor. Confirmed live: a click_add_note failure lost the
        // dialog specifically between this strategy and the next attempt (adaptive recognition
        // found only ordinary feed content afterward, not a dialog) — before Escape (Strategy 3)
        // ever ran. Skip the scroll entirely when a real dialog is already open.
        const preScrollState = await analyzeProfileState(page);
        if (!preScrollState.dialogState.isOpen) {
          await safeScroll(page, { distance: 180, direction: 'down' });
          await new Promise(r => setTimeout(r, 500));
          await safeScroll(page, { distance: 180, direction: 'up' });
          await new Promise(r => setTimeout(r, 300));
        }
        continue;
      }

      if (attempt === 3) {
        // Recovery Strategy 3: Re-analyze state and reset focus (e.g. Esc press)
        await logOutreachEvent(userId, campaignId, prospectId, 'RECOVERY', `Strategy 3: Re-analyzing page state and dismissing blocking inputs...`);
        const state = await analyzeProfileState(page);
        if (state.overlayState.hasCaptcha) {
          throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
        }
        // Escape is a generic "dismiss a stray overlay" tactic, but it's also the standard key
        // that closes a real modal — including LinkedIn's own "Add a note" connect dialog, which
        // is exactly the thing click_add_note is retrying to interact with here. Confirmed live:
        // a click_add_note failure reached this strategy while the note dialog was still
        // genuinely open (just slow to respond to the click), Escape closed it, and every
        // subsequent attempt then failed for a completely different reason (no dialog left on
        // the page at all) before finally reloading and hitting a session check. Only safe to
        // fire when analyzeProfileState confirms there's no real dialog currently open.
        if (!state.dialogState.isOpen) {
          try {
            await page.keyboard.press('Escape');
          } catch (_) {}
        }
        await new Promise(r => setTimeout(r, 600));
        continue;
      }

      if (attempt === 4) {
        // Do NOT reload the page if we are in the middle of a modal dialog action (e.g. note typing,
        // send click, add note) — reloading destroys the open dialog and guarantees subsequent failures.
        const isDialogScopedAction = ['click_add_note', 'type_message', 'click_send', 'click_send_without_note'].includes(actionName);
        const preReloadState = await analyzeProfileState(page).catch(() => null);

        if (isDialogScopedAction && preReloadState?.dialogState?.isOpen) {
          await logOutreachEvent(userId, campaignId, prospectId, 'RECOVERY', `Strategy 4: Connection dialog is open — skipping page reload to preserve modal state, waiting for DOM to settle...`);
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }

        // Recovery Strategy 4: Navigate back to the original profile URL (or reload if no URL
        // was given).
        await logOutreachEvent(userId, campaignId, prospectId, 'RECOVERY', `Strategy 4: Reloading the LinkedIn profile page to restore DOM tree...`);

        const captureUrlSnapshot = async (label: string) => {
          try {
            const snapUrl = page.url();
            let snapLiAt = false;
            try {
              const cookies = await page.cookies('https://www.linkedin.com');
              snapLiAt = cookies.some((c: any) => c.name === 'li_at');
            } catch {}
            await logOutreachEvent(
              userId, campaignId, prospectId, 'RECOVERY',
              `Strategy 4 ${label}_reload: url=${JSON.stringify(snapUrl)} li_at_present=${snapLiAt}`
            );
          } catch {}
        };

        await captureUrlSnapshot('before');
        try {
          if (profileUrl) {
            await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
          } else {
            await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
          }
          await page.waitForSelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"], main', { timeout: 10000 }).catch(() => {});
        } catch (reloadErr: any) {
          await logOutreachEvent(userId, campaignId, prospectId, 'WARNING', `Profile page reload failed: ${reloadErr.message}`);
        }
        await captureUrlSnapshot('after');
        continue;
      }
    }
  }

  // Recovery Strategy 5: Throw to trigger the main loop retry sequencer for the lead
  // Recovery Strategy 6: If main loop attempts expire, lead will be marked FAILED/SKIPPED
  // Includes the last underlying error's message — previously this was discarded in favor of
  // a generic string, which meant the real cause of a failure (e.g. "Connect item not found
  // inside the More dropdown") was only ever visible in replay.json, never in the persisted
  // DB record or UI that operators actually look at.
  throw new Error(`Recovery engine could not restore state for "${actionName}" after ${maxAttempts} diagnostic interventions. Last error: ${lastErrorMessage}`);
}
