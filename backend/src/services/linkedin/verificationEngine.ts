import prisma from '../../db';
import { selectors } from './selectorEngine';
import { getInvitationEditor, isConnectInvitationDialog } from './invitationDialog';
import { nameTokens } from './outreachSafety';

/**
 * In-page check: does the profile TOP CARD show a Pending/Invited/Withdraw control for this
 * prospect? Suggestion widgets elsewhere in <main> ("People you may know" with someone else's
 * Pending button) must never count. A control whose label names a different person is ignored.
 * Serialized into page.evaluate — must stay self-contained.
 */
export const TOP_CARD_PENDING_SCRIPT = (expectedTokens: string[]) => {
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
  const inWidget = (el: Element) => {
    let p: Element | null = el.parentElement;
    while (p && p !== document.body) {
      const cls = classOf(p);
      const aria = (p.getAttribute('aria-label') || '').toLowerCase();
      if (cls.includes('recommend') || cls.includes('people-also') || cls.includes('suggested') || p.tagName.toLowerCase() === 'aside' ||
          aria.includes('people similar to') || aria.includes('people you may know') || aria.includes('people also viewed')) return true;
      p = p.parentElement;
    }
    return false;
  };
  const normalizeName = (s: string) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(document.querySelectorAll('button, [role="button"], a')).some(el => {
    if (!inTopCard(el) || inWidget(el)) return false;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const isPending = txt === 'pending' || txt === 'invited' || txt === 'withdraw' ||
      aria.startsWith('pending') || aria.startsWith('withdraw invitation') || aria.startsWith('invited');
    if (!isPending) return false;
    if (expectedTokens.length === 0) return true;
    const named = aria.match(/(?:invitation\s+sent\s+to|withdraw\s+invitation\s+(?:sent\s+)?to)\s+(.+?)\s*$/i);
    if (!named) return true;
    const have = new Set(normalizeName(named[1]).split(' '));
    return expectedTokens.some(t => have.has(t));
  });
};

/**
 * Polls for a condition to evaluate to true.
 */
export async function pollCondition(fn: () => Promise<boolean>, timeoutMs = 4000, intervalMs = 200): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await fn()) return true;
    } catch (_) {}
    await new Promise(r => setTimeout(r, intervalMs));
  }
  return false;
}

/**
 * Verification Engine providing strict, non-assumed checks for page UI state transitions and DB operations.
 */
export async function verifyDialogOpened(page: any, expectedName?: string | null): Promise<boolean> {
  const tokens = nameTokens(expectedName);
  return pollCondition(async () => {
    if (await isConnectInvitationDialog(page)) return true;
    // LinkedIn can send an invite instantly (no dialog) — Pending appears in the TOP CARD.
    // A generic visible modal is deliberately NOT success here: LinkedIn's Learning/topic
    // picker uses the same selectors as the connection composer.
    return page.evaluate(TOP_CARD_PENDING_SCRIPT, tokens);
  }, 5000); // extended to 5s to allow for instant-send transition
}

export async function verifyTextareaExists(page: any): Promise<boolean> {
  return pollCondition(async () => {
    return !!await getInvitationEditor(page);
  });
}

export async function verifyMessageTextMatches(page: any, expected: string): Promise<boolean> {
  return pollCondition(async () => {
    const editor = await getInvitationEditor(page);
    if (!editor) return false;
    const text = await page.evaluate((el: any) =>
      (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') ? el.value || '' : el.textContent || '', editor);
    return text.trim().replace(/\s+/g, ' ') === expected.trim().replace(/\s+/g, ' ');
  });
}

export async function verifyDialogClosed(page: any): Promise<boolean> {
  return pollCondition(async () => {
    return page.evaluate((selConfig: any) => {
      // Priority loop — see verifyDialogOpened above / selectorEngine.ts's pickByPriority.
      // Especially important here: a persistent unrelated match under the old combined-selector
      // behavior would make this NEVER return true, since "any match found" always short-
      // circuited to "still open" — an endless false negative on an action that already worked.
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
      const modal = getElementByPriority(selConfig.dialog.fallbacks);
      if (!modal) return true;
      const rect = modal.getBoundingClientRect();
      return !(rect.width > 0 && rect.height > 0);
    }, selectors);
  });
}

export async function verifyPendingButtonAppears(page: any, expectedName?: string | null): Promise<boolean> {
  const tokens = nameTokens(expectedName);
  return pollCondition(async () => page.evaluate(TOP_CARD_PENDING_SCRIPT, tokens));
}

export async function getDbInvitationCount(userId: string, campaignId: string): Promise<number> {
  try {
    return await prisma.auditLog.count({
      where: {
        userId,
        campaignId,
        action: 'SEND_CONNECTION_REQUEST'
      }
    });
  } catch (_) {
    return 0;
  }
}
export async function verifyDropdownOpened(page: any): Promise<boolean> {
  return pollCondition(async () => {
    return page.evaluate((selConfig: any) => {
      // Priority loop — see verifyDialogOpened above / selectorEngine.ts's pickByPriority.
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
      const dropdown = getElementByPriority(selConfig.dropdown.fallbacks);
      return !!dropdown;
    }, selectors);
  });
}

/**
 * Verifies that the Connect button (or More button, for the overflow path) is actually
 * visible in the viewport and not disabled — used as the ELEMENT_VISIBLE / ELEMENT_ENABLED
 * evidence fields for the [04] CONNECT_FOUND step.
 *
 * For connectLocation='card': checks that a visible, non-disabled button whose text/aria-label
 * reads "connect" or "invite" exists on the main profile card.
 * For connectLocation='more': checks that the visible "More" overflow button is present
 * (we cannot check its hidden Connect item without opening the dropdown, which is the click itself).
 * For connectLocation='none': always false.
 *
 * Fails safe (returns false) if the evaluate() throws — the step will still execute;
 * the false flag is purely diagnostic evidence, not a gate.
 */
export async function verifyConnectButtonActionable(page: any, connectLocation: string): Promise<boolean> {
  if (connectLocation === 'none') return false;
  try {
    return await page.evaluate((location: string) => {
      const isVisible = (el: HTMLElement): boolean => {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
      };
      const allBtns = Array.from(document.querySelectorAll('button')) as HTMLElement[];
      if (location === 'card') {
        return allBtns.some(b => {
          const txt = (b.textContent || '').trim().toLowerCase();
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          // Same strict rule as selectors.connect: never Follow/Message/More.
          const isConnect = txt === 'connect' || (aria.startsWith('invite') && aria.includes('connect'));
          return isConnect && !(b as HTMLButtonElement).disabled && isVisible(b);
        });
      }
      if (location === 'more') {
        return allBtns.some(b => {
          const txt = (b.textContent || '').trim().toLowerCase();
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          const isMore = txt === 'more' || txt.startsWith('more') || aria === 'more' || aria.includes('more actions');
          return isMore && !(b as HTMLButtonElement).disabled && isVisible(b);
        });
      }
      return false;
    }, connectLocation);
  } catch {
    // Fail safe — diagnostic only, does not block the step from executing
    return false;
  }
}

/**
 * Verifies that the Send button inside the open connection invitation dialog
 * is present, visible in the viewport, and not disabled — used as the
 * ELEMENT_FOUND / ELEMENT_VISIBLE / ELEMENT_ENABLED evidence for the [10] SEND_CLICKED step.
 *
 * Polls for up to 3 seconds to account for LinkedIn's async dialog content loading.
 * Fails safe (returns false) on evaluate errors — again, diagnostic only.
 */
export async function verifySendButtonReady(page: any): Promise<boolean> {
  return pollCondition(async () => {
    try {
      return await page.evaluate((selConfig: any) => {
        const getElementByPriority = (list: string[]) => {
          for (const sel of list) { const el = document.querySelector(sel); if (el) return el; }
          const outlet = document.querySelector('#interop-outlet');
          if (outlet && outlet.shadowRoot) {
            for (const sel of list) { const el = outlet.shadowRoot.querySelector(sel); if (el) return el; }
          }
          return null;
        };
        const modal = getElementByPriority(selConfig.dialog.fallbacks);
        if (!modal) return false;
        const buttons = Array.from((modal as Element).querySelectorAll('button')) as HTMLButtonElement[];
        const sendBtn = buttons.find(b => {
          const txt = (b.textContent || '').trim().toLowerCase();
          return txt === 'send' || txt === 'done';
        });
        if (!sendBtn) return false;
        const rect = sendBtn.getBoundingClientRect();
        const visible = rect.width > 0 && rect.height > 0;
        const style = window.getComputedStyle(sendBtn);
        const enabled = !sendBtn.disabled && style.opacity !== '0' && style.display !== 'none';
        return visible && enabled;
      }, selectors);
    } catch { return false; }
  }, 3000);
}
