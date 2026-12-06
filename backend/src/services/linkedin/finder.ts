import { safeClick } from './humanEngine';
import { selectors } from './selectorEngine';
import { findAdaptiveElement } from './adaptiveRecognition';
import { verifyDropdownOpened, verifyDialogOpened } from './verificationEngine';
import { logOutreachEvent } from './logger';
import { decideConnectCandidate, ConnectCandidateMeta } from './outreachSafety';
import { ElementHandle } from 'puppeteer';

/**
 * Logic to find and click More dropdown or Connect button on profile page
 */
export async function clickMoreDropdown(
  page: any,
  userId?: string,
  campaignId?: string,
  prospectId?: string
): Promise<boolean> {
  // evaluateHandle returns the live element itself — no data-ai-* marker attribute that a
  // retry could later re-query and match on a stale element from a previous attempt.
  const moreHandle = await page.evaluateHandle((selConfig: any) => {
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
        // Class-name substrings alone miss LinkedIn's current "People similar to X" /
        // "People you may know" / "People also viewed" widgets — confirmed live: a Connect
        // click on a real profile matched OTHER unrelated people's "Invite ... to connect"
        // buttons from this exact widget, none of whose ancestors carried "recommend" /
        // "people-also" / "suggested" in their class list. LinkedIn does label the widget's
        // own dismiss button with this text (e.g. "Dismiss People similar to X section"),
        // and the same aria-label sits on the section wrapper itself — check that too.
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
        ) return false;
        p = p.parentElement;
      }
      return true;
    };

    // LinkedIn's current topcard build renders 2-3 near-identical duplicate action bars
    // (confirmed via live capture) — DOM order between them is arbitrary, so "first match"
    // was clicking whichever one happened to render first, not necessarily the one actually
    // shown to a user. Visibility is the real signal.
    const isVisible = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      return true;
    };

    // Every "•••" control menu on the page (including one on each individual feed post
    // embedded further down a profile) can carry the exact same generic aria-label ("More")
    // as the profile's own action-bar button — this isn't just a CSS-class fallback risk, a
    // bare text/aria match is just as ambiguous. isMainCard alone doesn't exclude these — a
    // person's own posts are legitimate <main> content, just not the action-bar area being
    // searched for. Confirmed live: candidate count kept growing across retries (2 -> 3, more
    // becoming visible) with NO scroll between them, meaning the page was still lazy-loading
    // feed content in the background while clicks were already being attempted. The real
    // target is always inside the profile top-card, so require that for every match, not just
    // the CSS-class fallback (mirrors clickSend's isScoped guard in actions.ts, extended here
    // to the text/aria path too since it turned out not to be as precise as assumed).
    const isTopcardArea = (el: HTMLElement) => {
      let p: HTMLElement | null = el;
      while (p && p !== document.body) {
        const cls = (p.className || '').toString().toLowerCase();
        if (cls.includes('pv-top-card') || cls.includes('pv-text-details')) return true;
        p = p.parentElement;
      }
      return false;
    };

    const match = (el: HTMLElement, config: any) => {
      if (!isTopcardArea(el)) return false;

      const txt = (el.textContent || '').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const tagName = el.tagName.toLowerCase();

      if (config.excludeAriaContains && config.excludeAriaContains.some((x: string) => aria.includes(x))) {
        return false;
      }

      if (config.roles && config.roles.length > 0) {
        const matchesRole = config.roles.includes(role) || config.roles.includes(tagName);
        if (!matchesRole) return false;
      }

      const matchesText = config.texts.some((t: string) => {
        if (t === '...') return txt === '...';
        return txt === t || txt.startsWith(t) || txt.includes(' ' + t + ' ');
      });

      const matchesAria = config.ariaLabels.some((a: string) => {
        return aria === a || aria.startsWith(a) || aria.includes(a);
      });

      if (matchesText || matchesAria) return true;

      if (config.fallbacks && config.fallbacks.length > 0 && isTopcardArea(el)) {
        return config.fallbacks.some((f: string) => {
          try { return el.matches(f); } catch(_) { return false; }
        });
      }

      return false;
    };

    const btns = (Array.from(document.querySelectorAll('button, div[role="button"], a')) as HTMLElement[]).filter(isMainCard);
    const allMatches = btns.filter(b => match(b, selConfig.more));
    const visibleMatches = allMatches.filter(isVisible);
    // Prefer a visible match; if none are visible (unusual), fall back to the first match at
    // all rather than finding nothing, since a stricter "no visible candidate" failure is
    // handled by the caller's own recovery/adaptive-recognition fallback.
    const moreBtn = visibleMatches[0] || allMatches[0];
    (window as any).__aiMoreLog = { totalMatches: allMatches.length, visibleMatches: visibleMatches.length };
    return moreBtn || null;
  }, selectors);
  const moreBtnResult = await page.evaluate(() => {
    const log = (window as any).__aiMoreLog;
    delete (window as any).__aiMoreLog;
    return log || { totalMatches: 0, visibleMatches: 0 };
  });
  const moreElement = moreHandle.asElement() as ElementHandle | null;
  if (!moreElement) { try { await moreHandle.dispose(); } catch (_) {} }

  let moreBtnSelector: string | ElementHandle | null = moreElement;

  if (moreBtnResult.totalMatches > 1 && userId && campaignId && prospectId) {
    await logOutreachEvent(
      userId, campaignId, prospectId, 'WARNING',
      `Found ${moreBtnResult.totalMatches} candidates matching "More" (${moreBtnResult.visibleMatches} visible) — LinkedIn likely rendered duplicate action bars; picked the first visible one.`
    );
  }

  if (!moreBtnSelector) {
    // Try adaptive recognition
    const adaptiveSelector = await findAdaptiveElement(page, 'more', userId, campaignId, prospectId);
    if (adaptiveSelector) {
      moreBtnSelector = adaptiveSelector;
    }
  }

  if (moreBtnSelector) {
    await safeClick(page, moreBtnSelector, {
      verifySucceeded: async () => {
        return verifyDropdownOpened(page);
      }
    });
    return true;
  }
  return false;
}

export async function clickConnectButton(
  page: any,
  userId?: string,
  campaignId?: string,
  prospectId?: string,
  expectedName?: string
): Promise<boolean> {
  // 1. Collect strict Connect candidates, scoped to the profile top card and the open More
  //    dropdown only. Returned as live element handles (no data-ai-* markers to go stale).
  const listHandle = await page.evaluateHandle((selConfig: any) => {
    const classOf = (p: Element) => {
      const c: any = (p as any).className;
      return (typeof c === 'string' ? c : (p.getAttribute && p.getAttribute('class')) || '').toLowerCase();
    };
    const isExcludedWidget = (el: Element) => {
      let p: Element | null = el.parentElement;
      while (p && p !== document.body) {
        const cls = classOf(p);
        const id = (p.id || '').toLowerCase();
        const tag = p.tagName.toLowerCase();
        const aria = (p.getAttribute('aria-label') || '').toLowerCase();
        if (
          cls.includes('recommend') || cls.includes('people-also') || cls.includes('suggested') ||
          cls.includes('global-nav') || id.includes('global-nav') || tag === 'aside' ||
          aria.includes('people similar to') || aria.includes('people you may know') || aria.includes('people also viewed')
        ) return true;
        p = p.parentElement;
      }
      return false;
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
    const match = (el: HTMLElement, config: any) => {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if ((config.excludeAriaContains || []).some((x: string) => aria.includes(x))) return false;
      if ((config.excludeAriaStartsWith || []).some((x: string) => aria.startsWith(x))) return false;
      const textOk = config.texts.some((t: string) => txt === t);
      const ariaOk = !!aria && (config.ariaStartsWith || []).some((a: string) => aria.startsWith(a)) &&
        (config.ariaRequires || []).every((r: string) => aria.includes(r));
      return textOk || ariaOk;
    };
    const roots: (Document | ShadowRoot)[] = [document];
    const outlet = document.querySelector('#interop-outlet') as any;
    if (outlet && outlet.shadowRoot) roots.push(outlet.shadowRoot);
    const interactive = 'button, [role="button"], [role="menuitem"], a';

    // Open More dropdown (priority loop — see selectorEngine.ts's pickByPriority).
    let dropdown: Element | null = null;
    for (const root of roots) {
      for (const sel of selConfig.dropdown.fallbacks) {
        const el = root.querySelector(sel);
        if (el) { dropdown = el; break; }
      }
      if (dropdown) break;
    }
    const seen = new Set<Element>();
    const out: HTMLElement[] = [];
    const consider = (el: HTMLElement, source: string) => {
      if (seen.has(el)) return;
      seen.add(el);
      if (isExcludedWidget(el) || !match(el, selConfig.connect)) return;
      el.setAttribute('data-ai-candidate-source', source); // diagnostics only, never re-queried
      out.push(el);
    };
    if (dropdown) {
      (Array.from(dropdown.querySelectorAll(interactive)) as HTMLElement[]).forEach(el => consider(el, 'dropdown'));
    }
    for (const root of roots) {
      (Array.from(root.querySelectorAll(interactive)) as HTMLElement[])
        .filter(el => inTopCard(el))
        .forEach(el => consider(el, 'topcard'));
    }
    return out;
  }, selectors);

  const metas: Array<ConnectCandidateMeta & { source: string }> = await page.evaluate((els: HTMLElement[]) => els.map(el => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const source = el.getAttribute('data-ai-candidate-source') || '';
    el.removeAttribute('data-ai-candidate-source');
    return {
      label: el.getAttribute('aria-label') || '',
      text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
      visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none',
      source,
    };
  }), listHandle);

  // 2. Decide node-side (pure, unit-tested in outreachSafety.ts).
  const decision = decideConnectCandidate(metas, expectedName);
  const canLog = !!(userId && campaignId && prospectId);

  let connectTarget: ElementHandle | null = null;
  if (decision.index !== null) {
    const prop = await listHandle.getProperty(String(decision.index));
    connectTarget = prop.asElement() as ElementHandle | null;
  }
  await listHandle.dispose().catch(() => {});

  if (decision.index === null && decision.reason !== 'none') {
    if (canLog) {
      await logOutreachEvent(
        userId!, campaignId!, prospectId!, 'WARNING',
        `Found ${metas.length} "Connect" candidate(s) in the profile top card/More menu but could not verify which belongs to the target prospect (${decision.reason}). Refusing to guess; nothing was clicked.`
      );
    }
    // Name verification failed: never fall back to adaptive recognition — that is exactly how
    // a stranger's Connect button used to get clicked.
    return false;
  }
  if (connectTarget && metas.length > 1 && canLog) {
    await logOutreachEvent(
      userId!, campaignId!, prospectId!, 'WARNING',
      `Found ${metas.length} "Connect" candidates — picked one via ${decision.reason === 'name_match' ? 'name match against the target prospect' : 'single distinct control (duplicate action bars)'}.`
    );
  }

  if (!connectTarget && decision.reason === 'none') {
    // Nothing matched strictly. Adaptive recognition is itself scoped to the top card/dropdown
    // and requires the prospect's name for Connect (see adaptiveRecognition.ts).
    connectTarget = await findAdaptiveElement(page, 'connect', userId, campaignId, prospectId, expectedName);
  }

  if (connectTarget) {
    await safeClick(page, connectTarget, {
      // Was a hand-rolled 4s poll that treated a mere dialog.fallbacks match as success; uses
      // the same shared, stricter check as the executor so both can never drift apart.
      verifySucceeded: async () => verifyDialogOpened(page, expectedName)
    });
    return true;
  }
  return false;
}
