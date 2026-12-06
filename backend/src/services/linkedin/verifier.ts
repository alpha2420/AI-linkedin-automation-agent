import { analyzeProfileState } from './analyzer';
import { logOutreachEvent } from './logger';
import { isConnectInvitationDialog } from './invitationDialog';

/** True while a connection-invitation composer is still visibly open (i.e. NOT yet sent). */
async function invitationComposerOpen(page: any): Promise<boolean> {
  try {
    return await isConnectInvitationDialog(page);
  } catch {
    return true; // cannot prove it closed → treat as still open (fail safe: not sent)
  }
}

/** The analyzer's dialog check is the broad one (any visible modal); only when it reports an
 * open modal do we ask whether that modal is the invitation composer. */
async function composerStillOpen(page: any, state: any): Promise<boolean> {
  if (!state?.dialogState?.isOpen) return false;
  return invitationComposerOpen(page);
}

/**
 * Verification state queries for dialogue boxes and post-outreach statuses.
 *
 * "Sent" requires BOTH: the invitation composer is closed, and the profile TOP CARD shows
 * Pending for this prospect (analyzer scopes Pending to the top card and ignores controls that
 * name someone else). A Pending button in a suggestion widget while the composer is still open
 * used to be reported as an instant send.
 */
export async function checkSentInstantly(page: any, expectedName?: string | null): Promise<boolean> {
  const state = await analyzeProfileState(page, { expectedName });
  if (!state.availableActions.includes('pending')) return false;
  return !(await composerStillOpen(page, state));
}

/**
 * LinkedIn can replace the invitation dialog with a short-lived success toast before
 * its profile action bar has re-rendered as Pending. A toast is accepted only when it
 * explicitly says the invitation/request was sent; it never causes another click.
 */
async function hasInvitationSentToast(page: any): Promise<boolean> {
  return page.evaluate(() => {
    const roots: ParentNode[] = [document];
    const outlet = document.querySelector('#interop-outlet') as HTMLElement | null;
    if (outlet?.shadowRoot) roots.push(outlet.shadowRoot);
    const visible = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    return roots.some(root => Array.from(root.querySelectorAll(
      '[role="alert"], [role="status"], .artdeco-toast-item, [class*="toast"]'
    )).some(element => {
      const message = ((element as HTMLElement).innerText || element.textContent || '')
        .replace(/\s+/g, ' ').trim().toLowerCase();
      return visible(element as HTMLElement) && (
        /\binvitation (was )?sent\b/.test(message) ||
        /\bconnection request (was )?sent\b/.test(message) ||
        /\byou sent (an? )?invitation\b/.test(message)
      );
    }));
  });
}

export async function checkIsNowPending(page: any, expectedName?: string | null): Promise<boolean> {
  const state = await analyzeProfileState(page, { expectedName });
  if (await composerStillOpen(page, state)) return false;
  return state.availableActions.includes('pending') || await hasInvitationSentToast(page);
}

export async function verifyModalClosedAndLimits(
  page: any,
  isNewPage: boolean,
  userId: string,
  campaignId: string,
  prospectId: string
): Promise<{ modalStillOpen: boolean; isBlocked?: boolean; error?: string }> {
  const state = await analyzeProfileState(page);

  if (state.dialogState.isOpen) {
    await logOutreachEvent(userId, campaignId, prospectId, 'WARNING', `Connection dialog is still open.`);

    if (state.overlayState.hasWeeklyLimit) {
      if (isNewPage && page) { try { await page.close(); } catch(_){} }
      return { modalStillOpen: true, isBlocked: true, error: 'LinkedIn weekly connection limit reached.' };
    }

    // A send click was already attempted. A second click can duplicate the invitation
    // when the first request succeeded but LinkedIn's UI has not updated yet.
    return { modalStillOpen: true, error: 'Connection dialog remained open after Send; outcome needs review.' };
  }

  return { modalStillOpen: false };
}
