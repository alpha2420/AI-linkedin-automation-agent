import { ElementHandle } from 'puppeteer';

/**
 * LinkedIn renders many unrelated modals (Learning, onboarding, ads) that share the
 * same generic role/class selectors as its invitation composer.  Keep the test for a
 * connection composer deliberately conservative: a false negative skips a prospect;
 * a false positive can interact with the wrong LinkedIn UI.
 */
const INVITATION_DIALOG_SCRIPT = () => {
  const roots: ParentNode[] = [document];
  const outlet = document.querySelector('#interop-outlet') as HTMLElement | null;
  if (outlet?.shadowRoot) roots.push(outlet.shadowRoot);

  const visible = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const candidates = roots.flatMap(root => Array.from(root.querySelectorAll(
    '.ip-send-invite, [role="dialog"], .artdeco-modal, [class*="modal"], [class*="dialog"]'
  )) as HTMLElement[]).filter(visible);

  return candidates.find(dialog => {
    const text = (dialog.innerText || dialog.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const labels = Array.from(dialog.querySelectorAll('button, [role="button"]'))
      .map(el => `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.toLowerCase())
      .join(' ');
    // Explicitly reject the homepage Learning/topic picker that caused the live failure.
    if (text.includes('choose a topic to learn') || text.includes('courses')) return false;
    const inviteLanguage = /\b(connect|connection|invitation|invite)\b/.test(`${text} ${labels}`);
    const inviteControls = /add (a )?note|send (now|invitation|without a note)|without a note/.test(labels);
    return inviteLanguage || inviteControls;
  }) || null;
};

const INVITATION_EDITOR_SCRIPT = () => {
  const roots: ParentNode[] = [document];
  const outlet = document.querySelector('#interop-outlet') as HTMLElement | null;
  if (outlet?.shadowRoot) roots.push(outlet.shadowRoot);
  const visible = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const dialog = roots.flatMap(root => Array.from(root.querySelectorAll(
    '.ip-send-invite, [role="dialog"], .artdeco-modal, [class*="modal"], [class*="dialog"]'
  )) as HTMLElement[]).filter(visible).find(candidate => {
    const text = (candidate.innerText || candidate.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const labels = Array.from(candidate.querySelectorAll('button, [role="button"]'))
      .map(el => `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.toLowerCase()).join(' ');
    return !text.includes('choose a topic to learn') && !text.includes('courses') &&
      (/\b(connect|connection|invitation|invite)\b/.test(`${text} ${labels}`) || /add (a )?note|send (now|invitation|without a note)|without a note/.test(labels));
  }) || null;
  if (!dialog) return null;
  const visibleEditable = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    if (!rect.width || !rect.height || style.display === 'none' || style.visibility === 'hidden') return false;
    const input = el as HTMLInputElement;
    return !input.disabled && input.getAttribute('aria-disabled') !== 'true' && !input.readOnly;
  };
  return Array.from(dialog.querySelectorAll(
    'textarea, input[type="text"], [contenteditable="true"], [role="textbox"]'
  )).find(el => visibleEditable(el as HTMLElement)) || null;
};

// LinkedIn shows this upgrade modal after an Add Note click when the account has
// used its free note allowance.  It is not an invitation restriction: the invite
// can still be sent without a note from the underlying invitation composer.
const NOTE_ALLOWANCE_UPSELL_SCRIPT = () => {
  const roots: ParentNode[] = [document];
  const outlet = document.querySelector('#interop-outlet') as HTMLElement | null;
  if (outlet?.shadowRoot) roots.push(outlet.shadowRoot);
  const visible = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const candidates = roots.flatMap(root => Array.from(root.querySelectorAll(
    '[role="dialog"], .artdeco-modal, [class*="modal"], [class*="dialog"]'
  )) as HTMLElement[]).filter(visible);
  return candidates.find(dialog => {
    const text = (dialog.innerText || dialog.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return /out of free custom notes|send unlimited personalized invites with premium|bypass the limit with premium|personalized invitation note allowance/.test(text);
  }) || null;
};

/** True only for LinkedIn's custom-note allowance/Premium upsell. */
export async function isNoteAllowanceUpsell(page: any): Promise<boolean> {
  const handle = await page.evaluateHandle(NOTE_ALLOWANCE_UPSELL_SCRIPT);
  try {
    return !!handle.asElement();
  } finally {
    await handle.dispose();
  }
}

/**
 * Closes the note-allowance upsell without touching any invitation send control.
 * The caller must still find an explicit "Send without a note" action afterwards.
 */
export async function dismissNoteAllowanceUpsell(page: any): Promise<boolean> {
  const dialog = await page.evaluateHandle(NOTE_ALLOWANCE_UPSELL_SCRIPT);
  const root = dialog.asElement();
  if (!root) {
    await dialog.dispose();
    return false;
  }
  try {
    const closeHandle = await page.evaluateHandle((modal: HTMLElement) => {
      const normalize = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
      const visible = (el: HTMLElement) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return el.isConnected && rect.width > 0 && rect.height > 0 && style.display !== 'none' &&
          style.visibility !== 'hidden' && !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true';
      };
      return Array.from(modal.querySelectorAll('button, [role="button"]')).find(element => {
        const button = element as HTMLElement;
        const label = normalize(button.getAttribute('aria-label') || '');
        const text = normalize(button.textContent || '');
        return visible(button) && (/^(dismiss|close)$/.test(label) || /^(dismiss|close)$/.test(text));
      }) || null;
    }, root);
    const close = closeHandle.asElement();
    if (!close) {
      await closeHandle.dispose();
      return false;
    }
    try {
      await close.click();
      return true;
    } finally {
      await close.dispose();
    }
  } finally {
    await root.dispose();
  }
}

export async function isConnectInvitationDialog(page: any): Promise<boolean> {
  return !!await page.evaluate(INVITATION_DIALOG_SCRIPT);
}

export async function getInvitationDialog(page: any): Promise<ElementHandle | null> {
  const handle = await page.evaluateHandle(INVITATION_DIALOG_SCRIPT);
  return handle.asElement();
}

export async function getInvitationEditor(page: any): Promise<ElementHandle | null> {
  const handle = await page.evaluateHandle(INVITATION_EDITOR_SCRIPT);
  return handle.asElement();
}

/** Find an explicit, enabled note action inside the verified composer only. */
export async function getInvitationNoteButton(
  page: any,
  action: 'addNote' | 'sendWithoutNote'
): Promise<ElementHandle | null> {
  const dialog = await getInvitationDialog(page);
  if (!dialog) return null;
  try {
    const handle = await page.evaluateHandle((root: HTMLElement, kind: string) => {
      const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
      const text = normalize(root.innerText || root.textContent || '');
      // A note allowance/upgrade prompt can still offer sending without a note.
      // An explicit account invitation restriction cannot use this fallback.
      if (/weekly.{0,30}limit|temporarily restricted|out of invitations/.test(text)) return null;
      if (kind === 'sendWithoutNote') {
        // A generic Send is only a no-note control on LinkedIn's first invitation
        // screen. Never use it after a note editor has been opened, even if empty.
        const editors = Array.from(root.querySelectorAll('textarea, input[type="text"], [contenteditable="true"], [role="textbox"]'))
          .filter(el => {
            const editor = el as HTMLElement;
            const rect = editor.getBoundingClientRect();
            const style = window.getComputedStyle(editor);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
          });
        if (editors.length > 0) return null;
      }
      const pattern = kind === 'addNote'
        ? /^(add (a )?note|send with (a )?note)$/
        // LinkedIn uses different labels for the no-note action: Send without a
        // note, Send now, Send invitation, and sometimes simply Send. This is safe
        // only because this finder is scoped to the verified invitation composer
        // and rejects every visible note editor above.
        : /^(send without (a )?note|without (a )?note|send now|send invitation|send)$/;
      return Array.from(root.querySelectorAll('button, [role="button"]')).find(el => {
        const button = el as HTMLButtonElement;
        const rect = button.getBoundingClientRect();
        const style = window.getComputedStyle(button);
        if (!button.isConnected || !rect.width || !rect.height || style.display === 'none' ||
            style.visibility === 'hidden' || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
        return pattern.test(normalize(button.textContent || '')) ||
          pattern.test(normalize(button.getAttribute('aria-label') || ''));
      }) || null;
    }, dialog, action);
    const button = handle.asElement();
    if (!button) await handle.dispose();
    return button;
  } finally {
    await dialog.dispose();
  }
}

export async function getMessageInputState(page: any): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const roots: ParentNode[] = [document];
    const outlet = document.querySelector('#interop-outlet') as HTMLElement | null;
    if (outlet?.shadowRoot) roots.push(outlet.shadowRoot);
    const visible = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const dialog = roots.flatMap(root => Array.from(root.querySelectorAll(
      '.ip-send-invite, [role="dialog"], .artdeco-modal, [class*="modal"], [class*="dialog"]'
    )) as HTMLElement[]).filter(visible).find(candidate => {
      const text = (candidate.innerText || candidate.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const labels = Array.from(candidate.querySelectorAll('button, [role="button"]'))
        .map(el => `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.toLowerCase()).join(' ');
      return !text.includes('choose a topic to learn') && !text.includes('courses') &&
        (/\b(connect|connection|invitation|invite)\b/.test(`${text} ${labels}`) || /add (a )?note|send (now|invitation|without a note)|without a note/.test(labels));
    }) || null;
    const editor = dialog ? Array.from(dialog.querySelectorAll(
      'textarea, input[type="text"], [contenteditable="true"], [role="textbox"]'
    )).find(el => visible(el as HTMLElement)) as HTMLElement | null : null;
    const root = dialog || document;
    const describe = (el: Element | null) => el ? {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role'),
      contentEditable: (el as HTMLElement).isContentEditable,
      placeholder: el.getAttribute('placeholder'),
      ariaLabel: el.getAttribute('aria-label'),
      textPrefix: (((el as HTMLInputElement).value || el.textContent || '').replace(/\s+/g, ' ').trim()).slice(0, 80)
    } : null;
    return {
      url: window.location.href,
      invitation_composer_exists: !!dialog,
      invitation_composer_visible: !!dialog,
      textarea_count: root.querySelectorAll('textarea').length,
      contenteditable_count: root.querySelectorAll('[contenteditable="true"]').length,
      textbox_count: root.querySelectorAll('[role="textbox"]').length,
      editor: describe(editor)
    };
  });
}
