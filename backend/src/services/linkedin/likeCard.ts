// Liking one post card (feed, search result, activity page or post page). Shared by campaign
// warm-up and the feed engagement autopilot so both click Like the same careful way.

export const LIKE_BUTTON_SELECTOR = 'button.react-button__trigger, button[aria-label^="React Like" i], button[aria-label^="Like" i]';

export type LikeOutcome = 'LIKED' | 'ALREADY_LIKED' | 'NO_BUTTON' | 'UNCONFIRMED';

const pause = (min: number, max: number) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

/**
 * Clicks Like on `card` (an element handle for one post) unless it is already liked.
 * LIKED only when LinkedIn shows the button as pressed afterwards.
 */
export async function likeCard(card: any): Promise<LikeOutcome> {
  const button = await card.$(LIKE_BUTTON_SELECTOR);
  if (!button) return 'NO_BUTTON';
  const pressedBefore = await button.evaluate((b: HTMLElement) => b.getAttribute('aria-pressed') === 'true').catch(() => false);
  if (pressedBefore) return 'ALREADY_LIKED';
  await button.evaluate((b: HTMLElement) => b.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  await pause(1200, 2600);
  await button.click({ delay: 60 + Math.random() * 90 });
  await pause(1500, 2500);
  const pressed = await button.evaluate((b: HTMLElement) => b.getAttribute('aria-pressed') === 'true').catch(() => false);
  return pressed ? 'LIKED' : 'UNCONFIRMED';
}
