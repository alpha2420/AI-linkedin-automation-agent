import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(async () => ({ sessionVersion: 0, disabledAt: null })) },
  aIMemory: { findUnique: vi.fn(async () => null) },
  suggestedReply: { findUnique: vi.fn(), findFirst: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => ({ id: 'r1', ...data })), update: vi.fn(async ({ data }: any) => data) },
  commentSuggestion: { findUnique: vi.fn(), update: vi.fn(async ({ data }: any) => data) },
  connectionRequest: { count: vi.fn(async () => 0), create: vi.fn(async ({ data }: any) => data) },
  analyticsLog: { create: vi.fn(async () => ({})) }
}));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/ai/service', () => ({
  suggestInboxReply: vi.fn(async () => ({ category: 'General', replyText: 'hi', meetingIntentDetected: false })),
  generateThreadSummaryAndRecommendation: vi.fn(async () => { throw new Error('secret internal: connection string postgres://x'); }),
  suggestCommentReply: vi.fn(async () => { throw new Error('Gemini API Error (500): internal detail'); })
}));
vi.mock('../services/ai/client', async (importOriginal) => ({ ...(await importOriginal<any>()), callGemini: vi.fn(async () => 'Hi there, would love to connect.') }));
vi.mock('../services/autopilot', () => ({
  getCommentRules: vi.fn(), updateCommentRules: vi.fn(),
  getN8nConfig: vi.fn(async () => { throw new Error('PrismaClientKnownRequestError: column xyz'); }), updateN8nConfig: vi.fn()
}));

import { signSessionToken } from '../routes/auth';
import inboxRouter, { normalizeMessagingThreadUrl } from '../routes/inbox';
import commentRouter from '../routes/comment';
import connectionsRouter from '../routes/connections';
import n8nRouter from '../routes/n8n';
import { isAllowedManualReplyTransition } from '../services/draftStatusTransitions';
import { aiRateLimit, limitBodyStrings } from '../services/aiGuards';
import { __setCounterStoreForTests, CounterStore } from '../services/authRateLimit';
import { globalErrorHandler } from '../services/httpErrors';
import { parseTrustProxy } from '../services/trustProxy';
import { isUpgradeOriginAllowed } from '../services/corsOrigins';
import { resolveMaxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, LONG_OUTPUT_MAX_TOKENS } from '../services/ai/client';

const token = signSessionToken({ id: 'customer-a', sessionVersion: 0 });

function call(router: any, method: string, url: string, body: unknown = {}) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const result = { status: 200, body: undefined as any };
    const res = {
      status(v: number) { result.status = v; return this; },
      json(v: any) { result.body = v; resolve(result); return this; },
      setHeader() { return this; }
    };
    router.handle({ method, url, headers: { authorization: `Bearer ${token}` }, cookies: {}, query: {}, body } as any, res as any, () => resolve({ status: 404, body: undefined }));
  });
}

function memoryStore(): CounterStore {
  const counts = new Map<string, number>();
  return {
    async incr(key) { const n = (counts.get(key) || 0) + 1; counts.set(key, n); return n; },
    async get(key) { return counts.get(key) || 0; },
    async del(key) { counts.delete(key); }
  };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => __setCounterStoreForTests(null));

describe('reply draft status transitions', () => {
  it('whitelists manual transitions', () => {
    expect(isAllowedManualReplyTransition('PENDING', 'APPROVED')).toBe(true);
    expect(isAllowedManualReplyTransition('REJECTED', 'PENDING')).toBe(true);
    expect(isAllowedManualReplyTransition('REPLIED', 'REPLIED')).toBe(true);
    for (const to of ['PENDING', 'APPROVED', 'REJECTED']) {
      expect(isAllowedManualReplyTransition('REPLIED', to)).toBe(false);
      expect(isAllowedManualReplyTransition('PROCESSING', to)).toBe(false);
    }
    expect(isAllowedManualReplyTransition('FAILED', 'APPROVED')).toBe(false);
    expect(isAllowedManualReplyTransition('PENDING', 'REPLIED')).toBe(false);
  });

  it('inbox PATCH refuses to re-arm a REPLIED reply but still allows field edits', async () => {
    db.suggestedReply.findUnique.mockResolvedValue({ id: 'r1', userId: 'customer-a', status: 'REPLIED' });
    expect((await call(inboxRouter, 'PATCH', '/status/r1', { status: 'PENDING' })).status).toBe(409);
    expect((await call(inboxRouter, 'PATCH', '/status/r1', { status: 'APPROVED' })).status).toBe(409);
    expect(db.suggestedReply.update).not.toHaveBeenCalled();
    expect((await call(inboxRouter, 'PATCH', '/status/r1', { conversationStatus: 'CLOSED' })).status).toBe(200);
    db.suggestedReply.findUnique.mockResolvedValue({ id: 'r1', userId: 'customer-a', status: 'PENDING' });
    expect((await call(inboxRouter, 'PATCH', '/status/r1', { status: 'APPROVED' })).status).toBe(200);
  });

  it('comment PATCH rejects arbitrary and system-only statuses and re-arming', async () => {
    db.commentSuggestion.findUnique.mockResolvedValue({ id: 'c1', userId: 'customer-a', status: 'REPLIED' });
    expect((await call(commentRouter, 'PATCH', '/status/c1', { status: 'WHATEVER' })).status).toBe(400);
    expect((await call(commentRouter, 'PATCH', '/status/c1', { status: 'REPLIED' })).status).toBe(400);
    expect((await call(commentRouter, 'PATCH', '/status/c1', { status: 'APPROVED' })).status).toBe(409);
    expect(db.commentSuggestion.update).not.toHaveBeenCalled();
    db.commentSuggestion.findUnique.mockResolvedValue({ id: 'c1', userId: 'customer-a', status: 'PENDING' });
    expect((await call(commentRouter, 'PATCH', '/status/c1', { status: 'APPROVED' })).status).toBe(200);
  });
});

describe('inbox linkedinUrl', () => {
  it('normalizes only LinkedIn messaging-thread URLs', () => {
    expect(normalizeMessagingThreadUrl('https://www.linkedin.com/messaging/thread/2-abc123==/')).toBe('https://www.linkedin.com/messaging/thread/2-abc123==/');
    expect(normalizeMessagingThreadUrl('https://linkedin.com/messaging/thread/2-abc?foo=1#x')).toBe('https://www.linkedin.com/messaging/thread/2-abc/');
    for (const bad of ['https://www.linkedin.com/feed/', 'https://www.linkedin.com/in/someone/', 'http://www.linkedin.com/messaging/thread/2-abc/',
      'https://evil.com/messaging/thread/2-abc/', 'https://www.linkedin.com.evil.com/messaging/thread/x/', 'https://www.linkedin.com/messaging/thread/a/b/',
      'javascript:alert(1)', '', 42, null]) {
      expect(normalizeMessagingThreadUrl(bad)).toBeNull();
    }
  });

  it('stores null for a non-thread URL and the canonical URL for a thread', async () => {
    await call(inboxRouter, 'POST', '/suggest', { senderName: 'Bob', conversationText: 'hello', linkedinUrl: 'https://www.linkedin.com/feed/' });
    expect(db.suggestedReply.create.mock.calls[0][0].data.linkedinUrl).toBeNull();
    await call(inboxRouter, 'POST', '/suggest', { senderName: 'Bob', conversationText: 'hello', linkedinUrl: 'https://www.linkedin.com/messaging/thread/2-xyz?mini=true' });
    expect(db.suggestedReply.create.mock.calls[1][0].data.linkedinUrl).toBe('https://www.linkedin.com/messaging/thread/2-xyz/');
    expect((db.suggestedReply.findFirst.mock.calls as any[])[1][0].where).toEqual({ userId: 'customer-a', linkedinUrl: 'https://www.linkedin.com/messaging/thread/2-xyz/' });
  });

  it('caps conversation text length', async () => {
    const result = await call(inboxRouter, 'POST', '/suggest', { senderName: 'Bob', conversationText: 'x'.repeat(20_001) });
    expect(result.status).toBe(413);
  });
});

describe('internal error text is not leaked', () => {
  it('comment suggest and n8n config return generic messages', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const c = await call(commentRouter, 'POST', '/suggest', { commenterName: 'A', commentText: 'B' });
      expect(c.status).toBe(500);
      expect(JSON.stringify(c.body)).not.toMatch(/Gemini|internal detail/);
      const n = await call(n8nRouter, 'GET', '/config');
      expect(n.status).toBe(500);
      expect(JSON.stringify(n.body)).not.toMatch(/Prisma|column/);
    } finally { spy.mockRestore(); }
  });
});

describe('connections bulk import caps', () => {
  it('rejects more than 200 rows and respects the 24-hour draft cap', async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({ name: `P${i}` }));
    expect((await call(connectionsRouter, 'POST', '/bulk-import', { prospects: rows })).status).toBe(413);

    db.connectionRequest.count.mockResolvedValueOnce(10);
    const over = await call(connectionsRouter, 'POST', '/bulk-import', { prospects: rows.slice(0, 6) });
    expect(over.status).toBe(400);
    expect(over.body.error).toMatch(/5 more people/);
    expect(db.connectionRequest.create).not.toHaveBeenCalled();

    db.connectionRequest.count.mockResolvedValueOnce(10);
    const ok = await call(connectionsRouter, 'POST', '/bulk-import', { prospects: rows.slice(0, 5) });
    expect(ok.status).toBe(201);
    expect(db.connectionRequest.create).toHaveBeenCalledTimes(5);
  });
});

describe('AI guards', () => {
  it('limits AI calls per user and fails closed when the store is down', async () => {
    __setCounterStoreForTests(memoryStore());
    process.env.AI_RATE_LIMIT_PER_15M = '3';
    try {
      const limiter = aiRateLimit();
      const run = (userId: string) => new Promise<number>((resolve) => {
        const res = { status(c: number) { resolve(c); return this; }, json() { return this; }, setHeader() { return this; } };
        limiter({ userId } as any, res as any, () => resolve(200));
      });
      expect([await run('a'), await run('a'), await run('a'), await run('a')]).toEqual([200, 200, 200, 429]);
      expect(await run('b')).toBe(200);
      __setCounterStoreForTests({ incr: async () => { throw new Error('down'); }, get: async () => 0, del: async () => {} });
      expect(await run('a')).toBe(503);
    } finally {
      delete process.env.AI_RATE_LIMIT_PER_15M;
    }
  });

  it('limitBodyStrings rejects non-strings and oversize values', () => {
    const mw = limitBodyStrings({ topic: 5 });
    const run = (body: any) => { let status = 200; mw({ body } as any, { status(c: number) { status = c; return this; }, json() { return this; } } as any, () => {}); return status; };
    expect(run({ topic: 'abc' })).toBe(200);
    expect(run({})).toBe(200);
    expect(run({ topic: 'abcdef' })).toBe(413);
    expect(run({ topic: { $gt: '' } })).toBe(400);
  });

  it('uses a modest default output-token cap with an explicit/long-prompt override', () => {
    expect(resolveMaxOutputTokens('short')).toBe(DEFAULT_MAX_OUTPUT_TOKENS);
    expect(resolveMaxOutputTokens('short', { maxOutputTokens: 1000 })).toBe(1000);
    expect(resolveMaxOutputTokens('short', { maxOutputTokens: 10_000_000 })).toBe(LONG_OUTPUT_MAX_TOKENS);
    expect(resolveMaxOutputTokens('x'.repeat(40_000))).toBe(LONG_OUTPUT_MAX_TOKENS);
  });
});

describe('global error handler and body limits', () => {
  async function post(app: express.Express, body: string) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    try {
      return await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/x', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
          let data = '';
          res.on('data', (c) => { data += c; });
          res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
        });
        req.on('error', reject);
        req.end(body);
      });
    } finally {
      server.close();
    }
  }

  it('returns 400/413 for malformed/oversized JSON without logging the body', async () => {
    const app = express();
    app.use(express.json({ limit: '1kb' }));
    app.post('/x', (_req, res) => res.json({ ok: true }));
    app.use(globalErrorHandler);
    const logs: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...args) => { logs.push(args.join(' ')); });
    const error = vi.spyOn(console, 'error').mockImplementation((...args) => { logs.push(args.join(' ')); });
    try {
      const bad = await post(app, '{"password":"hunter2-secret", oops');
      expect(bad.status).toBe(400);
      expect(bad.body).not.toContain('hunter2');
      const big = await post(app, JSON.stringify({ cookie: 'li_at-secret'.repeat(200) }));
      expect(big.status).toBe(413);
      expect(logs.join('\n')).not.toMatch(/hunter2|li_at-secret/);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('does not echo internal error messages', () => {
    let status = 0; let body: any;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    globalErrorHandler(new Error('ECONNREFUSED 10.0.0.5:5432'), {} as any, { headersSent: false, status(c: number) { status = c; return this; }, json(v: any) { body = v; return this; } } as any, () => {});
    spy.mockRestore();
    expect(status).toBe(500);
    expect(body.error).toBe('Internal server error');
  });
});

describe('proxy and origin configuration', () => {
  it('parses TRUST_PROXY, defaulting to loopback', () => {
    expect(parseTrustProxy(undefined)).toBe('loopback');
    expect(parseTrustProxy('')).toBe('loopback');
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('loopback, 172.16.0.0/12')).toEqual(['loopback', '172.16.0.0/12']);
  });

  it('allows WebSocket upgrades only from allow-listed (or absent) origins', () => {
    const previous = process.env.FRONTEND_ORIGIN;
    process.env.FRONTEND_ORIGIN = 'https://app.example.test';
    try {
      expect(isUpgradeOriginAllowed(undefined)).toBe(true);
      expect(isUpgradeOriginAllowed('https://app.example.test')).toBe(true);
      expect(isUpgradeOriginAllowed('https://app.example.test, https://app.example.test')).toBe(true);
      expect(isUpgradeOriginAllowed('https://evil.example')).toBe(false);
      expect(isUpgradeOriginAllowed('https://app.example.test, https://evil.example')).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.FRONTEND_ORIGIN; else process.env.FRONTEND_ORIGIN = previous;
    }
  });
});
