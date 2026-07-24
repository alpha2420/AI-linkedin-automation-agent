import fs from 'fs';
import path from 'path';
import { ProfileAnalysis } from './analyzer';
import { selectors } from './selectorEngine';

/**
 * Builds the per-attempt debug directory path for a prospect. Keyed by prospectId + attempt
 * (not just date + slug) so same-day retries and same-named prospects in different campaigns
 * don't silently overwrite each other's diagnostic evidence.
 */
export function getDebugDir(prospectName: string, prospectId: string, attempt: number): string {
  const dateStr = new Date().toISOString().split('T')[0]; // yyyy-mm-dd
  const normalizedProspectName = prospectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '') || 'unknown-prospect';
  const shortId = (prospectId || 'unknown-id').slice(0, 8);
  return path.join(__dirname, '../../../../debug', dateStr, `${normalizedProspectName}-${shortId}-attempt${attempt}`);
}

/**
 * Capture full browser page diagnostics when campaign executions fail or block.
 * Writes screenshot, HTML dialogs, buttons, logs, and a chronological replay narrative.
 * Uses strict try-catch scopes to ensure the campaign execution loop is never interrupted.
 */
export async function captureDiagnostics(
  page: any,
  prospectName: string,
  prospectId: string,
  attempt: number,
  analysis: ProfileAnalysis | null,
  consoleErrors: string[],
  events?: any[]
): Promise<void> {
  try {
    if (!page || page.isClosed()) {
      console.log('[Debugger] Page is closed or invalid. Skipping diagnostics.');
      return;
    }

    const now = new Date();
    const debugDir = getDebugDir(prospectName, prospectId, attempt);

    // Ensure directory exists
    if (!fs.existsSync(debugDir)) {
      fs.mkdirSync(debugDir, { recursive: true });
    }

    // 1. Full-page screenshot
    try {
      await page.screenshot({ path: path.join(debugDir, 'screenshot.png'), fullPage: true });
    } catch (e: any) {
      console.error('[Debugger] Failed to capture screenshot:', e.message);
    }

    // 2. Current URL
    let url = 'unknown';
    try {
      url = page.url();
    } catch (_) {}

    // 3. Visible buttons (extract texts and aria-labels)
    let buttons: string[] = [];
    try {
      buttons = await page.evaluate(() => {
        const getButtons = () => {
          const list = Array.from(document.querySelectorAll('button, div[role="button"], a.artdeco-button, button.artdeco-button'));
          const outlet = document.querySelector('#interop-outlet');
          if (outlet && outlet.shadowRoot) {
            list.push(...Array.from(outlet.shadowRoot.querySelectorAll('button, div[role="button"], a.artdeco-button, button.artdeco-button')));
          }
          return list;
        };
        return getButtons()
          .map((el: any) => {
            const txt = (el.textContent || '').trim().replace(/\s+/g, ' ');
            const aria = el.getAttribute('aria-label') || '';
            return `Text: "${txt}" | Aria: "${aria}"`;
          })
          .filter(b => b.length > 5);
      });
    } catch (e) {}

    // 4. Modal/Dialog HTML — uses the same centralized, shadow-DOM-aware selector list the
    // rest of the pipeline (analyzer.ts, verifier.ts) uses, not a narrower hardcoded copy, so
    // this capture doesn't miss a dialog variant that analyzeProfileState would have detected.
    try {
      const dialogSelector = selectors.dialog.fallbacks.join(', ');
      const dialogHtml = await page.evaluate((sel: string) => {
        const getElement = (s: string) => {
          const el = document.querySelector(s);
          if (el) return el;
          const outlet = document.querySelector('#interop-outlet');
          return outlet && outlet.shadowRoot ? outlet.shadowRoot.querySelector(s) : null;
        };
        const modal = getElement(sel);
        return modal ? modal.outerHTML : '';
      }, dialogSelector);
      if (dialogHtml) {
        fs.writeFileSync(path.join(debugDir, 'dialog.html'), dialogHtml, 'utf8');
      }
    } catch (e) {}

    // 5. Top-card HTML
    try {
      const topcardHtml = await page.evaluate(() => {
        const topcard = document.querySelector('.pv-text-details__left-panel, [class*="pv-top-card-layout"], main');
        return topcard ? topcard.outerHTML : '';
      });
      if (topcardHtml) {
        fs.writeFileSync(path.join(debugDir, 'topcard.html'), topcardHtml, 'utf8');
      }
    } catch (e) {}

    // 6. Console log errors
    try {
      fs.writeFileSync(path.join(debugDir, 'console.log'), consoleErrors.join('\n'), 'utf8');
    } catch (e) {}

    // 7. Write replay.json failure timeline
    if (events && events.length > 0) {
      try {
        const replayData = {
          prospectName,
          timestamp: now.toISOString(),
          timeline: events.map((e, idx) => {
            const detailStr = e.details ? ` Details: ${JSON.stringify(e.details)}` : '';
            return `${idx + 1}. [${e.timestamp}] [${e.type.toUpperCase()}] ${e.name}${detailStr}`;
          }),
          rawEvents: events
        };
        fs.writeFileSync(path.join(debugDir, 'replay.json'), JSON.stringify(replayData, null, 2), 'utf8');
      } catch (replayErr: any) {
        console.error('[Debugger] Failed to write replay.json:', replayErr.message);
      }
    }

    // 8. Analysis and Buttons JSON
    const analysisJson = JSON.stringify({
      url,
      timestamp: now.toISOString(),
      analysis,
      consoleErrors
    }, null, 2);
    
    fs.writeFileSync(path.join(debugDir, 'analysis.json'), analysisJson, 'utf8');
    fs.writeFileSync(path.join(debugDir, 'buttons.json'), JSON.stringify(buttons, null, 2), 'utf8');

    console.log(`[Debugger] Diagnostic files successfully generated under ${debugDir}`);
  } catch (error: any) {
    // Never interrupt campaign flow
    console.error('[Debugger] Error capturing automation failure diagnostics:', error);
  }
}
