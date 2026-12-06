/**
 * Offline regression tests for findings 1-4, using the audit agent's HTML fixtures in real
 * headless Chromium (no network: every request is aborted). Skipped automatically if Chromium
 * cannot launch on the host.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import puppeteer from 'puppeteer';

vi.mock('../services/linkedin/logger', () => ({ logOutreachEvent: vi.fn(), emitExecutionLog: vi.fn() }));
vi.mock('../db', () => ({ default: {} }));

import { analyzeProfileState } from '../services/linkedin/analyzer';
import { clickConnectButton } from '../services/linkedin/finder';
import { checkSentInstantly, checkIsNowPending } from '../services/linkedin/verifier';

let browser: any = null;
let page: any = null;

beforeAll(async () => {
  try {
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (r: any) => r.abort());
  } catch {
    browser = null;
  }
}, 60000);
afterAll(async () => { if (browser) await browser.close(); });

const topcard = (buttons: string, degree: string) => `
<div class="pv-top-card-layout"><div class="pv-text-details__left-panel"><h1>Jane Target</h1>
<span class="dist-value">${degree}</span></div>
<div class="pv-top-card-v2-ctas">${buttons}</div></div>`;
const connectBtn = `<button class="artdeco-button pvs-profile-actions__action" aria-label="Invite Jane Target to connect">Connect</button>`;

// Records clicks; clicking an "Invite … to connect" button opens a minimal invitation composer
// so the click's own dialog verification succeeds quickly.
const recorder = `<script>window.__clicks=[];document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
const l=b.getAttribute('aria-label')||'';window.__clicks.push(l);
if(/^Invite .* to connect$/.test(l)&&!document.querySelector('[role=dialog]')){const d=document.createElement('div');d.setAttribute('role','dialog');
d.style.cssText='width:300px;height:200px';d.innerHTML='<p>Add a note to your invitation?</p><button>Add a note</button><button>Send without a note</button>';document.body.appendChild(d);}},true);</script>`;

async function load(body: string) {
  await page.setContent(`<html><head><title>Jane | LinkedIn</title></head><body>${recorder}${body}</body></html>`);
}

describe('analyzer on audit fixtures (findings 1, 3, 4)', () => {
  it('A: "21st Century Fox" in experience is not a 1st-degree badge', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main>${topcard(connectBtn, '2nd')}<section id="experience"><span aria-hidden="true">Senior Editor · 21st Century Fox</span></section></main>`);
    const s = await analyzeProfileState(page);
    expect(s.relationship).toBe('2nd');
    expect(s.connectLocation).toBe('direct');
  });

  it('B: a post by a 1st-degree connection does not make the prospect 1st', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main>${topcard(connectBtn, '2nd')}<section class="pv-profile-card"><div class="feed-shared-actor"><span>Bob Mutual</span><span>• 1st</span></div></section></main>`);
    expect((await analyzeProfileState(page)).relationship).toBe('2nd');
  });

  it('unknown degree when the top card has no badge, even if <main> says 1st', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main>${topcard(connectBtn, '')}<section class="pv-profile-card"><span>1st</span></section></main>`);
    expect((await analyzeProfileState(page)).relationship).toBe('unknown');
  });

  it('C: Follow/Message are never treated as Connect', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main>${topcard(`<button class="artdeco-button pvs-profile-actions__action" aria-label="Follow Jane Target">Follow</button>
      <button class="artdeco-button pvs-profile-actions__action" aria-label="Message Jane Target">Message</button>
      <button class="artdeco-dropdown__trigger pvs-profile-actions__action" aria-label="More actions">More</button>`, '3rd')}</main>`);
    const s = await analyzeProfileState(page);
    expect(s.availableActions).not.toContain('connect');
    expect(s.connectLocation).toBe('more');
  });

  it('D: a stranger\'s Pending in a suggestion card is not this prospect\'s Pending', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main>${topcard(connectBtn, '2nd')}<section class="artdeco-card pv-profile-card"><h2>People you may know</h2>
      <button aria-label="Pending, click to withdraw invitation sent to Sam Stranger">Pending</button></section></main>`);
    const s = await analyzeProfileState(page, { expectedName: 'Jane Target' });
    expect(s.availableActions).not.toContain('pending');
    expect(await checkSentInstantly(page, 'Jane Target')).toBe(false);
  });

  it('top-card Pending naming a different person is ignored; naming the prospect counts', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main>${topcard(`<button aria-label="Pending, click to withdraw invitation sent to Sam Stranger">Pending</button>`, '2nd')}</main>`);
    expect((await analyzeProfileState(page, { expectedName: 'Jane Target' })).availableActions).not.toContain('pending');
    await load(`<main>${topcard(`<button aria-label="Pending, click to withdraw invitation sent to Jane Target">Pending</button>`, '2nd')}</main>`);
    expect(await checkSentInstantly(page, 'Jane Target')).toBe(true);
  });

  it('Pending is not "sent" while the invitation composer is still open', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main>${topcard(`<button>Pending</button>`, '2nd')}</main>
      <div role="dialog" style="width:300px;height:200px"><p>Add a note to your invitation?</p><button>Send without a note</button></div>`);
    expect(await checkSentInstantly(page, 'Jane Target')).toBe(false);
    expect(await checkIsNowPending(page, 'Jane Target')).toBe(false);
  });
});

describe('finder on audit fixtures (findings 2, 3)', () => {
  const clicks = () => page.evaluate(() => (window as any).__clicks);

  it('C: never clicks Follow/Message/More as Connect', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main><div class="pv-top-card-layout"><h1>Jane Target</h1><span class="dist-value">3rd</span>
      <button class="artdeco-button pvs-profile-actions__action" aria-label="Follow Jane Target">Follow</button>
      <button class="artdeco-button pvs-profile-actions__action" aria-label="Message Jane Target">Message</button>
      <button class="artdeco-dropdown__trigger pvs-profile-actions__action" aria-label="More actions">More</button></div></main>`);
    expect(await clickConnectButton(page, undefined, undefined, undefined, 'Jane Target')).toBe(false);
    expect(await clicks()).toEqual([]);
  });

  it('E: URL-only lead clicks the top-card Connect, never the widget stranger', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main><div class="pv-top-card-layout"><h1>Jane Target</h1>
      <button class="artdeco-button" aria-label="Invite Jane Target to connect">Connect</button></div>
      <section class="artdeco-card"><h2>People you may know</h2>
      <button class="artdeco-button" aria-label="Invite Sam Stranger to connect">Connect</button></section></main>`);
    expect(await clickConnectButton(page, undefined, undefined, undefined, '')).toBe(true);
    const c = await clicks();
    expect(c).toContain('Invite Jane Target to connect');
    expect(c).not.toContain('Invite Sam Stranger to connect');
  }, 20000);

  it('F: named lead with only strangers\' Connect buttons clicks nothing (no adaptive fallback)', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main><div class="pv-top-card-layout"><h1>Jane Target</h1>
      <button class="artdeco-button" aria-label="Follow Jane Target">Follow</button></div>
      <section class="artdeco-card"><h2>People you may know</h2>
      <button class="artdeco-button" aria-label="Invite Sam Stranger to connect">Connect</button>
      <button class="artdeco-button" aria-label="Invite Ann Other to connect">Connect</button></section></main>`);
    expect(await clickConnectButton(page, undefined, undefined, undefined, 'Jane Target')).toBe(false);
    expect(await clicks()).toEqual([]);
  });

  it('a top-card Connect naming a different person is refused', async (ctx) => {
    if (!browser) return ctx.skip();
    await load(`<main><div class="pv-top-card-layout"><h1>Jane Target</h1>
      <button class="artdeco-button" aria-label="Invite Sam Stranger to connect">Connect</button></div></main>`);
    expect(await clickConnectButton(page, undefined, undefined, undefined, 'Jane Target')).toBe(false);
    expect(await clicks()).toEqual([]);
  });
});
