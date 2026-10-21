import { afterEach, describe, expect, it } from 'vitest';
import { validateN8nWebhookUrl } from '../services/n8nWebhookSafety';

const original = process.env.N8N_WEBHOOK_ALLOWED_HOSTS;
afterEach(() => {
  if (original === undefined) delete process.env.N8N_WEBHOOK_ALLOWED_HOSTS;
  else process.env.N8N_WEBHOOK_ALLOWED_HOSTS = original;
});

describe('n8n webhook destinations', () => {
  it('allows only configured HTTPS hosts', () => {
    process.env.N8N_WEBHOOK_ALLOWED_HOSTS = 'hooks.example.test';
    expect(validateN8nWebhookUrl('https://hooks.example.test/webhook/id')).toBe('https://hooks.example.test/webhook/id');
    for (const url of [
      'http://hooks.example.test/webhook',
      'https://hooks.example.test.evil.test/webhook',
      'https://hooks.example.test:8443/webhook',
      'https://localhost/webhook',
      'https://user:pass@hooks.example.test/webhook'
    ]) expect(() => validateN8nWebhookUrl(url)).toThrow();
  });

  it('fails closed when no allowlist is configured', () => {
    delete process.env.N8N_WEBHOOK_ALLOWED_HOSTS;
    expect(() => validateN8nWebhookUrl('https://hooks.example.test/webhook')).toThrow();
  });

  it('permits a nonstandard port only when it is explicitly listed', () => {
    process.env.N8N_WEBHOOK_ALLOWED_HOSTS = 'hooks.example.test:8443';
    expect(validateN8nWebhookUrl('https://hooks.example.test:8443/webhook')).toBe('https://hooks.example.test:8443/webhook');
  });
});
