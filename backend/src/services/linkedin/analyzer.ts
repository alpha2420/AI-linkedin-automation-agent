import { selectors } from './selectorEngine';
import { DEGREE_BADGE_SOURCE, DEGREE_HIDDEN_SOURCE, nameTokens } from './outreachSafety';

/** Node-side (not page.evaluate) checkpoint/CAPTCHA URL check — usable from any
 * automation path via plain `page.url()`, not just the profile-analysis flow. */
export function isCheckpointUrl(url: string): boolean {
  return url.includes('checkpoint') || url.includes('challenge');
}

export interface ProfileAnalysis {
  profileType: 'member' | 'company' | 'school' | 'group' | 'unknown';
  relationship: '1st' | '2nd' | '3rd' | 'unknown';
  availableActions: ('connect' | 'message' | 'follow' | 'pending' | 'none')[];
  connectLocation: 'direct' | 'more' | 'none';
  dialogState: {
    isOpen: boolean;
    step: 'note_prompt' | 'textarea' | 'none';
    hasTextarea: boolean;
    hasSend: boolean;
  };
  overlayState: {
    hasCaptcha: boolean;
    hasWeeklyLimit: boolean;
    hasBlockingOverlay: boolean;
  };
  connectButtonDisabled: boolean;
  loadingState: {
    isBlank: boolean;
    isSpinnerVisible: boolean;
    isLoaded: boolean;
  };
  restrictions: {
    isRestricted: boolean;
    type: 'weekly_limit' | 'captcha' | 'temp_lock' | 'none';
  };
  currentSection: 'hero' | 'about' | 'experience' | 'none';
}

/**
 * Inspects the current LinkedIn profile page once and returns its full state analysis.
 * All direct DOM searches are localized inside this function.
 */
export interface AnalyzeOptions {
  /** The prospect's real name. When given, a top-card Pending/Connect control whose label names
   * a DIFFERENT person is ignored (never trusted as this prospect's state). */
  expectedName?: string | null;
}

export async function analyzeProfileState(page: any, options: AnalyzeOptions = {}): Promise<ProfileAnalysis> {
  // Wait briefly for the topcard / hero area to render before reading DOM state
  await page.waitForSelector('main, [class*="scaffold-layout__main"]', { timeout: 5000 }).catch(() => {});
  const pageArgs = {
    degreeBadgeSource: DEGREE_BADGE_SOURCE,
    degreeHiddenSource: DEGREE_HIDDEN_SOURCE,
    expectedTokens: nameTokens(options.expectedName),
  };
  return page.evaluate((selConfig: any, args: any) => {
    const url = window.location.href;
    const title = document.title || '';
    
    // Check Captcha early
    const captchaDetected = url.includes('checkpoint') || url.includes('challenge');
    
    // Helper to filter out sidebar / recommendation widgets
    const isMainCard = (el: HTMLElement) => {
      let hasMainParent = false;
      let p = el.parentElement;
      while (p && p !== document.body) {
        if (p.tagName.toLowerCase() === 'main') {
          hasMainParent = true;
          break;
        }
        p = p.parentElement;
      }
      if (!hasMainParent) return false;

      p = el.parentElement;
      while (p && p !== document.body) {
        const cls = (p.className || '').toLowerCase();
        const id = (p.id || '').toLowerCase();
        const tag = p.tagName.toLowerCase();
        const aria = (p.getAttribute('aria-label') || '').toLowerCase();
        if (
          cls.includes('recommend') ||
          cls.includes('people-also') ||
          cls.includes('suggested') ||
          cls.includes('nav') ||
          id.includes('nav') ||
          tag === 'aside' ||
          tag === 'header' ||
          aria.includes('people similar to') ||
          aria.includes('people you may know') ||
          aria.includes('people also viewed')
        ) {
          return false;
        }
        p = p.parentElement;
      }
      return true;
    };

    // Profile top card: the only area whose Connect/Pending/degree state belongs to THIS
    // prospect. Everything else in <main> (experience text such as "21st Century Fox", posts by
    // 1st-degree connections, "People you may know" cards with their own Pending/Connect
    // buttons) must never decide relationship or invitation state.
    const classOf = (p: Element) => {
      const c: any = (p as any).className;
      return (typeof c === 'string' ? c : (p.getAttribute && p.getAttribute('class')) || '').toLowerCase();
    };
    const mainH1 = document.querySelector('main h1');
    const h1Section = mainH1 ? mainH1.closest('section') : null;
    const inTopCard = (el: Element) => {
      let p: Element | null = el;
      while (p && p !== document.body) {
        const cls = classOf(p);
        if (cls.includes('pv-top-card') || cls.includes('pv-text-details')) return true;
        p = p.parentElement;
      }
      return !!h1Section && h1Section.contains(el);
    };

    // Name checks: a label that explicitly names someone else ("Invite Sam Stranger to connect",
    // "... invitation sent to Sam Stranger") is not this prospect's control.
    const normalizeName = (s: string) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    const namedPerson = (label: string): string | null => {
      const l = (label || '').replace(/\s+/g, ' ').trim();
      const res = [/^invite\s+(.+?)\s+to\s+connect\b/i, /invitation\s+sent\s+to\s+(.+?)\s*$/i, /^withdraw\s+invitation\s+(?:sent\s+)?to\s+(.+?)\s*$/i];
      for (const re of res) { const m = l.match(re); if (m && m[1]) return m[1]; }
      return null;
    };
    const expectedTokens: string[] = args.expectedTokens || [];
    const namesSomeoneElse = (el: Element) => {
      if (expectedTokens.length === 0) return false;
      const named = namedPerson(el.getAttribute('aria-label') || '');
      if (!named) return false;
      const have = new Set(normalizeName(named).split(' '));
      return !expectedTokens.some(t => have.has(t));
    };

    // Generic match function utilizing the selector config
    const match = (el: HTMLElement, config: any) => {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const tagName = el.tagName.toLowerCase();

      if (config.excludeAriaContains && config.excludeAriaContains.some((x: string) => aria.includes(x))) {
        return false;
      }
      if (config.excludeAriaStartsWith && config.excludeAriaStartsWith.some((x: string) => aria.startsWith(x))) {
        return false;
      }

      if (config.roles && config.roles.length > 0) {
        const matchesRole = config.roles.includes(role) || config.roles.includes(tagName);
        if (!matchesRole) return false;
      }

      const matchesText = config.texts.some((t: string) => {
        if (t === '...') return txt === '...';
        if (config.exactTextOnly) return txt === t;
        return txt === t || txt.startsWith(t) || txt.includes(' ' + t + ' ');
      });

      const matchesAria = config.ariaStartsWith
        ? !!aria && config.ariaStartsWith.some((a: string) => aria.startsWith(a)) &&
          (config.ariaRequires || []).every((r: string) => aria.includes(r))
        : config.ariaLabels.some((a: string) => {
            return aria === a || aria.startsWith(a) || aria.includes(a);
          });

      if (matchesText || matchesAria) return true;

      if (config.fallbacks && config.fallbacks.length > 0) {
        return config.fallbacks.some((f: string) => {
          try { return el.matches(f); } catch(_) { return false; }
        });
      }

      return false;
    };

    // Dialog/modal DOM queries using centralized config. Priority loop, not a combined
    // querySelector(a + ', ' + b) — see selectorEngine.ts's pickByPriority for why: a
    // comma-joined selector returns the first DOM-order match across ANY alternative,
    // ignoring list order, which let a generic [class*="modal"] fallback match an unrelated
    // LinkedIn homepage widget instead of the real dialog.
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
    const dialog = getElementByPriority(selConfig.dialog.fallbacks);
    const dialogOpen = !!dialog && dialog.getBoundingClientRect().width > 0 && dialog.getBoundingClientRect().height > 0;
    
    let addNoteVisible = false;
    let textareaVisible = false;
    let sendVisible = false;
    let limitReached = false;
    
    if (dialogOpen && dialog) {
      const allBtns = Array.from(dialog.querySelectorAll('button')) as HTMLElement[];
      addNoteVisible = allBtns.some(b => match(b, selConfig.addNote));
      sendVisible = allBtns.some(b => match(b, selConfig.send));
      textareaVisible = !!dialog.querySelector('textarea, input[type="text"]');
      
      const modalText = dialog.textContent || '';
      const hasLimit = modalText.toLowerCase().includes('limit') && !modalText.toLowerCase().includes('unlimited');
      limitReached = hasLimit || modalText.toLowerCase().includes('weekly limit') || modalText.toLowerCase().includes('reached the weekly') || modalText.toLowerCase().includes('out of invitations') || modalText.toLowerCase().includes('try again');
    }

    // Action controls are read from the top card only (see inTopCard above).
    const allElements = (Array.from(document.querySelectorAll('button, div[role="button"], a')) as HTMLElement[])
      .filter(el => isMainCard(el) && inTopCard(el));
    
    const hasPending = allElements.some(el => match(el, selConfig.pending) && !namesSomeoneElse(el));
    const connectEl = allElements.find(el => match(el, selConfig.connect) && !namesSomeoneElse(el));
    const hasConnect = !!connectEl;
    const hasMore = allElements.some(el => match(el, selConfig.more));
    const hasMessage = allElements.some(el => match(el, selConfig.message));
    const hasFollow = allElements.some(el => match(el, selConfig.follow));

    // LinkedIn sometimes shows the weekly invitation limit as a disabled Connect button right on
    // the card (with a limit-related tooltip/aria-label) instead of a dialog — the dialog-only
    // limit check below never sees this because no dialog ever opens. Surface it here so the
    // executor can treat it as a restriction instead of retrying a permanently-disabled button.
    const connectDisabled = !!connectEl && ((connectEl as any).disabled === true || connectEl.getAttribute('aria-disabled') === 'true');
    const connectHintText = connectEl
      ? ((connectEl.getAttribute('aria-label') || '') + ' ' + (connectEl.getAttribute('title') || '')).toLowerCase()
      : '';
    const connectLimitHint = connectDisabled && (
      connectHintText.includes('limit') ||
      connectHintText.includes('weekly') ||
      connectHintText.includes('later') ||
      connectHintText.includes('unavailable')
    );

    // Check if Connect is inside More dropdown. Priority loop (same reasoning as the dialog
    // check above) — this previously also skipped the shadow-DOM (#interop-outlet) fallback
    // entirely, unlike every other dialog/dropdown lookup in this file; folded in here too.
    let connectInsideMore = false;
    const dropdown = getElementByPriority(selConfig.dropdown.fallbacks);
    if (dropdown) {
      const dropdownItems = Array.from(dropdown.querySelectorAll('button, div[role="button"], li, a, span')) as HTMLElement[];
      connectInsideMore = dropdownItems.some(el => match(el as HTMLElement, selConfig.connect) && !namesSomeoneElse(el));
    }

    // Relationship Degree — ONLY the top-card degree badge, matched exactly ("1st", "· 2nd",
    // "3rd+", or the visually-hidden "1st degree connection"). A substring match over all of
    // <main> read "21st Century Fox" or a post by a 1st-degree connection as "already
    // connected", skipping invites and flipping INVITED rows to ACCEPTED. Anything else → unknown.
    let relationship: '1st' | '2nd' | '3rd' | 'unknown' = 'unknown';
    const badgeRe = new RegExp(args.degreeBadgeSource, 'i');
    const hiddenRe = new RegExp(args.degreeHiddenSource, 'i');
    const badgeEls = Array.from(document.querySelectorAll('.dist-value, .distance-badge, .dist-badge, span'))
      .filter(el => isMainCard(el as HTMLElement) && inTopCard(el));
    const degrees = new Set<string>();
    for (const b of badgeEls) {
      const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
      const m = t.match(badgeRe) || t.match(hiddenRe);
      if (m) degrees.add(m[1].toLowerCase().replace('+', ''));
    }
    // Conflicting badges inside the top card cannot be trusted either way.
    if (degrees.size === 1) {
      const d = Array.from(degrees)[0];
      relationship = d === '1st' ? '1st' : d === '2nd' ? '2nd' : '3rd';
    }

    // Loading State
    const textLen = document.body ? (document.body.textContent || '').trim().length : 0;
    const isBlank = textLen === 0 || url === 'about:blank';
    const isSpinnerVisible = !!document.querySelector('.loader, [class*="spinner"], .artdeco-loader, .spinner');
    
    const pageNotFound = title.includes('Page Not Found') || title.includes('404');
    const topcardSelectors = selConfig.topcard.fallbacks.join(', ');
    const isLoaded = !isBlank && !pageNotFound && !captchaDetected &&
      !!(document.querySelector(topcardSelectors));

    // Profile Type
    let profileType: 'member' | 'company' | 'school' | 'group' | 'unknown' = 'unknown';
    if (isLoaded) {
      if (url.includes('/company/')) {
        profileType = 'company';
      } else if (url.includes('/school/')) {
        profileType = 'school';
      } else if (url.includes('/groups/')) {
        profileType = 'group';
      } else if (url.includes('/in/')) {
        profileType = 'member';
      }
    }

    // Actions list
    const availableActions: ('connect' | 'message' | 'follow' | 'pending' | 'none')[] = [];
    if (hasConnect || connectInsideMore) availableActions.push('connect');
    if (hasMessage) availableActions.push('message');
    if (hasFollow) availableActions.push('follow');
    if (hasPending) availableActions.push('pending');
    if (availableActions.length === 0) availableActions.push('none');

    // Connect Location — only report 'more' if Connect is actually findable inside the dropdown,
    // or if the relationship is unknown/2nd/3rd and there's a More button (optimistic assumption).
    let connectLocation: 'direct' | 'more' | 'none' = 'none';
    if (hasConnect) {
      connectLocation = 'direct';
    } else if (connectInsideMore) {
      // Explicitly seen inside an open dropdown
      connectLocation = 'more';
    } else if (hasMore && relationship !== '1st') {
      // More button exists and we're not already connected — assume Connect may be inside
      connectLocation = 'more';
    }

    // Restrictions
    const tempLock = !!document.querySelector('.profile-unavailable, .checkpoint-challenge');
    const isRestricted = captchaDetected || limitReached || connectLimitHint || tempLock;
    let restType: 'weekly_limit' | 'captcha' | 'temp_lock' | 'none' = 'none';
    if (captchaDetected) restType = 'captcha';
    else if (limitReached || connectLimitHint) restType = 'weekly_limit';
    else if (tempLock) restType = 'temp_lock';

    // Current Section
    let currentSection: 'hero' | 'about' | 'experience' | 'none' = 'none';
    const heroEl = document.querySelector(topcardSelectors);
    const aboutEl = document.querySelector('#about, [class*="about-section"]');
    const expEl = document.querySelector('#experience, [class*="experience-section"]');
    if (heroEl && heroEl.getBoundingClientRect().top >= 0 && heroEl.getBoundingClientRect().top < window.innerHeight) {
      currentSection = 'hero';
    } else if (aboutEl && aboutEl.getBoundingClientRect().top >= 0 && aboutEl.getBoundingClientRect().top < window.innerHeight) {
      currentSection = 'about';
    } else if (expEl && expEl.getBoundingClientRect().top >= 0 && expEl.getBoundingClientRect().top < window.innerHeight) {
      currentSection = 'experience';
    }

    return {
      profileType,
      relationship,
      availableActions,
      connectLocation,
      dialogState: {
        isOpen: dialogOpen,
        step: textareaVisible ? 'textarea' : (addNoteVisible ? 'note_prompt' : 'none'),
        hasTextarea: textareaVisible,
        hasSend: sendVisible
      },
      overlayState: {
        hasCaptcha: captchaDetected,
        hasWeeklyLimit: limitReached || connectLimitHint,
        hasBlockingOverlay: !!document.querySelector('.artdeco-modal-overlay, .artdeco-modal--layer-default')
      },
      connectButtonDisabled: connectDisabled,
      loadingState: {
        isBlank,
        isSpinnerVisible,
        isLoaded
      },
      restrictions: {
        isRestricted,
        type: restType
      },
      currentSection
    };
  }, selectors, pageArgs);
}
