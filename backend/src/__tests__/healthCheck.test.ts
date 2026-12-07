import { describe, expect, it, vi } from 'vitest';
vi.mock('../db', () => ({ default: {} }));
vi.mock('../services/automation', () => ({ launchBrowser: vi.fn() }));
import { describeTopCard, normalizeProfileUrl, overallStatus } from '../services/linkedin/healthCheck';

describe('LinkedIn health check report', () => {
  it('reads the profile header buttons', () => {
    expect(describeTopCard(['connect', 'more']).status).toBe('ok');
    expect(describeTopCard(['invite asha rao to connect']).detail).toMatch(/Connect/);
    expect(describeTopCard(['message', 'more']).detail).toBe('Found: Message, More.');
    expect(describeTopCard(['pending']).status).toBe('ok');
    expect(describeTopCard(['follow']).status).toBe('warn');
    expect(describeTopCard([]).status).toBe('fail');
    // "500+ connections" is not a Connect button
    expect(describeTopCard(['500+ connections']).status).toBe('fail');
  });

  it('combines statuses, worst first', () => {
    expect(overallStatus([{ status: 'ok' }, { status: 'skipped' }])).toBe('ok');
    expect(overallStatus([{ status: 'ok' }, { status: 'warn' }])).toBe('warn');
    expect(overallStatus([{ status: 'warn' }, { status: 'fail' }])).toBe('fail');
    expect(overallStatus([{ status: 'skipped' }])).toBe('skipped');
  });

  it('accepts only LinkedIn profile links', () => {
    expect(normalizeProfileUrl('https://www.linkedin.com/in/asha-rao?trk=x')).toBe('https://www.linkedin.com/in/asha-rao/');
    expect(normalizeProfileUrl('https://in.linkedin.com/in/asha-rao/')).toBe('https://www.linkedin.com/in/asha-rao/');
    expect(normalizeProfileUrl('https://example.com/in/asha')).toBeNull();
    expect(normalizeProfileUrl('https://www.linkedin.com/company/acme/')).toBeNull();
    expect(normalizeProfileUrl('not a url')).toBeNull();
  });
});
