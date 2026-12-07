// One Co-Pilot switch, shown on Home, Inbox and Settings. Whoever flips it announces the new
// state so every other place (and the header badge) updates at once instead of on its next poll.
const EVENT = 'copilot-changed';

export function announceCopilot(enabled: boolean): void {
  window.dispatchEvent(new CustomEvent<boolean>(EVENT, { detail: enabled }));
}

export function onCopilotChange(listener: (enabled: boolean) => void): () => void {
  const handler = (e: Event) => listener(!!(e as CustomEvent<boolean>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
