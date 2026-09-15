import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareCampaignNote, sendCampaignWithoutNote } from '../services/linkedin/notePreparation';
import {
  dismissNoteAllowanceUpsell,
  getInvitationEditor,
  getInvitationNoteButton,
  isNoteAllowanceUpsell
} from '../services/linkedin/invitationDialog';
import { clickAddNote, clickSendWithoutNote } from '../services/linkedin/actions';
import { isLoggedOutPage, withRecovery } from '../services/linkedin/recovery';
import { checkIsNowPending } from '../services/linkedin/verifier';

vi.mock('../services/linkedin/invitationDialog', () => ({
  getInvitationEditor: vi.fn(),
  getInvitationNoteButton: vi.fn(),
  isNoteAllowanceUpsell: vi.fn(),
  dismissNoteAllowanceUpsell: vi.fn()
}));
vi.mock('../services/linkedin/actions', () => ({ clickAddNote: vi.fn(), clickSendWithoutNote: vi.fn() }));
vi.mock('../services/linkedin/recovery', () => ({ isLoggedOutPage: vi.fn(), withRecovery: vi.fn() }));
vi.mock('../services/linkedin/verifier', () => ({ checkIsNowPending: vi.fn() }));
vi.mock('../services/linkedin/verificationEngine', () => ({
  verifyTextareaExists: vi.fn(),
  pollCondition: async (fn: () => Promise<boolean>) => fn()
}));

const context = { userId: 'u', campaignId: 'c', prospectId: 'p', profileUrl: 'https://www.linkedin.com/in/target/' };
const page = { url: () => context.profileUrl };
const handle = () => ({ dispose: vi.fn().mockResolvedValue(undefined) }) as any;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isLoggedOutPage).mockResolvedValue(false);
  vi.mocked(isNoteAllowanceUpsell).mockResolvedValue(false);
  vi.mocked(dismissNoteAllowanceUpsell).mockResolvedValue(false);
  vi.mocked(getInvitationEditor).mockResolvedValue(null);
  vi.mocked(getInvitationNoteButton).mockImplementation(async (_page, action) => action === 'sendWithoutNote' ? handle() : null);
  vi.mocked(withRecovery).mockImplementation(async (_page, _name, fn) => fn());
  vi.mocked(clickSendWithoutNote).mockResolvedValue(true);
  vi.mocked(checkIsNowPending).mockResolvedValue(true);
});

describe('campaign note fallback', () => {
  it('uses an existing editor without opening Add Note or falling back', async () => {
    const editor = handle();
    vi.mocked(getInvitationEditor).mockResolvedValue(editor);
    expect(await prepareCampaignNote(page, context)).toBe(editor);
    expect(clickAddNote).not.toHaveBeenCalled();
    expect(getInvitationNoteButton).not.toHaveBeenCalled();
  });

  it('opens Add Note when available and keeps the requested note', async () => {
    const editor = handle();
    vi.mocked(getInvitationNoteButton).mockResolvedValue(handle());
    vi.mocked(clickAddNote).mockImplementation(async () => { vi.mocked(getInvitationEditor).mockResolvedValue(editor); });
    expect(await prepareCampaignNote(page, context)).toBe(editor);
    expect(clickAddNote).toHaveBeenCalledOnce();
    expect(clickSendWithoutNote).not.toHaveBeenCalled();
  });

  it('chooses no note when Add Note is absent, then sends and confirms Pending', async () => {
    expect(await prepareCampaignNote(page, context)).toBeNull();
    expect(withRecovery).not.toHaveBeenCalled();
    await sendCampaignWithoutNote(page, context.profileUrl);
    expect(clickSendWithoutNote).toHaveBeenCalledOnce();
    expect(checkIsNowPending).toHaveBeenCalledOnce();
  });

  it('rechecks for a no-note option after an Add Note failure', async () => {
    vi.mocked(getInvitationNoteButton).mockResolvedValue(handle());
    vi.mocked(withRecovery).mockRejectedValue(new Error('Add Note could not be opened'));
    expect(await prepareCampaignNote(page, context)).toBeNull();
  });

  it('closes LinkedIn’s custom-note allowance upsell and uses an explicit no-note option', async () => {
    vi.mocked(getInvitationNoteButton).mockImplementation(async (_page, action) => action === 'addNote' ? handle() : handle());
    vi.mocked(isNoteAllowanceUpsell).mockResolvedValue(true);
    vi.mocked(dismissNoteAllowanceUpsell).mockResolvedValue(true);
    vi.mocked(withRecovery).mockImplementation(async (_page, _name, action, options: any) => {
      await action();
      await options.verifySucceeded();
    });

    await expect(prepareCampaignNote(page, context)).resolves.toBeNull();
    expect(dismissNoteAllowanceUpsell).toHaveBeenCalledOnce();
    expect(clickSendWithoutNote).not.toHaveBeenCalled();
  });

  it('retains a late-opening editor after an Add Note error', async () => {
    const editor = handle();
    vi.mocked(getInvitationNoteButton).mockResolvedValue(handle());
    vi.mocked(withRecovery).mockImplementation(async () => {
      vi.mocked(getInvitationEditor).mockResolvedValue(editor);
      throw new Error('Verification timed out');
    });
    expect(await prepareCampaignNote(page, context)).toBe(editor);
  });

  it('stops when neither a note editor nor an explicit no-note option exists', async () => {
    vi.mocked(getInvitationNoteButton).mockResolvedValue(null);
    await expect(prepareCampaignNote(page, context)).rejects.toThrow('MESSAGE_INPUT_FAILED');
    expect(clickSendWithoutNote).not.toHaveBeenCalled();
  });

  it.each(['https://www.linkedin.com/feed/', 'https://www.linkedin.com/in/other/', 'https://linkedin.com.evil.test/in/target/'])(
    'does not use fallback on the wrong page: %s', async url => {
      await expect(prepareCampaignNote({ url: () => url }, context)).rejects.toThrow();
      await expect(sendCampaignWithoutNote({ url: () => url }, context.profileUrl)).rejects.toThrow('NO_NOTE_SEND_UNCONFIRMED');
      expect(clickSendWithoutNote).not.toHaveBeenCalled();
    }
  );

  it('propagates account restrictions instead of falling back', async () => {
    vi.mocked(getInvitationNoteButton).mockResolvedValue(handle());
    vi.mocked(withRecovery).mockRejectedValue(new Error('LinkedIn CAPTCHA triggered.'));
    await expect(prepareCampaignNote(page, context)).rejects.toThrow('CAPTCHA');
    expect(clickSendWithoutNote).not.toHaveBeenCalled();
  });

  it('does not fall back after logout', async () => {
    vi.mocked(isLoggedOutPage).mockResolvedValue(true);
    await expect(prepareCampaignNote(page, context)).rejects.toThrow('SESSION_LOGGED_OUT');
    await expect(sendCampaignWithoutNote(page, context.profileUrl)).rejects.toThrow('SESSION_LOGGED_OUT');
    expect(clickSendWithoutNote).not.toHaveBeenCalled();
  });

  it('does not report success if the no-note button disappears before dispatch', async () => {
    vi.mocked(clickSendWithoutNote).mockResolvedValue(false);
    await expect(sendCampaignWithoutNote(page, context.profileUrl)).rejects.toThrow('No enabled Send without a note');
    expect(checkIsNowPending).not.toHaveBeenCalled();
  });

  it('does not repeat an unconfirmed send even when the dialog closes', async () => {
    vi.mocked(checkIsNowPending).mockResolvedValue(false);
    await expect(sendCampaignWithoutNote(page, context.profileUrl)).rejects.toThrow('Pending could not be confirmed');
    expect(clickSendWithoutNote).toHaveBeenCalledOnce();
  });

  it('accepts Pending after a click-triggered navigation error without another click', async () => {
    vi.mocked(clickSendWithoutNote).mockRejectedValue(new Error('Execution context was destroyed'));
    await expect(sendCampaignWithoutNote(page, context.profileUrl)).resolves.toBeUndefined();
    expect(clickSendWithoutNote).toHaveBeenCalledOnce();
  });
});
