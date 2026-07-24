import { DEFAULT_SETTINGS, STORAGE_KEYS } from './constants';
import type { AuthUser } from './types';

export interface Settings {
  apiBaseUrl: string;
  features: {
    message: boolean;
    comment: boolean;
    connectionNote: boolean;
    postDraft: boolean;
  };
  autoExpandPanel: boolean;
}

/** chrome.storage.local, not localStorage — the token/settings need to be
 *  readable from the background service worker, content scripts, popup, and
 *  options page alike, and localStorage isn't shared across those contexts. */

export async function getToken(): Promise<string | null> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.token);
  return result[STORAGE_KEYS.token] ?? null;
}

export async function setToken(token: string | null): Promise<void> {
  if (token === null) {
    await chrome.storage.local.remove(STORAGE_KEYS.token);
  } else {
    await chrome.storage.local.set({ [STORAGE_KEYS.token]: token });
  }
}

export async function getUser(): Promise<AuthUser | null> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.user);
  return result[STORAGE_KEYS.user] ?? null;
}

export async function setUser(user: AuthUser | null): Promise<void> {
  if (user === null) {
    await chrome.storage.local.remove(STORAGE_KEYS.user);
  } else {
    await chrome.storage.local.set({ [STORAGE_KEYS.user]: user });
  }
}

export async function getSettings(): Promise<Settings> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const stored = result[STORAGE_KEYS.settings];
  if (!stored) return { ...DEFAULT_SETTINGS };
  // Shallow-merge so newly added default fields (e.g. a new feature toggle
  // shipped in a later version) aren't silently missing for existing installs.
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    features: { ...DEFAULT_SETTINGS.features, ...(stored.features ?? {}) }
  };
}

export async function setSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
}

export async function clearSession(): Promise<void> {
  await chrome.storage.local.remove([STORAGE_KEYS.token, STORAGE_KEYS.user]);
}
