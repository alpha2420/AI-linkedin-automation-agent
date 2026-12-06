import { useEffect, useRef } from 'react';

export const ADMIN_POLL_MS = 60_000;

/** Visibility-aware 60s refresh for the active admin section. The callback is read through a ref
 *  so each tick uses the latest filters/scope instead of the ones captured when the timer started. */
export function useAdminPolling(callback: () => void | Promise<void>, enabled: boolean, intervalMs: number = ADMIN_POLL_MS) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void callbackRef.current();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMs]);
}
