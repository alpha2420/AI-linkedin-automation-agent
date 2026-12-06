import * as api from './api-client';
import { clearSession, getToken, getUser, setToken, setUser } from '../shared/storage';
import type { ApiResult, AuthUser, LoginResponse } from '../shared/types';

export async function login(email: string, password: string): Promise<ApiResult<LoginResponse>> {
  const result = await api.login(email, password);
  if (result.ok) {
    await setToken(result.data.token);
    await setUser(result.data.user);
  }
  return result;
}

export async function logout(): Promise<void> {
  await clearSession();
  await broadcastToLinkedInTabsAndPopup({ type: 'SIGNED_OUT' });
}

/** Called whenever a backend request comes back 401 — clears the stale
 *  token and lets every open LinkedIn tab's panel (and the popup, if open)
 *  react immediately instead of failing silently on the next click. */
export async function handleSessionExpired(): Promise<void> {
  await clearSession();
  await broadcastToLinkedInTabsAndPopup({ type: 'SESSION_EXPIRED' });
}

export async function getSession(): Promise<{ token: string | null; user: AuthUser | null }> {
  const [token, user] = await Promise.all([getToken(), getUser()]);
  return { token, user };
}

async function broadcastToLinkedInTabsAndPopup(message: { type: string }): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.linkedin.com/*' });
    await Promise.all(
      tabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === 'number')
        .map((tab) => chrome.tabs.sendMessage(tab.id, message).catch(() => undefined))
    );
  } catch {
    // No LinkedIn tabs open — nothing to notify.
  }
  // The popup (if open) listens via chrome.runtime.onMessage the same as tabs do.
  chrome.runtime.sendMessage(message).catch(() => undefined);
}
