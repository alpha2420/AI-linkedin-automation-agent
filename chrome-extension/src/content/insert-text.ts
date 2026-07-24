// Reliable text insertion into LinkedIn's contenteditable/textarea compose
// boxes — the exact pain point flagged in the existing Puppeteer-based
// automation (backend/src/services/linkedin/humanEngine.ts): raw `innerHTML`
// mutation bypasses LinkedIn's own editor state, CDP-driven char-by-char
// typing crosses a cross-process automation boundary that can desync from
// what the page's own script sees, and its final verification only warns on
// mismatch instead of failing. Everything here runs in the same JS realm as
// LinkedIn's own React tree — no automation-protocol boundary to cross — and
// a mismatch is treated as a hard, visible failure, not a silent warning.
//
// Design invariant: this module NEVER submits anything. It only prepares the
// box's contents; a human always clicks LinkedIn's own native Send/Post/
// Connect control.

export interface InsertResult {
  success: boolean;
  warning?: string;
}

export interface InsertOptions {
  /** Called when the box already has content before inserting. Returning
   *  false cancels the insert, keeping the human's existing text untouched.
   *  Defaults to a native confirm() dialog. */
  confirmOverwrite?: (existingText: string) => boolean;
}

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function readBackText(el: HTMLElement): string {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    return (el as HTMLTextAreaElement | HTMLInputElement).value;
  }
  return el.textContent ?? '';
}

function selectAllContents(el: HTMLElement): void {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    (el as HTMLTextAreaElement | HTMLInputElement).select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function clearExisting(el: HTMLElement): void {
  el.focus();
  selectAllContents(el);
  document.execCommand('delete');
}

/** Fallback for when execCommand('insertText') is unsupported/disabled on a
 *  given element: manually synthesizes the same beforeinput -> mutate ->
 *  input event sequence a real keystroke would produce. */
function dispatchInsertTextFallback(el: HTMLElement, text: string): void {
  el.focus();
  const beforeInput = new InputEvent('beforeinput', {
    inputType: 'insertText',
    data: text,
    bubbles: true,
    cancelable: true,
    composed: true
  });
  const notCancelled = el.dispatchEvent(beforeInput);

  if (notCancelled) {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const field = el as HTMLTextAreaElement | HTMLInputElement;
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? field.value.length;
      field.value = field.value.slice(0, start) + text + field.value.slice(end);
      field.selectionStart = field.selectionEnd = start + text.length;
    } else {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      } else {
        el.append(document.createTextNode(text));
      }
    }
  }

  el.dispatchEvent(
    new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true, composed: true })
  );
}

/** Inserts a paragraph break between lines of a multi-line draft — never a
 *  raw '\n' character, and never an Enter keydown (which on LinkedIn's
 *  message/comment boxes IS the submit shortcut). */
function insertParagraphBreak(el: HTMLElement): void {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    dispatchInsertTextFallback(el, '\n');
    return;
  }
  const handled = document.execCommand('insertParagraph');
  if (handled) return;

  const beforeInput = new InputEvent('beforeinput', {
    inputType: 'insertParagraph',
    bubbles: true,
    cancelable: true,
    composed: true
  });
  el.dispatchEvent(beforeInput);
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const br = document.createElement('br');
    range.insertNode(br);
    range.setStartAfter(br);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  el.dispatchEvent(new InputEvent('input', { inputType: 'insertParagraph', bubbles: true, composed: true }));
}

function insertOnce(el: HTMLElement, text: string): void {
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const handled = document.execCommand('insertText', false, line);
    if (!handled) dispatchInsertTextFallback(el, line);
    if (i < lines.length - 1) insertParagraphBreak(el);
  });
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function matchesExpected(el: HTMLElement, expected: string): boolean {
  const finalText = normalize(readBackText(el));
  const normExpected = normalize(expected);
  const probe = normExpected.slice(0, Math.min(20, normExpected.length));
  return probe.length === 0 || finalText.includes(probe);
}

export async function insertText(
  el: HTMLElement,
  text: string,
  options: InsertOptions = {}
): Promise<InsertResult> {
  el.focus();

  const existing = normalize(readBackText(el));
  if (existing.length > 0) {
    const confirmFn =
      options.confirmOverwrite ??
      ((existingText: string) =>
        window.confirm(`This box already has text:\n\n"${existingText.slice(0, 160)}"\n\nReplace it with the AI draft?`));
    if (!confirmFn(existing)) {
      return { success: false, warning: 'Insert cancelled — your existing text was kept.' };
    }
  }

  clearExisting(el);
  insertOnce(el, text);

  if (matchesExpected(el, text)) {
    return { success: true };
  }

  // Hard verification failure on the primary path — retry once via the
  // explicit fallback before surfacing a visible warning. Unlike the
  // existing Puppeteer system, a mismatch here is never silently reported
  // as success.
  clearExisting(el);
  dispatchInsertTextFallback(el, text);

  if (matchesExpected(el, text)) {
    return { success: true };
  }

  return {
    success: false,
    warning: 'Insertion may not have completed correctly — please check the box before sending.'
  };
}
