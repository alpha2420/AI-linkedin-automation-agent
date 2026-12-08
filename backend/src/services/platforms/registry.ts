// The one place that knows every platform adapter (Registry). Everything else asks for a
// publisher by id, so adding a platform means adding one adapter and one line here.

import type { PlatformId, PlatformPublisher } from './types';
import { defaultHttpClient, type HttpClient } from './http';
import { createTelegramPublisher } from './adapters/telegram';
import { createDiscordPublisher } from './adapters/discord';
import { createFacebookPublisher } from './adapters/facebook';
import { createInstagramPublisher } from './adapters/instagram';
import { createXPublisher } from './adapters/x';
import { createLinkedInPublisher } from './adapters/linkedin';
import { LinkedInMediaError, publishToLinkedIn } from '../publisher';
import { getPlatformApp } from './platformApps';

/** The admin's shared Telegram bot token (Admin → Platform apps), or null. */
const sharedTelegramToken = async () => (await getPlatformApp('TELEGRAM_BOT'))?.secret ?? null;

export function buildRegistry(http: HttpClient = defaultHttpClient): Map<PlatformId, PlatformPublisher> {
  const publishers: PlatformPublisher[] = [
    createLinkedInPublisher(publishToLinkedIn, (e) => e instanceof LinkedInMediaError),
    createInstagramPublisher(http),
    createFacebookPublisher(http),
    createXPublisher(http),
    createTelegramPublisher(http, sharedTelegramToken),
    createDiscordPublisher(http),
  ];
  return new Map(publishers.map((p) => [p.id, p]));
}

let registry: Map<PlatformId, PlatformPublisher> | null = null;

function current(): Map<PlatformId, PlatformPublisher> {
  if (!registry) registry = buildRegistry();
  return registry;
}

export function getPublisher(id: PlatformId): PlatformPublisher {
  const publisher = current().get(id);
  if (!publisher) throw new Error(`Unknown platform ${id}`);
  return publisher;
}

/** In display order: LinkedIn, Instagram, Facebook, X, Telegram, Discord. */
export function listPlatforms(): PlatformPublisher[] {
  return [...current().values()];
}

/** Tests swap in adapters built with a fake HTTP client. */
export function setRegistryForTests(next: Map<PlatformId, PlatformPublisher> | null): void {
  registry = next;
}
