// Fallback-chain element fingerprints for each LinkedIn UI context this
// extension assists with. Ordered strategy per context, weakest assumption
// last: (1) known-good current LinkedIn selectors — several reused literally
// from this project's own backend/src/services/automation.ts and
// backend/src/services/linkedin/selectorEngine.ts, already validated against
// real LinkedIn markup in production — (2) aria-label/role landmark
// heuristics, which tend to survive LinkedIn's class-name churn better than
// class names do, (3) a universal "nearest contenteditable, classified by its
// surrounding landmark" fallback. This is an independent, from-scratch
// browser-JS implementation — no code is imported from the backend.

export type ContextType = 'message' | 'comment' | 'connectionNote' | 'postDraft';

export interface ContextMatch {
  type: ContextType;
  composeEl: HTMLElement;
  container: HTMLElement;
}

function isEditable(el: Element | null): el is HTMLElement {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'text') return true;
  return false;
}

/** Walks up from `el` collecting the first non-empty aria-label found, used
 *  as a landmark signal when class-name matching fails. */
function nearestAriaLabel(el: Element): string {
  let node: Element | null = el;
  while (node) {
    const label = node.getAttribute?.('aria-label');
    if (label) return label.toLowerCase();
    node = node.parentElement;
  }
  return '';
}

function detectCommentContainer(el: HTMLElement): HTMLElement | null {
  // Known-good: matches backend/src/services/automation.ts's
  // `commentBoxSelector` ('.comments-comment-texteditor .ql-editor,
  // .comments-comment-box__editor .ql-editor'), already proven against
  // real LinkedIn markup.
  const known = el.closest<HTMLElement>(
    '.comments-comment-texteditor, .comments-comment-box__editor, .comments-comment-box'
  );
  if (known) return known;

  if (nearestAriaLabel(el).includes('comment')) {
    return (el.closest<HTMLElement>('article, section, form') ?? el.parentElement) as HTMLElement | null;
  }
  return null;
}

function detectConnectionNoteContainer(el: HTMLElement): HTMLElement | null {
  // Known-good: mirrors backend's dialog-detection fallbacks in
  // selectorEngine.ts (`dialog.fallbacks`: '[role="dialog"]', '.artdeco-modal').
  const dialog = el.closest<HTMLElement>('[role="dialog"], .artdeco-modal, .ip-send-invite');
  if (!dialog) return null;
  const dialogText = `${dialog.getAttribute('aria-label') ?? ''} ${dialog.textContent ?? ''}`.toLowerCase();
  const looksLikeInvite =
    dialogText.includes('add a note') || dialogText.includes('note to') || dialogText.includes('invitation');
  return looksLikeInvite ? dialog : null;
}

function detectPostDraftContainer(el: HTMLElement): HTMLElement | null {
  const dialog = el.closest<HTMLElement>('[role="dialog"], .artdeco-modal, .share-creation-state');
  if (!dialog) return null;
  const label = (dialog.getAttribute('aria-label') ?? '').toLowerCase();
  const placeholder = `${el.getAttribute('aria-placeholder') ?? ''} ${el.getAttribute('data-placeholder') ?? ''}`.toLowerCase();
  const looksLikePostComposer =
    label.includes('post') ||
    label.includes('create a post') ||
    placeholder.includes('talk about') ||
    dialog.querySelector('.share-creation-state') !== null;
  return looksLikePostComposer ? dialog : null;
}

function detectMessageContainer(el: HTMLElement): HTMLElement | null {
  // Known-good: matches backend's `.msg-form__contenteditable` input selector.
  const known = el.closest<HTMLElement>('.msg-form, [class*="msg-form"]');
  if (known) return known;

  if (nearestAriaLabel(el).includes('message')) {
    return (el.closest<HTMLElement>('form, section') ?? el.parentElement) as HTMLElement | null;
  }
  return null;
}

/** Order matters: comment and connection-note containers are matched by a
 *  more specific fingerprint than the generic post-composer dialog check, so
 *  they're tried first to avoid a comment/note dialog being misclassified as
 *  a post composer just because both can appear inside `[role="dialog"]`. */
export function detectContext(triggerEl: Element): ContextMatch | null {
  const composeEl = isEditable(triggerEl)
    ? (triggerEl as HTMLElement)
    : (triggerEl.closest('[contenteditable="true"], textarea, input[type="text"]') as HTMLElement | null);
  if (!composeEl) return null;

  const comment = detectCommentContainer(composeEl);
  if (comment) return { type: 'comment', composeEl, container: comment };

  const connectionNote = detectConnectionNoteContainer(composeEl);
  if (connectionNote) return { type: 'connectionNote', composeEl, container: connectionNote };

  const message = detectMessageContainer(composeEl);
  if (message) return { type: 'message', composeEl, container: message };

  const postDraft = detectPostDraftContainer(composeEl);
  if (postDraft) return { type: 'postDraft', composeEl, container: postDraft };

  return null;
}
