import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => {
  const m = () => vi.fn();
  return {
    user: { findUnique: m(), findMany: m(), update: m() },
    campaign: { findUnique: m(), findMany: m(), findUniqueOrThrow: m(), update: m(), updateMany: m() },
    campaignProspect: { groupBy: m(), count: m() },
    connectionRequest: { groupBy: m() },
    linkedInAccount: { findMany: m(), findUnique: m(), findFirst: m() },
    outreachEvent: { findMany: m() },
    workerHeartbeat: { findUnique: m() },
    job: { groupBy: m() },
    scheduledPost: { findMany: m() },
    platformAccessRequest: { findMany: m() },
    adminActivity: { findMany: m(), create: m() },
    accountChatAutomation: { updateMany: m() },
    crmLead: { findMany: m(), groupBy: m() },
    $transaction: m(),
    $queryRaw: m()
  };
});
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/inviteBudget', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/inviteBudget')>()),
  inviteActivity: async () => ({ today: 0, week: 0, firstSentAt: new Date('2020-01-01'), sampleSent: 0, sampleAccepted: 0 }),
  userInviteBlocked: async () => null,
}));
vi.mock('../queue/queue', () => ({ queueJob: vi.fn() }));
const redis = vi.hoisted(() => ({ ok: true }));
vi.mock('../queue/connection', () => ({
  createSecretRedisConnection: () => ({
    on: vi.fn(),
    connect: vi.fn(async () => { if (!redis.ok) throw new Error('ECONNREFUSED'); }),
    ping: vi.fn(async () => 'PONG'),
    disconnect: vi.fn()
  }),
  createRedisConnection: vi.fn(),
  QUEUE_NAME: 'automation-jobs'
}));

import adminRouter from '../routes/admin';
import adminUsersRouter from '../routes/adminUsers';
import { JWT_SECRET } from '../routes/auth';
import { csvCell, activityCsv } from '../services/admin/activity';
import { sortAttentionItems } from '../services/admin/attention';

type Result = { status: number; body: any; headers: Record<string, string> };

function call(router: any, method: string, path: string, req: { params?: any; query?: any; body?: any } = {}) {
  const layer = router.stack.find((item: any) => item.route?.path === path && item.route.methods[method.toLowerCase()]);
  if (!layer) throw new Error(`No route ${method} ${path}`);
  const handlers = layer.route.stack.map((s: any) => s.handle);
  return new Promise<Result>((resolve, reject) => {
    const result: Result = { status: 200, body: undefined, headers: {} };
    const res = {
      status(value: number) { result.status = value; return this; },
      json(value: unknown) { result.body = JSON.parse(JSON.stringify(value)); resolve(result); return this; },
      send(value: unknown) { result.body = value; resolve(result); return this; },
      setHeader(name: string, value: string) { result.headers[name.toLowerCase()] = value; }
    };
    const fullReq = { userId: 'admin-a', params: {}, query: {}, body: {}, ip: '127.0.0.1', headers: {}, ...req };
    let index = 0;
    const next = (error?: unknown) => {
      if (error) return reject(error);
      const handler = handlers[index++];
      Promise.resolve(handler(fullReq, res, next)).catch(reject);
    };
    next();
  });
}

function dispatch(router: any, method: string, url: string, token?: string) {
  return new Promise<{ status: number }>(resolve => {
    const req = { method, url, originalUrl: url, headers: token ? { authorization: `Bearer ${token}` } : {}, query: {}, cookies: {}, body: {} } as any;
    const result = { status: 200 };
    const res = {
      status(value: number) { result.status = value; return this; },
      json() { resolve(result); return this; },
      send() { resolve(result); return this; },
      setHeader() { /* ignored */ }
    } as any;
    router.handle(req, res, () => resolve({ status: 404 }));
  });
}

const NEW_ROUTES: Array<[any, string, string]> = [
  [adminRouter, 'GET', '/attention'],
  [adminRouter, 'POST', '/emergency-stop'],
  [adminRouter, 'POST', '/campaigns/bulk-status'],
  [adminRouter, 'GET', '/settings/status'],
  [adminRouter, 'GET', '/search'],
  [adminRouter, 'GET', '/activity/export'],
  [adminUsersRouter, 'PATCH', '/customer-a']
];

const SECRET_VALUES = {
  JWT_SECRET: 'jwt-secret-value-that-is-long-enough-1234567890',
  GEMINI_API_KEY: 'gemini-secret-value-xyz',
  LINKEDIN_CLIENT_SECRET: 'linkedin-client-secret-value',
  LINKEDIN_CLIENT_ID: 'linkedin-client-id-value',
  LINKEDIN_COOKIE_IMPORT_KEY: Buffer.alloc(32, 7).toString('base64')
};

function restoreEnv(saved: NodeJS.ProcessEnv) {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
}

function resetMocks() {
  vi.clearAllMocks();
  process.env.ADMIN_EMAILS = 'admin@example.test';
  db.user.findUnique.mockImplementation(async ({ where }: any) => {
    if (where.id === 'admin-a') return { id: 'admin-a', email: 'admin@example.test' };
    if (where.id === 'customer-a') return { id: 'customer-a', email: 'customer@example.test', name: 'Customer', disabledAt: null, linkedInAccounts: [] };
    return null;
  });
  for (const model of Object.values(db) as any[]) {
    if (typeof model !== 'object') continue;
    for (const key of ['findMany', 'groupBy']) model[key]?.mockResolvedValue([]);
  }
  db.workerHeartbeat.findUnique.mockResolvedValue({ id: 'queue-worker', startedAt: new Date(), updatedAt: new Date() });
  db.adminActivity.create.mockResolvedValue({});
  db.$transaction.mockImplementation(async (cb: any) => cb(db));
  db.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
  redis.ok = true;
}

describe('admin console: authentication', () => {
  beforeEach(resetMocks);

  it('rejects unauthenticated and non-admin callers on every new endpoint', async () => {
    const customer = jwt.sign({ userId: 'customer-a' }, JWT_SECRET);
    db.user.findUnique.mockImplementation(async () => ({ email: 'customer@example.test', sessionVersion: 0, disabledAt: null }));
    for (const [router, method, url] of NEW_ROUTES) {
      expect((await dispatch(router, method, url)).status, `${method} ${url} anonymous`).toBe(401);
      expect((await dispatch(router, method, url, customer)).status, `${method} ${url} customer`).toBe(403);
    }
  });

  it('applies the admin-mutation rate limiter to every new mutating endpoint', () => {
    for (const [router, method, path] of [[adminRouter, 'post', '/emergency-stop'], [adminRouter, 'post', '/campaigns/bulk-status'], [adminUsersRouter, 'patch', '/:userId']] as const) {
      const layer = (router as any).stack.find((item: any) => item.route?.path === path && item.route.methods[method]);
      expect(layer.route.stack.length, path).toBe(2);
    }
  });
});

describe('GET /attention', () => {
  beforeEach(resetMocks);

  it('returns an empty, well-formed report when nothing needs attention', async () => {
    const result = await call(adminRouter, 'GET', '/attention');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ generatedAt: expect.any(String), counts: { critical: 0, warning: 0, info: 0 }, items: [] });
  });

  it('shows who is waiting to connect Facebook', async () => {
    db.platformAccessRequest.findMany.mockResolvedValue([{ id: 'r1', platform: 'FACEBOOK', userId: 'u1', requestedAt: new Date(), user: { name: 'Roshan', email: 'r@example.test' } }]);
    const { body } = await call(adminRouter, 'GET', '/attention');
    expect(body.items).toEqual([expect.objectContaining({ kind: 'CONNECT_REQUEST', title: 'Roshan wants to connect Facebook', action: expect.objectContaining({ type: 'OPEN_PLATFORMS' }) })]);
    expect(db.platformAccessRequest.findMany.mock.calls[0][0].where).toMatchObject({ status: 'PENDING' });
  });

  it('groups sources into stable items sorted by severity then recency', async () => {
    const now = Date.now();
    db.campaignProspect.groupBy
      .mockResolvedValueOnce([{ campaignId: 'c1', _count: { _all: 2 }, _max: { updatedAt: new Date(now - 60_000) } }])
      .mockResolvedValueOnce([{ campaignId: 'c2', _count: { _all: 1 }, _max: { updatedAt: new Date(now - 10_000) } }]);
    db.connectionRequest.groupBy.mockResolvedValue([{ userId: 'u1', _count: { _all: 3 }, _max: { createdAt: new Date(now - 5_000) } }]);
    db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Una', email: 'una@example.test' }]);
    db.linkedInAccount.findMany.mockImplementation(async (args: any) => args.where?.status === 'DISCONNECTED' ? [
      { id: 'a1', name: 'Busy', userId: 'u1', updatedAt: new Date(now - 1_000), campaigns: [{ id: 'c1' }], chatAutomation: { enabled: false } },
      { id: 'a2', name: 'Idle', userId: 'u1', updatedAt: new Date(now - 1_000), campaigns: [], chatAutomation: null }
    ] : []);
    db.campaign.findMany.mockImplementation(async (args: any) => args.where?.id ? [
      { id: 'c1', name: 'Alpha', userId: 'u1', accountId: 'a1', linkedInAccount: { name: 'Busy' } },
      { id: 'c2', name: 'Beta', userId: 'u1', accountId: 'a1', linkedInAccount: { name: 'Busy' } }
    ] : []);
    db.workerHeartbeat.findUnique.mockResolvedValue(null);
    db.job.groupBy.mockResolvedValue([{ type: 'SEND_REPLY', _count: { _all: 4 }, _max: { updatedAt: new Date(now - 2_000) } }]);
    db.scheduledPost.findMany.mockResolvedValue([
      { id: 'p1', title: 'Launch', userId: 'u1', linkedInAccountId: 'a1', reviewStatus: 'APPROVED', lastError: 'GET https://x.test/?access_token=SECRETTOKEN failed', updatedAt: new Date(now - 3_000), linkedInAccount: { name: 'Busy', status: 'CONNECTED' } },
      { id: 'p2', title: 'Legacy', userId: 'u1', linkedInAccountId: null, reviewStatus: 'APPROVED', lastError: null, updatedAt: new Date(now - 4_000), linkedInAccount: null }
    ]);

    const { status, body } = await call(adminRouter, 'GET', '/attention');
    expect(status).toBe(200);
    const byId = Object.fromEntries(body.items.map((item: any) => [item.id, item]));
    expect(byId['invite-review:c1']).toMatchObject({ kind: 'INVITE_REVIEW', severity: 'critical', count: 2, campaignName: 'Alpha', accountId: 'a1', action: { type: 'OPEN_CAMPAIGN_REVIEW', targetId: 'c1' } });
    expect(byId['followup-review:c2']).toMatchObject({ kind: 'FOLLOWUP_REVIEW', severity: 'warning', count: 1 });
    expect(byId['connection-review:u1']).toMatchObject({ kind: 'CONNECTION_REVIEW', severity: 'warning', userId: 'u1', action: { type: 'OPEN_USERS', targetId: 'u1' } });
    expect(byId['account-disconnected:a1']).toMatchObject({ severity: 'critical', action: { type: 'OPEN_ACCOUNT', targetId: 'a1' } });
    expect(byId['account-disconnected:a2']).toMatchObject({ severity: 'info' });
    expect(byId['worker:queue-worker']).toMatchObject({ kind: 'WORKER_STALE', severity: 'critical', action: { type: 'OPEN_HEALTH' } });
    expect(byId['job-failed:SEND_REPLY']).toMatchObject({ kind: 'JOB_FAILED', count: 4 });
    expect(byId['post-failed:p1'].action).toEqual({ type: 'RETRY_POST', targetId: 'p1', label: expect.any(String) });
    expect(byId['post-failed:p2'].action.type).toBe('OPEN_ACCOUNT');
    expect(JSON.stringify(body)).not.toContain('SECRETTOKEN');
    expect(body.counts).toEqual({ critical: 3, warning: 5, info: 1 });
    const ranks = body.items.map((item: any) => ({ critical: 0, warning: 1, info: 2 } as any)[item.severity]);
    expect(ranks).toEqual([...ranks].sort());
  });

  it('flags runner safety pauses and restriction signals but not manual pauses', async () => {
    const now = Date.now();
    db.campaign.findMany.mockImplementation(async (args: any) => args.where?.status === 'PAUSED' ? [
      { id: 'auto', name: 'Auto', userId: 'u1', accountId: 'a1', updatedAt: new Date(now - 60_000) },
      { id: 'manual', name: 'Manual', userId: 'u1', accountId: 'a1', updatedAt: new Date(now - 60_000) }
    ] : []);
    db.outreachEvent.findMany.mockImplementation(async (args: any) => {
      if (args.where?.campaignId) return [
        { campaignId: 'auto', message: 'Execution paused after three consecutive browser or network failures.', timestamp: new Date(now - 59_000) },
        { campaignId: 'manual', message: 'Execution paused — LinkedIn session logged out.', timestamp: new Date(now - 120_000) }
      ];
      return [{ campaignId: 'auto', message: 'Weekly invitation limit indicator detected.', timestamp: new Date(now - 1_000), campaign: { accountId: 'a1', userId: 'u1', linkedInAccount: { name: 'Busy', status: 'CONNECTED' } } }];
    });
    db.adminActivity.findMany.mockResolvedValue([{ campaignId: 'manual', createdAt: new Date(now - 60_000) }]);
    db.linkedInAccount.findMany.mockImplementation(async (args: any) => args.where?.id ? [{ id: 'a1', name: 'Busy' }] : []);
    const { body } = await call(adminRouter, 'GET', '/attention');
    const ids = body.items.map((item: any) => item.id);
    expect(ids).toContain('safety-pause:auto');
    expect(ids).not.toContain('safety-pause:manual');
    expect(ids).toContain('account-restricted:a1');
  });

  it('sorts critical before warning before info, newest first', () => {
    const item = (id: string, severity: any, createdAt: string) => ({ id, severity, createdAt } as any);
    expect(sortAttentionItems([item('a', 'info', '2026-01-03'), item('b', 'critical', '2026-01-01'), item('c', 'critical', '2026-01-02'), item('d', 'warning', '2026-01-05')]).map(i => i.id))
      .toEqual(['c', 'b', 'd', 'a']);
  });
});

describe('POST /emergency-stop', () => {
  beforeEach(resetMocks);

  it('validates confirm and reason', async () => {
    for (const body of [{}, { confirm: 'stop', reason: 'valid reason' }, { confirm: 'STOP' }, { confirm: 'STOP', reason: 'no' }, { confirm: 'STOP', reason: 'x'.repeat(301) }]) {
      expect((await call(adminRouter, 'POST', '/emergency-stop', { body })).status).toBe(400);
    }
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it('pauses running/waiting campaigns, disables chat automation, and audits the reason', async () => {
    db.campaign.updateMany.mockResolvedValue({ count: 4 });
    db.accountChatAutomation.updateMany.mockResolvedValue({ count: 2 });
    const result = await call(adminRouter, 'POST', '/emergency-stop', { body: { confirm: 'STOP', reason: '  Suspicious sign-outs  ' } });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ pausedCampaigns: 4, disabledChatAutomation: 2, stoppedAt: expect.any(String) });
    expect(db.campaign.updateMany).toHaveBeenCalledWith({ where: { status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
    expect(db.accountChatAutomation.updateMany).toHaveBeenCalledWith({ where: { enabled: true }, data: { enabled: false } });
    const audit = db.adminActivity.create.mock.calls[0][0].data;
    expect(audit.type).toBe('EMERGENCY_STOP');
    expect(JSON.parse(audit.metadata)).toMatchObject({ actorId: 'admin-a', reason: 'Suspicious sign-outs', pausedCampaigns: 4 });
  });
});

describe('POST /campaigns/bulk-status', () => {
  beforeEach(resetMocks);

  it('validates the id list and status', async () => {
    for (const body of [{ status: 'PAUSED' }, { campaignIds: [], status: 'PAUSED' }, { campaignIds: Array.from({ length: 101 }, (_, i) => `c${i}`), status: 'PAUSED' }, { campaignIds: ['c1'], status: 'COMPLETED' }, { campaignIds: [5], status: 'PAUSED' }]) {
      expect((await call(adminRouter, 'POST', '/campaigns/bulk-status', { body })).status).toBe(400);
    }
  });

  it('applies the single-campaign safety checks per id with partial success', async () => {
    const campaigns: Record<string, any> = {
      ok: { id: 'ok', name: 'Ok', status: 'PAUSED', accountId: 'a1', userId: 'u1', linkedInAccount: { status: 'CONNECTED', companyWorkspaceActive: false } },
      signedOut: { id: 'signedOut', name: 'Signed out', status: 'PAUSED', accountId: 'a2', userId: 'u1', linkedInAccount: { status: 'DISCONNECTED', companyWorkspaceActive: false } },
      done: { id: 'done', name: 'Done', status: 'COMPLETED', accountId: 'a1', userId: 'u1', linkedInAccount: { status: 'CONNECTED', companyWorkspaceActive: false } }
    };
    db.campaign.findUnique.mockImplementation(async ({ where }: any) => campaigns[where.id] || null);
    db.linkedInAccount.findUnique.mockResolvedValue({ id: 'a1', status: 'CONNECTED', timezone: 'UTC', dailyLimit: 15 });
    db.linkedInAccount.findFirst.mockResolvedValue({ id: 'a1' });
    db.campaignProspect.count.mockResolvedValue(0);
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
    db.campaign.findUniqueOrThrow.mockResolvedValue({ id: 'ok', status: 'RUNNING' });

    const result = await call(adminRouter, 'POST', '/campaigns/bulk-status', { body: { campaignIds: ['ok', 'signedOut', 'done', 'missing'], status: 'RUNNING' } });
    expect(result.status).toBe(200);
    expect(result.body.results).toEqual([
      { campaignId: 'ok', ok: true, status: 'RUNNING' },
      { campaignId: 'signedOut', ok: false, error: expect.stringContaining('signed-in') },
      { campaignId: 'done', ok: false, error: expect.stringContaining('cannot be started') },
      { campaignId: 'missing', ok: false, error: 'Campaign not found.' }
    ]);
    expect(db.adminActivity.create).toHaveBeenCalledTimes(1);
    expect(db.adminActivity.create.mock.calls[0][0].data).toMatchObject({ campaignId: 'ok', type: 'CAMPAIGN_STARTED' });
  });

  it('blocks starting while an invitation on the account needs review', async () => {
    db.campaign.findUnique.mockResolvedValue({ id: 'c1', name: 'C', status: 'PAUSED', accountId: 'a1', userId: 'u1', linkedInAccount: { status: 'CONNECTED', companyWorkspaceActive: false } });
    db.linkedInAccount.findUnique.mockResolvedValue({ id: 'a1', status: 'CONNECTED', timezone: 'UTC', dailyLimit: 15 });
    db.linkedInAccount.findFirst.mockResolvedValue({ id: 'a1' });
    db.campaignProspect.count.mockResolvedValue(1);
    const result = await call(adminRouter, 'POST', '/campaigns/bulk-status', { body: { campaignIds: ['c1'], status: 'RUNNING' } });
    expect(result.body.results[0]).toMatchObject({ ok: false, error: expect.stringContaining('needs review') });
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });
});

describe('GET /settings/status', () => {
  beforeEach(resetMocks);

  it('reports booleans and numbers only, never secret values', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, SECRET_VALUES, { AI_RATE_LIMIT_PER_15M: '12', ADMIN_EMAILS: 'admin@example.test, other@example.test' });
    try {
      const result = await call(adminRouter, 'GET', '/settings/status');
      expect(result.status).toBe(200);
      expect(result.body.adminEmailCount).toBe(2);
      expect(typeof result.body.nodeEnv).toBe('string');
      const checks = Object.fromEntries(result.body.checks.map((check: any) => [check.key, check]));
      for (const key of ['jwt_secret', 'cookie_import_key', 'gemini_api_key', 'ai_rate_limits', 'trust_proxy', 'frontend_origin', 'linkedin_oauth', 'proxy', 'proxy_auth', 'redis', 'database', 'worker', 'notifications']) {
        expect(checks[key], key).toMatchObject({ label: expect.any(String), ok: expect.any(Boolean), severity: expect.stringMatching(/^(critical|warning|info)$/), detail: expect.any(String) });
      }
      expect(checks.jwt_secret.ok).toBe(true);
      expect(checks.cookie_import_key.ok).toBe(true);
      expect(checks.linkedin_oauth.ok).toBe(true);
      expect(checks.ai_rate_limits.detail).toContain('12');
      expect(checks.redis.ok).toBe(true);
      expect(checks.database.ok).toBe(true);
      expect(checks.notifications.ok).toBe(false);
      const text = JSON.stringify(result.body);
      for (const secret of Object.values(SECRET_VALUES)) expect(text).not.toContain(secret);
    } finally {
      restoreEnv(saved);
    }
  });

  it('flags the default JWT secret and unreachable dependencies', async () => {
    const saved = { ...process.env };
    delete process.env.JWT_SECRET;
    redis.ok = false;
    db.$queryRaw.mockRejectedValue(new Error('down'));
    db.workerHeartbeat.findUnique.mockResolvedValue(null);
    try {
      const { body } = await call(adminRouter, 'GET', '/settings/status');
      const checks = Object.fromEntries(body.checks.map((check: any) => [check.key, check]));
      expect(checks.jwt_secret).toMatchObject({ ok: false, severity: 'critical', fix: expect.any(String) });
      expect(checks.redis.ok).toBe(false);
      expect(checks.database.ok).toBe(false);
      expect(checks.worker.ok).toBe(false);
      expect(JSON.stringify(body)).not.toContain('super-secret');
    } finally {
      restoreEnv(saved);
    }
  });
});

describe('GET /search', () => {
  beforeEach(resetMocks);

  it('requires 2 to 100 characters', async () => {
    for (const q of [undefined, '', 'a', ' a ', 'x'.repeat(101)]) {
      expect((await call(adminRouter, 'GET', '/search', { query: { q } })).status).toBe(400);
    }
  });

  it('returns capped, credential-free result groups', async () => {
    db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Asha', email: 'asha@example.test' }]);
    db.linkedInAccount.findMany.mockResolvedValue([{ id: 'a1', name: 'Asha LI', username: 'asha@li.test', status: 'CONNECTED' }]);
    db.campaign.findMany.mockResolvedValue([{ id: 'c1', name: 'Asha Q4', status: 'PAUSED', linkedInAccount: null }]);
    db.crmLead.findMany.mockResolvedValue([{ id: 'l1', fullName: null, firstName: 'Asha', lastName: 'K', company: 'Acme', linkedinUrl: 'https://www.linkedin.com/in/asha' }]);
    const { status, body } = await call(adminRouter, 'GET', '/search', { query: { q: 'asha' } });
    expect(status).toBe(200);
    expect(body).toEqual({
      users: [{ id: 'u1', name: 'Asha', email: 'asha@example.test' }],
      accounts: [{ id: 'a1', name: 'Asha LI', username: 'asha@li.test', status: 'CONNECTED' }],
      campaigns: [{ id: 'c1', name: 'Asha Q4', status: 'PAUSED', accountName: null }],
      leads: [{ id: 'l1', fullName: 'Asha K', company: 'Acme', linkedinUrl: 'https://www.linkedin.com/in/asha' }]
    });
    for (const call of [db.user.findMany, db.linkedInAccount.findMany, db.campaign.findMany, db.crmLead.findMany]) {
      expect(call.mock.calls[0][0].take).toBe(5);
      expect(JSON.stringify(call.mock.calls[0][0].where)).toContain('"mode":"insensitive"');
      expect(JSON.stringify(call.mock.calls[0][0].select)).not.toMatch(/password|cookiesJson|linkedinAccessToken/);
    }
  });
});

describe('PATCH /api/admin/users/:userId and GET /api/admin/users', () => {
  beforeEach(resetMocks);
  const row = { id: 'customer-a', email: 'customer@example.test', name: 'New Name', disabledAt: null, createdAt: new Date('2026-01-01'), timezone: 'Asia/Kolkata', lastLoginAt: null, _count: { linkedInAccounts: 1, campaigns: 2, prospects: 3, scheduledPosts: 0, connectionRequests: 5 } };

  it('validates name and timezone', async () => {
    for (const body of [{}, { name: '' }, { name: 'x'.repeat(121) }, { timezone: 'Mars/Olympus' }, { timezone: 5 }]) {
      expect((await call(adminUsersRouter, 'PATCH', '/:userId', { params: { userId: 'customer-a' }, body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('updates the profile, audits it, and returns the list shape with timezone', async () => {
    db.user.update.mockResolvedValue(row);
    const result = await call(adminUsersRouter, 'PATCH', '/:userId', { params: { userId: 'customer-a' }, body: { name: ' New Name ', timezone: 'Asia/Kolkata' } });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ id: 'customer-a', email: 'customer@example.test', name: 'New Name', disabledAt: null, createdAt: '2026-01-01T00:00:00.000Z', timezone: 'Asia/Kolkata', lastLoginAt: null, isAdmin: false, accounts: 1, campaigns: 2, prospects: 3, posts: 0, connections: 5, leads: 0 });
    expect(db.user.update.mock.calls[0][0].data).toEqual({ name: 'New Name', timezone: 'Asia/Kolkata' });
    expect(db.adminActivity.create.mock.calls[0][0].data).toMatchObject({ type: 'USER_UPDATED' });
    expect(JSON.stringify(result.body)).not.toMatch(/password/i);
  });

  it('clears the timezone with null and refuses to edit administrators', async () => {
    db.user.update.mockResolvedValue({ ...row, timezone: null });
    const cleared = await call(adminUsersRouter, 'PATCH', '/:userId', { params: { userId: 'customer-a' }, body: { timezone: null } });
    expect(cleared.status).toBe(200);
    expect(db.user.update.mock.calls[0][0].data).toEqual({ timezone: null });
    expect((await call(adminUsersRouter, 'PATCH', '/:userId', { params: { userId: 'admin-a' }, body: { name: 'Me' } })).status).toBe(403);
    expect((await call(adminUsersRouter, 'PATCH', '/:userId', { params: { userId: 'nobody' }, body: { name: 'Me' } })).status).toBe(404);
  });

  it('lists users with timezone and an optional name/email filter', async () => {
    db.user.findMany.mockResolvedValue([row]);
    db.crmLead.groupBy.mockResolvedValue([{ ownerUserId: 'customer-a', _count: { _all: 4 } }]);
    const all = await call(adminUsersRouter, 'GET', '/');
    expect(all.body[0]).toMatchObject({ timezone: 'Asia/Kolkata', accounts: 1, campaigns: 2, prospects: 3, connections: 5, leads: 4 });
    expect(db.user.findMany.mock.calls[0][0].where).toBeUndefined();
    await call(adminUsersRouter, 'GET', '/', { query: { q: 'cust' } });
    expect(db.user.findMany.mock.calls[1][0].where).toEqual({ OR: [{ name: { contains: 'cust', mode: 'insensitive' } }, { email: { contains: 'cust', mode: 'insensitive' } }] });
  });
});

describe('activity filters and CSV export', () => {
  beforeEach(resetMocks);

  it('names the people behind an event, and survives missing users or bad metadata', async () => {
    const row = { type: 'IMPERSONATION_STARTED', message: 'm', createdAt: new Date('2026-12-01T10:00:00Z'), accountId: null, campaignId: null, leadId: null };
    db.adminActivity.findMany.mockResolvedValue([
      { ...row, id: '1', metadata: JSON.stringify({ actorId: 'u1', targetUserId: 'u2' }) },
      { ...row, id: '2', metadata: JSON.stringify({ actorId: 'u1', targetUserId: 'deleted' }) },
      { ...row, id: '3', metadata: 'not json' },
      { ...row, id: '4', metadata: null }
    ]);
    db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Asha', email: 'asha@example.com' }, { id: 'u2', name: 'Ben', email: 'ben@example.com' }]);
    const result = await call(adminRouter, 'GET', '/activity');
    expect(db.user.findMany).toHaveBeenCalledWith({ where: { id: { in: ['u1', 'u2', 'deleted'] } }, select: { id: true, name: true, email: true } });
    expect(result.body.map((item: any) => [item.actor?.name ?? null, item.target?.name ?? null])).toEqual([['Asha', 'Ben'], ['Asha', null], [null, null], [null, null]]);
  });

  it('keeps the default activity query unchanged and applies optional filters', async () => {
    await call(adminRouter, 'GET', '/activity');
    expect(db.adminActivity.findMany.mock.calls[0][0]).toEqual({ where: {}, orderBy: { createdAt: 'desc' }, take: 150 });
    await call(adminRouter, 'GET', '/activity', { query: { type: 'emergency_stop', from: '2026-11-01', to: '2026-11-30', limit: '50' } });
    expect(db.adminActivity.findMany.mock.calls[1][0]).toEqual({
      where: { type: 'EMERGENCY_STOP', createdAt: { gte: new Date('2026-11-01T00:00:00Z'), lt: new Date('2026-12-01T00:00:00Z') } },
      orderBy: { createdAt: 'desc' }, take: 50
    });
    expect((await call(adminRouter, 'GET', '/activity', { query: { from: '2026-13-01' } })).status).toBe(400);
    expect((await call(adminRouter, 'GET', '/activity', { query: { from: '2026-11-02', to: '2026-11-01' } })).status).toBe(400);
  });

  it('exports an escaped CSV attachment', async () => {
    db.adminActivity.findMany.mockResolvedValue([{ id: '1', type: 'NOTE', message: '=HYPERLINK("http://evil")', createdAt: new Date('2026-11-05T10:00:00Z'), accountId: 'a1', campaignId: null, leadId: null, metadata: null }]);
    db.outreachEvent.findMany.mockResolvedValue([{ id: '2', type: 'INVITE_SENT', message: 'Sent, "hello"\nline', timestamp: new Date('2026-11-06T10:00:00Z'), campaignId: 'c1', prospectId: 'p1', campaign: { id: 'c1', name: '+Campaign', accountId: 'a1', linkedInAccount: { name: 'Acct' } } }]);
    db.linkedInAccount.findMany.mockResolvedValue([{ id: 'a1', name: 'Acct' }]);
    const result = await call(adminRouter, 'GET', '/activity/export', { query: { from: '2026-11-01', to: '2026-11-30' } });
    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toContain('text/csv');
    expect(result.headers['content-disposition']).toBe('attachment; filename="activity-2026-11-01-2026-11-30.csv"');
    const lines = String(result.body).split('\r\n');
    expect(lines[0]).toBe('time,type,account,campaign,message');
    expect(lines[1]).toBe('2026-11-06T10:00:00.000Z,INVITE_SENT,Acct,\'+Campaign,"Sent, ""hello""\nline"');
    expect(lines[2]).toBe('2026-11-05T10:00:00.000Z,NOTE,Acct,,"\'=HYPERLINK(""http://evil"")"');
    expect(db.adminActivity.findMany.mock.calls[0][0].take).toBe(50_000);
  });

  it('defaults to the last 30 days and rejects bad dates', async () => {
    const result = await call(adminRouter, 'GET', '/activity/export');
    expect(result.status).toBe(200);
    const range = db.adminActivity.findMany.mock.calls[0][0].where.createdAt;
    expect((range.lt.getTime() - range.gte.getTime()) / 86_400_000).toBe(30);
    expect(result.headers['content-disposition']).toMatch(/^attachment; filename="activity-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect((await call(adminRouter, 'GET', '/activity/export', { query: { from: 'yesterday' } })).status).toBe(400);
  });

  it('neutralises every formula prefix', () => {
    for (const prefix of ['=', '+', '-', '@', '\t', '\r']) expect(csvCell(`${prefix}x`).replace(/^"/, '').startsWith(`'${prefix}`)).toBe(true);
    expect(csvCell(null)).toBe('');
    expect(activityCsv([])).toBe('time,type,account,campaign,message\r\n');
  });
});

