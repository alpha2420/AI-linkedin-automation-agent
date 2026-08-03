import { useEffect, useRef } from 'react';

/**
 * Shared polling hook — runs `callback` immediately, then again every `intervalMs` on an
 * interval, until unmounted or `enabled` flips to false. Extracted from the hand-rolled
 * `useEffect(() => { fetchX(); const interval = setInterval(fetchX, N); return () =>
 * clearInterval(interval); }, [...])` pattern that used to be duplicated independently in
 * AutomationView (job queue poll, 4s) and CampaignDashboard (safety poll, 15s).
 *
 * `callback` is stashed in a ref and always called via that ref, so callers don't need to wrap
 * it in useCallback to avoid restarting the interval on every render — only changes to
 * `intervalMs`/`enabled` tear down and recreate the underlying timer.
 */
export function usePolling(callback: () => void | Promise<void>, intervalMs: number, enabled: boolean = true) {
  const callbackRef = useRef(callback);

  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled) return;

    callbackRef.current();
    const interval = setInterval(() => {
      callbackRef.current();
    }, intervalMs);

    return () => clearInterval(interval);
  }, [intervalMs, enabled]);
}
