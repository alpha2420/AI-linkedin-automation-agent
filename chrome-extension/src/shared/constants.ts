export const API_BASE_URL_PROD = 'https://go4database.in/linkedin-api';
export const API_BASE_URL_DEV = 'http://localhost:5050';

export const DEFAULT_SETTINGS = {
  apiBaseUrl: API_BASE_URL_PROD,
  features: {
    message: true,
    comment: true,
    connectionNote: true,
    postDraft: true
  },
  autoExpandPanel: false
};

export const STORAGE_KEYS = {
  token: 'linkedinAiAssistant.token',
  user: 'linkedinAiAssistant.user',
  settings: 'linkedinAiAssistant.settings'
} as const;

export const REQUEST_TIMEOUT_MS = 40_000;

/** Marker attribute on the panel's Shadow DOM host element. The context
 *  watcher uses it to ignore clicks/focus that happen inside the panel itself
 *  (events from a shadow tree are retargeted to the host at document level). */
export const PANEL_HOST_ATTRIBUTE = 'data-linkedin-ai-assistant-host';
