import { logOutreachEvent } from './logger';
import { nameTokens } from './outreachSafety';
import { ElementHandle } from 'puppeteer';

/**
 * Fuzzy semantic recognition layer to match targets when selectorEngine patterns fail.
 */
export async function findAdaptiveElement(
  page: any,
  targetType: 'connect' | 'more' | 'addNote' | 'send',
  userId?: string,
  campaignId?: string,
  prospectId?: string,
  expectedName?: string | null
): Promise<ElementHandle | null> {
  // Connect is the one target where a wrong match sends an invitation to a stranger. Fuzzy
  // recognition for it is only allowed inside the profile top card / its open More menu AND the
  // control's label must name the prospect. Without a real name there is nothing to verify.
  const expectedTokens = nameTokens(expectedName);
  if (targetType === 'connect' && expectedTokens.length === 0) {
    if (userId && campaignId && prospectId) {
      await logOutreachEvent(userId, campaignId, prospectId, 'WARNING',
        'Adaptive recognition for "connect" skipped: no prospect name is available to verify the match.');
    }
    return null;
  }
  try {
    // Returns the winning element directly via evaluateHandle rather than tagging it with a
    // data-attribute and re-querying by selector in a separate round-trip (the previous
    // approach). That gap was a real race, confirmed live: React re-rendering the topcard
    // between the tag and the re-query silently wiped the attribute, surfacing as
    // "[data-ai-adaptive-recognized] not found within 5000ms" even though the correct element
    // had just been identified moments earlier. evaluateHandle keeps the exact same DOM node
    // reference across both calls — there's no re-query to race against.
    const handle = await page.evaluateHandle((type: string, expectedTokensArg: string[]) => {
      const classOf = (p: Element) => {
        const c: any = (p as any).className;
        return (typeof c === 'string' ? c : (p.getAttribute && p.getAttribute('class')) || '').toLowerCase();
      };
      const mainH1 = document.querySelector('main h1');
      const h1Section = mainH1 ? mainH1.closest('section') : null;
      const inTopCardOrMenu = (el: Element) => {
        let p: Element | null = el;
        while (p && p !== document.body) {
          const cls = classOf(p);
          const role = (p.getAttribute('role') || '').toLowerCase();
          if (cls.includes('pv-top-card') || cls.includes('pv-text-details') || role === 'menu' || cls.includes('artdeco-dropdown__content')) return true;
          p = p.parentElement;
        }
        return !!h1Section && h1Section.contains(el);
      };
      const normalizeName = (s: string) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
      const labelNamesExpected = (el: Element) => {
        const have = new Set(normalizeName(el.getAttribute('aria-label') || '').split(' '));
        return expectedTokensArg.some(t => have.has(t));
      };
      const isMainCard = (el: HTMLElement) => {
        let hasMainParent = false;
        let p = el.parentElement;
        while (p && p !== document.body) {
          if (p.tagName.toLowerCase() === 'main' || p.classList.contains('artdeco-dropdown__content')) {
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

      const scoreElement = (text: string, aria: string, role: string, tagName: string): number => {
        let score = 0;
        const t = text.toLowerCase();
        const a = aria.toLowerCase();
        const r = role.toLowerCase();
        const tag = tagName.toLowerCase();

        // "Cancel adding a note" / "Cancel" must never win any target type by accident —
        // its aria-label contains "note" as a substring, which was scoring it above threshold
        // for the addNote target (mirrors the same fix in actions.ts's primary matcher).
        if (t.includes('cancel') || a.includes('cancel')) {
          return -999;
        }

        if (type === 'connect') {
          if (t === 'connect') score += 10;
          else if (t.includes('connect')) score += 5;
          if (a.includes('connect')) score += 8;
          // Penalize links/buttons pointing to connection list count page or followers list
          if (t.includes('connections') || t.includes('followers')) score -= 15;
          if (t.includes('message') || a.includes('message')) score -= 10;
        } else if (type === 'more') {
          if (t === 'more' || t === '...') score += 10;
          else if (t.includes('more')) score += 5;
          if (a.includes('more') || a.includes('overflow')) score += 8;
        } else if (type === 'addNote') {
          if (t.includes('note') || t.includes('personalize')) score += 10;
          if (a.includes('note') || a.includes('personalize')) score += 8;
        } else if (type === 'send') {
          if (t === 'send' || t === 'done' || t === 'submit') score += 10;
          else if (t.includes('send') || t.includes('done') || t.includes('submit')) score += 5;
          if (a.includes('send') || a.includes('done')) score += 8;
        }

        // A +2 bonus wasn't decisive enough — confirmed live: a plain, non-interactive <span>
        // whose text happened to be exactly "more" (almost certainly part of an unrelated
        // "... more" truncated-text toggle elsewhere on the page) scored the same 10 as the
        // real action-bar <button aria-label="More">, a coin-flip tie broken only by DOM order.
        // "more"/"connect"/"addNote"/"send" are always genuine interactive controls — never a
        // bare span/div with no button semantics — so a real button or role="button" element
        // must always outrank a text-only match on a non-interactive element, not just edge it
        // out by 2 points.
        if (r === 'button' || tag === 'button') score += 15;
        return score;
      };

      const getElements = () => {
        const list = Array.from(document.querySelectorAll('button, div[role="button"], a, span, li'));
        const outlet = document.querySelector('#interop-outlet');
        if (outlet && outlet.shadowRoot) {
          list.push(...Array.from(outlet.shadowRoot.querySelectorAll('button, div[role="button"], a, span, li')));
        }
        return list;
      };
      const elements = getElements() as HTMLElement[];
      const candidates = elements.filter(el => isMainCard(el) &&
        (type !== 'connect' || (inTopCardOrMenu(el) && labelNamesExpected(el))));

      let bestEl: HTMLElement | null = null;
      let highestScore = -999;
      const itemsLog: any[] = [];

      for (const el of candidates) {
        const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (text.length > 80) continue; // Skip long descriptions

        const aria = el.getAttribute('aria-label') || '';
        const role = el.getAttribute('role') || '';
        const tagName = el.tagName;

        const score = scoreElement(text, aria, role, tagName);

        if (score > 0) {
          itemsLog.push({ text, aria, role, tagName, score });
        }

        if (score > highestScore) {
          highestScore = score;
          bestEl = el;
        }
      }

      // evaluateHandle can only meaningfully hand back one JS handle (the element itself) — a
      // plain page.evaluate() right after this reads the score/candidate list back for logging.
      (window as any).__adaptiveRecognitionLog = { score: highestScore, elementsChecked: itemsLog };

      // Threshold is tied to the +15 button/role bonus above, not an independent constant —
      // confirmed live: with the old >=5 threshold, a real button with ZERO actual text/aria
      // relevance to the target (e.g. "Continue with Google" on LinkedIn's logged-out homepage,
      // while searching for "send") still scored 15 from the bonus alone and got matched,
      // risking a click on something actively wrong rather than just failing safely. The
      // smallest genuine signal across all 4 target types (connect/more/addNote/send) is +5
      // (a partial text match) — so >=20 requires the bonus PLUS at least that minimum real
      // signal, correctly rejecting "it's a button, that's all I've got." If the button bonus
      // above ever changes, this threshold must be reconsidered alongside it.
      return (bestEl && highestScore >= 20) ? bestEl : null;
    }, targetType, expectedTokens);

    const logData = await page.evaluate(() => {
      const log = (window as any).__adaptiveRecognitionLog;
      delete (window as any).__adaptiveRecognitionLog;
      return log || { score: -999, elementsChecked: [] };
    });

    const candidateDump = JSON.stringify(logData.elementsChecked.slice(0, 15));
    const element = handle.asElement() as ElementHandle | null;

    if (element) {
      if (userId && campaignId && prospectId) {
        await logOutreachEvent(
          userId,
          campaignId,
          prospectId,
          'ADAPTIVE_RECOGNITION',
          `Adaptive recognition matched element for "${targetType}" (Score: ${logData.score}). Candidates: ${candidateDump}`
        );
      }
      return element;
    } else {
      if (userId && campaignId && prospectId) {
        await logOutreachEvent(
          userId,
          campaignId,
          prospectId,
          'WARNING',
          `Adaptive recognition confidence low for "${targetType}" (Score: ${logData.score}). Candidates: ${candidateDump}`
        );
      }
      console.warn(`[Adaptive Layer] Candidate dump for "${targetType}":`, JSON.stringify(logData.elementsChecked, null, 2));
      try { await handle.dispose(); } catch (_) {}
      return null;
    }
  } catch (err: any) {
    // Previously indistinguishable from "genuinely no candidate scored high enough" — a crash
    // (e.g. execution context destroyed by a racing navigation) and a real low-confidence
    // result both surfaced identically as a generic WARNING, making it impossible to tell
    // "the scorer crashed" from "nothing matched" without a live console session.
    console.error('[Adaptive Layer] Scorer execution failed:', err.message);
    if (userId && campaignId && prospectId) {
      await logOutreachEvent(
        userId, campaignId, prospectId, 'ADAPTIVE_EXCEPTION',
        `Adaptive recognition for "${targetType}" threw an exception: ${err.message}`
      );
    }
    return null;
  }
}
