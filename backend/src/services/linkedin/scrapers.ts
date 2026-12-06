import { safeClick, safeScroll } from './humanEngine';
import { selectors } from './selectorEngine';
import { isCheckpointUrl, analyzeProfileState } from './analyzer';
import { captureDiagnostics } from './debugger';
import { isLoggedOutPage } from './recovery';
import { isSameLinkedInProfile } from './notePreparation';

// Everything in this file reads LinkedIn's notifications/reactions-modal and profile
// About/Experience DOM — surfaces nothing in this codebase touched before this feature. The
// selector configs it draws on (selectorEngine.ts's reactionsTrigger/reactionsModalListItem/
// aboutSection/aboutSectionText/experienceSection/experienceListItem) are best-effort,
// multiple-fallback starting points, not confirmed against a live session. Every extraction
// captures diagnostics on failure/empty-result specifically so real selectors can be corrected
// from the dump rather than guessed at blind.

export interface PostReactor {
  linkedinUrl: string;
  name: string;
  headline?: string;
}

export interface ScrapedProfileContent {
  headline?: string;
  currentTitle?: string;
  currentCompany?: string;
  aboutText?: string;
}

/**
 * Opens the reactions modal on a specific post and collects up to `maxResults` distinct
 * profile links from it. Returns an empty array (not a throw) on any "couldn't find the
 * expected element" outcome — a genuinely reaction-less post looks identical to a broken
 * selector from the caller's perspective, so this is treated as "nothing discovered this
 * pass," with diagnostics captured so the two cases can be told apart by inspecting the dump.
 */
export async function findPostReactors(page: any, postUrl: string, maxResults = 20): Promise<PostReactor[]> {
  await page.goto(postUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (isCheckpointUrl(page.url())) {
    throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
  }

  const triggerSelector: string | null = await page.evaluate((selConfig: any) => {
    // Same inline matcher shape used throughout finder.ts/analyzer.ts — duplicated per
    // call site deliberately rather than shared via a page-injected helper, since this runs
    // inside the page's own JS context where eval() risks tripping LinkedIn's CSP.
    const match = (el: HTMLElement, config: any) => {
      const txt = (el.textContent || '').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const tagName = el.tagName.toLowerCase();
      if (config.excludeAriaContains && config.excludeAriaContains.some((x: string) => aria.includes(x))) return false;
      if (config.roles && config.roles.length > 0) {
        const matchesRole = config.roles.includes(role) || config.roles.includes(tagName);
        if (!matchesRole) return false;
      }
      const matchesText = config.texts.some((t: string) => txt === t || txt.startsWith(t) || txt.includes(' ' + t + ' '));
      const matchesAria = config.ariaLabels.some((a: string) => aria === a || aria.startsWith(a) || aria.includes(a));
      if (matchesText || matchesAria) return true;
      if (config.fallbacks && config.fallbacks.length > 0) {
        return config.fallbacks.some((f: string) => { try { return el.matches(f); } catch (_) { return false; } });
      }
      return false;
    };

    const candidates = Array.from(document.querySelectorAll('button, a')) as HTMLElement[];
    const found = candidates.find((el) => match(el, selConfig.reactionsTrigger));
    if (found) {
      found.setAttribute('data-ai-reactions-trigger', 'true');
      return '[data-ai-reactions-trigger="true"]';
    }
    return null;
  }, selectors);

  if (!triggerSelector) {
    console.log('[Scrapers] No reactions trigger found on post — either no reactions, or the selector needs updating.');
    await captureDiagnostics(page, 'post-reactions-trigger', postUrl, 1, null, [], []);
    return [];
  }

  try {
    await safeClick(page, triggerSelector);
  } catch (e: any) {
    console.log('[Scrapers] Failed to open reactions modal:', e.message);
    await captureDiagnostics(page, 'post-reactions-open', postUrl, 1, null, [], []);
    return [];
  }

  await page.waitForSelector(selectors.dialog.fallbacks.join(', '), { timeout: 5000 }).catch(() => {});
  for (let i = 0; i < 3; i++) {
    await safeScroll(page, { distance: 400 });
  }

  const reactors: PostReactor[] = await page.evaluate((selConfig: any, max: number) => {
    const dialogSel = selConfig.dialog.fallbacks.join(', ');
    const dialog = document.querySelector(dialogSel);
    const scope: ParentNode = dialog || document;
    const itemSel = selConfig.reactionsModalListItem.fallbacks.join(', ');
    const items = Array.from(scope.querySelectorAll(itemSel));

    const results: { linkedinUrl: string; name: string; headline?: string }[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const link = item.querySelector('a[href*="/in/"]') as HTMLAnchorElement | null;
      if (!link) continue;
      const href = link.href.split('?')[0];
      if (seen.has(href)) continue;

      const nameEl = item.querySelector('[class*="name"], .artdeco-entity-lockup__title, span[aria-hidden="true"]');
      const name = ((nameEl?.textContent || link.textContent || '').trim()).replace(/\s+/g, ' ');
      if (!name) continue;

      const headlineEl = item.querySelector('[class*="subtitle"], .artdeco-entity-lockup__subtitle');
      const headline = headlineEl ? (headlineEl.textContent || '').trim().replace(/\s+/g, ' ') : undefined;

      seen.add(href);
      results.push({ linkedinUrl: href, name, headline });
      if (results.length >= max) break;
    }
    return results;
  }, selectors, maxResults);

  if (reactors.length === 0) {
    console.log('[Scrapers] Reactions modal opened but no profile links were extracted — selector likely needs updating.');
    await captureDiagnostics(page, 'post-reactions-list', postUrl, 1, null, [], []);
  }

  return reactors;
}

/**
 * Visits a profile URL and extracts headline / current role & company / About text. Returns
 * null (not a throw) if the page never actually loaded a real profile — a distinct outcome
 * from "loaded, but the About/Experience sections are simply absent," which returns an object
 * with those fields undefined.
 */
export async function scrapeProfileContent(page: any, profileUrl: string): Promise<ScrapedProfileContent | null> {
  // A swallowed navigation failure used to leave the reused tab on the PREVIOUS profile, whose
  // content was then scraped and attributed to this one. Propagate real failures; verify the
  // loaded page is this profile and not a sign-in wall before trusting anything on it.
  try {
    await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (navErr: any) {
    const msg = navErr?.message || '';
    if (!(msg.includes('ERR_ABORTED') || msg.includes('frame was detached'))) throw navErr;
    await page.waitForFunction(() => window.location.href !== 'about:blank', { timeout: 5000 }).catch(() => {});
  }
  if (isCheckpointUrl(page.url())) {
    throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
  }
  if (await isLoggedOutPage(page).catch(() => true)) {
    throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired.');
  }
  if (!isSameLinkedInProfile(page.url(), profileUrl)) {
    console.log('[Scrapers] Loaded page is not the requested profile — not scraping it.');
    return null;
  }

  const state = await analyzeProfileState(page);
  if (state.restrictions.isRestricted) {
    throw new Error(`Cannot scrape profile — blocked (${state.restrictions.type}).`);
  }
  if (!state.loadingState.isLoaded || state.profileType !== 'member') {
    console.log(`[Scrapers] Profile did not load as a scrapable member page (type: ${state.profileType}).`);
    return null;
  }

  // Scroll down to render the About/Experience sections, which are lazy-rendered below the fold.
  await safeScroll(page, { distance: 600 });
  await safeScroll(page, { distance: 600 });

  const content: ScrapedProfileContent = await page.evaluate((selConfig: any) => {
    const headlineEl = document.querySelector(
      '.text-body-medium.break-words, [class*="pv-text-details__left-panel"] .text-body-medium'
    );
    const headline = headlineEl ? (headlineEl.textContent || '').trim().replace(/\s+/g, ' ') : undefined;

    let aboutText: string | undefined;
    const aboutSectionEl = document.querySelector(selConfig.aboutSection.fallbacks.join(', '));
    if (aboutSectionEl) {
      const container = aboutSectionEl.closest('section') || aboutSectionEl.parentElement;
      const textEl = container?.querySelector(selConfig.aboutSectionText.fallbacks.join(', '));
      const raw = (textEl?.textContent || container?.textContent || '').trim().replace(/\s+/g, ' ');
      aboutText = raw ? raw.slice(0, 2000) : undefined;
    }

    let currentTitle: string | undefined;
    let currentCompany: string | undefined;
    const expSectionEl = document.querySelector(selConfig.experienceSection.fallbacks.join(', '));
    if (expSectionEl) {
      const container = expSectionEl.closest('section') || expSectionEl.parentElement;
      const firstItem = container?.querySelector(selConfig.experienceListItem.fallbacks.join(', '));
      if (firstItem) {
        const boldTexts = Array.from(firstItem.querySelectorAll('span[aria-hidden="true"], .t-bold'))
          .map((el: any) => ((el.textContent || '') as string).trim())
          .filter((t) => t.length > 0);
        currentTitle = boldTexts[0];
        currentCompany = boldTexts[1];
      }
    }

    return { headline, aboutText, currentTitle, currentCompany };
  }, selectors);

  if (!content.headline && !content.aboutText && !content.currentTitle) {
    console.log('[Scrapers] Profile loaded but no content fields were extracted — selectors likely need updating.');
    await captureDiagnostics(page, 'profile-content', profileUrl, 1, state, [], []);
  }

  return content;
}
