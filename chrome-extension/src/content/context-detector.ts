import { detectContext, type ContextMatch } from './selectors';
import { isThreadPath, normalizeThreadUrl } from './thread-url';
import { PANEL_HOST_ATTRIBUTE } from '../shared/constants';

export type { ContextMatch, ContextType } from './selectors';

export type ContextChangeHandler = (match: ContextMatch | null) => void;

/** LinkedIn is a History-API SPA — the content script is injected once and
 *  persists for the tab's lifetime (it is NOT re-run on in-app navigation),
 *  so the problem isn't re-injection, it's noticing context changes without a
 *  reload. Signals: (1) delegated focusin/click listeners — focusing a compose
 *  box is a direct signal of intent, so they only ever *set* a context, never
 *  clear it; (2) a debounced MutationObserver on document.body, catching
 *  modals/inline expansions that appear with no focus event yet, noticing
 *  when the anchored container is removed, and noticing URL changes (a
 *  history.pushState patch would not work: content scripts run in an isolated
 *  world, so LinkedIn's own calls never go through a patched copy); (3)
 *  popstate for back/forward. The context is cleared only when its container
 *  leaves the DOM or the URL changes. */
export function startContextWatcher(onChange: ContextChangeHandler): () => void {
  let current: ContextMatch | null = null;
  let lastUrl = window.location.href;

  function clear(): void {
    if (!current) return;
    current = null;
    onChange(null);
  }

  function checkUrlChange(): void {
    if (window.location.href === lastUrl) return;
    lastUrl = window.location.href;
    clear();
  }

  function evaluate(triggerEl: Element | null): void {
    if (!triggerEl || isPanelHost(triggerEl)) return;
    const match = detectContext(triggerEl);
    // A click/focus on something that isn't a supported compose box (or the
    // panel itself) is not a reason to tear the panel down.
    if (!match) return;
    if (current && match.type === current.type && match.composeEl === current.composeEl) return;
    current = match;
    onChange(match);
  }

  const onUserEvent = (e: Event): void => {
    // Events from inside the panel's shadow root are retargeted to the host
    // element at document level — never treat those as a context change.
    if (eventIsFromPanel(e)) return;
    checkUrlChange();
    evaluate(e.target as Element | null);
  };
  document.addEventListener('focusin', onUserEvent, true);
  document.addEventListener('click', onUserEvent, true);

  let debounceTimer: number | undefined;
  const observer = new MutationObserver(() => {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      checkUrlChange();
      if (current && (!document.contains(current.container) || !document.contains(current.composeEl))) {
        // LinkedIn's own React tree removed the container we were anchored
        // to (e.g. a dialog closed) — clear it rather than keep a panel open
        // referencing a detached node.
        clear();
      }
      const active = document.activeElement;
      if (active && active !== document.body) evaluate(active);
    }, 200);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const onPopState = (): void => checkUrlChange();
  window.addEventListener('popstate', onPopState);

  return function stopWatching(): void {
    document.removeEventListener('focusin', onUserEvent, true);
    document.removeEventListener('click', onUserEvent, true);
    observer.disconnect();
    window.clearTimeout(debounceTimer);
    window.removeEventListener('popstate', onPopState);
  };
}

function isPanelHost(node: EventTarget | null): boolean {
  return node instanceof Element && node.hasAttribute(PANEL_HOST_ATTRIBUTE);
}

function eventIsFromPanel(e: Event): boolean {
  return e.composedPath().some(isPanelHost);
}

function cleanText(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export interface ExtractedMessageData {
  senderName: string;
  conversationText: string;
  /** Canonical /messaging/thread/<id>/ URL of *this* conversation, or null
   *  when it can't be determined reliably (e.g. a chat overlay on /feed/).
   *  Never the page URL of a non-thread page — the web app uses this as the
   *  target for "Send via Client Browser". */
  threadUrl: string | null;
}

const BUBBLE_SELECTOR = '.msg-s-event-listitem__message-bubble, [class*="message-bubble"]';
const CONVERSATION_ROOT_SELECTOR = '.msg-overlay-conversation-bubble, .msg-convo-wrapper, .msg__detail';
const OVERLAY_SELECTOR = '.msg-overlay-conversation-bubble, .msg-overlay-container, [class*="msg-overlay"]';

/** The single conversation the compose box belongs to: a known LinkedIn
 *  conversation wrapper if present, otherwise the nearest ancestor that
 *  actually contains message bubbles (which, for stacked chat overlays, is
 *  the one overlay and not its siblings). Null if nothing qualifies. */
function findConversationRoot(container: HTMLElement): HTMLElement | null {
  const known = container.closest<HTMLElement>(CONVERSATION_ROOT_SELECTOR);
  if (known) return known;
  let node: HTMLElement | null = container.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.querySelector(BUBBLE_SELECTOR)) return node;
    node = node.parentElement;
  }
  return null;
}

/** Best-effort DOM scrape, scoped to the conversation that contains
 *  `container` (the matched compose form) so a different open chat overlay
 *  or the page behind it can never leak in. Informed by (but independent of)
 *  backend/src/services/automation.ts's messaging-page scraper. */
export function extractMessageData(container: HTMLElement): ExtractedMessageData {
  const root = findConversationRoot(container);
  if (!root) return { senderName: 'Connection', conversationText: '', threadUrl: null };

  const nameEl = root.querySelector(
    '.msg-overlay-bubble-header__title, .msg-title-bar__title-link, .msg-thread__link-to-profile, .msg-title-bar__title, h2.msg-thread__title, .msg-thread__title, .msg-entity-lockup__entity-title'
  );
  const senderName = cleanText(nameEl?.textContent) || 'Connection';

  const bubbles = Array.from(root.querySelectorAll(BUBBLE_SELECTOR));
  const conversationText = bubbles
    .slice(-15)
    .map((bubble) => cleanText(bubble.textContent))
    .filter(Boolean)
    .join('\n');

  let threadUrl: string | null = null;
  for (const link of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/messaging/thread/"]'))) {
    threadUrl = normalizeThreadUrl(link.getAttribute('href'), window.location.href);
    if (threadUrl) break;
  }
  // The page URL identifies this conversation only on a thread page, and
  // only when the compose box is the main thread view rather than a chat
  // overlay floating over it.
  if (!threadUrl && isThreadPath(window.location.pathname) && !root.closest(OVERLAY_SELECTOR)) {
    threadUrl = normalizeThreadUrl(window.location.href);
  }

  return { senderName, conversationText, threadUrl };
}

export interface ExtractedCommentData {
  commenterName: string;
  commentText: string;
}

export function extractCommentData(container: HTMLElement): ExtractedCommentData {
  const commentItem = container.closest<HTMLElement>('.comments-comment-item') ?? container;
  const nameEl = commentItem.querySelector('.comments-post-meta__name, a[href*="/in/"]');
  const commenterName = cleanText(nameEl?.textContent) || 'Commenter';

  const textEl = commentItem.querySelector('.comments-comment-item__main-content, [class*="comment-item__main"]');
  const commentText = cleanText(textEl?.textContent);

  return { commenterName, commentText };
}

export interface ExtractedProfileData {
  name: string;
  title?: string;
  company?: string;
}

/** Reads name/title off whatever profile page the connection dialog was
 *  opened from — best-effort, since the connections/generate endpoint's
 *  title/company fields are optional. */
export function extractProfileData(): ExtractedProfileData {
  const topcard = document.querySelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"]');
  const name = cleanText(topcard?.querySelector('h1')?.textContent) || 'this person';
  const title = cleanText(
    topcard?.querySelector('.text-body-medium, [class*="top-card-layout__headline"]')?.textContent
  );
  const company = title.includes(' at ') ? title.split(' at ').pop()?.trim() : undefined;
  return { name, title: title || undefined, company };
}
