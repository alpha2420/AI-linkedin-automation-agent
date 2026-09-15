import { afterEach, describe, expect, it, vi } from 'vitest';
import { dismissNoteAllowanceUpsell, getInvitationNoteButton, isNoteAllowanceUpsell } from '../services/linkedin/invitationDialog';
import { clickAddNote, clickSendWithoutNote } from '../services/linkedin/actions';
import { safeClick } from '../services/linkedin/humanEngine';

vi.mock('../services/linkedin/humanEngine', () => ({ safeClick: vi.fn(), safeType: vi.fn() }));
vi.mock('../services/linkedin/logger', () => ({ logOutreachEvent: vi.fn() }));

function button(text: string, attributes: Record<string, string> = {}, hidden = false) {
  return {
    textContent: text, disabled: false, isConnected: true,
    getAttribute: (key: string) => attributes[key] || null,
    getBoundingClientRect: () => ({ width: hidden ? 0 : 100, height: hidden ? 0 : 30 }),
    click: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined)
  };
}

function fixture(buttons: ReturnType<typeof button>[], text = 'Send an invitation', editorText: string | null = null) {
  const dialog = {
    innerText: text, textContent: text,
    getBoundingClientRect: () => ({ width: 400, height: 300 }),
    querySelectorAll: (selector: string) => selector.startsWith('button') ? buttons
      : editorText !== null ? [{
        value: editorText,
        disabled: false,
        readOnly: false,
        getAttribute: () => null,
        getBoundingClientRect: () => ({ width: 100, height: 30 })
      }] : [],
    dispose: vi.fn().mockResolvedValue(undefined)
  };
  vi.stubGlobal('document', {
    querySelector: () => null,
    querySelectorAll: () => [dialog]
  });
  vi.stubGlobal('window', { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
  return {
    evaluateHandle: vi.fn(async (fn: Function, ...args: any[]) => {
      const value = fn(...args);
      return { asElement: () => value, dispose: vi.fn().mockResolvedValue(undefined) };
    })
  };
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('invitation note controls', () => {
  it('never confuses Send without a note with Add Note, even when it comes first', async () => {
    const without = button('Send without a note');
    const add = button('Add a note');
    const page = fixture([without, add]);
    await clickAddNote(page);
    expect(safeClick).toHaveBeenCalledWith(page, add, expect.anything());
    expect(without.click).not.toHaveBeenCalled();
    expect(await getInvitationNoteButton(page, 'sendWithoutNote')).toBe(without);
  });

  it('does not treat a sole no-note button as Add Note', async () => {
    const without = button('Send without a note');
    const page = fixture([without]);
    await expect(clickAddNote(page)).rejects.toThrow('Add Note is unavailable');
    expect(safeClick).not.toHaveBeenCalled();
    expect(without.click).not.toHaveBeenCalled();
  });

  it('ignores hidden and disabled controls and finds the enabled copy', async () => {
    const hidden = button('Send without a note', {}, true);
    const disabled = button('Send without a note', { 'aria-disabled': 'true' });
    const enabled = button('Send without a note');
    expect(await getInvitationNoteButton(fixture([hidden, disabled, enabled]), 'sendWithoutNote')).toBe(enabled);
  });

  it('refuses disabled Add Note and upgrade buttons, but accepts a no-editor Send control', async () => {
    const add = button('Add Note');
    add.disabled = true;
    const page = fixture([add, button('Send'), button('Get unlimited notes'), button('Cancel adding a note')]);
    expect(await getInvitationNoteButton(page, 'addNote')).toBeNull();
    expect(await clickSendWithoutNote(page)).toBe(true);
  });

  it('refuses a generic Send button once a note editor is visible', async () => {
    const send = button('Send');
    const page = fixture([send], 'Send an invitation', '');
    expect(await getInvitationNoteButton(page, 'sendWithoutNote')).toBeNull();
    expect(await clickSendWithoutNote(page)).toBe(false);
    expect(send.click).not.toHaveBeenCalled();
  });

  it('does not click controls in an unrelated modal', async () => {
    const without = button('Send without a note');
    expect(await clickSendWithoutNote(fixture([without], 'Choose a topic to learn'))).toBe(false);
    expect(without.click).not.toHaveBeenCalled();
  });

  it('rejects a weekly invitation restriction but allows a note allowance prompt', async () => {
    const without = button('Send without a note');
    expect(await clickSendWithoutNote(fixture([without], 'You reached your weekly invitation limit'))).toBe(false);
    expect(await clickSendWithoutNote(fixture([without], 'Personalized invitation note allowance reached'))).toBe(true);
    expect(without.click).toHaveBeenCalledTimes(1);
  });

  it('refuses a no-note send when the composer contains message text', async () => {
    const without = button('Send without a note');
    expect(await clickSendWithoutNote(fixture([without], 'Send an invitation', 'Partial draft'))).toBe(false);
    expect(without.click).not.toHaveBeenCalled();
  });

  it('returns false when the composer disappears and dispatches only once when present', async () => {
    const without = button('Send without a note');
    const page = fixture([without]);
    expect(await clickSendWithoutNote(page)).toBe(true);
    expect(without.click).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { querySelector: () => null, querySelectorAll: () => [] });
    expect(await clickSendWithoutNote(page)).toBe(false);
    expect(without.click).toHaveBeenCalledTimes(1);
  });

  it('recognizes and closes only the free-custom-notes Premium upsell', async () => {
    const dismiss = button('', { 'aria-label': 'Dismiss' });
    const page = fixture([dismiss], 'You’re out of free custom notes. Bypass the limit with Premium.');
    expect(await isNoteAllowanceUpsell(page)).toBe(true);
    expect(await dismissNoteAllowanceUpsell(page)).toBe(true);
    expect(dismiss.click).toHaveBeenCalledOnce();

    const unrelated = fixture([button('Close')], 'Choose a topic to learn');
    expect(await isNoteAllowanceUpsell(unrelated)).toBe(false);
    expect(await dismissNoteAllowanceUpsell(unrelated)).toBe(false);
  });
});
