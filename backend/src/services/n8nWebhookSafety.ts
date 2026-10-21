export function validateN8nWebhookUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Invalid n8n webhook URL.');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid n8n webhook URL.'); }
  const allowed = (process.env.N8N_WEBHOOK_ALLOWED_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
  if (url.protocol !== 'https:' || url.username || url.password || !allowed.includes(url.host.toLowerCase())) {
    throw new Error('The n8n webhook must use HTTPS and a host approved by the server administrator.');
  }
  return url.toString();
}
