import { useCallback, useEffect, useState } from 'react';
import { platformsApi } from './platformsApi';
import type { PlatformInfo } from './platformModel';

/** Loads GET /api/platforms once per mount; `reload` after connecting or removing one. */
export function usePlatforms(enabled = true) {
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPlatforms(await platformsApi.list());
    } catch (e: any) {
      setError(e?.message || 'Could not load your platforms.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (enabled) void reload(); }, [enabled, reload]);

  return { platforms, loading, error, reload, setPlatforms };
}
