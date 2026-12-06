import { useCallback, useRef, useState } from 'react';

/** Per-key in-flight tracking for click-to-send buttons. The ref guard rejects a second call for
 *  the same key synchronously (before React re-renders the button as disabled), so a fast double
 *  click can never fire the request twice; the state copy drives the `loading`/`disabled` UI. */
export function useInFlight() {
  const inFlightRef = useRef<Set<string>>(new Set());
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set());

  const run = useCallback(async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (inFlightRef.current.has(key)) return undefined;
    inFlightRef.current.add(key);
    setInFlight(new Set(inFlightRef.current));
    try {
      return await fn();
    } finally {
      inFlightRef.current.delete(key);
      setInFlight(new Set(inFlightRef.current));
    }
  }, []);

  const isBusy = useCallback((key: string) => inFlight.has(key), [inFlight]);

  return { run, isBusy };
}
