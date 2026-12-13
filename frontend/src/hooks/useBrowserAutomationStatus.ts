import { useState } from 'react';
import { apiRequest } from '../lib/apiClient';
import { usePolling } from './usePolling';

export interface BrowserStatus {
  status: string; // 'RUNNING' | 'CLOSED' | 'ERROR'
  loggedIn: boolean;
  /** false = the server can't tell whether LinkedIn is signed in, so `loggedIn: false` proves nothing. */
  loginCheckAvailable?: boolean;
  liveViewAvailable?: boolean;
}

/**
 * Shared polling + launch/close logic for the Puppeteer automation browser session.
 * Previously duplicated independently between InboxView and ConnectionsView (same state
 * shape, same 5s poll of GET /api/automation/status) — ConnectionsView's copy turned out to
 * be entirely dead code (declared, never rendered), so this is extracted from InboxView's
 * real implementation as the single source of truth going forward.
 */
export function useBrowserAutomationStatus(token: string | null) {
  const [status, setStatus] = useState<BrowserStatus>({ status: 'CLOSED', loggedIn: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchStatus = async () => {
    if (!token) return;
    try {
      setStatus(await apiRequest<BrowserStatus>('/api/automation/status'));
    } catch (e) {
      console.error(e);
    }
  };

  usePolling(fetchStatus, 5000, !!token);

  const launch = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest<{ status: BrowserStatus }>('/api/automation/launch', { method: 'POST' });
      setStatus(data.status);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const close = async () => {
    setLoading(true);
    setError('');
    try {
      await apiRequest('/api/automation/close', { method: 'POST' });
      setStatus({ status: 'CLOSED', loggedIn: false });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  return { status, loading, error, launch, close, refetch: fetchStatus };
}
