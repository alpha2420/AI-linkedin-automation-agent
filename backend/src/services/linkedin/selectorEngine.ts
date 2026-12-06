/**
 * Canonical reference for the "try each selector in priority order, stop at the first real
 * match" algorithm used throughout dialog.fallbacks/dropdown.fallbacks lookups. NOT itself
 * callable from inside a page.evaluate()/evaluateHandle() callback — Puppeteer serializes those
 * callbacks via .toString() with no access to this module's closure, which is why every in-page
 * helper in this codebase (getElement, match, isMainCard, isTopcardArea, etc.) is redefined
 * inline per callback rather than imported once. Each in-page call site mirrors this exact loop
 * — see verificationEngine.ts/analyzer.ts/actions.ts/finder.ts.
 *
 * Why this matters: `document.querySelector(a + ', ' + b + ', ' + c)` returns the first element
 * in DOCUMENT order that matches ANY of a/b/c — it does NOT prefer a specific selector over a
 * generic one just because it's listed first. Confirmed live: a generic `[class*="modal"]`
 * fallback matched LinkedIn's own "Choose a topic to learn about" homepage widget instead of the
 * real Connect dialog, purely because that widget happened to sit earlier in the DOM. Trying
 * selectors one at a time, most-specific first, and only reaching the generic wildcard entries
 * if nothing specific matched, fixes exactly this failure mode.
 */
export function pickByPriority(root: ParentNode, selectorList: string[]): Element | null {
  for (const sel of selectorList) {
    try {
      const el = root.querySelector(sel);
      if (el) return el;
    } catch (_) {
      // Malformed selector guard — skip and keep trying the rest of the list.
    }
  }
  return null;
}

export interface SelectorConfig {
  texts: string[];
  ariaLabels: string[];
  roles: string[];
  fallbacks: string[];
  // Substrings that disqualify a candidate even if texts/ariaLabels/fallbacks would otherwise
  // match — e.g. "Cancel adding a note" contains "note" and would false-match the addNote
  // config without this. Declared once here so every matcher across the codebase inherits the
  // exclusion instead of needing the same guard hand-copied at each call site.
  excludeAriaContains?: string[];
  // Strict-matching knobs (used by connect/pending, where a false positive sends an invite to
  // the wrong person or records one that was never sent):
  //  exactTextOnly   — visible text must EQUAL one of `texts` (no startsWith/includes);
  //  ariaStartsWith  — aria-label must START with one of these (replaces `ariaLabels` includes);
  //  ariaRequires    — …and must also contain every one of these substrings;
  //  excludeAriaStartsWith — an aria-label starting with any of these disqualifies the element.
  exactTextOnly?: boolean;
  ariaStartsWith?: string[];
  ariaRequires?: string[];
  excludeAriaStartsWith?: string[];
}

/**
 * Unified selector configuration map for every major LinkedIn UI layout element.
 * Text, aria-labels, roles, and fallbacks are defined centrally to ease future UI maintenance.
 */
export const selectors = {
  connect: {
    // Strict: visible text exactly "Connect", or an aria-label "Invite <name> to connect".
    // There is deliberately NO CSS-class fallback: `pvs-profile-actions__action` is on every
    // action-bar button (Follow/Message/More), and matching it clicked Follow repeatedly,
    // toggling follow/unfollow on prospects instead of inviting them.
    texts: ['connect'],
    ariaLabels: [],
    roles: ['button', 'link', 'a'],
    fallbacks: [] as string[],
    // "500+ connections" badges/links commonly carry an aria-label containing "connections",
    // which itself contains the substring "connect" — would false-match without this.
    excludeAriaContains: ['connections', 'followers'],
    exactTextOnly: true,
    ariaStartsWith: ['invite'],
    ariaRequires: ['connect'],
    excludeAriaStartsWith: ['follow', 'unfollow', 'message', 'more', 'pending', 'withdraw']
  },
  more: {
    texts: ['more', '...'],
    ariaLabels: ['more', 'more actions', 'more profile actions'],
    roles: ['button', 'link', 'a'],
    fallbacks: ['button.artdeco-dropdown__trigger']
  },
  addNote: {
    texts: ['note', 'add a note', 'add note', 'send with note'],
    ariaLabels: ['note', 'add a note', 'add note'],
    roles: ['button', 'link', 'a'],
    fallbacks: ['[aria-label*="note"]'],
    // "Cancel adding a note" contains "note" and would otherwise false-match as if it were
    // the "Add a note" button (confirmed live cause of a real production failure).
    excludeAriaContains: ['cancel']
  },
  send: {
    texts: ['send', 'send now', 'send invitation', 'done', 'submit'],
    ariaLabels: ['send', 'send now', 'send invitation', 'done', 'submit'],
    roles: ['button', 'link', 'a'],
    fallbacks: ['.artdeco-button--primary', 'button.artdeco-button--primary']
  },
  sendWithoutNote: {
    texts: ['without', 'send without a note', 'without note'],
    ariaLabels: ['without', 'send without a note', 'without note'],
    roles: ['button', 'link', 'a'],
    fallbacks: []
  },
  message: {
    texts: ['message'],
    ariaLabels: ['message', 'message to', 'message '],
    roles: ['button', 'link', 'a'],
    fallbacks: []
  },
  follow: {
    texts: ['follow'],
    ariaLabels: ['follow', 'follow to', 'follow '],
    roles: ['button', 'link', 'a'],
    fallbacks: []
  },
  pending: {
    // Exact text only — "pending" as a substring appears in unrelated copy and widgets.
    texts: ['pending', 'invited', 'withdraw'],
    ariaLabels: [],
    roles: ['button', 'link', 'a'],
    fallbacks: [] as string[],
    exactTextOnly: true,
    ariaStartsWith: ['pending', 'withdraw invitation', 'invited']
  },
  dialog: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: ['[role="dialog"]', '.artdeco-modal', '.ip-send-invite', '[class*="modal"]', '[class*="dialog"]']
  },
  dropdown: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: ['[role="menu"]', '.artdeco-dropdown__content--is-open', '[class*="dropdown__content"]', '[class*="overflow-web"]']
  },
  topcard: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: ['.pv-text-details__left-panel', '[class*="pv-top-card-layout"]', 'main']
  },
  // Everything below is UNVERIFIED against a live LinkedIn session — nothing in this codebase
  // touched reactions/notifications/profile-content DOM before the prospecting feature. These
  // are best-effort, multiple-fallback starting points (same shape as the verified configs
  // above), not confirmed selectors. Must be checked against a live session and adjusted before
  // being trusted the way `connect`/`send`/etc. are.
  reactionsTrigger: {
    texts: [],
    ariaLabels: ['reacted', 'reactions on this', 'see who reacted'],
    roles: ['button'],
    fallbacks: [
      'button.social-details-social-counts__count-value',
      '.social-details-social-counts__reactions button',
      'button[aria-label*="reacted"]'
    ]
  },
  reactionsModalListItem: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: [
      '.artdeco-modal .artdeco-list__item',
      '.reactors-list .artdeco-list__item',
      '[class*="social-details-reactors-tab-body"] li'
    ]
  },
  // `#about, [class*="about-section"]` reused verbatim from analyzer.ts, where it's already a
  // confirmed-correct container locator (used for scroll-position tracking) — just not
  // previously used to read its text content.
  aboutSection: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: ['#about', '[class*="about-section"]']
  },
  aboutSectionText: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: ['.inline-show-more-text', '.pv-shared-text-with-see-more', '[class*="about"] .visually-hidden']
  },
  // `#experience, [class*="experience-section"]` reused verbatim from analyzer.ts for the same
  // reason as aboutSection above.
  experienceSection: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: ['#experience', '[class*="experience-section"]']
  },
  experienceListItem: {
    texts: [],
    ariaLabels: [],
    roles: [],
    fallbacks: ['li.artdeco-list__item', '.pvs-list__item--line-separated', '.pvs-entity']
  }
};
