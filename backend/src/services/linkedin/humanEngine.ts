import { ElementHandle } from 'puppeteer';
import { logOutreachEvent } from './logger';

export interface SafeClickOptions {
  verifySucceeded?: () => Promise<boolean>;
}

export interface SafeScrollOptions {
  distance?: number;
  direction?: 'down' | 'up';
}

/**
 * Human Simulation Engine for realistic page scrolls, typing delays, and mouse paths.
 */
export async function safeMoveMouse(page: any, element: any): Promise<void> {
  // 1. Scroll element into view
  try {
    await page.evaluate((el: any) => {
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      }
    }, element);
  } catch (e: any) {
    throw new Error(`Failed to scroll element into view: ${e.message}`);
  }

  // 2. Verify element bounding box (visible)
  const box = await element.boundingBox();
  if (!box || box.width === 0 || box.height === 0) {
    throw new Error('Element bounding box is empty or element is hidden.');
  }

  // Moves via the ElementHandle's own hover(), not page.mouse.move — this is frequently
  // called with a Puppeteer Frame (from findMessagingFrame), and Frame has no `.mouse`
  // property (only Page does), which silently broke every click the same way the typing
  // loop below was broken. ElementHandle.hover() resolves correct viewport coordinates
  // regardless of whether it came from a Page or a Frame.
  await new Promise(r => setTimeout(r, 30 + Math.random() * 60));
  await element.hover();
  await new Promise(r => setTimeout(r, 10 + Math.random() * 20));
}

type ClickInfo = { obstructed: false } | { obstructed: true; offset: { x: number; y: number } | null } | null;

/**
 * Puppeteer's own element.click() always targets the element's pure geometric center with zero
 * hit-testing (confirmed against puppeteer-core's ElementHandle.js: clickablePoint() returns
 * box.x + box.width/2, box.y + box.height/2, then mouse.click(x, y) — nothing checks what's
 * actually rendered there). Confirmed live: an embedded video on a LinkedIn profile sat on top
 * of the "More" button's center point, so every retry correctly found the button but the click
 * itself kept landing on the video, failing verification 4 times before recovery.ts's reload
 * step falsely declared the session logged out. This runs via element.evaluate (not
 * page.evaluate) because safeClick is called with both Page and Frame objects (e.g.
 * automation.ts's targetFrame) — element.evaluate always executes inside the element's own
 * owning frame, which page.evaluate(fn, elementFromADifferentFrame) cannot do safely.
 */
async function findUnobstructedOffset(element: any): Promise<ClickInfo> {
  try {
    return await element.evaluate((el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      const isHit = (top: Element | null) =>
        !!top && (top === el || el.contains(top) || top.contains(el));
      if (isHit(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
        return { obstructed: false };
      }
      // Center is blocked — sample the four quadrants in case only part of the element is
      // covered (e.g. a video overlapping just the bottom half of a wide button).
      const candidates: Array<[number, number]> = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
      for (const [fx, fy] of candidates) {
        const x = rect.width * fx;
        const y = rect.height * fy;
        if (isHit(document.elementFromPoint(rect.left + x, rect.top + y))) {
          return { obstructed: true, offset: { x, y } };
        }
      }
      return { obstructed: true, offset: null };
    });
  } catch {
    return null; // Couldn't determine — never block the existing click flow on this.
  }
}

export async function safeClick(page: any, selectorOrHandle: string | ElementHandle, options: SafeClickOptions = {}): Promise<void> {
  const resolveElement = async (): Promise<any> => {
    if (typeof selectorOrHandle === 'string') {
      try {
        return await page.waitForSelector(selectorOrHandle, { timeout: 5000 });
      } catch (e) {
        throw new Error(`Element matching selector "${selectorOrHandle}" not found within 5000ms.`);
      }
    }
    return selectorOrHandle;
  };

  let element: any = await resolveElement();

  if (!element) {
    throw new Error('Provided ElementHandle is null or undefined.');
  }

  const attemptClick = async () => {
    // 1. Move mouse naturally & hover first
    await safeMoveMouse(page, element);

    // 2. Verify enabled state — LinkedIn sometimes leaves a button (e.g. Send, right after
    // typing a note) disabled for a few hundred ms while it re-validates client-side, so poll
    // briefly before giving up rather than failing on the very first disabled read.
    let isEnabled = await page.evaluate((el: any) => !el.disabled, element);
    if (!isEnabled) {
      const pollStart = Date.now();
      while (!isEnabled && Date.now() - pollStart < 2500) {
        await new Promise(r => setTimeout(r, 250));
        isEnabled = await page.evaluate((el: any) => !el.disabled, element).catch(() => false);
      }
    }
    if (!isEnabled) {
      throw new Error('Element is disabled and cannot be clicked.');
    }

    // Pause briefly
    await new Promise(r => setTimeout(r, 100 + Math.random() * 150));

    // Occlusion check before the physical click — see findUnobstructedOffset's comment.
    let clickInfo = await findUnobstructedOffset(element);
    if (clickInfo && clickInfo.obstructed) {
      // A video frame change, rotating ad, or auto-dismissing toast can clear within a
      // moment — give it one brief chance before treating this as a persistent obstruction.
      await new Promise(r => setTimeout(r, 500));
      clickInfo = await findUnobstructedOffset(element);
    }

    // 3-5. Click via the ElementHandle (move+down+delay+up handled internally) rather than
    // page.mouse.down/up — same Frame-vs-Page issue as safeMoveMouse above.
    let usedDomClickDirectly = false;
    if (clickInfo && clickInfo.obstructed && clickInfo.offset) {
      console.log('[HumanEngine] Center point obstructed — clicking an unobstructed offset within the same element instead.');
      await element.click({ delay: 50 + Math.random() * 80, offset: clickInfo.offset });
    } else if (clickInfo && clickInfo.obstructed && !clickInfo.offset) {
      console.log('[HumanEngine] Element fully obstructed at every sampled point (e.g. covered by a video/overlay) — using DOM click() fallback instead of a blind coordinate click.');
      await page.evaluate((el: any) => el.click(), element);
      usedDomClickDirectly = true;
    } else {
      await element.click({ delay: 50 + Math.random() * 80 });
    }

    // Pause briefly after click
    await new Promise(r => setTimeout(r, 200 + Math.random() * 100));

    // 6. Verify click succeeded
    if (options.verifySucceeded) {
      const ok = await options.verifySucceeded();
      if (!ok) {
        if (!usedDomClickDirectly) {
          console.log('[HumanEngine] Coordinate click verification failed. Trying DOM element.click() fallback...');
          try {
            await page.evaluate((el: any) => el.click(), element);
            await new Promise(r => setTimeout(r, 800)); // wait for transition
            const retryOk = await options.verifySucceeded();
            if (retryOk) {
              console.log('[HumanEngine] DOM click fallback succeeded!');
              return;
            }
          } catch (err: any) {
            console.error('[HumanEngine] DOM click fallback failed:', err.message);
          }
        }
        throw new Error('Click action verification check failed.');
      }
    }
  };

  try {
    await attemptClick();
  } catch (error: any) {
    console.log(`[HumanEngine] safeClick failed: ${error.message}. Retrying once...`);
    await new Promise(r => setTimeout(r, 1000));
    // Re-resolve from the selector rather than reusing the same handle — LinkedIn can
    // re-render the surrounding DOM (its topcard action bar renders 2-3 near-duplicate
    // copies and swaps between them) in the 1s wait above, which leaves the old handle
    // pointing at a destroyed JS execution context. Passing that stale handle into any
    // page.evaluate() call (safeMoveMouse's scrollIntoView is the first one attemptClick
    // makes) throws "Argument should belong to the same JavaScript world as target object"
    // — confirmed live: this exact error killed a retry inside open_more_and_click_connect,
    // burned through all 5 recovery attempts, and falsely triggered a SESSION_LOGGED_OUT
    // pause. Only applies when we have a selector to re-query with; a caller-supplied raw
    // ElementHandle has no selector to fall back to, so it retries with the same handle as
    // before (unchanged behavior for that case).
    if (typeof selectorOrHandle === 'string') {
      element = await resolveElement();
    }
    try {
      await attemptClick();
      return;
    } catch (retryError: any) {
      throw retryError;
    }
  }
}

export async function safeType(
  page: any,
  selectorOrHandle: string | ElementHandle,
  text: string,
  logCtx?: { userId: string; campaignId: string; prospectId: string }
): Promise<void> {
  let element: any = null;

  if (typeof selectorOrHandle === 'string') {
    try {
      element = await page.waitForSelector(selectorOrHandle, { timeout: 5000 });
    } catch (e) {
      throw new Error(`Input element matching selector "${selectorOrHandle}" not found.`);
    }
  } else {
    element = selectorOrHandle;
  }

  if (!element) {
    throw new Error('Provided input ElementHandle is null or undefined.');
  }

  // 1. Focus the input
  await element.focus();

  // 2. Clear existing content via the browser's own editing pipeline
  // (select-all + execCommand('delete')) rather than a raw innerHTML/value
  // wipe. LinkedIn's message/comment boxes are backed by a rich-text editor
  // that tracks its own internal state — directly mutating innerHTML bypasses
  // that state entirely, which could leave it referencing removed nodes and
  // silently break the *next* insert even though the DOM looked cleared.
  await page.evaluate((el: any) => {
    el.focus();
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      (el as HTMLInputElement).select();
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    document.execCommand('delete');
  }, element);

  await new Promise(r => setTimeout(r, 150));

  // 3. Type via document.execCommand('insertText'), not per-character CDP
  // synthetic key events. execCommand runs in the same JS realm as LinkedIn's
  // own script and synthesizes the real beforeinput/input event sequence a
  // rich-text editor listens for — there's no cross-process automation
  // boundary for the editor's own state to fall out of sync with, which is
  // exactly the class of gap plain `element.type()` char-by-char typing has.
  // Still paced word-by-word with jitter so it isn't an instantaneous paste.
  const words = text.split(' ');
  for (let i = 0; i < words.length; i++) {
    const chunk = i < words.length - 1 ? words[i] + ' ' : words[i];
    await page.evaluate((el: any, t: string) => {
      el.focus();
      document.execCommand('insertText', false, t);
    }, element, chunk);

    if (Math.random() < 0.15) {
      await new Promise(r => setTimeout(r, 150 + Math.random() * 150));
    } else {
      await new Promise(r => setTimeout(r, 40 + Math.random() * 90));
    }
  }

  await new Promise(r => setTimeout(r, 300));

  // Dispatch change events
  await page.evaluate((el: any) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, element);

  const readBack = async () => {
    const value = await page.evaluate((el: any) => {
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return el.value;
      return el.textContent || '';
    }, element);
    return value as string;
  };

  const normExpected = text.trim().replace(/\s+/g, ' ');
  const probe = normExpected.substring(0, Math.min(20, normExpected.length));
  const matches = (value: string) => probe.length === 0 || value.trim().replace(/\s+/g, ' ').includes(probe);

  // 4. Hard verification — this used to only console.warn on a mismatch,
  // which meant a failed type could still be reported as "sent successfully"
  // by every caller (inbox replies, comment replies, campaign connection
  // notes all route through this function). Retry once via a direct
  // single-shot insertText, then throw if it still doesn't match, so callers
  // stop instead of clicking Send on an empty or wrong message.
  if (matches(await readBack())) return;

  // Confirm the element is still actually attached to the document before retrying —
  // typing into it can trigger LinkedIn's rich-text editor to re-render/replace the node
  // (e.g. a placeholder-to-active-editor transition on first input), which would silently
  // no-op every subsequent operation on this now-detached handle (.focus() and
  // execCommand('insertText') both require live DOM attachment) rather than throwing, so
  // the retry below would be guaranteed to fail identically without this ever being visible.
  const stillAttached = await page.evaluate((el: any) => document.contains(el)).catch(() => false);
  if (!stillAttached && logCtx) {
    try {
      await logOutreachEvent(
        logCtx.userId, logCtx.campaignId, logCtx.prospectId, 'WARNING',
        `Typing target became detached from the DOM after the first insert attempt (likely re-rendered by LinkedIn's editor) — the retry below is operating on a dead reference.`
      );
    } catch {}
  }

  // Clear before retrying — without this, a partially-failed first attempt
  // (garbled/incomplete text already sitting in the box) would get the full
  // text appended after it rather than replacing it. The `matches()` check
  // only looks for the expected text as a substring, so that concatenated
  // mess would still pass verification and could get sent as-is.
  await page.evaluate((el: any) => {
    el.focus();
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      (el as HTMLInputElement).select();
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    document.execCommand('delete');
  }, element);

  await page.evaluate((el: any, t: string) => {
    el.focus();
    document.execCommand('insertText', false, t);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, element, text);

  if (matches(await readBack())) return;

  // Diagnostic-only, right before giving up — captures what the element actually is/holds
  // at the moment of final failure (never more than the first 200 chars of its content),
  // so a real occurrence is diagnosable (detached node? wrong element entirely? some other
  // input swallowing the text silently?) instead of just the generic message below.
  if (logCtx) {
    try {
      const finalState = await page.evaluate((el: any) => ({
        attached: document.contains(el),
        tagName: el?.tagName ?? null,
        isContentEditable: !!el?.isContentEditable,
        currentValue: ((el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA') ? el?.value : el?.textContent || '')?.slice(0, 200) ?? null,
      })).catch((e: any) => ({ error: e.message }));
      await logOutreachEvent(
        logCtx.userId, logCtx.campaignId, logCtx.prospectId, 'WARNING',
        `Typing verification exhausted. Element snapshot: ${JSON.stringify(finalState)}`
      );
    } catch {}
  }

  throw new Error(
    `Typed text verification failed after retry: expected the box to contain "${probe}" but it did not. Aborting rather than sending a broken/empty message.`
  );
}

export async function safeScroll(page: any, options: SafeScrollOptions = {}): Promise<void> {
  const distance = options.distance || 400;
  const direction = options.direction || 'down';
  const steps = 15;
  const stepDistance = distance / steps;

  // 4. Scroll naturally down or up in small increments rather than jumping
  for (let i = 0; i < steps; i++) {
    await page.evaluate((dist: number, dir: string) => {
      const amount = dir === 'down' ? dist : -dist;
      window.scrollBy(0, amount);
    }, stepDistance, direction);
    
    // Natural delay between scroll ticks
    await new Promise(r => setTimeout(r, 30 + Math.random() * 25));
  }
}
