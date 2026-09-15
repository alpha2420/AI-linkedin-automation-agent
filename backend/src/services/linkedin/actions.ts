import { safeClick, safeType } from './humanEngine';
import { selectors } from './selectorEngine';
import { logOutreachEvent } from './logger';
import { getInvitationDialog, getInvitationEditor, getInvitationNoteButton } from './invitationDialog';
import { ElementHandle } from 'puppeteer';

/**
 * Action functions executing mouse clicks and text input sequences
 */
export async function clickAddNote(
  page: any,
  userId?: string,
  campaignId?: string,
  prospectId?: string
): Promise<void> {
  // If textarea is ALREADY open, no need to click "Add a note"
  const existingEditor = await getInvitationEditor(page);
  if (existingEditor) {
    return;
  }

  const button = await getInvitationNoteButton(page, 'addNote');
  if (!button) {
    // Recheck in case opening the editor raced with the button lookup.
    if (await getInvitationEditor(page)) return;
    throw new Error('Add Note is unavailable inside the verified invitation composer.');
  }
  try {
    await safeClick(page, button, {
      verifySucceeded: async () => !!await getInvitationEditor(page)
    });
  } finally {
    await button.dispose();
  }
}

export async function clickSendWithoutNote(page: any): Promise<boolean> {
  const button = await getInvitationNoteButton(page, 'sendWithoutNote');
  if (!button) return false;
  try {
    // Dispatch once. The caller checks the resulting state; retrying a Send
    // click just because the dialog is slow to close can duplicate an action.
    await button.click();
    return true;
  } finally {
    await button.dispose();
  }
}

export async function clickSend(
  page: any,
  userId?: string,
  campaignId?: string,
  prospectId?: string
): Promise<boolean> {
  const invitationDialog = await getInvitationDialog(page);
  if (!invitationDialog) {
    if (userId && campaignId && prospectId) {
      await logOutreachEvent(userId, campaignId, prospectId, 'WARNING', 'No verified invitation composer is open; refusing to click Send.');
    }
    return false;
  }
  // Uses evaluateHandle (a live element reference) rather than tagging a data-attribute and
  // re-querying it via a separate safeClick(page, selectorString) call — that gap is a real
  // race: this dialog is still actively settling right after the note is typed, and LinkedIn
  // re-rendering the Send button in that window silently wipes the attribute before
  // safeClick's own page.waitForSelector can see it, surfacing as
  // "[data-ai-send-btn=\"true\"] not found within 5000ms" even though a real Send button had
  // just been identified moments earlier — confirmed live, this exact error burned all 5
  // recovery attempts on click_send with a real dialog open and a real note already typed.
  // Same fix already applied to adaptiveRecognition.ts for the identical bug shape; the two
  // sibling functions right above (clickAddNote, clickSendWithoutNote) never had this problem
  // because they already used evaluateHandle.
  const btnHandle = await page.evaluateHandle((selConfig: any) => {
    // isScoped = a real dialog/modal was actually found — CSS-class-only fallbacks
    // (e.g. ".artdeco-button--primary", a class LinkedIn reuses on Follow/Save/Apply/etc.
    // buttons all over a profile page) are only safe to trust when the search is confined
    // to that dialog. Searching the whole document with no confirmed modal must require a
    // genuine text/aria-label match — never a bare CSS class — or a completely unrelated
    // primary button elsewhere on the page can get clicked instead of Send.
    const match = (el: any, config: any, isScoped: boolean) => {
      const txt = (el.textContent || '').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();

      if (config.excludeAriaContains && config.excludeAriaContains.some((x: string) => aria.includes(x))) {
        return false;
      }

      const matchesText = config.texts.some((t: string) => {
        return txt === t || txt.startsWith(t) || txt.includes(' ' + t + ' ');
      });

      const matchesAria = config.ariaLabels.some((a: string) => {
        return aria === a || aria.startsWith(a) || aria.includes(a);
      });

      if (matchesText || matchesAria) return true;
      if (isScoped && config.fallbacks && config.fallbacks.length > 0) {
        return config.fallbacks.some((f: string) => el.matches(f));
      }
      return false;
    };

    // Priority loop, not a combined querySelector(a + ', ' + b) — see selectorEngine.ts's
    // pickByPriority. A wrong match here means isScoped/searchRoot are wrong, which in turn
    // decides whether the CSS-class-only fallback below is trusted at all.
    const getElementByPriority = (list: string[]) => {
      for (const sel of list) {
        const el = document.querySelector(sel);
        if (el) return el;
      }
      const outlet = document.querySelector('#interop-outlet');
      if (outlet && outlet.shadowRoot) {
        for (const sel of list) {
          const el = outlet.shadowRoot.querySelector(sel);
          if (el) return el;
        }
      }
      return null;
    };
    const modal = getElementByPriority(selConfig.dialog.fallbacks);
    const isScoped = !!modal;
    const searchRoot = modal || document;
    const getButtons = () => {
      const btns = Array.from(searchRoot.querySelectorAll('button'));
      if (searchRoot === document) {
        const outlet = document.querySelector('#interop-outlet');
        if (outlet && outlet.shadowRoot) {
          btns.push(...Array.from(outlet.shadowRoot.querySelectorAll('button')));
        }
      }
      return btns;
    };
    // Unlike its sibling finders (clickMoreDropdown/clickConnectButton in finder.ts), this
    // used .find() — first DOM-order match wins, no visibility check. LinkedIn is confirmed
    // (live, for the More/Connect buttons) to render 2-3 near-identical duplicate copies of
    // its action UI, only one of which is actually visible; the same likely applies to Send.
    // Prefer a visible match, matching the established pattern elsewhere in this codebase.
    const isVisible = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      return true;
    };
    const allMatches = getButtons().filter(b => match(b as HTMLElement, selConfig.send, isScoped)) as HTMLElement[];
    const found = allMatches.find(isVisible) || allMatches[0];
    // evaluateHandle can only meaningfully hand back one JS handle (the element itself) — a
    // plain page.evaluate() right after this reads the unscoped-fallback flag back out for
    // logging, same trick adaptiveRecognition.ts uses for its own candidate-dump log.
    (window as any).__clickSendLog = { unscopedFallback: !modal && !!found };
    return found || null;
  }, selectors);

  const logData = await page.evaluate(() => {
    const log = (window as any).__clickSendLog;
    delete (window as any).__clickSendLog;
    return log || { unscopedFallback: false };
  });

  if (logData.unscopedFallback && userId && campaignId && prospectId) {
    await logOutreachEvent(
      userId, campaignId, prospectId, 'WARNING',
      `Send button matched via unscoped document-wide search — no modal was detected, so the match wasn't scoped to a dialog. Verify this wasn't a false positive.`
    );
  }

  const el = btnHandle.asElement();
  const isScopedToInvitation = !!el && await page.evaluate((button: HTMLElement, dialog: HTMLElement) => dialog.contains(button), el, invitationDialog);
  if (el && isScopedToInvitation) {
    await safeClick(page, el);
    return true;
  }
  return false;
}

export async function typeMessage(
  page: any,
  message: string,
  logCtx?: { userId: string; campaignId: string; prospectId: string }
): Promise<void> {
  const el = await getInvitationEditor(page);
  if (!el) throw new Error('MESSAGE_INPUT_FAILED: No editable input exists inside a verified invitation composer.');

  try {
    await safeType(page, el, message, logCtx);
  } catch (firstErr: any) {
    // safeType's own internal retry reuses the same element handle it started with — if
    // LinkedIn's editor replaced the DOM node between the first and second insert attempt
    // (confirmed live as a real possibility: a rich-text box re-rendering on first input is
    // exactly the kind of transition that would detach the original node), both of its
    // attempts were operating on a dead reference and were doomed identically regardless of
    // how many times it's retried on that same handle. One more attempt against a genuinely
    // fresh lookup — which safeType itself has no way to do, since it only ever receives an
    // already-resolved element, not the search criteria used to find it.
    const freshEl = await getInvitationEditor(page);
    if (!freshEl) throw firstErr;
    await safeType(page, freshEl, message, logCtx);
  }
}

// clickSendFallback (a second, independent, never-hardened implementation of "find and click
// Send inside a modal") used to live here. Deleted — clickSend above is now a strict superset
// of its capability (visible-match preference, invitation-composer scope guard, structured logging) and, post the selector-priority fix,
// at least as reliable at finding the right modal. This is the same duplicate-logic shape as
// the open_more_and_click_connect fix earlier tonight (commit 5c7656a) — one implementation,
// not two that can silently drift apart. Call sites now use clickSend directly: verifier.ts's
// verifyModalClosedAndLimits, prospectExecutor.ts.
