// Discord: posts through a channel webhook.

import type { Credentials, PlatformPublisher, PublicConfig, PublishInput, PublishResult, TestResult } from '../types';
import { PlatformError, fileBlob, requestJson, jsonInit, type HttpClient } from '../http';

/** Only real Discord webhook URLs are accepted, so the server never calls an arbitrary host. */
const WEBHOOK_PATTERN = /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/;

export function isDiscordWebhookUrl(value: string): boolean {
  return WEBHOOK_PATTERN.test(value.trim());
}

export function createDiscordPublisher(http: HttpClient): PlatformPublisher {
  return {
    id: 'DISCORD',
    name: 'Discord',
    capabilities: {
      maxChars: 2000, supportsImage: true, supportsVideo: true, requiresMedia: false,
      aspectRatios: ['any'], maxVideoMb: 25, maxImageMb: 25, linkPreview: true,
    },
    credentialFields: [
      { key: 'webhookUrl', label: 'Webhook URL', secret: true, help: 'In Discord: Server Settings → Integrations → Webhooks → New Webhook, pick the channel, then Copy Webhook URL.' },
    ],

    async test(creds: Credentials): Promise<TestResult> {
      const url = (creds.webhookUrl || '').trim();
      if (!isDiscordWebhookUrl(url)) return { ok: false, field: 'webhookUrl', error: 'Paste the full webhook URL (https://discord.com/api/webhooks/…).' };
      try {
        const hook = await requestJson<{ name?: string; guild_id?: string; channel_id?: string }>(http, url, { method: 'GET' }, 'Discord webhook check');
        return { ok: true, label: hook.name || 'Discord webhook', config: { ...(hook.guild_id ? { guildId: hook.guild_id } : {}), ...(hook.channel_id ? { channelId: hook.channel_id } : {}) } };
      } catch (e: any) {
        return { ok: false, field: 'webhookUrl', error: e instanceof PlatformError && !e.retryable ? 'Discord says this webhook does not exist (deleted or mistyped).' : e.message };
      }
    },

    async publish(input: PublishInput, creds: Credentials, config: PublicConfig): Promise<PublishResult> {
      const url = (creds.webhookUrl || '').trim();
      if (!isDiscordWebhookUrl(url)) throw new PlatformError('The saved Discord webhook URL is not valid. Reconnect Discord.');
      const endpoint = `${url}?wait=true`;
      const mediaPath = input.mediaType === 'VIDEO' ? input.videoPath : input.mediaType === 'IMAGE' ? input.imagePath : undefined;
      let message: { id: string; channel_id?: string };
      if (mediaPath) {
        const form = new FormData();
        form.append('payload_json', JSON.stringify({ content: input.text || '' }));
        const paths = input.mediaType === 'IMAGE' && input.imagePaths?.length ? input.imagePaths : [mediaPath];
        for (const [i, filePath] of paths.entries()) {
          const file = await fileBlob(filePath);
          form.append(`files[${i}]`, file.blob, file.name);
        }
        message = await requestJson(http, endpoint, { method: 'POST', body: form }, 'Discord post', { safeToRetry: false });
      } else {
        message = await requestJson(http, endpoint, jsonInit('POST', { content: input.text }), 'Discord post', { safeToRetry: false });
      }
      const channelId = message.channel_id || config.channelId;
      const link = config.guildId && channelId ? `https://discord.com/channels/${config.guildId}/${channelId}/${message.id}` : null;
      return { externalId: message.id, url: link };
    },
  };
}
