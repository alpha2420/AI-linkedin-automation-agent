import puppeteer from 'puppeteer';
import path from 'path';
import fs from 'fs';
import os from 'os';
import prisma from '../db';
import { suggestInboxReply } from './ai/service';
import { safeClick, safeType, safeScroll } from './linkedin/humanEngine';
import { selectors } from './linkedin/selectorEngine';
import { analyzeProfileState, isCheckpointUrl } from './linkedin/analyzer';
import { classifyError } from './linkedin/retry';
import { clickMoreDropdown, clickConnectButton } from './linkedin/finder';
import { clickAddNote, clickSend, clickSendWithoutNote, typeMessage } from './linkedin/actions';
import { acquireDisplay, releaseDisplay, readVncSidecar, displayPoolEvents, getCurrentDisplaySlot } from './displayPool';
import { MAX_CONCURRENT_BROWSERS, AUTOMATION_USE_XVFB, PROXY_SERVER, PROXY_USERNAME, PROXY_PASSWORD } from './automationConfig';
import { accountDataDir as resolveAccountDataDir } from './dataPaths';
import { withPage } from './withPage';
import { cancelReengageDraft, markReengageSent } from './engagement/state';
import { lastKeyFromConversationText, threadChangedSince } from './engagement/rules';
import { readThreadMessages } from './engagement/linkedinEngagement';
import { persistWithRetry } from './persistOutcome';
import { pollCondition, verifyMessageTextMatches } from './linkedin/verificationEngine';
import { partnerHasWritten, readConversation } from './linkedin/replyDetection';
import { nameTokens, isFullNameMatch, guardAutoReply, logRef, fitNoteToLimit, noteLimitFor } from './linkedin/outreachSafety';
import { isSameLinkedInProfile } from './linkedin/notePreparation';
import { normalizeLinkedinProfileUrl } from './linkedinProfileUrl';
import { resolveProxy, type ProxyCredentials } from './accountProxy';
import { isLoggedOutPage } from './linkedin/recovery';
import { checkIsNowPending, checkSentInstantly } from './linkedin/verifier';
import { dismissNoteAllowanceUpsell, getInvitationEditor, isConnectInvitationDialog, isNoteAllowanceUpsell } from './linkedin/invitationDialog';
import { markNoteAllowanceUsedUp, noteAllowanceKey, noteAllowanceUsedUp } from './inviteBudget';
import { openReplyBox, markReplySubmit, REPLY_EDITOR_SELECTOR, REPLY_SUBMIT_SELECTOR } from './linkedin/commentThread';

// One isolated Chromium instance per connected LinkedIn account — never shared across accounts/users.
const browserMap = new Map<string, any>();

// Account inbox automation must speak with that account's Company Persona when one has been
// saved. Falling back to the owner's original AI memory preserves every existing account that
// has not yet configured a Company workspace.
async function messagingMemory(userId: string, accountId?: string): Promise<any> {
  if (accountId) {
    const persona = await prisma.accountAiPersona.findUnique({ where: { accountId } });
    if (persona) return persona;
  }
  return prisma.aIMemory.findUnique({ where: { userId } }).then((memory) => memory || {});
}

/**
 * Injects anti-detection scripts into a Puppeteer page before any document loads.
 * LinkedIn's client-side JavaScript checks several browser APIs to detect automation —
 * most critically navigator.webdriver (set to `true` by Puppeteer by default). When
 * LinkedIn detects these signals, it force-expires the session at the moment a connection
 * request API call is made (clicking "Add a note" or "Send without a note") even though
 * the profile page appeared to load while logged in. These patches mirror what a real
 * Chrome browser exposes and prevent the mid-action logout.
 */
async function applyStealthPatches(page: any): Promise<void> {
  try {
    await page.evaluateOnNewDocument(() => {
      // 1. Remove navigator.webdriver — the primary LinkedIn bot-detection signal.
      //    Puppeteer sets this to `true` by default; LinkedIn checks it before submitting
      //    any connection-related API call and force-logs the session on detection.
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });

      // 2. Inject a realistic window.chrome object. Headless Chromium omits this entirely;
      //    its absence is a reliable automation fingerprint for LinkedIn's detection code.
      (window as any).chrome = {
        runtime: {},
        loadTimes: function() { return {}; },
        csi: function() { return {}; },
        app: { isInstalled: false },
      };

      // 3. Plugins array — real browsers have plugins; headless Chrome has none.
      Object.defineProperty(navigator, 'plugins', {
        get: () => {
          const p: any = [1, 2, 3, 4, 5];
          p.item = (i: number) => p[i];
          p.namedItem = (name: string) => null;
          p.refresh = () => {};
          return p;
        }
      });

      // 4. Languages — Puppeteer often returns an empty array.
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });

      // 5. Patch permissions query — returning 'prompt' for notifications instead of
      //    'denied' (the headless default) avoids another detectable inconsistency.
      const _originalQuery = window.navigator.permissions.query.bind(window.navigator.permissions);
      (window.navigator.permissions as any).query = (parameters: any) =>
        parameters.name === 'notifications'
          ? Promise.resolve({ state: 'default', onchange: null } as any)
          : _originalQuery(parameters);
    });
  } catch (e) {
    // Non-fatal — log and continue; the page may still work with partial patches
    console.warn(`[Stealth] Failed to apply stealth patches to page: ${(e as any)?.message}`);
  }
}

/**
 * Supplies the proxy's credentials for whichever page just opened — required whenever the
 * proxy configured via PROXY_SERVER (see automationConfig.ts) itself requires
 * username/password auth, which is the norm for paid residential/mobile proxy providers.
 * Chrome issues a 407 Proxy Authentication Required on the first request otherwise. No-op
 * (and safe to call unconditionally) when no proxy is configured.
 */
async function authenticateProxy(page: any, proxy: ProxyCredentials | null): Promise<void> {
  if (!proxy?.server || !proxy.username) return;
  try {
    await page.authenticate({ username: proxy.username, password: proxy.password });
  } catch (e) {
    console.warn(`[Proxy] Failed to authenticate page against proxy: ${(e as any)?.message}`);
  }
}

// An Xvfb/x11vnc crash (see displayPool.ts) leaves Chromium rendering into a dead display —
// force-close it rather than leaving an unusable browser dangling in browserMap.
displayPoolEvents.on('crash', async ({ accountId, xvfbPid }: { accountId: string; xvfbPid?: number }) => {
  // Ignore stale events: only close the browser if the crashed display is still this
  // account's current slot (a relaunch may already own a new display).
  const current = getCurrentDisplaySlot(accountId);
  if (!current || (xvfbPid !== undefined && current.xvfbPid !== xvfbPid)) return;
  const browser = browserMap.get(accountId);
  if (browser) {
    console.error(`[Automation] Display crashed for account ${accountId} — force-closing its browser.`);
    try {
      await browser.close();
    } catch {}
  }
});

export function getActiveBrowserCount(): number {
  return browserMap.size;
}

// Existing user-facing flows have always had one implicit LinkedIn account. Keep that
// behaviour as the fallback, while allowing the admin console to request a particular
// owned account without ever crossing a user's account boundary.
export async function resolveAccountId(userId: string, requestedAccountId?: string): Promise<string> {
  if (requestedAccountId) {
    const requested = await prisma.linkedInAccount.findUnique({ where: { id: requestedAccountId } });
    if (!requested || requested.userId !== userId) {
      throw new Error('LinkedIn account was not found for this platform user.');
    }
    if (requested.status === 'ARCHIVED') {
      throw new Error('This LinkedIn account is archived and cannot launch a browser.');
    }
    return requested.id;
  }

  const existing = await prisma.linkedInAccount.findFirst({ where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (existing) {
    return existing.id;
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new Error(`User ${userId} not found.`);
  }

  const created = await prisma.linkedInAccount.create({
    data: {
      userId,
      username: user.email,
      name: user.name,
      status: 'DISCONNECTED'
    }
  });
  return created.id;
}

/** Layers a CAPTCHA check on top of the connect-flow's existing classifyError, so Inbox
 * automation failures (which throw plain messages rather than going through executor.ts's
 * richer pipeline) still surface a structured code the frontend can act on. */
export function classifyAutomationError(error: any): string {
  const message = error?.message || '';
  if (message.includes('CAPTCHA triggered')) return 'CAPTCHA_TRIGGERED';
  return classifyError(error).errorCode;
}

/**
 * Attaches stealth-patch + proxy-auth setup to every future page a browser opens, and
 * applies it to every page that already exists at the time of calling. Must run on any
 * browser handle before it's used to navigate — a freshly launched browser (launchBrowser
 * below) and one reconnected via puppeteer.connect() (resolveExistingBrowser's reconnect
 * path, just below) are two DISTINCT Puppeteer Browser objects with independent listener
 * sets, even though they drive the same underlying Chromium. Only the fresh-launch case
 * used to call this — a reconnect (e.g. the worker process restarting while an account's
 * browser was still alive) left every page of that account's browser without stealth
 * patches and, if PROXY_SERVER is configured, permanently 407ing on every navigation from
 * then on, since page.authenticate() was never called on it.
 */
/** The proxy for one account (its own, else the server-wide one). Never throws. */
async function proxyForAccount(accountId: string): Promise<(ProxyCredentials & { source: string }) | null> {
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: accountId }, select: { id: true, proxyServer: true, proxyUsername: true, proxySecret: true } });
    if (account) return resolveProxy(account);
  } catch (e: any) {
    console.warn(`[Proxy] Could not read proxy settings for account ${accountId}: ${e?.message}`);
  }
  return PROXY_SERVER ? { server: PROXY_SERVER, username: PROXY_USERNAME, password: PROXY_PASSWORD, source: 'server' } : null;
}

async function preparePages(browser: any, proxy: ProxyCredentials | null): Promise<void> {
  browser.on('targetcreated', async (target: any) => {
    try {
      const newPage = await target.page();
      if (newPage) {
        await applyStealthPatches(newPage);
        await authenticateProxy(newPage, proxy);
      }
    } catch (_) {}
  });
  try {
    const existingPages = await browser.pages();
    await Promise.all(existingPages.map(async (p: any) => {
      await applyStealthPatches(p);
      await authenticateProxy(p, proxy);
    }));
  } catch (_) {}
}

/**
 * Returns a live browser handle for this account without ever launching a new one —
 * checks this process's own browserMap first, then falls back to reconnecting via the
 * persisted CDP endpoint file. Shared by getBrowserStatus and closeBrowser so both work
 * correctly regardless of which process (server vs. worker) actually launched the
 * browser — now always the worker (see LAUNCH_BROWSER in queueWorker.ts), while
 * getBrowserStatus/closeBrowser can still be called from either.
 */
async function resolveExistingBrowser(accountId: string, opts: { deleteStaleEndpoint?: boolean } = {}): Promise<any | null> {
  const { deleteStaleEndpoint = true } = opts;
  const existing = browserMap.get(accountId);
  if (existing) return existing;

  const accountDataDir = resolveAccountDataDir(accountId);
  const wsFilePath = path.join(accountDataDir, 'browser_ws.txt');
  if (!fs.existsSync(wsFilePath)) return null;

  try {
    const wsEndpoint = fs.readFileSync(wsFilePath, 'utf8').trim();
    if (!wsEndpoint) return null;

    const reconnected = await puppeteer.connect({ browserWSEndpoint: wsEndpoint });
    browserMap.set(accountId, reconnected);
    reconnected.on('disconnected', () => {
      browserMap.delete(accountId);
      try {
        if (fs.existsSync(wsFilePath)) fs.unlinkSync(wsFilePath);
      } catch (e) {}
      if (AUTOMATION_USE_XVFB) releaseDisplay(accountId).catch(() => {});
      console.log(`[Automation] Browser closed for account ${accountId}.`);
    });
    // See preparePages' own doc comment — this reconnected object is a brand-new Browser
    // instance with none of the listeners/page patches the original launch set up.
    await preparePages(reconnected, await proxyForAccount(accountId));
    return reconnected;
  } catch (e: any) {
    // A failed connect means "stale endpoint" only from the process/container that could
    // have launched it — from the backend container the worker's loopback CDP endpoint is
    // ALWAYS unreachable, and deleting the file there would destroy the worker's ability to
    // reconnect after its own restart. Callers that merely probe pass deleteStaleEndpoint:false.
    if (deleteStaleEndpoint) {
      try {
        if (fs.existsSync(wsFilePath)) fs.unlinkSync(wsFilePath);
      } catch (err) {}
    }
    return null;
  }
}

/**
 * Chromium leaves a SingletonLock symlink (target: "<hostname>-<pid>") in the profile dir,
 * and a hard container stop never gives it the chance to clean that up. On the next
 * `docker compose up` the container gets a NEW hostname, so Chromium reads the old lock as
 * "profile in use by another Chromium process on another computer" and refuses to launch
 * (process_singleton_posix.cc, exit code 21). Only the hostname-mismatch case needs manual
 * cleanup: a lock from a previous container can't possibly belong to a live process here,
 * while a same-hostname lock is left alone — Chromium itself recovers a same-host lock with
 * a dead pid, and a live pid means the profile genuinely is in use.
 */
function clearStaleProfileLock(accountDataDir: string, accountId: string) {
  const lockPath = path.join(accountDataDir, 'SingletonLock');
  let target: string;
  try {
    target = fs.readlinkSync(lockPath);
  } catch {
    return; // no lock — nothing to do
  }
  const lockHostname = target.slice(0, target.lastIndexOf('-'));
  if (!lockHostname || lockHostname === os.hostname()) return;

  console.log(`[Automation] Clearing stale profile lock for account ${accountId} (held by previous container "${lockHostname}").`);
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try {
      fs.unlinkSync(path.join(accountDataDir, name));
    } catch {}
  }
}

export async function launchBrowser(userId: string, requestedAccountId?: string) {
  const accountId = await resolveAccountId(userId, requestedAccountId);

  const existing = await resolveExistingBrowser(accountId);
  if (existing) {
    console.log(`[Automation] Reusing existing browser session for account ${accountId}.`);
    return existing;
  }

  if (browserMap.size >= MAX_CONCURRENT_BROWSERS) {
    throw new Error(`Server is at capacity (${MAX_CONCURRENT_BROWSERS} concurrent LinkedIn sessions). Please try again shortly.`);
  }

  const accountDataDir = resolveAccountDataDir(accountId);
  const wsFilePath = path.join(accountDataDir, 'browser_ws.txt');

  // Diagnostic-only, before the mkdir below can mask it: does this account's persisted
  // profile directory already exist, and does it actually contain a real Chromium cookie
  // store (not just an empty shell)? Confirmed live, a *freshly launched* browser hit
  // SESSION_LOGGED_OUT only ~47s after launch — this makes it visible whether that's because
  // the launch is somehow landing on an empty/new profile (no persisted session to restore
  // at all) versus a real, previously-used profile that LinkedIn is rejecting for a different
  // reason. Never logs cookie content, only whether the store file exists and its size/mtime.
  try {
    const preexisting = fs.existsSync(accountDataDir);
    const cookieDbPath = path.join(accountDataDir, 'Default', 'Cookies');
    const cookieDbStat = fs.existsSync(cookieDbPath) ? fs.statSync(cookieDbPath) : null;
    console.log(
      `[Automation] Profile dir for account ${accountId}: preexisting=${preexisting} cookieDbExists=${!!cookieDbStat}` +
      (cookieDbStat ? ` cookieDbSizeBytes=${cookieDbStat.size} cookieDbLastModified=${cookieDbStat.mtime.toISOString()}` : '')
    );
  } catch (e: any) {
    console.log(`[Automation] Profile dir diagnostic failed for account ${accountId}: ${e.message}`);
  }

  // Ensure this account's isolated data directory exists
  if (!fs.existsSync(accountDataDir)) {
    fs.mkdirSync(accountDataDir, { recursive: true });
  }

  // Defaults to headed (visible window) since this is how a user actually logs into LinkedIn
  // for the first time — there's no other credential-entry flow in this app. Set
  // AUTOMATION_HEADLESS=true only once deployed somewhere with no display (and a real login
  // session already established / imported another way).
  const headless = process.env.AUTOMATION_HEADLESS === 'true';

  clearStaleProfileLock(accountDataDir, accountId);

  // On a display-less VPS, headed Chromium needs somewhere to render — acquire this
  // account's own isolated virtual display (Xvfb) + VNC server (x11vnc) first, and point
  // Chromium at it via DISPLAY. See displayPool.ts. No-op locally (AUTOMATION_USE_XVFB unset).
  const displaySlot = AUTOMATION_USE_XVFB ? await acquireDisplay(accountId) : null;
  const proxy = await proxyForAccount(accountId);
  if (proxy) console.log(`[Automation] Account ${accountId} browser uses the ${proxy.source} proxy.`);

  let browser: any;
  try {
    browser = await puppeteer.launch({
      headless,
      defaultViewport: null,
      userDataDir: accountDataDir,
      env: displaySlot ? { ...process.env, DISPLAY: displaySlot.display } : (process.env as Record<string, string>),
      // Puppeteer's default behavior kills the launched browser whenever the launching
      // Node process exits (its own SIGINT/SIGTERM/SIGHUP handlers, meant to avoid orphaned
      // Chrome processes). That directly fights the wsEndpoint-file reconnect mechanism
      // below, whose whole purpose is to survive a nodemon restart — every dev-server
      // restart (i.e. every file save) was silently killing the browser before the
      // reconnect logic ever got a chance to use it. Disabling these lets the browser
      // genuinely outlive the process that launched it, as intended.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      // The default CDP protocolTimeout is 30 seconds. Confirmed live: LinkedIn's login
      // overlay (a blocking modal that renders over the profile page when the session has
      // expired) causes page.evaluate / Runtime.callFunctionOn calls to hang for minutes
      // at a time rather than completing or timing out cleanly — the 30s default is too
      // short for the full withRecovery ladder (5 attempts × up to ~6 min each = ~30 min
      // per prospect) to run meaningfully. 120s gives each CDP call enough headroom to
      // succeed or fail clearly on a loaded-but-slow page without cutting off mid-execute.
      protocolTimeout: 120000,
      args: [
        '--start-maximized',
        '--disable-blink-features=AutomationControlled', // Helps bypass bot detection
        // Chromium's sandbox commonly fails to initialize in a default Docker container,
        // independent of Xvfb — only relevant (and only disabled) under AUTOMATION_USE_XVFB.
        // --disable-dev-shm-usage: Docker caps /dev/shm at 64MB by default regardless of how
        // much RAM the host actually has — a well-documented cause of Chromium/its renderer
        // crashing under real page load, independent of host memory pressure (confirmed live:
        // Xvfb + x11vnc both "exited unexpectedly" mid-campaign on a host with 11GB free RAM
        // and zero OOM-killer activity). This tells Chromium to use /tmp instead of /dev/shm.
        ...(AUTOMATION_USE_XVFB ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] : []),
        // Routes all of this browser's traffic through the configured residential/mobile
        // proxy instead of this VPS's own (datacenter) IP — see automationConfig.ts for why.
        // Omitted entirely when PROXY_SERVER is unset, so this is a no-op by default.
        ...(proxy?.server ? [`--proxy-server=${proxy.server}`] : [])
        // NOTE: deliberately NOT adding --remote-debugging-address=0.0.0.0 to expose CDP
        // cross-container — tried it, and it broke Puppeteer's own stdout-scraping launch
        // detection ("Timed out waiting for the WS endpoint URL to appear in stdout"), likely
        // a Chromium security restriction on non-loopback DevTools binding. CDP stays
        // loopback-only, worker-process-local; getBrowserStatus uses the VNC sidecar (a plain,
        // cross-container-safe file read) as its "is it running" signal under AUTOMATION_USE_XVFB
        // instead of requiring a cross-container CDP reconnect — see getBrowserStatus below.
      ]
    });
  } catch (launchError) {
    // The display slot was acquired before the launch attempt; leaving it behind makes
    // getBrowserStatus report RUNNING (the sidecar exists) with nothing on the display —
    // the UI then shows an "ACTIVE" session whose live view is just a black screen.
    if (displaySlot) await releaseDisplay(accountId).catch(() => {});
    throw launchError;
  }

  browserMap.set(accountId, browser);

  // Apply stealth patches (+ proxy auth) to every page opened by this browser — including
  // the initial about:blank tab Chromium always opens on launch, plus every future page/tab.
  // Must be set up BEFORE the first navigation happens because evaluateOnNewDocument scripts
  // run before any document is loaded. See preparePages' own doc comment for why this same
  // call also has to happen on the resolveExistingBrowser reconnect path, not just here.
  await preparePages(browser, proxy);

  // Save the WebSocket debugging endpoint for persistence across nodemon restarts (same
  // process/container reconnect only — see the NOTE above for why this isn't made
  // cross-container-reachable under AUTOMATION_USE_XVFB).
  const wsEndpoint = browser.wsEndpoint();
  fs.writeFileSync(wsFilePath, wsEndpoint, 'utf8');

  // Handle browser close event
  browser.on('disconnected', () => {
    browserMap.delete(accountId);
    try {
      if (fs.existsSync(wsFilePath)) {
        fs.unlinkSync(wsFilePath);
      }
    } catch (e) {}
    if (AUTOMATION_USE_XVFB) releaseDisplay(accountId).catch(() => {});
    console.log(`[Automation] Browser closed for account ${accountId}.`);
  });

  // Open initial page and navigate to LinkedIn — deliberately the feed, not /messaging/.
  // Landing directly on the messaging list auto-opens the top/most-recent conversation in
  // LinkedIn's own UI (no click needed), which silently marked whatever the newest message
  // was as "read" on every single browser launch, before any sweep ever got a chance to see
  // it as unread. The sweep functions already navigate to /messaging/ themselves, in a
  // controlled way, exactly when they're ready to process it.
  try {
    const pages = await browser.pages();
    const page = pages.length > 0 ? pages[0] : await browser.newPage();
    if (page.url() === 'about:blank' || page.url() === '') {
      await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
      // domcontentloaded fires as soon as the raw HTML is parsed — well before LinkedIn's own
      // client-side auth check resolves and its React app actually renders the logged-in shell
      // (#global-nav). Confirmed live: every single fresh browser launch tonight was
      // immediately followed by a SESSION_EXPIRED on the very next action, consistent with
      // checking login state before the SPA had finished establishing it, not a real logout.
      // #global-nav is the same signal executor.ts/recovery.ts already trust as "definitely
      // logged in" elsewhere — wait for it here too, before handing this browser off for
      // immediate use. Swallow a timeout rather than throw: if the account genuinely isn't
      // logged in, #global-nav will never appear, and the real check later on should still
      // correctly report that, not fail browser launch itself.
      await page.waitForSelector('#global-nav', { timeout: 15000 }).catch(() => {});
    }
  } catch (e) {
    console.error(`[Automation] Error navigating to LinkedIn on start for account ${accountId}:`, e);
  }

  console.log(`[Automation] Chromium launched for account ${accountId}.`);
  return browser;
}

export async function closeBrowser(userId: string, requestedAccountId?: string) {
  const accountId = await resolveAccountId(userId, requestedAccountId);
  const accountDataDir = resolveAccountDataDir(accountId);
  const wsFilePath = path.join(accountDataDir, 'browser_ws.txt');

  // Resolve via the shared helper (not just the local browserMap) so this correctly
  // closes a browser launched by a different process instance — e.g. an earlier worker
  // run, or the browser outliving a worker restart.
  const browser = await resolveExistingBrowser(accountId);

  try {
    if (fs.existsSync(wsFilePath)) {
      fs.unlinkSync(wsFilePath);
    }
  } catch (e) {}

  if (browser) {
    try {
      await browser.close();
    } catch (e) {}
    browserMap.delete(accountId);
    console.log(`[Automation] Browser closed for account ${accountId}.`);
  }

  if (AUTOMATION_USE_XVFB) await releaseDisplay(accountId).catch(() => {});
}

export async function getBrowserStatus(userId: string, requestedAccountId?: string) {
  const accountId = await resolveAccountId(userId, requestedAccountId);

  if (AUTOMATION_USE_XVFB) {
    // This may run in the `backend` container, which can't reach the worker's
    // loopback-bound CDP endpoint (that reconnect path is worker-process-local only — see
    // the NOTE in launchBrowser). The VNC sidecar is a plain, cross-container-safe file
    // read written by the same worker that launched the browser, so it's the reliable
    // "is this account's session actually running" signal here instead.
    const vncInfo = readVncSidecar(accountId);
    if (!vncInfo) {
      return { status: 'CLOSED', loggedIn: false, loginCheckAvailable: false, liveViewAvailable: false };
    }

    // Best-effort only: a CDP reconnect might still succeed (e.g. this call happens to run
    // in the worker process itself), so try it for a real login check, but never fail the
    // whole status over it. deleteStaleEndpoint:false — in the Docker split this runs in the
    // backend container, where the connect failing is expected and says nothing about staleness.
    let loggedIn = false;
    let loginCheckAvailable = false;
    try {
      const browser = await resolveExistingBrowser(accountId, { deleteStaleEndpoint: false });
      if (browser) {
        const pages = await browser.pages();
        if (pages.length > 0) {
          const cookies = await pages[0].cookies('https://www.linkedin.com');
          loginCheckAvailable = true;
          loggedIn = cookies.some((cookie: any) => cookie.name === 'li_at');
        }
      }
    } catch {}

    return { status: 'RUNNING', loggedIn, loginCheckAvailable, liveViewAvailable: true };
  }

  const browser = await resolveExistingBrowser(accountId);
  if (!browser) {
    return { status: 'CLOSED', loggedIn: false, loginCheckAvailable: false, liveViewAvailable: false };
  }

  try {
    const pages = await browser.pages();
    if (pages.length === 0) return { status: 'RUNNING', loggedIn: false, loginCheckAvailable: false, liveViewAvailable: false };

    // Check if logged in to LinkedIn by reading cookies
    const page = pages[0];
    const cookies = await page.cookies('https://www.linkedin.com');
    const isLoggedIn = cookies.some((cookie: any) => cookie.name === 'li_at');

    return { status: 'RUNNING', loggedIn: isLoggedIn, loginCheckAvailable: true, liveViewAvailable: false };
  } catch (e) {
    return { status: 'ERROR', loggedIn: false, loginCheckAvailable: false, liveViewAvailable: false };
  }
}

// Run from the worker, where the Chromium CDP socket is reachable. A cookie alone is not
// proof of sign-in: LinkedIn can reject an expired session after the page loads.
export async function verifyLinkedinSession(userId: string, accountId: string): Promise<boolean> {
  const browser = await launchBrowser(userId, accountId);
  const pages = await browser.pages();
  const page = pages[0] || await browser.newPage();
  if (!page.url().startsWith('https://www.linkedin.com/feed/')) {
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
  }
  await page.waitForSelector('#global-nav', { timeout: 20_000 }).catch(() => {});
  return page.url().startsWith('https://www.linkedin.com/feed/') && Boolean(await page.$('#global-nav'));
}

/**
 * Opens the saved Company Page in a visible tab and deliberately leaves that tab open for the
 * administrator. This does not select a Page identity, post, message, invite, or modify any
 * LinkedIn data. Those actions remain manual inside the live browser.
 */
export async function openCompanyPage(userId: string, requestedAccountId: string, companyLinkedinUrl: string) {
  const browser = await launchBrowser(userId, requestedAccountId);
  const page = await browser.newPage();
  try {
    await page.goto(companyLinkedinUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.bringToFront();
    console.log(`[Automation] Company Page opened for account ${requestedAccountId}: ${companyLinkedinUrl}`);
    return { url: page.url() };
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

export type ManualInviteOutcome = 'SENT' | 'SEND_UNCONFIRMED';

export interface ManualInviteResult {
  profileUrl: string;
  /** true only when LinkedIn showed top-card Pending / an "invitation sent" toast afterwards. */
  confirmed: boolean;
  /** 'SEND_UNCONFIRMED' ⇒ Send was clicked but not confirmed: record as needing review, never
   * as failed (a FAILED draft can be re-sent → duplicate invitation). */
  outcome: ManualInviteOutcome;
}

/**
 * Manual (draft-approved) connection invite by name search.
 * Throws ONLY when nothing was sent (no unique matching profile, note too long, signed out,
 * no verified composer…). After a Send click it never throws: it returns confirmed=false.
 */
export async function sendInvite(userId: string, profileName: string, inviteMessage: string, knownProfileUrl?: string | null): Promise<ManualInviteResult> {
  // Note: only when non-empty, and refused (before touching LinkedIn) when over the limit —
  // silently cutting a human-written note would change its meaning.
  const note = (inviteMessage || '').trim();
  const noteLimit = noteLimitFor(null); // no premium flag stored → conservative free limit
  if (note && note.length > noteLimit) {
    throw new Error(`Invitation note is ${note.length} characters; LinkedIn allows ${noteLimit}. Shorten it and try again. Nothing was sent.`);
  }
  // A profile link given by the user identifies the person exactly: no name search needed.
  const directUrl = knownProfileUrl ? normalizeLinkedinProfileUrl(knownProfileUrl) : null;
  if (!directUrl && nameTokens(profileName).length === 0) {
    throw new Error('A real prospect name is required to find the right profile. Nothing was sent.');
  }

  const browser = await launchBrowser(userId);

  return withPage(browser, async (page) => {
    let profileUrl: string;
    if (directUrl) {
      profileUrl = directUrl;
    } else {
    console.log(`[Automation] Searching for candidate ${logRef(profileName)}`);

    // 1. Search LinkedIn for the target prospect
    await page.goto(`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(profileName)}`, {
      waitUntil: 'domcontentloaded'
    });
    if (isCheckpointUrl(page.url())) throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    if (await isLoggedOutPage(page).catch(() => false)) throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired.');

    await page.waitForSelector('.search-results-container, .reusable-search__result-container, [class*="search-results"]', { timeout: 10000 }).catch(() => {});

    // Collect (profile URL, displayed name) for each result instead of opening the first link —
    // the first result is often a different person with a similar name.
    const results: Array<{ url: string; name: string }> = await page.evaluate(() => {
      const out: Array<{ url: string; name: string }> = [];
      const containers = Array.from(document.querySelectorAll('.reusable-search__result-container, .entity-result, [data-chameleon-result-urn], .search-results-container li'));
      const pushFrom = (root: Element) => {
        const link = root.querySelector('a[href*="/in/"]') as HTMLAnchorElement | null;
        if (!link) return;
        const nameEl = root.querySelector('.entity-result__title-text a span[aria-hidden="true"], .entity-result__title-text span[aria-hidden="true"], a[href*="/in/"] span[aria-hidden="true"]');
        const name = ((nameEl?.textContent || link.textContent || '').split('\n')[0] || '').replace(/\s+/g, ' ').trim();
        out.push({ url: link.href.split('?')[0], name });
      };
      if (containers.length) containers.forEach(pushFrom);
      else Array.from(document.querySelectorAll('.search-results-container a[href*="/in/"]')).forEach(a => {
        out.push({ url: (a as HTMLAnchorElement).href.split('?')[0], name: (a.textContent || '').replace(/\s+/g, ' ').trim() });
      });
      return out;
    });
    const slugOf = (u: string) => (u.match(/\/in\/([^/?#]+)/i)?.[1] || '').toLowerCase();
    const matching = new Map<string, string>();
    for (const r of results) {
      if (slugOf(r.url) && isFullNameMatch(r.name, profileName)) matching.set(slugOf(r.url), r.url);
    }
    if (matching.size === 0) {
      throw new Error(`No search result exactly matches the requested name. Nothing was sent.`);
    }
    if (matching.size > 1) {
      throw new Error(`${matching.size} different profiles match the requested name; refusing to guess. Nothing was sent.`);
    }
    profileUrl = Array.from(matching.values())[0];
    }

    console.log(`[Automation] Navigating to matched profile ${logRef(profileUrl)}`);
    await page.goto(profileUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"], main', { timeout: 10000 }).catch(() => {});
    if (isCheckpointUrl(page.url())) throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    if (await isLoggedOutPage(page).catch(() => false)) throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired.');
    if (!isSameLinkedInProfile(page.url(), profileUrl)) {
      throw new Error('The opened page is not the matched profile. Nothing was sent.');
    }
    const topCardName: string = await page.evaluate(() => {
      const h1 = document.querySelector('.pv-text-details__left-panel h1, [class*="pv-top-card"] h1, main h1');
      return (h1?.textContent || '').replace(/\s+/g, ' ').trim();
    });
    // With a direct link the link is the identity (the typed name may be a nickname); with a
    // name search the opened profile must carry exactly that name.
    if (!directUrl && !isFullNameMatch(topCardName, profileName)) {
      throw new Error('The profile name does not match the requested prospect. Nothing was sent.');
    }
    const expectedName = directUrl && topCardName ? topCardName : profileName;

    // Steps 2-5 reuse the hardened primitives the campaign executor uses.
    let pageState = await analyzeProfileState(page, { expectedName });

    if (pageState.overlayState.hasCaptcha) {
      throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    }
    if (pageState.overlayState.hasWeeklyLimit) {
      throw new Error('LinkedIn weekly invitation limit indicator detected on Connect button.');
    }
    if (pageState.relationship === '1st') {
      throw new Error('Already connected (1st degree).');
    }
    if (pageState.availableActions.includes('pending')) {
      throw new Error('An invitation to this profile is already pending. Nothing was sent.');
    }
    if (pageState.connectLocation === 'none') {
      throw new Error('Connect button not found (you might already be connected or have a pending request).');
    }

    console.log('[Automation] Clicking Connect button...');
    let clicked = false;
    if (pageState.connectLocation === 'more') {
      const moreOpened = await clickMoreDropdown(page, userId);
      if (moreOpened) {
        clicked = await clickConnectButton(page, userId, undefined, undefined, expectedName);
      }
    } else {
      clicked = await clickConnectButton(page, userId, undefined, undefined, expectedName);
    }

    if (!clicked) {
      throw new Error('Could not find and click the Connect button.');
    }

    const confirm = async (): Promise<boolean> => pollCondition(async () =>
      isSameLinkedInProfile(page.url(), profileUrl) && await checkIsNowPending(page, expectedName), 10000, 400);

    await new Promise(r => setTimeout(r, 800));
    if (await checkSentInstantly(page, expectedName)) {
      console.log('[Automation] Connection invite sent instantly and confirmed.');
      return { profileUrl, confirmed: true, outcome: 'SENT' };
    }
    if (!(await isConnectInvitationDialog(page))) {
      try { await page.keyboard.press('Escape'); } catch (_) {}
      throw new Error('No verified connection invitation composer appeared. Nothing was sent.');
    }

    let sendAttempted = false;
    try {
      // Free accounts get only a few custom notes a month. Once LinkedIn shows its "out of
      // free notes" Premium popup, close it and send without a note (remembered until the
      // month ends, so later invites skip the popup).
      const noteKey = await noteAllowanceKey(userId, null);
      let useNote = !!note && !noteAllowanceUsedUp(noteKey);
      if (note && !useNote) console.log('[Automation] Free custom notes are used up this month; sending without a note.');
      if (useNote && !(await getInvitationEditor(page))) {
        console.log('[Automation] Clicking "Add a note"...');
        let addNoteError: any = null;
        try { await clickAddNote(page, userId); } catch (e) { addNoteError = e; }
        await new Promise(r => setTimeout(r, 600));
        if (await isNoteAllowanceUpsell(page)) {
          markNoteAllowanceUsedUp(noteKey);
          if (!(await dismissNoteAllowanceUpsell(page))) {
            throw new Error('LinkedIn says the free custom notes for this month are used up, and its Premium popup could not be closed. Nothing was sent.');
          }
          await new Promise(r => setTimeout(r, 350));
          console.log('[Automation] Free custom notes are used up this month; sending without a note.');
          useNote = false;
        } else if (addNoteError) {
          throw addNoteError;
        }
      }
      if (useNote) {
        console.log('[Automation] Typing connection request message...');
        await typeMessage(page, note);
        if (!(await verifyMessageTextMatches(page, note))) {
          try { await page.keyboard.press('Escape'); } catch (_) {}
          throw new Error('The typed note could not be verified. Nothing was sent.');
        }
        sendAttempted = true;
        if (!(await clickSend(page, userId))) {
          sendAttempted = false; // clickSend returns false only when it clicked nothing
          throw new Error('Send button not found inside the verified invitation composer. Nothing was sent.');
        }
      } else {
        sendAttempted = true;
        if (!(await clickSendWithoutNote(page))) {
          sendAttempted = false;
          throw new Error('No enabled "Send without a note" button was found. Nothing was sent.');
        }
      }
      const confirmed = await confirm();
      console.log(confirmed
        ? '[Automation] Connection invite sent and confirmed (Pending shown).'
        : '[Automation] Send was clicked but LinkedIn did not confirm the invitation — needs review.');
      return { profileUrl, confirmed, outcome: confirmed ? 'SENT' : 'SEND_UNCONFIRMED' };
    } catch (err: any) {
      if (!sendAttempted) throw err;
      // After a Send click nothing proves the request failed — report unconfirmed, never throw.
      console.warn(`[Automation] Send outcome could not be confirmed: ${err.message}`);
      return { profileUrl, confirmed: false, outcome: 'SEND_UNCONFIRMED' };
    }
  });
}

/**
 * Reads whichever thread is *currently* displayed in the messaging frame, by
 * sender name in the title bar. Used both to identify who we're drafting a
 * reply for, and — critically — re-checked again immediately before typing,
 * since drafting involves a real network call to Gemini that can take
 * several seconds, during which a human (or LinkedIn's own UI) can switch to
 * a different conversation. Without re-verifying, a reply drafted for one
 * person can get typed and sent into whatever conversation happens to be
 * open by the time typing starts — confirmed in production: a reply
 * correctly addressed to one contact by name was sent into a completely
 * unrelated, currently-open conversation with someone else.
 */
async function getActiveThreadSenderName(targetFrame: any): Promise<string | null> {
  const rawSenderName = await targetFrame.evaluate(() => {
    const getNameFromElement = (el: Element | null): string | null => {
      if (!el) return null;
      const link = el.querySelector('a, .msg-title-bar__title-link, [class*="link-to-profile"]');
      if (link && link.textContent?.trim()) {
        return link.textContent.trim();
      }
      const cloned = el.cloneNode(true) as HTMLElement;
      const toRemove = cloned.querySelectorAll('.msg-title-bar__status, .msg-title-bar__active-now, [class*="status"], [class*="active"], [class*="meta"], [class*="badge"]');
      toRemove.forEach(node => node.remove());
      return cloned.textContent?.trim() || null;
    };

    const headerSelectors = [
      '.msg-title-bar__title-link',
      '.msg-thread__link-to-profile',
      '.msg-title-bar__title',
      'h2.msg-thread__title',
      '.msg-thread__title',
      '.msg-conversations-container__title-link',
      '.msg-conversation-card--active .msg-conversation-card__participant-names',
      '.msg-conversation-listitem--active .msg-conversation-listitem__participant-names',
      '.msg-entity-list-item--active .msg-entity-list-item__entity-name',
      '[class*="msg-thread"] [class*="link-to-profile"]',
      '[class*="msg-title-bar"] [class*="title"]',
      'h2[class*="msg-thread__title"]'
    ];

    for (const selector of headerSelectors) {
      const el = document.querySelector(selector);
      if (el) {
        const name = getNameFromElement(el);
        if (name) return name;
      }
    }
    return null;
  });

  if (!rawSenderName) return null;

  return rawSenderName
    .replace(/\s+/g, ' ')
    .replace(/Status is online/i, '')
    .replace(/Status is offline/i, '')
    .replace(/Status is reachable/i, '')
    .replace(/Mobile •.*/i, '')
    .replace(/Active now/i, '')
    .split(/\(|-/)[0]
    .trim();
}

async function findMessagingFrame(page: any) {
  const frames = page.frames();
  for (const frame of frames) {
    try {
      const hasInput = await frame.evaluate(() => {
        return !!document.querySelector('.msg-form__contenteditable, div[contenteditable="true"], textarea.msg-form__textarea, [contenteditable="true"]');
      });
      if (hasInput) {
        console.log(`[Automation] Located active Messaging UI in frame: "${frame.name()}" (${frame.url()})`);
        return frame;
      }
    } catch (e) {
      // ignore frame check errors
    }
  }
  console.log('[Automation] Messaging elements not found in subframes. Defaulting to page main frame.');
  return page.mainFrame();
}

async function createDebugDump(pageOrFrame: any, identifier: string) {
  try {
    const mainPage = typeof pageOrFrame.screenshot === 'function' ? pageOrFrame : pageOrFrame.page();
    const rootDir = path.join(__dirname, '../../../');

    // Filenames are keyed by identifier (the account this dump belongs to) — every call site
    // below has its own account's browser/page open at the same time as every other account's
    // (each serialized only against ITSELF via withAccountLock, never against other accounts),
    // so two different accounts hitting an error around the same moment previously clobbered
    // each other's screenshot/HTML dump, silently losing whichever one lost the write race.
    const safeId = identifier.replace(/[^a-zA-Z0-9_-]/g, '_');
    const screenshotPath = path.join(rootDir, `error_screenshot_${safeId}.png`);
    await mainPage.screenshot({ path: screenshotPath });

    const bodyHtml = await mainPage.content();
    const htmlDumpPath = path.join(rootDir, `error_body_html_${safeId}.txt`);
    fs.writeFileSync(htmlDumpPath, bodyHtml, 'utf8');

    console.log(`[Automation Debugger] Diagnostics saved: screenshot at ${screenshotPath}, HTML text source at ${htmlDumpPath}`);
  } catch (e) {
    console.error('[Automation Debugger] Failed to create diagnostic dump:', e);
  }
}

async function moveMouseAndClick(pageOrFrame: any, selector: string) {
  await safeClick(pageOrFrame, selector);
}

async function typeAndPrepareMessage(pageOrFrame: any, inputSelector: string, text: string) {
  await safeType(pageOrFrame, inputSelector, text);
}

async function sendTypedMessage(pageOrFrame: any, inputSelector: string) {
  // Legacy helper (still used by the welcome-message path in acceptPendingInvites). The Send
  // button is now looked up only inside the form that contains the editor we typed into, via a
  // live handle — never the first send button anywhere in the document (another open chat) and
  // never via a data-ai-* marker that a later retry could re-match on a stale element.
  const editor = await pageOrFrame.$(inputSelector);
  const sendHandle = editor ? await pageOrFrame.evaluateHandle((ed: HTMLElement) => {
    const form = ed.closest('form, .msg-form, [class*="msg-form"]') || ed.parentElement;
    if (!form) return null;
    const btns = Array.from(form.querySelectorAll('button')) as HTMLButtonElement[];
    return btns.find(b => b.matches('.msg-form__send-button, .msg-form__send-btn, [type="submit"]')) ||
      btns.find(b => (b.textContent || '').trim() === 'Send' || (b.getAttribute('aria-label') || '').toLowerCase().startsWith('send')) || null;
  }, editor) : null;
  const sendBtn = sendHandle ? sendHandle.asElement() : null;

  let sent = false;
  if (sendBtn) {
    const isSendEnabled = await pageOrFrame.evaluate((btn: HTMLButtonElement) => !btn.disabled, sendBtn);
    if (isSendEnabled) {
      try {
        console.log('[Automation] Clicking Send button...');
        await safeClick(pageOrFrame, sendBtn);
        sent = true;
      } catch (e) {
        console.log('[Automation] Click Send button failed, falling back to Enter...');
      }
    }
  }

  if (!sent && editor) {
    console.log('[Automation] Pressing Enter key to send...');
    const mainPage = typeof pageOrFrame.screenshot === 'function' ? pageOrFrame : pageOrFrame.page();
    await editor.focus();
    await mainPage.keyboard.press('Enter');
  }

  await new Promise(r => setTimeout(r, 2000));
}

const COMPOSER_EDITOR_SELECTOR = '.msg-form__contenteditable, div[contenteditable="true"], textarea.msg-form__textarea, [contenteditable="true"]';

/**
 * Finds the ONE open conversation (overlay bubble or messaging-page thread) whose header names
 * `expectedName`. Returns null when the name is unknown, nothing matches, or several match —
 * callers must then fail without typing anything. This replaces "type into the first
 * contenteditable in the document", which could be a different person's open chat.
 */
async function findConversationRoot(frame: any, expectedName: string | null | undefined, mode: 'overlay' | 'thread'): Promise<any | null> {
  const tokens = nameTokens(expectedName);
  if (tokens.length === 0) return null;
  const handle = await frame.evaluateHandle((args: { mode: string; tokens: string[]; editorSel: string }) => {
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const st = window.getComputedStyle(el as HTMLElement);
      return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
    };
    const norm = (s: string) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    const containerSels = args.mode === 'overlay'
      ? ['.msg-overlay-conversation-bubble', '[class*="msg-overlay-conversation-bubble"]']
      : ['.msg-convo-wrapper', '[class*="msg-convo-wrapper"]', '.msg-thread', '.scaffold-layout__detail'];
    const isOverlay = (el: Element) => !!el.closest('.msg-overlay-container, [class*="msg-overlay-conversation-bubble"], [class*="msg-overlay-list-bubble"]');
    let found: Element[] = [];
    for (const sel of containerSels) {
      for (const el of Array.from(document.querySelectorAll(sel))) if (!found.includes(el)) found.push(el);
    }
    found = found.filter(el => visible(el) && !!el.querySelector(args.editorSel) && (args.mode === 'overlay' || !isOverlay(el)));
    // Keep the outermost container of each nested chain (header and form can sit in siblings).
    found = found.filter(el => !found.some(other => other !== el && other.contains(el)));
    const headerSels = ['.msg-overlay-bubble-header__title', '.msg-title-bar__title', '.msg-thread__link-to-profile', '.msg-overlay-bubble-header', '.msg-title-bar', 'h2'];
    const matches = found.filter(el => {
      let header: Element | null = null;
      for (const hs of headerSels) { header = el.querySelector(hs); if (header) break; }
      if (!header) return false;
      const have = new Set(norm(header.textContent || '').split(' '));
      return args.tokens.every(t => have.has(t));
    });
    return matches.length === 1 ? matches[0] : null;
  }, { mode, tokens, editorSel: COMPOSER_EDITOR_SELECTOR });
  const el = handle.asElement();
  if (!el) { await handle.dispose().catch(() => {}); return null; }
  return el;
}

/**
 * Types `text` into the editor INSIDE `root`, clicks the Send button INSIDE `root` once, then
 * verifies the message appears in that same conversation. `attempted` is true once Send was
 * clicked — callers must not resend automatically when attempted && !sent.
 */
async function sendInConversation(frame: any, root: any, text: string): Promise<{ sent: boolean; attempted: boolean; error?: string }> {
  const editor = await root.$(COMPOSER_EDITOR_SELECTOR);
  if (!editor) return { sent: false, attempted: false, error: 'No message editor inside the verified conversation.' };
  await safeType(frame, editor, text);

  const sendHandle = await root.evaluateHandle((r: HTMLElement) => {
    const btns = (Array.from(r.querySelectorAll('button')) as HTMLButtonElement[]).filter(b => {
      const rect = b.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    return btns.find(b => b.matches('.msg-form__send-button, .msg-form__send-btn')) ||
      btns.find(b => b.matches('form [type="submit"]')) ||
      btns.find(b => (b.textContent || '').trim() === 'Send' || (b.getAttribute('aria-label') || '').toLowerCase().startsWith('send')) || null;
  });
  const sendBtn = sendHandle.asElement();
  if (!sendBtn) return { sent: false, attempted: false, error: 'No Send button inside the verified conversation.' };
  const enabled = await frame.evaluate((b: HTMLButtonElement) => !b.disabled && b.getAttribute('aria-disabled') !== 'true', sendBtn);
  if (!enabled) return { sent: false, attempted: false, error: 'Send button is disabled inside the verified conversation.' };

  try {
    await safeClick(frame, sendBtn);
  } catch (err: any) {
    // The click may still have gone through — fall through to verification, never click again.
    console.warn(`[Automation] Send click reported an error; verifying instead of retrying: ${err.message}`);
  }

  const probe = text.replace(/\s+/g, ' ').trim().slice(0, 60).toLowerCase();
  const verified = await pollCondition(async () => frame.evaluate((r: HTMLElement, needle: string) => {
    if (!r.isConnected) return false;
    const items = Array.from(r.querySelectorAll('.msg-s-event-listitem__body, .msg-s-event-listitem, [class*="message-bubble"], [class*="event-listitem__body"]'));
    return items.slice(-6).some(el => (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase().includes(needle));
  }, root, probe), 8000, 400);
  return verified
    ? { sent: true, attempted: true }
    : { sent: false, attempted: true, error: 'Send was clicked but the message could not be seen in the conversation afterwards; check LinkedIn before resending.' };
}

/**
 * Best-effort: if a reply just sent to linkedinUrl showed meeting intent, and that URL
 * matches a Prospect for this user, mark it MEETING_OFFERED. A loose lookup by URL, not a
 * foreign key — SuggestedReply and Prospect are otherwise unrelated, and this is the only
 * point where they need to intersect.
 */
async function bumpProspectOnMeetingIntent(userId: string, linkedinUrl: string | null | undefined) {
  if (!linkedinUrl) return;
  try {
    const prospect = await prisma.prospect.findFirst({ where: { userId, linkedinUrl } });
    if (prospect && prospect.status !== 'MEETING_OFFERED') {
      await prisma.prospect.update({
        where: { id: prospect.id },
        data: { status: 'MEETING_OFFERED', meetingIntentDetected: true, meetingLinkSentAt: new Date() }
      });
      console.log(`[Automation] Prospect ${prospect.id} (${prospect.name || linkedinUrl}) marked MEETING_OFFERED after meeting intent detected in a reply.`);
    }
  } catch (e: any) {
    console.error('[Automation] Failed to bump Prospect on meeting intent (best-effort, non-fatal):', e.message);
  }
}

/**
 * Processes a single open messaging tab: reads whoever's conversation is showing, and
 * replies if their message is the most recent, unanswered one. Extracted from
 * replyActiveChat so that function can loop over every open messaging tab instead of
 * only ever looking at the first one — with several tabs commonly left open at once,
 * checking just one meant most of them were silently never looked at.
 */
async function replyOnMessagingPage(userId: string, messagingPage: any, force: boolean, requestedAccountId?: string) {
  if (isCheckpointUrl(messagingPage.url())) {
    throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
  }

  try {
    // Wait for the messaging UI to load (timeout 15 seconds)
    console.log('[Automation] Waiting for Messaging UI elements to load...');
    try {
      await messagingPage.waitForSelector('.msg-conversations-container__conversations-list, [class*="msg-conversations-container"], .msg-thread__list, [contenteditable="true"]', { timeout: 15000 });
    } catch (e: any) {
      console.log('[Automation] Timeout waiting for messaging elements, attempting to parse anyway...');
    }

    const targetFrame = await findMessagingFrame(messagingPage);

    // 1. Fetch active thread sender name
    console.log('[Automation] Extracting active thread sender name...');
    const senderName = await getActiveThreadSenderName(targetFrame);

    if (!senderName) {
      throw new Error('Active thread sender name could not be identified.');
    }

    console.log(`[Automation] Reading conversation logs for thread ${logRef(senderName)}`);

    // 2. Scrape conversation history from DOM
    const conversationData = await targetFrame.evaluate((partnerName: string) => {
      const selectors = [
        '.msg-s-event-listitem__message-bubble',
        '.msg-s-message-group-content [class*="message-bubble"]',
        '.msg-s-event-listitem',
        '.msg-s-message-group-content',
        '[class*="message-bubble"]',
        '[class*="message-text"]'
      ];

      let bubbles: any[] = [];
      for (const selector of selectors) {
        const found = Array.from(document.querySelectorAll(selector));
        if (found.length > 0) {
          bubbles = found;
          break;
        }
      }
      
      if (bubbles.length === 0) {
        const threadContainer = document.querySelector('.msg-s-message-list-container, .msg-thread__list, [role="log"], .msg-s-message-list-content');
        return {
          conversationText: threadContainer ? threadContainer.textContent || '' : '',
          isLastMessageFromSelf: false
        };
      }

      // Check if last message event is from self. LinkedIn does NOT mark the account owner's
      // own messages with any special class — it only tags the OTHER person's messages with
      // "--other". Confirmed live via a targeted production diagnostic: every bubble containing
      // an obvious AI-drafted reply had no "--other" class at all, while every bubble from the
      // conversation partner did. A "--self" class (what this used to check for) does not exist
      // in LinkedIn's real DOM, which is why every message was always falling back to the
      // partner's name.
      const items = Array.from(document.querySelectorAll('.msg-s-event-listitem'));
      const lastItem = items[items.length - 1];
      const isLastMessageFromSelf = lastItem ? !(lastItem.classList.contains('msg-s-event-listitem--other') || lastItem.className.includes('--other')) : false;
      const groupEl = lastItem;

      const messages: string[] = [];
      bubbles.slice(-15).forEach((bubble: any) => {
        // LinkedIn only repeats the sender's name on the FIRST message of a
        // consecutive group — every other message in that group has no name
        // element at all. This used to default to the literal string
        // "Other" whenever no name was found, which silently mislabeled the
        // account owner's OWN prior messages as if the other person had
        // said them (since grouped self-messages are exactly as
        // name-less as grouped other-messages) — feeding Gemini a garbled
        // transcript where every line reads "Other:", including our own
        // side of the conversation. Instead, use the same --other CSS class
        // check already proven reliable for isLastMessageFromSelf above to
        // decide "You" vs the known conversation partner's name.
        const item = bubble.closest('.msg-s-event-listitem') || bubble;
        const isSelfBubble = !(item.classList?.contains('msg-s-event-listitem--other') || item.className?.includes('--other'));

        const groupEl = bubble.closest('.msg-s-message-group, [class*="message-group"]');
        let sender: string | null = null;

        if (groupEl) {
          const nameEl = groupEl.querySelector('.msg-s-message-group__name, .msg-s-message-group__profile-link, [class*="profile-link"], [class*="name"]');
          if (nameEl) {
            sender = nameEl.textContent.trim();
          }
        } else {
          const nameEl = bubble.querySelector('.msg-s-event-listitem__name, [class*="event-listitem__name"]');
          if (nameEl) {
            sender = nameEl.textContent.trim();
          }
        }

        if (!sender) {
          sender = isSelfBubble ? 'You' : partnerName;
        }

        sender = sender
          .replace(/Status is online/i, '')
          .replace(/Status is offline/i, '')
          .replace(/Status is reachable/i, '')
          .replace(/Active now/i, '')
          .replace(/\s+/g, ' ')
          .split(/\(|-/)[0]
          .trim();

        const textEl = bubble.querySelector('.msg-s-event-listitem__body, .msg-s-event-listitem__message-bubble, [class*="message-bubble"], [class*="body"]');
        const text = textEl ? textEl.textContent.trim() : bubble.textContent.trim();

        if (text && !text.toLowerCase().includes('status is online') && !text.toLowerCase().includes('status is offline')) {
          messages.push(`${sender}: ${text}`);
        }
      });

      const meta = document.querySelector('.msg-s-message-group__meta');
      const parentInfo = meta && meta.parentElement ? `${meta.parentElement.tagName}.${meta.parentElement.className}` : 'no parent';
      const grandparentInfo = meta && meta.parentElement && meta.parentElement.parentElement ? `${meta.parentElement.parentElement.tagName}.${meta.parentElement.parentElement.className}` : 'no grandparent';

      const debugClasses = [
        `Parent: ${parentInfo}`,
        `Grandparent: ${grandparentInfo}`,
        ...Array.from(document.querySelectorAll('*'))
          .map(el => `${el.tagName}.${el.className}`)
          .filter(c => c && (c.includes('message-group') || c.includes('event-listitem') || c.includes('msg-thread')))
          .slice(-15)
      ];

      return {
        conversationText: messages.join('\n'),
        isLastMessageFromSelf,
        lastMessageGroupClasses: groupEl ? groupEl.className : 'none',
        debugClasses
      };
    }, senderName);

    const { conversationText, isLastMessageFromSelf, lastMessageGroupClasses, debugClasses } = conversationData;
    console.log(`[Automation] Last message group classes: "${lastMessageGroupClasses}", isSelf: ${isLastMessageFromSelf}`);
    console.log(`[Automation] Debug class names: ${JSON.stringify(debugClasses)}`);

    if (!conversationText.trim()) {
      throw new Error('No active conversation logs found in messaging thread.');
    }

    // The DOM check for "is the other person's message still the most recent, unanswered
    // one" is the correct guard against double-replying — precise per-message, unlike a
    // blanket time-based cooldown, which would also block genuine back-and-forth
    // conversation (someone replying again within the cooldown window).
    if (!force && isLastMessageFromSelf) {
      console.log(`[Automation] Last message in active thread ${logRef(senderName)} is from self (DOM check). Skipping.`);
      return { replied: false, reason: 'last_message_from_self' };
    }

    // 3. Load this managed account's Company Persona (or its owner's existing memory if no
    // account persona exists), then call Gemini.
    const memory = await messagingMemory(userId, requestedAccountId);
    // Key on the thread URL, not the display name — two different contacts can share a
    // name, and matching on name alone would bleed one person's summary/qualification
    // status into a reply meant for someone else entirely.
    const threadUrl = messagingPage.url();
    const priorReply = await prisma.suggestedReply.findFirst({
      where: threadUrl
        ? { userId, linkedinUrl: threadUrl }
        : { userId, senderName },
      orderBy: { createdAt: 'desc' }
    });
    const priorContext = priorReply ? { summary: priorReply.summary, qualificationStatus: priorReply.qualificationStatus } : undefined;
    // Never log message bodies or the sender's name: these are third-party personal data and
    // untrusted input. A stable reference + lengths are enough to correlate a report.
    console.log(`[Automation] Requesting Gemini to draft reply for thread ${logRef(threadUrl || senderName)} (transcript ${conversationText.length} chars, prior context: ${priorContext ? 'yes' : 'no'}).`);
    const { category, replyText, meetingIntentDetected } = await suggestInboxReply(memory, senderName, conversationText, priorContext);

    console.log(`[Automation] Category matched: ${category}`);
    console.log(`[Automation] Draft reply drafted (${(replyText || '').length} chars).`);

    // No per-category gate on this autonomous path — without this check it would
    // auto-send to a thread it just classified as Spam itself. Leave it in the queue for
    // manual review instead of silently dropping it or auto-replying to it.
    if (category === 'Spam') {
      console.log(`[Automation] Message in thread ${logRef(threadUrl || senderName)} classified as Spam — leaving for manual review instead of auto-sending.`);
      await prisma.suggestedReply.create({
        data: {
          userId,
          senderName,
          conversationText,
          replyCategory: category,
          suggestedText: replyText,
          status: 'PENDING',
          linkedinUrl: threadUrl,
          meetingIntentDetected,
          linkedInAccountId: requestedAccountId || null
        }
      });
      return { replied: false, reason: 'classified_as_spam' };
    }

    // Re-verify the active thread is still the same person we just drafted a
    // reply for — drafting involves a real network call to Gemini that can
    // take several seconds, during which the human (or LinkedIn's own UI)
    // can switch to a different conversation. Without this check, a reply
    // correctly addressed to one person by name can get typed and sent into
    // whatever conversation happens to be open by the time typing starts —
    // this is a confirmed real failure, not a theoretical one.
    const senderNameBeforeSend = await getActiveThreadSenderName(targetFrame);
    if (senderNameBeforeSend !== senderName) {
      throw new Error(
        `Active thread changed (${logRef(senderName)} → ${senderNameBeforeSend ? logRef(senderNameBeforeSend) : 'unknown'}) between drafting and sending — aborting to avoid sending the wrong reply to the wrong person.`
      );
    }

    // Output guard: the reply is model output shaped by an untrusted sender's text. Anything
    // suspicious (foreign URL, too long, verbatim knowledge-base dump) is saved as a draft for
    // human approval instead of being sent automatically.
    const guard = guardAutoReply(replyText, { schedulingLink: memory?.schedulingLink, knowledgeBase: memory?.knowledgeBase });
    if (!guard.ok) {
      console.warn(`[Automation] Auto-reply for thread ${logRef(threadUrl || senderName)} held for approval (${guard.reasons.join(', ')}).`);
      await prisma.suggestedReply.create({
        data: {
          userId, senderName, conversationText, replyCategory: category, suggestedText: replyText,
          status: 'PENDING', linkedinUrl: threadUrl, meetingIntentDetected, linkedInAccountId: requestedAccountId || null
        }
      });
      return { replied: false, reason: 'held_for_approval' };
    }

    // 4-5. Type and send ONLY inside the conversation whose header names this sender.
    const conversationRoot = await findConversationRoot(targetFrame, senderName, 'thread');
    if (!conversationRoot) {
      throw new Error('Could not uniquely identify the open conversation for this sender — not sending.');
    }
    const delivery = await sendInConversation(targetFrame, conversationRoot, replyText);
    if (!delivery.attempted) throw new Error(delivery.error || 'Reply could not be sent.');
    if (!delivery.sent) console.warn(`[Automation] ${delivery.error}`);
    else console.log('[Automation] Message sent successfully!');

    if (meetingIntentDetected) {
      await bumpProspectOnMeetingIntent(userId, threadUrl);
    }

    // Log in suggested replies. The reply was already typed and sent above, so it is REPLIED;
    // recording it as APPROVED made the Inbox offer to send it a second time.
    const suggestedReply = await prisma.suggestedReply.create({
      data: {
        userId,
        senderName,
        conversationText,
        replyCategory: category,
        suggestedText: replyText,
        status: 'REPLIED',
        linkedinUrl: threadUrl,
        meetingIntentDetected,
        linkedInAccountId: requestedAccountId || null
      }
    });

    // Log in analytics
    await prisma.analyticsLog.create({
      data: {
        userId,
        actionType: 'reply_sent_automated',
        details: JSON.stringify({ senderName, category })
      }
    });

    return suggestedReply;
  } catch (err: any) {
    console.error('[Automation] Error replying to active chat:', err);
    await createDebugDump(messagingPage, userId);
    throw err;
  }
}

export async function replyActiveChat(userId: string, force: boolean = false, requestedAccountId?: string) {
  console.log('[Automation] Locating open Messaging tabs...');
  const browser = await launchBrowser(userId, requestedAccountId);
  const pages = await browser.pages();

  const messagingPages = pages.filter((p: any) => p.url().includes('linkedin.com/messaging') || p.url().includes('linkedin.com/inbox'));

  if (messagingPages.length === 0) {
    console.log('[Automation] No open LinkedIn Messaging tabs found, skipping active chat reply check.');
    return { replied: false, repliedCount: 0, reason: 'no_active_tab' };
  }

  console.log(`[Automation] Found ${messagingPages.length} open messaging tab(s) — checking each for an unanswered message.`);

  const results: any[] = [];
  for (const messagingPage of messagingPages) {
    try {
      const result = await replyOnMessagingPage(userId, messagingPage, force, requestedAccountId);
      results.push(result);
    } catch (err: any) {
      // A CAPTCHA on any one tab means the whole session is likely checkpoint-blocked —
      // stop entirely rather than continuing to click around a blocked session.
      if ((err.message || '').includes('CAPTCHA triggered')) {
        throw err;
      }
      console.error(`[Automation] Error replying on tab ${messagingPage.url()}:`, err.message || err);
      results.push({ replied: false, reason: 'error', error: err.message });
    }
  }

  const repliedResults = results.filter((r) => r && r.id);
  return { replied: repliedResults.length > 0, repliedCount: repliedResults.length, results };
}

// Diagnostic-only instrumentation for the "does LinkedIn's Unread filter auto-select/mark-read
// its own top result" hypothesis — captures ground truth (screenshot + HTML + a DOM summary) at
// increasing delays after switching to the filter, WITHOUT changing any actual detection/reply
// behavior. Gated behind DEBUG_MESSAGING_TIMING so it's a zero-cost no-op unless explicitly
// turned on for an investigation; unset it once the hypothesis is confirmed or ruled out.
const DEBUG_MESSAGING_TIMING = process.env.DEBUG_MESSAGING_TIMING === 'true';

async function captureMessagingDiagnostics(page: any, accountId: string, label: string): Promise<void> {
  if (!DEBUG_MESSAGING_TIMING) return;
  try {
    const dir = path.join(resolveAccountDataDir(accountId), 'diagnostics');
    fs.mkdirSync(dir, { recursive: true });
    const base = path.join(dir, label);

    await page.screenshot({ path: `${base}.png` }).catch((e: any) => console.error(`[Diagnostics:${label}] screenshot failed:`, e.message));

    const html = await page.content().catch(() => '');
    if (html) fs.writeFileSync(`${base}.html`, html, 'utf8');

    const summary = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.msg-conversation-listitem, .msg-conversation-card')) as HTMLElement[];
      const unreadSpecificCount = document.querySelectorAll(
        '.msg-conversation-card__convo-item-container--unread, .msg-conversation-card--unread, .msg-conversation-listitem--unread, a.msg-conversation-listitem__link--unread'
      ).length;

      const rowInfo = rows.map((row) => {
        const nameEl = row.querySelector('.msg-conversation-card__participant-names, .msg-conversation-listitem__participant-names');
        const classes = row.className ? String(row.className) : '';
        return {
          name: nameEl ? (nameEl.textContent || '').trim().replace(/\s+/g, ' ') : null,
          classes,
          looksSelected: /active|selected/i.test(classes) || row.getAttribute('aria-selected') === 'true',
          looksUnread: /unread/i.test(classes)
        };
      });

      // Whatever's shown in the detail pane on the right — if this matches one of the rows
      // above, that row has almost certainly just been auto-opened/marked-read by LinkedIn's
      // own UI, not by anything this code clicked.
      const detailHeader = document.querySelector(
        '.msg-thread__link-to-profile, .msg-title-bar, [class*="conversation-detail"] h2, [class*="thread"] h2, .msg-entity-lockup__entity-title'
      );

      return {
        url: window.location.href,
        totalRowsMatched: rows.length,
        unreadSpecificClassCount: unreadSpecificCount,
        rows: rowInfo,
        detailPaneShowing: detailHeader ? (detailHeader.textContent || '').trim() : null
      };
    }).catch((e: any) => ({ evaluateError: e.message }));

    console.log(`[Diagnostics:${label}]`, JSON.stringify(summary));
  } catch (err: any) {
    console.error(`[Diagnostics:${label}] Failed to capture:`, err.message);
  }
}

// Scrapes the currently-open conversation, drafts a reply with Gemini, and sends it —
// factored out of replyAllUnreadChats()'s loop so the same logic can also run for the
// "LinkedIn navigated straight into a single thread instead of showing a list" case
// (see the isThreadDetailUrl check below), without duplicating this ~60-line block.
// Any failure anywhere in here (frame not found, scrape failure, send failure, etc.) is
// caught, logged, and dumped for debugging — matches the isolation the original inline
// try/catch had, so one bad thread can never take down the rest of a sweep.
async function attemptReplyToOpenThread(
  page: any,
  userId: string,
  threadUrl: string,
  senderName: string,
  memory: any,
  requestedAccountId?: string
): Promise<boolean> {
  try {
    const targetFrame = await findMessagingFrame(page);

    // Scrape chat history
    const { conversationText, isLastMessageFromSelf } = await targetFrame.evaluate((partnerName: string) => {
      const selectors = [
        '.msg-s-event-listitem__message-bubble',
        '.msg-s-message-group-content [class*="message-bubble"]',
        '.msg-s-event-listitem',
        '.msg-s-message-group-content',
        '[class*="message-bubble"]',
        '[class*="message-text"]'
      ];

      let bubbles: any[] = [];
      for (const selector of selectors) {
        const found = Array.from(document.querySelectorAll(selector));
        if (found.length > 0) {
          bubbles = found;
          break;
        }
      }

      if (bubbles.length === 0) {
        const threadContainer = document.querySelector('.msg-s-message-list-container, .msg-thread__list, [role="log"], .msg-s-message-list-content');
        return { conversationText: threadContainer ? threadContainer.textContent || '' : '', isLastMessageFromSelf: false };
      }

      const messages: string[] = [];
      bubbles.slice(-15).forEach((bubble: any) => {
        // LinkedIn only labels the first message of a consecutive group, so defaulting to
        // the literal "Other" mislabeled the account owner's own grouped messages as if the
        // other person said them. LinkedIn marks the OTHER person's messages with "--other"
        // and leaves the account owner's own messages with no special class at all —
        // confirmed live via a targeted production diagnostic.
        const item = bubble.closest('.msg-s-event-listitem') || bubble;
        const isSelfBubble = !(item.classList?.contains('msg-s-event-listitem--other') || item.className?.includes('--other'));

        const groupEl = bubble.closest('.msg-s-message-group, [class*="message-group"]');
        let sender: string | null = null;

        if (groupEl) {
          const nameEl = groupEl.querySelector('.msg-s-message-group__name, .msg-s-message-group__profile-link, [class*="profile-link"], [class*="name"]');
          if (nameEl) {
            sender = nameEl.textContent.trim();
          }
        } else {
          const nameEl = bubble.querySelector('.msg-s-event-listitem__name, [class*="event-listitem__name"]');
          if (nameEl) {
            sender = nameEl.textContent.trim();
          }
        }

        if (!sender) {
          sender = isSelfBubble ? 'You' : partnerName;
        }

        sender = sender
          .replace(/Status is online/i, '')
          .replace(/Status is offline/i, '')
          .replace(/Status is reachable/i, '')
          .replace(/Active now/i, '')
          .replace(/\s+/g, ' ')
          .split(/\(|-/)[0]
          .trim();

        const textEl = bubble.querySelector('.msg-s-event-listitem__body, .msg-s-event-listitem__message-bubble, [class*="message-bubble"], [class*="body"]');
        const text = textEl ? textEl.textContent.trim() : bubble.textContent.trim();

        if (text && !text.toLowerCase().includes('status is online') && !text.toLowerCase().includes('status is offline')) {
          messages.push(`${sender}: ${text}`);
        }
      });

      // The duplicate-send guard below used to be derived by string-parsing this function's
      // own `messages` output ("does the last joined line start with 'You:'") — but that
      // label comes from `isSelfBubble` above, which defaults to "You" whenever
      // `bubble.closest('.msg-s-event-listitem')` finds nothing, including for a stray
      // non-message element the intentionally loose fallback selectors above (e.g.
      // `[class*="message-bubble"]`) can incidentally match. A stray trailing match mislabeled
      // "You" made this guard silently skip a thread that genuinely had a new, unreplied
      // message. Query the real last `.msg-s-event-listitem` directly instead — the same
      // reliable signal replyOnMessagingPage's own isLastMessageFromSelf already uses — so
      // this guard is never fooled by what the (necessarily looser) transcript-display scrape
      // above happened to match.
      const items = Array.from(document.querySelectorAll('.msg-s-event-listitem'));
      const lastItem = items[items.length - 1];
      const isLastMessageFromSelf = lastItem ? !(lastItem.classList.contains('msg-s-event-listitem--other') || lastItem.className.includes('--other')) : false;

      return { conversationText: messages.join('\n'), isLastMessageFromSelf };
    }, senderName);

    if (!conversationText.trim()) return false;

    // Confirmed live 2026-08-04: a thread we just replied to can still show up as "unread"
    // on the very next sweep (LinkedIn's own read-tracking doesn't reliably fire from a fast
    // automated page open the way it does from a real human viewing the thread), which
    // without this check would draft and send a second, redundant reply to the same person
    // with nothing new having been said. The reliable signal isn't "does LinkedIn say this is
    // unread" — it's "is the most recent message in the thread already something we sent,"
    // read directly off the DOM (see isLastMessageFromSelf above).
    if (isLastMessageFromSelf) {
      console.log(`[Automation] Thread ${logRef(threadUrl || senderName)} shows as unread but the last message is already ours — nothing new to reply to, skipping.`);
      return false;
    }

    // Classify and suggest response with Gemini, building on whatever's already understood
    // about this specific person rather than starting cold every sweep. Key on the thread
    // URL, not the display name — two different contacts can share a name.
    const priorReply = await prisma.suggestedReply.findFirst({
      where: threadUrl
        ? { userId, linkedinUrl: threadUrl }
        : { userId, senderName },
      orderBy: { createdAt: 'desc' }
    });
    const priorContext = priorReply ? { summary: priorReply.summary, qualificationStatus: priorReply.qualificationStatus } : undefined;
    console.log(`[Automation] Requesting Gemini to draft reply for thread ${logRef(threadUrl || senderName)} (transcript ${conversationText.length} chars, prior context: ${priorContext ? 'yes' : 'no'}).`);
    const { category, replyText, meetingIntentDetected } = await suggestInboxReply(memory, senderName, conversationText, priorContext);
    console.log(`[Automation] Drafted reply for thread ${logRef(threadUrl || senderName)} (${(replyText || '').length} chars).`);

    // Unlike the comment-reply autopilot (which has its own enable toggle + sentiment
    // filter), this sweep has no per-category gate — without this check it would auto-send
    // to a thread it just classified as Spam itself. Leave it in the queue for manual
    // review instead of silently dropping it or auto-replying to it.
    if (category === 'Spam') {
      console.log(`[Automation] Message in thread ${logRef(threadUrl || senderName)} classified as Spam — leaving for manual review instead of auto-sending.`);
      await prisma.suggestedReply.create({
        data: {
          userId,
          senderName,
          conversationText,
          replyCategory: category,
          suggestedText: replyText,
          status: 'PENDING',
          linkedinUrl: threadUrl,
          meetingIntentDetected,
          linkedInAccountId: requestedAccountId || null
        }
      });
      return false;
    }

    // The Gemini call above takes real time, during which the open thread could have
    // changed — re-verify before typing/sending rather than trusting the identity read
    // before drafting.
    const senderNameBeforeSend = await getActiveThreadSenderName(targetFrame);
    if (senderNameBeforeSend !== senderName) {
      console.warn(`[Automation] Active thread changed (${logRef(senderName)} → ${senderNameBeforeSend ? logRef(senderNameBeforeSend) : 'unknown'}) between drafting and sending — skipping this reply.`);
      return false;
    }

    // Output guard — see replyOnMessagingPage. Suspicious replies become drafts for approval.
    const guard = guardAutoReply(replyText, { schedulingLink: memory?.schedulingLink, knowledgeBase: memory?.knowledgeBase });
    if (!guard.ok) {
      console.warn(`[Automation] Auto-reply for thread ${logRef(threadUrl || senderName)} held for approval (${guard.reasons.join(', ')}).`);
      await prisma.suggestedReply.create({
        data: {
          userId, senderName, conversationText, replyCategory: category, suggestedText: replyText,
          status: 'PENDING', linkedinUrl: threadUrl, meetingIntentDetected, linkedInAccountId: requestedAccountId || null
        }
      });
      return false;
    }

    // Type and send ONLY inside the conversation whose header names this sender.
    const conversationRoot = await findConversationRoot(targetFrame, senderName, 'thread');
    if (!conversationRoot) {
      console.warn(`[Automation] Could not uniquely identify the open conversation for thread ${logRef(threadUrl || senderName)} — not sending.`);
      return false;
    }
    const delivery = await sendInConversation(targetFrame, conversationRoot, replyText);
    if (!delivery.attempted) {
      console.warn(`[Automation] Reply for thread ${logRef(threadUrl || senderName)} not sent: ${delivery.error}`);
      return false;
    }
    if (!delivery.sent) console.warn(`[Automation] ${delivery.error}`);

    if (meetingIntentDetected) {
      await bumpProspectOnMeetingIntent(userId, threadUrl);
    }

    // Already sent above: record it as REPLIED (APPROVED means "queued to send" and would
    // let the Inbox send it again).
    await prisma.suggestedReply.create({
      data: {
        userId,
        senderName,
        conversationText,
        replyCategory: category,
        suggestedText: replyText,
        status: 'REPLIED',
        linkedinUrl: threadUrl,
        meetingIntentDetected,
        linkedInAccountId: requestedAccountId || null
      }
    });

    // Log action to Analytics
    await prisma.analyticsLog.create({
      data: {
        userId,
        actionType: 'reply_sent_automated',
        details: JSON.stringify({ senderName, category })
      }
    });

    return true;
  } catch (err) {
    console.error(`[Automation] Error processing unread thread ${logRef(threadUrl || senderName)}:`, (err as any)?.message || err);
    await createDebugDump(page, userId);
    return false;
  }
}

export async function replyAllUnreadChats(userId: string, requestedAccountId?: string) {
  const browser = await launchBrowser(userId, requestedAccountId);
  // Only resolved when instrumentation is actually on — resolveAccountId does its own async
  // work and there's no reason to pay for it on the normal (non-debug) path.
  const accountId = DEBUG_MESSAGING_TIMING ? await resolveAccountId(userId, requestedAccountId) : '';

  return withPage(browser, async (page) => {
    console.log('[Automation] Navigating to LinkedIn messaging page...');
    await page.goto('https://www.linkedin.com/messaging/', { waitUntil: 'domcontentloaded' });
    if (isCheckpointUrl(page.url())) {
      throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    }
    // Wait for the threads list container and actual participant threads to load
    console.log('[Automation] Waiting for messaging threads to load...');
    await page.waitForSelector('.msg-conversations-container__conversations-list', { timeout: 15000 });

    // The bare /messaging/ list view auto-opens/selects its top (most recent) conversation
    // into the detail pane on load — LinkedIn's own UI behavior, not something this code
    // triggers — which marks that thread read before the unread-detection check below ever
    // runs. Confirmed live: the single newest unread conversation was silently never detected
    // (or replied to) on every sweep because of this, every time. Clicking LinkedIn's own
    // "Unread" filter tab first switches to a filtered list of only-unread conversations
    // without opening any of them, avoiding the auto-select entirely. Best-effort: if this
    // filter tab isn't found (LinkedIn changed its UI again), fall through to the unfiltered
    // list rather than fail the whole sweep — matches this file's existing tolerance for
    // selector drift elsewhere.
    let clickedUnreadFilter = false;
    try {
      clickedUnreadFilter = await page.evaluate(() => {
        // Confirmed live (diagnostic capture): a plain "find any button/tab whose text is
        // exactly 'Unread'" search matched the WRONG element — something elsewhere on the
        // page (very likely a per-conversation "mark as unread" toggle LinkedIn puts on each
        // row) rather than the actual filter pill in the Messaging toolbar (the one sitting
        // next to "Focused"/"Jobs"/"Connections"/etc.) — and clicking it navigated straight
        // into a specific conversation thread instead of filtering the list. Requiring a
        // sibling element with one of the OTHER known filter-bar labels confirms this is
        // really the filter toolbar before clicking anything.
        const KNOWN_FILTER_LABELS = ['focused', 'jobs', 'unread', 'connections', 'inmail', 'starred'];
        const candidates = Array.from(document.querySelectorAll('button, [role="tab"]')) as HTMLElement[];
        const unreadTab = candidates.find((el) => {
          const text = (el.textContent || '').trim().toLowerCase();
          if (text !== 'unread') return false;
          const parent = el.parentElement;
          if (!parent) return false;
          const siblingTexts = Array.from(parent.children).map((c) => (c.textContent || '').trim().toLowerCase());
          return siblingTexts.some((t) => t !== 'unread' && KNOWN_FILTER_LABELS.includes(t));
        });
        if (unreadTab) {
          unreadTab.click();
          return true;
        }
        return false;
      });
      if (clickedUnreadFilter) {
        console.log('[Automation] Switched to the "Unread" filter tab to avoid auto-marking the newest conversation as read.');

        // Pure observation, zero effect on the actual flow unless DEBUG_MESSAGING_TIMING=true —
        // see captureMessagingDiagnostics' own comment for what this is checking.
        await captureMessagingDiagnostics(page, accountId, `unread-filter-t0-${Date.now()}`);
        if (DEBUG_MESSAGING_TIMING) {
          await new Promise((r) => setTimeout(r, 500));
          await captureMessagingDiagnostics(page, accountId, `unread-filter-t500-${Date.now()}`);
          await new Promise((r) => setTimeout(r, 500));
          await captureMessagingDiagnostics(page, accountId, `unread-filter-t1000-${Date.now()}`);
          await new Promise((r) => setTimeout(r, 1000));
          await captureMessagingDiagnostics(page, accountId, `unread-filter-t2000-${Date.now()}`);
        }

        await page.waitForSelector('.msg-conversations-container__conversations-list', { timeout: 10000 }).catch(() => {});
        // Let the filtered list finish re-rendering before reading it.
        await new Promise((r) => setTimeout(r, 1500));
      } else {
        console.log('[Automation] Could not find the "Unread" filter tab — falling back to the unfiltered conversation list.');
      }
    } catch (err: any) {
      console.log('[Automation] Failed to switch to the "Unread" filter tab, proceeding with the unfiltered list:', err.message);
    }

    try {
      await page.waitForSelector('.msg-conversation-listitem__participant-names', { timeout: 15000 });
    } catch (e) {
      console.log('[Automation] Timeout waiting for participant names, proceeding with current DOM.');
    }
    await page.waitForSelector('.msg-conversations-container__conversations-list, .msg-thread__list', { timeout: 10000 }).catch(() => {});

    // Lazy + memoized: fetched at most once per sweep, and only when a reply is actually
    // about to be attempted (the single-thread fast path below, or inside the loop further
    // down) — not on every sweep tick regardless of outcome, including the common "0 unread
    // conversations" case that used to pay this DB round trip for nothing.
    let memoryPromise: Promise<any> | null = null;
    const getMemory = () => {
      if (!memoryPromise) {
        memoryPromise = messagingMemory(userId, requestedAccountId);
      }
      return memoryPromise;
    };

    // Select all unread threads. LinkedIn's current markup nests the unread modifier on
    // ".msg-conversation-card__convo-item-container--unread" (confirmed live 2026-07-10) —
    // the older bare "--unread" class names below no longer exist on the page at all, which
    // silently made this always find zero unread threads and no-op every sweep. Kept as
    // fallbacks in case LinkedIn reverts or A/B-tests the markup.
    // Hoisted above the single-thread shortcut below (it used to sit after it) so that
    // shortcut can check whether any OTHER unread row is still showing before deciding it's
    // safe to handle just the one thread and stop.
    const unreadSelector = '.msg-conversation-card__convo-item-container--unread, .msg-conversation-card--unread, .msg-conversation-listitem--unread, a.msg-conversation-listitem__link--unread';

    // Confirmed live: the Unread-filter fallback selector above can match more than one DOM
    // element for the SAME conversation (e.g. an outer row wrapper and an inner card both
    // matching '.msg-conversation-listitem, .msg-conversation-card') — the list doesn't
    // necessarily shrink or reorder immediately after a reply either. Either way, this
    // resulted in the exact same thread being opened twice in one run and sent TWO separate
    // real AI-drafted replies to the same person. Tracking processed thread URLs here is a
    // second, independent safeguard against a real duplicate-send regardless of which of
    // those causes (or another one) is responsible — this checks identity of what was
    // actually opened, not how it was found. Declared here (rather than after the shortcut
    // below, as originally) so the shortcut can seed it too.
    const processedThreadUrls = new Set<string>();
    let repliedCount = 0;

    // Confirmed live 2026-08-04 via DEBUG_MESSAGING_TIMING diagnostics: with exactly one
    // unread conversation, clicking the "Unread" filter tab above navigates LinkedIn
    // straight into that thread's detail view (a URL like
    // /messaging/thread/<id>/?filter=unread) instead of showing a one-row filtered list —
    // every list-row selector below then matches 0 elements (totalRowsMatched: 0 in the
    // diagnostic capture) even though a real unread message is sitting right there in the
    // now-open detail pane, so the sweep wrongly concluded "0 unread conversations" and
    // replied to nobody. Detect this directly rather than trying to make the list-row
    // selectors somehow match a page that was never showing a list.
    if (clickedUnreadFilter && /\/messaging\/thread\//.test(page.url())) {
      const directFrame = await findMessagingFrame(page);
      const directSenderName = await getActiveThreadSenderName(directFrame);
      if (directSenderName) {
        console.log(`[Automation] "Unread" filter opened directly into a thread with ${directSenderName} instead of a list — replying to it directly.`);
        const replied = await attemptReplyToOpenThread(page, userId, page.url(), directSenderName, await getMemory(), requestedAccountId);
        if (replied) repliedCount++;
        processedThreadUrls.add(page.url().split('?')[0]);
        // Deliberately NOT returning here anymore. Confirmed live in production: the sidebar
        // row list is still present in the DOM alongside this directly-opened thread (a real
        // two-pane layout, not a full-page single-thread view) and can show ANOTHER
        // conversation's unread marker at the very same moment — the original assumption that
        // landing on a thread URL means "exactly one unread conversation, nothing left to do"
        // doesn't always hold. A second account's message sat unread across 6+ minutes and
        // many sweeps because this used to return immediately after handling only the one
        // thread LinkedIn's navigation happened to land on. Fall through to the list-based
        // flow below so it can pick up anyone else still genuinely unread.
      } else {
        console.log('[Automation] "Unread" filter opened a thread but could not read the sender name from the detail pane — falling back to list detection.');
      }
    }

    let unreadThreads = await page.$$(unreadSelector);

    // If we successfully switched to LinkedIn's own "Unread" filter tab above, every thread
    // now showing IS unread by definition — the filter guarantees that. If the specific
    // unread-modifier class above still finds none (e.g. this filtered view doesn't carry the
    // same class name a normal unread item does, untested against a real filtered session),
    // fall back to every visible thread row instead of trusting a class that may not apply
    // here — better to check a thread that's already read than to silently skip a real one
    // again, which is the exact bug this whole change exists to fix.
    // Same fallback the loop below needs too — factored out so both the initial count and
    // every re-query inside the loop agree on what "still unread" means. Missing this in the
    // loop was itself a bug: the loop used to re-query with the bare `unreadSelector` on every
    // iteration (to pick up threads whose position shifted after a reply), which found 0 in the
    // filtered view for the same reason the initial check did — silently breaking out on the
    // very first iteration after only ever logging "Processing unread thread 1/N...", with
    // repliedCount staying 0 regardless of how many were actually found up front.
    async function getUnreadThreads(): Promise<any[]> {
      const specific = await page.$$(unreadSelector);
      if (specific.length > 0 || !clickedUnreadFilter) {
        return specific;
      }
      const anyThreads = await page.$$('.msg-conversation-listitem, .msg-conversation-card');
      if (anyThreads.length > 0) {
        console.log(`[Automation] Unread-filter view active but the usual unread class matched nothing — falling back to all ${anyThreads.length} row(s) shown in the filtered view.`);
      }
      return anyThreads;
    }

    unreadThreads = await getUnreadThreads();
    console.log(`[Automation] Found ${unreadThreads.length} unread conversations.`);

    if (unreadThreads.length === 0) {
      console.log('[Automation] No unread conversations left to reply to.');
      return { repliedCount };
    }

    const limit = Math.min(unreadThreads.length, 5);
    for (let i = 0; i < limit; i++) {
      console.log(`[Automation] Processing unread thread ${i + 1}/${limit}...`);

      unreadThreads = await getUnreadThreads();
      if (unreadThreads.length === 0) break;

      // Always take the front of the freshly re-queried list, never index by `i`. A thread
      // is expected to drop out of "still unread" once it's been replied to (that's the whole
      // reason this list is re-queried every iteration, per getUnreadThreads' own comment
      // above), which shifts every remaining thread's position down by one — indexing by `i`
      // assumed the list stayed the same length across iterations instead. Confirmed live:
      // with exactly 2 unread conversations, replying to the first left only 1 thread in the
      // re-queried list, and `unreadThreads.length <= i` (1 <= 1) tripped on the very next
      // iteration — silently abandoning the second unread message every single sweep. If the
      // list hasn't visually shrunk yet (LinkedIn's own DOM update lagging the reply), the
      // processedThreadUrls check further down still catches the resulting re-open of the
      // same thread and skips it, and this loop just re-queries again next iteration instead
      // of permanently giving up.
      const thread = unreadThreads[0];

      const senderNameRaw = await page.evaluate((el: any) => {
        const nameEl = el.querySelector('.msg-conversation-card__participant-names, .msg-conversation-listitem__participant-names');
        return nameEl ? nameEl.textContent.trim() : null;
      }, thread);

      if (!senderNameRaw) continue;
      const senderName = senderNameRaw
        .replace(/\s+/g, ' ')
        .replace(/Status is online/i, '')
        .replace(/Status is offline/i, '')
        .replace(/Status is reachable/i, '')
        .replace(/Mobile •.*/i, '')
        .replace(/Active now/i, '')
        .split(/\(|-/)[0]
        .trim();

      const box = await thread.boundingBox();
      if (!box) continue;

      // Previously a raw page.mouse.click — no verification, no retry, no protection against
      // an obstruction (a toast/notification, or a concurrently-opened
      // .msg-overlay-conversation-bubble) sitting over the thread row, the same root-cause
      // shape as the live "More" button video-obstruction incident, just hand-rolled here
      // instead of going through the shared safeClick helper. Wrapped in its own try/catch:
      // this loop has no surrounding try/catch of its own, so letting safeClick's throw
      // propagate unguarded would turn "this one thread failed to open" into "abort the whole
      // sweep, skip every remaining unread thread" — a real regression from today's tolerant
      // (best-effort, silently swallowed) behavior.
      try {
        await safeClick(page, thread, {
          verifySucceeded: async () => {
            const start = Date.now();
            while (Date.now() - start < 8000) {
              const opened = await page.evaluate(() => {
                return !!(document.querySelector('.msg-s-message-list-container') ||
                  document.querySelector('.msg-thread__list') ||
                  document.querySelector('[role="log"]'));
              }).catch(() => false);
              if (opened) return true;
              await new Promise(r => setTimeout(r, 300));
            }
            return false;
          }
        });
      } catch (clickErr: any) {
        console.log(`[Automation] Failed to open unread thread ${i + 1}/${limit}, skipping: ${clickErr.message}`);
        continue;
      }
      const threadUrl = page.url();
      // Strip query params (e.g. "?filter=unread") — same thread, different query string,
      // shouldn't be treated as a different conversation.
      const threadKey = threadUrl.split('?')[0];
      if (processedThreadUrls.has(threadKey)) {
        console.log(`[Automation] Thread ${i + 1}/${limit} resolved to a conversation already replied to this run (${threadKey}) — skipping to avoid a duplicate send.`);
        continue;
      }
      processedThreadUrls.add(threadKey);

      const replied = await attemptReplyToOpenThread(page, userId, threadUrl, senderName, await getMemory(), requestedAccountId);
      if (replied) repliedCount++;

      await new Promise(r => setTimeout(r, 2000 + Math.random() * 2000));
    }

    return { repliedCount };
  });
}

export async function acceptPendingInvites(userId: string) {
  const browser = await launchBrowser(userId);

  return withPage(browser, async (page) => {
    let acceptedCount = 0;

    try {
      console.log('[Automation] Navigating to invitation manager...');
      await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/', { waitUntil: 'domcontentloaded' });
      if (isCheckpointUrl(page.url())) {
        throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
      }
      await page.waitForSelector('.invitation-card, [class*="invitation-card"]', { timeout: 10000 }).catch(() => {});

      // Find all invitation rows
      const cardSelector = '.invitation-card, [class*="invitation-card"]';
      const cards = await page.$$(cardSelector);

      console.log(`[Automation] Found ${cards.length} pending connection requests.`);

      if (cards.length === 0) {
        return { acceptedCount: 0 };
      }

      // Accept up to 3 invitations to stay safe
      const limit = Math.min(cards.length, 3);

      for (let i = 0; i < limit; i++) {
        console.log(`[Automation] Processing invite ${i + 1}/${limit}...`);

        // Re-fetch because DOM changes on click
        const currentCards = await page.$$(cardSelector);
        if (currentCards.length <= i) break;

        const card = currentCards[i];

        // Extract sender name
        const senderName = await page.evaluate((el: any) => {
          const nameEl = el.querySelector('.invitation-card__title, [class*="invitation-card__title"], [class*="participant-names"]');
          return nameEl ? nameEl.textContent.trim() : 'Connection';
        }, card);

        // Find Accept button
        const acceptBtnSelector = await page.evaluate((el: any) => {
          const btn = el.querySelector('button.invitation-card__action-btn--accept, button[aria-label^="Accept"], button[aria-label*="accept"]');
          if (btn) {
            btn.setAttribute('data-ai-accept-btn', 'true');
            return 'button[data-ai-accept-btn="true"]';
          }
          return null;
        }, card);

        if (acceptBtnSelector) {
          console.log(`[Automation] Accepting connection request from: ${senderName}`);
          await moveMouseAndClick(page, acceptBtnSelector);
          acceptedCount++;

          // Wait for UI update
          await page.waitForFunction((sel: string) => !document.querySelector(sel), { timeout: 5000 }, acceptBtnSelector).catch(() => {});

          // Look for Message button inside the updated card
          const messageBtnSelector = await page.evaluate((el: any) => {
            const btn = el.querySelector('button[aria-label^="Message"], button[aria-label*="message"], [class*="message-btn"]');
            if (btn) {
              btn.setAttribute('data-ai-msg-btn', 'true');
              return 'button[data-ai-msg-btn="true"]';
            }
            return null;
          }, card);

          if (messageBtnSelector) {
            console.log(`[Automation] Sending welcome message to: ${senderName}`);
            await moveMouseAndClick(page, messageBtnSelector);
            await page.waitForSelector('.msg-overlay-conversation-bubble', { timeout: 5000 }).catch(() => {}); // wait for mini-chat overlay

            // Draft welcome message
            const welcomeMsg = `Hi ${senderName.split(' ')[0]}, thanks for connecting! Great to have you in my network. Looking forward to staying in touch.`;

            // Type and send in overlay
            const overlayInputSelector = '.msg-overlay-conversation-bubble .msg-form__contenteditable, .msg-overlay-conversation-bubble [contenteditable="true"]';
            const inputExists = await page.$(overlayInputSelector);
            if (inputExists) {
              await typeAndPrepareMessage(page, overlayInputSelector, welcomeMsg);
              await sendTypedMessage(page, overlayInputSelector);

              // Close the overlay thread
              const closeBtnSelector = '.msg-overlay-bubble-header__button--close, button[aria-label^="Close"], [class*="bubble-header"] button';
              const closeBtn = await page.$(closeBtnSelector);
              if (closeBtn) {
                await closeBtn.click();
              }
            }
          }
        }

        // Delay before next accept
        await new Promise(r => setTimeout(r, 2000 + Math.random() * 2000));
      }
    } catch (err: any) {
      console.error('[Automation] Error accepting pending invites:', err);
      await createDebugDump(page, userId);
    }

    return { acceptedCount };
  });
}

export async function sendSuggestedReply(replyId: string, overrideText?: string): Promise<{ sent: boolean; cancelled?: boolean }> {
  const reply = await prisma.suggestedReply.findUnique({
    where: { id: replyId }
  });

  if (!reply) {
    throw new Error(`Suggested reply draft ${replyId} not found in database.`);
  }

  const threadUrl = reply.linkedinUrl;
  if (!threadUrl) {
    throw new Error(`Suggested reply draft ${replyId} has no thread URL.`);
  }

  const browser = await launchBrowser(reply.userId);
  const page = await browser.newPage();
  
  try {
    console.log(`[Automation] Navigating to thread ${logRef(threadUrl)}`);
    await page.goto(threadUrl, { waitUntil: 'domcontentloaded' });
    if (isCheckpointUrl(page.url())) {
      throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    }

    // Wait for the input box, then send ONLY inside the conversation whose header names the
    // draft's recipient (never the first editor/send button in the document).
    const targetFrame = await findMessagingFrame(page);
    await targetFrame.waitForSelector(COMPOSER_EDITOR_SELECTOR, { timeout: 10000 });
    const conversationRoot = await findConversationRoot(targetFrame, reply.senderName, 'thread');
    if (!conversationRoot) {
      throw new Error('Could not uniquely identify the conversation for this reply draft — nothing was sent.');
    }

    if (reply.kind === 'REENGAGE') {
      // A re-engagement message is only right while the thread is still quiet. If anything was
      // written since the draft was made, cancel it instead of sending.
      const current = await readThreadMessages(conversationRoot);
      const stored = lastKeyFromConversationText(reply.conversationText, reply.senderName);
      if (!current.length || threadChangedSince(stored, current)) {
        await cancelReengageDraft(reply);
        console.log(`[Automation] Re-engagement draft ${replyId}: the conversation changed since the draft — cancelled, nothing sent.`);
        return { sent: false, cancelled: true };
      }
    }

    console.log(`[Automation] Typing approved reply in thread ${logRef(threadUrl)}...`);
    const textToSend = overrideText || reply.suggestedText;
    const delivery = await sendInConversation(targetFrame, conversationRoot, textToSend);
    if (!delivery.attempted) {
      throw new Error(delivery.error || 'Reply could not be sent.');
    }
    if (!delivery.sent) {
      // Send was clicked; a FAILED status could invite a duplicate resend. Record as replied and
      // flag loudly for a human to check.
      console.warn(`[Automation] Reply draft ${replyId}: ${delivery.error}`);
    }

    // The message above has already gone out on LinkedIn — everything from here on is just
    // bookkeeping. Retried to ride out transient SQLite lock contention (the realistic trigger
    // documented elsewhere in this codebase), and deliberately NOT allowed to propagate into the
    // catch below: this same catch also runs on a genuine send failure and its caller
    // (queueWorker.ts's SEND_REPLY case) has no way to tell the two apart — historically, any
    // throw here got the draft mismarked FAILED even though the send already succeeded, and
    // FAILED isn't blocked by routes/automation.ts's resend guard, risking an automatic
    // duplicate real send on retry.
    try {
      await persistWithRetry(
        () => prisma.suggestedReply.update({ where: { id: replyId }, data: { status: 'REPLIED' } }),
        { context: `SuggestedReply ${replyId} marked REPLIED after a successful send to ${reply.senderName}` }
      );
    } catch (persistErr: any) {
      console.error(`[Automation] Reply to ${reply.senderName} was sent successfully on LinkedIn, but recording the REPLIED status failed after retries (see RECONCILIATION NEEDED log above). Not treating this as a send failure.`);
    }

    if (reply.meetingIntentDetected) {
      await bumpProspectOnMeetingIntent(reply.userId, threadUrl);
    }
    if (reply.kind === 'REENGAGE') {
      await markReengageSent(reply).catch((e: any) => console.error(`[Automation] Re-engagement ${replyId} sent, but the cooldown could not be recorded: ${e?.message}`));
    }

    console.log(`[Automation] Reply draft ${replyId} sent.`);
    return { sent: true };
  } catch (err) {
    console.error(`[Automation] Failed to send reply draft ${replyId}:`, (err as any)?.message || err);
    await createDebugDump(page, reply.userId);
    throw err;
  } finally {
    await page.close();
  }
}

export async function sendCommentReply(commentId: string, overrideText?: string) {
  const comment = await prisma.commentSuggestion.findUnique({
    where: { id: commentId }
  });

  if (!comment) {
    throw new Error(`Comment suggestion ${commentId} not found in database.`);
  }
  if (comment.kind === 'OUTBOUND') {
    // A top-level comment on someone else's post, not a reply under a comment.
    const { sendOutboundComment } = await import('./engagement/runtime');
    const result = await sendOutboundComment(commentId, overrideText);
    if (!result.posted) throw new Error(result.outcome === 'ALREADY_COMMENTED' ? 'You had already commented on this post — nothing was posted.' : 'Comment may not have posted — check the post before trying again.');
    return;
  }

  const postUrl = comment.postUrl;
  if (!postUrl) {
    throw new Error(`Comment suggestion ${commentId} has no post URL.`);
  }

  const browser = await launchBrowser(comment.userId);
  const page = await browser.newPage();

  try {
    console.log(`[Automation] Navigating to post URL: ${postUrl}`);
    await page.goto(postUrl, { waitUntil: 'domcontentloaded' });
    if (isCheckpointUrl(page.url())) {
      throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    }

    // Scroll down to the comments, then open the reply box under THIS person's comment. Posting
    // into the post's main comment box (the old behaviour) put the "reply" up as a separate
    // top-level comment, not threaded under theirs. If their comment can't be found, nothing is
    // posted: the user gets a clear error and can copy the reply instead.
    await safeScroll(page, { distance: 550 });
    console.log(`[Automation] Looking for the comment by ${logRef(comment.commenterName)} to reply under it...`);
    const opened = await openReplyBox(page, comment.commenterName, comment.commentText);
    if (!opened) {
      throw new Error(`Could not find ${comment.commenterName}'s comment on this post (it may be deleted, hidden or very old). Nothing was posted. Copy the reply and post it yourself.`);
    }

    const textToSend = overrideText || comment.suggestedReply;
    await typeAndPrepareMessage(page, REPLY_EDITOR_SELECTOR, textToSend);
    await new Promise((r) => setTimeout(r, 400));

    if (!(await markReplySubmit(page))) {
      throw new Error('The reply box opened but its Reply button was not found. Nothing was posted.');
    }
    console.log('[Automation] Clicking the Reply button under the comment...');
    await moveMouseAndClick(page, REPLY_SUBMIT_SELECTOR);

    await page.waitForFunction((sel: string) => {
      const el = document.querySelector(sel);
      return !el || (el.textContent || '').trim() === '';
    }, { timeout: 8000 }, REPLY_EDITOR_SELECTOR).catch(() => {});

    // The comment above has already been posted on LinkedIn — same reasoning as
    // sendSuggestedReply above: retry the bookkeeping write to ride out transient SQLite lock
    // contention, and never let a post-retry failure here propagate into the catch below (which
    // also handles genuine send failures and would otherwise get this mismarked FAILED despite
    // the comment having actually gone out — FAILED isn't blocked by the resend guard in
    // routes/automation.ts, risking an automatic duplicate comment on retry).
    try {
      await persistWithRetry(
        () => prisma.commentSuggestion.update({ where: { id: commentId }, data: { status: 'REPLIED' } }),
        { context: `CommentSuggestion ${commentId} marked REPLIED after a successful post for ${comment.commenterName}` }
      );
    } catch (persistErr: any) {
      console.error(`[Automation] Comment reply for ${comment.commenterName} was posted successfully on LinkedIn, but recording the REPLIED status failed after retries (see RECONCILIATION NEEDED log above). Not treating this as a post failure.`);
    }

    console.log(`[Automation] Comment reply posted successfully for ${comment.commenterName}!`);
  } catch (err) {
    console.error(`[Automation] Failed to post comment reply for ${comment.commenterName}:`, err);
    await createDebugDump(page, comment.userId);
    throw err;
  } finally {
    await page.close();
  }
}

/**
 * Sends a follow-up message to a prospect who has already accepted a connection request.
 * Navigates to their profile, clicks Message (only present for 1st-degree connections),
 * then reuses the same compose/send mechanics as sendSuggestedReply.
 */
/**
 * Sends a message to an already-1st-degree connection at a known profile URL. Extracted from
 * sendFollowUpMessage below so the Prospect follow-up path (no CampaignProspect row to look up)
 * can reuse the same DOM logic instead of duplicating it.
 */
export async function sendMessageAtUrl(
  userId: string,
  linkedinUrl: string,
  messageText: string,
  requestedAccountId?: string,
  opts: { skipIfTheyWrote?: boolean } = {}
): Promise<{ sent: boolean; error?: string; sendAttempted?: boolean; theyReplied?: boolean }> {
  const browser = await launchBrowser(userId, requestedAccountId);

  return withPage(browser, async (page) => {
    // Once Send is clicked inside the verified conversation, any later failure is reported as
    // sendAttempted so callers never resend automatically (a duplicate message is worse).
    let sendAttempted = false;
    try {
      console.log(`[Automation] Navigating to profile for message: ${logRef(linkedinUrl)}`);
      await page.goto(linkedinUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (isCheckpointUrl(page.url())) {
        throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
      }
      if (await isLoggedOutPage(page).catch(() => false)) {
        throw new Error('SESSION_LOGGED_OUT: LinkedIn session expired.');
      }
      if (!isSameLinkedInProfile(page.url(), linkedinUrl)) {
        return { sent: false, error: 'The loaded page is not the prospect\'s profile; nothing was sent.' };
      }
      await page.waitForSelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"], main h1', { timeout: 10000 }).catch(() => {});
      // The prospect's name as LinkedIn shows it in the top card — used to pick THEIR
      // conversation window, not whichever chat happens to be open.
      const profileName: string = await page.evaluate(() => {
        const h1 = document.querySelector('.pv-text-details__left-panel h1, [class*="pv-top-card"] h1, main h1');
        return (h1?.textContent || '').replace(/\s+/g, ' ').trim();
      });
      if (nameTokens(profileName).length === 0) {
        return { sent: false, error: 'Could not read the prospect\'s name from the profile; nothing was sent.' };
      }

      // Same isTopcardArea + widget-exclusion scoping already proven live in finder.ts's
      // Connect/More matchers — LinkedIn's "People similar to X" / "People you may know" /
      // "People also viewed" sidebar routinely renders its own "Message" buttons for
      // unrelated 1st-degree connections it's suggesting, and a bare document-wide text/aria
      // match (the old code below) had no way to tell those apart from the real target's own
      // Message button in the topcard. This runs on every automated follow-up send.
      const messageBtnHandle = await page.evaluateHandle((selConfig: any) => {
        const isTopcardArea = (el: HTMLElement) => {
          let p: HTMLElement | null = el;
          while (p && p !== document.body) {
            const cls = (p.className || '').toString().toLowerCase();
            if (cls.includes('pv-top-card') || cls.includes('pv-text-details')) return true;
            p = p.parentElement;
          }
          return false;
        };

        const isExcludedWidget = (el: HTMLElement) => {
          let p: HTMLElement | null = el.parentElement;
          while (p && p !== document.body) {
            const cls = (p.className || '').toString().toLowerCase();
            const aria = (p.getAttribute('aria-label') || '').toLowerCase();
            if (
              cls.includes('recommend') || cls.includes('people-also') || cls.includes('suggested') ||
              aria.includes('people similar to') || aria.includes('people you may know') || aria.includes('people also viewed')
            ) return true;
            p = p.parentElement;
          }
          return false;
        };

        const isVisible = (el: HTMLElement) => {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          const style = window.getComputedStyle(el);
          if (style.visibility === 'hidden' || style.display === 'none') return false;
          return true;
        };

        const match = (el: HTMLElement, config: any) => {
          const txt = (el.textContent || '').trim().toLowerCase();
          const aria = (el.getAttribute('aria-label') || '').toLowerCase();
          const matchesText = config.texts.some((t: string) => txt === t || txt.startsWith(t) || txt.includes(' ' + t + ' '));
          const matchesAria = config.ariaLabels.some((a: string) => aria === a || aria.startsWith(a) || aria.includes(a));
          return matchesText || matchesAria;
        };

        const candidates = (Array.from(document.querySelectorAll('button, a[role="button"]')) as HTMLElement[])
          .filter(el => isTopcardArea(el) && !isExcludedWidget(el));
        const allMatches = candidates.filter(b => match(b, selConfig.message));
        const visibleMatches = allMatches.filter(isVisible);
        const messageBtn = visibleMatches[0] || allMatches[0];
        (window as any).__aiMessageBtnLog = { totalMatches: allMatches.length, visibleMatches: visibleMatches.length };
        return messageBtn || null;
      }, selectors);
      const messageBtnResult = await page.evaluate(() => {
        const log = (window as any).__aiMessageBtnLog;
        delete (window as any).__aiMessageBtnLog;
        return log || { totalMatches: 0, visibleMatches: 0 };
      });

      if (messageBtnResult.totalMatches > 1) {
        console.log(`[Automation] Found ${messageBtnResult.totalMatches} candidates matching "Message" on profile (${messageBtnResult.visibleMatches} visible) — picked the first visible one.`);
      }

      // Live element handle, not a data-ai-* marker a retry could later re-match stale.
      const messageBtn = messageBtnHandle.asElement();
      if (!messageBtn) {
        await messageBtnHandle.dispose().catch(() => {});
        return { sent: false, error: 'Message button not found on profile — prospect may no longer be a 1st-degree connection.' };
      }
      await safeClick(page, messageBtn as any);

      // Wait for THIS prospect's conversation (overlay bubble, or the full messaging page if
      // LinkedIn navigated there) — never fall back to "first editor in the document".
      let targetFrame: any = page.mainFrame();
      let conversationRoot: any = null;
      await pollCondition(async () => {
        targetFrame = await findMessagingFrame(page);
        conversationRoot = await findConversationRoot(targetFrame, profileName, 'overlay')
          || await findConversationRoot(targetFrame, profileName, 'thread');
        return !!conversationRoot;
      }, 10000, 500);
      if (!conversationRoot) {
        return { sent: false, error: 'Could not find an open conversation whose header matches the prospect; nothing was sent.' };
      }

      if (opts.skipIfTheyWrote) {
        // Give the thread a moment to render its history, then look for anything they wrote.
        // An automated follow-up to someone who already answered reads as robotic.
        let snapshot = await readConversation(conversationRoot).catch(() => ({ otherFlags: [], senderNames: [] }));
        for (let i = 0; i < 6 && snapshot.otherFlags.length === 0; i++) {
          await new Promise(r => setTimeout(r, 500));
          snapshot = await readConversation(conversationRoot).catch(() => snapshot);
        }
        if (partnerHasWritten(snapshot, profileName)) {
          console.log(`[Automation] ${logRef(linkedinUrl)} already wrote in this conversation; follow-up skipped, nothing typed.`);
          return { sent: false, theyReplied: true };
        }
      }

      const delivery = await sendInConversation(targetFrame, conversationRoot, messageText);
      sendAttempted = delivery.attempted;
      if (!delivery.sent) {
        return { sent: false, sendAttempted: delivery.attempted, error: delivery.error };
      }

      console.log(`[Automation] Message sent successfully to ${logRef(linkedinUrl)}.`);
      return { sent: true, sendAttempted: true };
    } catch (err: any) {
      console.error(`[Automation] Failed to send message at ${logRef(linkedinUrl)}:`, err?.message || err);
      await createDebugDump(page, userId);
      return { sent: false, sendAttempted, error: err.message };
    }
  });
}

export async function sendFollowUpMessage(prospectId: string, messageText: string): Promise<{ sent: boolean; error?: string; sendAttempted?: boolean; theyReplied?: boolean }> {
  const prospect = await prisma.campaignProspect.findUnique({
    where: { id: prospectId },
    include: { campaign: true }
  });
  if (!prospect) {
    throw new Error(`CampaignProspect ${prospectId} not found.`);
  }

  const result = await sendMessageAtUrl(prospect.campaign.userId, prospect.linkedinUrl, messageText, prospect.campaign.accountId || undefined, { skipIfTheyWrote: true });
  if (result.sent) {
    console.log(`[Automation] Follow-up message sent to ${prospect.firstName || ''} ${prospect.lastName || ''}.`);
  }
  return result;
}
