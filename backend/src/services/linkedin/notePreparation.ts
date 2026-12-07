import { ElementHandle } from 'puppeteer';
import { clickAddNote, clickSendWithoutNote } from './actions';
import {
  dismissNoteAllowanceUpsell,
  getInvitationEditor,
  getInvitationNoteButton,
  isNoteAllowanceUpsell
} from './invitationDialog';
import { isCheckpointUrl } from './analyzer';
import { isLoggedOutPage, withRecovery } from './recovery';
import { pollCondition, verifyTextareaExists } from './verificationEngine';
import { checkIsNowPending } from './verifier';

interface NoteContext {
  userId: string;
  campaignId: string;
  prospectId: string;
  profileUrl: string;
  /** Called when LinkedIn says this account has no free custom notes left this month. */
  onNoteAllowanceReached?: () => void;
}

export function isSameLinkedInProfile(currentUrl: string, expectedUrl: string): boolean {
  try {
    const profile = (value: string) => {
      const url = new URL(value);
      if (url.hostname !== 'linkedin.com' && !url.hostname.endsWith('.linkedin.com')) return null;
      return url.pathname.match(/^\/in\/([^/]+)\/?$/i)?.[1]?.toLowerCase() || null;
    };
    const expected = profile(expectedUrl);
    return !!expected && profile(currentUrl) === expected;
  } catch {
    return false;
  }
}

/** Returns the note editor, or null only when an explicit no-note action is available. */
export async function prepareCampaignNote(page: any, context: NoteContext): Promise<ElementHandle | null> {
  const editor = await getInvitationEditor(page);
  if (editor) return editor;

  const fallback = async (cause: Error): Promise<ElementHandle | null> => {
    if (/SESSION_LOGGED_OUT|CAPTCHA|weekly.limit|TEMP_RESTRICTION/i.test(cause.message)) throw cause;
    if (isCheckpointUrl(page.url())) throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    if (await isLoggedOutPage(page)) throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired.');
    if (!isSameLinkedInProfile(page.url(), context.profileUrl)) throw cause;

    // Clicking Add Note can open LinkedIn's "out of free custom notes" upsell.
    // It covers the normal invitation composer, so close only that exact modal and
    // then require a fresh, explicit no-note action before continuing.
    if (/NOTE_ALLOWANCE_REACHED/i.test(cause.message) || await isNoteAllowanceUpsell(page)) {
      context.onNoteAllowanceReached?.();
      const dismissed = await dismissNoteAllowanceUpsell(page);
      if (!dismissed) {
        throw new Error('NOTE_ALLOWANCE_REACHED: LinkedIn blocked custom notes and its Premium popup could not be safely dismissed.');
      }
      await new Promise(resolve => setTimeout(resolve, 350));
      if (!isSameLinkedInProfile(page.url(), context.profileUrl)) throw cause;
      const editorAfterUpsell = await getInvitationEditor(page);
      if (editorAfterUpsell) return editorAfterUpsell;
      const noNoteAfterUpsell = await getInvitationNoteButton(page, 'sendWithoutNote');
      if (noNoteAfterUpsell) {
        await noNoteAfterUpsell.dispose();
        return null;
      }
      throw new Error('NOTE_ALLOWANCE_REACHED: LinkedIn has no free custom notes and no verified Send without a note option is available.');
    }
    // The last attempt may have opened the editor despite a verification timeout.
    const freshEditor = await getInvitationEditor(page);
    if (freshEditor) return freshEditor;
    const sendWithoutNote = await getInvitationNoteButton(page, 'sendWithoutNote');
    if (!sendWithoutNote) throw cause;
    await sendWithoutNote.dispose();
    return null;
  };

  const addNote = await getInvitationNoteButton(page, 'addNote');
  if (!addNote) return fallback(new Error('MESSAGE_INPUT_FAILED: Add Note and the note editor are unavailable.'));
  await addNote.dispose();
  try {
    await withRecovery(page, 'click_add_note', () => clickAddNote(page, context.userId, context.campaignId, context.prospectId), {
      ...context,
      maxAttempts: 3,
      verifySucceeded: async () => {
        if (await isNoteAllowanceUpsell(page)) {
          throw new Error('NOTE_ALLOWANCE_REACHED: LinkedIn has reached the custom-note allowance.');
        }
        return verifyTextareaExists(page);
      }
    });
  } catch (error: any) {
    return fallback(error);
  }
  const openedEditor = await getInvitationEditor(page);
  if (openedEditor) return openedEditor;
  return fallback(new Error('MESSAGE_INPUT_FAILED: invitation note editor could not be verified.'));
}

/** Dispatch once, then require an invitation outcome before reporting success. */
export async function sendCampaignWithoutNote(page: any, profileUrl: string): Promise<void> {
  if (!isSameLinkedInProfile(page.url(), profileUrl)) {
    throw new Error('NO_NOTE_SEND_UNCONFIRMED: Target profile is no longer open.');
  }
  if (await isLoggedOutPage(page)) throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired.');
  let clicked = false;
  let clickError: unknown;
  try {
    clicked = await clickSendWithoutNote(page);
  } catch (error) {
    // A navigation can reject click() even if LinkedIn accepted the request.
    // Only recheck the outcome; never repeat the click here.
    clickError = error;
  }
  if (!clicked && !clickError) {
    throw new Error('NO_NOTE_SEND_UNCONFIRMED: No enabled Send without a note button was found.');
  }
  const confirmed = await pollCondition(async () =>
    isSameLinkedInProfile(page.url(), profileUrl) && await checkIsNowPending(page), 15000);
  if (!confirmed) {
    if (isCheckpointUrl(page.url())) throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    if (await isLoggedOutPage(page)) throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired.');
    throw new Error('NO_NOTE_SEND_UNCONFIRMED: Send was attempted but Pending could not be confirmed. Check LinkedIn before retrying.');
  }
}
