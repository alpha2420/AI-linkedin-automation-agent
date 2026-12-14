import { initLogger } from './services/logger';
initLogger();

import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import authRouter from './routes/auth';
import memoryRouter from './routes/memory';
import generatorRouter from './routes/generator';
import inboxRouter from './routes/inbox';
import commentRouter from './routes/comment';
import engagementRouter from './routes/engagement';
import schedulerRouter, { initSchedulerCron } from './routes/scheduler';
import analyticsRouter from './routes/analytics';
import linkedinAuthRouter from './routes/linkedinAuth';
import linkedinPublishRouter from './routes/linkedinPublish';
import connectionsRouter from './routes/connections';
import sessionRouter from './routes/session';
import automationRouter from './routes/automation';
import commandRouter from './routes/command';
import n8nRouter from './routes/n8n';
import campaignsRouter from './routes/campaigns';
import prospectsRouter from './routes/prospects';
import adminRouter from './routes/admin';
import adminUsersRouter from './routes/adminUsers';
import teamRouter from './routes/team';
import { pageAccessGuard } from './services/pageAccess';
import uploadsRouter from './routes/uploads';
import platformsRouter from './routes/platforms';
import publicMediaRouter from './routes/publicMedia';
import adminPlatformAppsRouter from './routes/adminPlatformApps';
import adminPlatformAccessRouter from './routes/adminPlatformAccess';
import { startAllEnabledAutopilotLoops } from './services/autopilot';
import { initWebSocketServer } from './services/websocket';
import { getGlobalSystemMetrics } from './services/metrics';
import { getActiveBrowserCount } from './services/automation';
import { getActiveQueueLength } from './services/queueManager';
import { authenticateToken } from './routes/auth';
import { requireAdmin } from './services/adminAccess';
import { startWorkerWatchdog } from './services/workerWatchdog';
import prisma from './db';
import { classifyWorkerHealth } from './services/operationsHealth';
import { matchAllowedOrigin } from './services/corsOrigins';
import { CorsRejectedError, globalErrorHandler } from './services/httpErrors';
import { aiRateLimit, limitBodyStrings } from './services/aiGuards';
import { parseTrustProxy } from './services/trustProxy';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// LiteSpeed talks to this backend over plain HTTP on 127.0.0.1, even when the real client
// connected over HTTPS — without this, req.protocol always reports 'http', which broke the
// LinkedIn OAuth redirect_uri (built from req.protocol) and got rejected as a mismatch.
// Default stays 'loopback' (proxy on the same host). When the API runs in Docker the proxy
// connects from the bridge gateway (e.g. 172.17.0.1), not loopback, so X-Forwarded-For is
// ignored and every client shares the gateway's IP — one shared login-rate-limit bucket. Set
// TRUST_PROXY to the proxy's address/subnet (e.g. "loopback, 172.16.0.0/12"), a hop count
// ("1"), or "false"; see services/trustProxy.ts for accepted values.
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// Strip the /linkedin-api reverse-proxy prefix LiteSpeed forwards as-is (its rewrite rule
// doesn't apply cleanly to proxy contexts), so routes below can stay written as /api/..., /health, etc.
// The prefix is stashed on the request (not just dropped) so anything building an absolute
// public URL later — e.g. the LinkedIn OAuth redirect_uri — can reconstruct the real path.
const PROXY_PREFIX = '/linkedin-api';
app.use((req, _res, next) => {
  if (req.url === PROXY_PREFIX || req.url.startsWith(PROXY_PREFIX + '/')) {
    (req as any).proxyPrefix = PROXY_PREFIX;
    req.url = req.url.slice(PROXY_PREFIX.length) || '/';
  }
  next();
});

// Enable CORS for the frontend client — explicit allow-list, not '*'. This is a hard
// requirement once auth uses cookies (see authCookies.ts): browsers refuse to honor
// Access-Control-Allow-Credentials: true on a response paired with a wildcard origin, and even
// setting that aside, '*' + credentials would let any website ride a logged-in user's session.
// FRONTEND_ORIGIN can be a comma-separated list to support multiple deployed origins. The same
// list guards WebSocket upgrades (services/corsOrigins.ts).
app.use(cors({
  origin(origin, callback) {
    // No Origin header at all (curl, server-to-server, same-origin requests, the n8n
    // integration) — nothing to check against, so allow it; CORS only ever governs
    // browser-enforced cross-origin fetch/XHR, not these callers.
    if (!origin) {
      return callback(null, true);
    }
    // Some reverse-proxy setups (observed behind LiteSpeed in production) forward this as a
    // single comma-joined value (e.g. "https://go4database.in, https://go4database.in"); every
    // piece must still match the allow-list. The cleaned single value (not `true`) is passed so
    // the `cors` package doesn't echo the comma-joined string back, which browsers reject.
    const matched = matchAllowedOrigin(origin);
    if (matched) {
      return callback(null, matched);
    }
    return callback(new CorsRejectedError());
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
}));

app.use(cookieParser());

// Body parsers. The global limit is small: almost every endpoint takes a few KB of JSON, and a
// 50 MB limit let any unauthenticated caller make the server buffer and parse 50 MB per request.
// The few routes that genuinely carry large payloads (base64 PDFs/images, pasted cookie exports,
// lead lists) get a larger parser, mounted AFTER authentication so anonymous callers are refused
// before their body is read. body-parser marks a parsed request, so the global parser below is
// a no-op for those routes.
const GLOBAL_BODY_LIMIT = process.env.JSON_BODY_LIMIT || '256kb';
const LARGE_BODY_ROUTES: Array<{ path: string; limit: string; method?: 'post' | 'put' }> = [
  { path: '/api/scheduler/upload-pdf/preview', limit: '50mb' },
  { path: '/api/scheduler/upload-pdf/confirm', limit: '5mb' },
  { path: '/api/scheduler/upload-image', limit: '12mb' },
  { path: '/api/admin/accounts/:accountId/workspace/publishing/upload-image', limit: '12mb' },
  { path: '/api/admin/accounts/:accountId/workspace/publishing/upload-pdf/preview', limit: '50mb' },
  { path: '/api/admin/accounts/:accountId/workspace/publishing/upload-pdf/confirm', limit: '5mb' },
  { path: '/api/admin/accounts/:accountId/session/cookies', limit: '5mb' },
  { path: '/api/admin/imports', limit: '10mb' },
  { path: '/api/admin/campaigns', limit: '10mb' },
  { path: '/api/linkedin/campaigns', limit: '10mb' },
  { path: '/api/linkedin/connections/bulk-import', limit: '1mb' },
  { path: '/api/memory', limit: '1mb', method: 'put' },
  // Multi-platform posts carry per-platform text overrides.
  { path: '/api/scheduler', limit: '2mb' },
  { path: '/api/scheduler/:id', limit: '2mb', method: 'put' },
  // JSON { base64 } video upload (200 MB file ≈ 267 MB base64). Raw binary is handled below.
  { path: '/api/platforms/upload-video', limit: '280mb' }
];
// Raw binary video upload (Content-Type video/* or application/octet-stream), after sign-in.
app.post('/api/platforms/upload-video', authenticateToken, express.raw({ type: ['video/*', 'application/octet-stream'], limit: '200mb' }));
// (The /linkedin-api prefix has already been stripped from req.url by the middleware above.)
for (const route of LARGE_BODY_ROUTES) {
  app[route.method || 'post'](route.path, authenticateToken, express.json({ limit: route.limit }), express.urlencoded({ limit: route.limit, extended: true }));
}
app.use(express.json({ limit: GLOBAL_BODY_LIMIT }));
app.use(express.urlencoded({ limit: GLOBAL_BODY_LIMIT, extended: true }));

// Per-user AI quota + prompt-size caps for AI endpoints whose routers live outside this file's
// ownership; the inbox/comments/memory/command/scheduler routers apply aiRateLimit themselves.
app.post('/api/posts/generate', authenticateToken,
  limitBodyStrings({ postType: 100, topic: 2_000, extraInstructions: 5_000 }), aiRateLimit());
app.post('/api/linkedin/campaigns/personalize-preview', authenticateToken,
  limitBodyStrings({ firstName: 200, lastName: 200, company: 200, jobTitle: 200, location: 200 }), aiRateLimit());

// Uploaded customer media must never be exposed through express.static.
app.use('/uploads', uploadsRouter);
// Short-lived signed links to one uploaded file, for platforms that download media (Instagram).
app.use('/media/p', publicMediaRouter);

// System Health Check endpoints
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime(), timestamp: new Date() });
});

app.get('/metrics', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const report = await getGlobalSystemMetrics();
    res.json(report);
  } catch (err: any) {
    console.error('[Metrics] failed:', err?.message || 'unknown error');
    res.status(500).json({ error: 'Metrics failed' });
  }
});

app.get('/queue', authenticateToken, requireAdmin, (req, res) => {
  res.json({ activeQueueLength: getActiveQueueLength() });
});

app.get('/browser', authenticateToken, requireAdmin, (req, res) => {
  res.json({ activeBrowserSessions: getActiveBrowserCount() });
});

app.get('/workers', authenticateToken, requireAdmin, async (_req, res) => {
  try {
    const heartbeat = await prisma.workerHeartbeat.findUnique({ where: { id: 'queue-worker' } });
    const status = classifyWorkerHealth(heartbeat?.updatedAt);
    res.json({ campaignRunner: status, autopilotDaemon: 'ACTIVE', queueWorker: status, lastHeartbeatAt: heartbeat?.updatedAt || null });
  } catch {
    res.status(503).json({ error: 'Worker status is unavailable.' });
  }
});

// Register api endpoints
// Pages an admin turned off for a user answer 403 here, before any router runs.
app.use('/api', pageAccessGuard);
app.use('/api/auth', authRouter);
app.use('/api/memory', memoryRouter);
app.use('/api/posts', generatorRouter);
app.use('/api/inbox', inboxRouter);
app.use('/api/comments', commentRouter);
app.use('/api/engagement', engagementRouter);
app.use('/api/scheduler', schedulerRouter);
app.use('/api/platforms', platformsRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api', linkedinAuthRouter);
app.use('/api/linkedin/publish', linkedinPublishRouter);
app.use('/api/linkedin/connections', connectionsRouter);
app.use('/api/linkedin/sessions', sessionRouter);
app.use('/api/linkedin/campaigns', campaignsRouter);
app.use('/api/automation', automationRouter);
app.use('/api/command', commandRouter);
app.use('/api/n8n', n8nRouter);
app.use('/api/prospects', prospectsRouter);
app.use('/api/admin/platform-apps', adminPlatformAppsRouter);
app.use('/api/admin/platform-access', adminPlatformAccessRouter);
app.use('/api/admin/users', adminUsersRouter);
app.use('/api/team', teamRouter);
app.use('/api/admin', adminRouter);

// Global Error Handler — see services/httpErrors.ts (no request bodies in logs, real 4xx
// statuses for malformed/oversized bodies, no internal error text to clients).
app.use(globalErrorHandler);

// Start listening and bootstrap background jobs
const server = app.listen(PORT, () => {
  console.log(`[Server] LinkedIn Assistant Backend running on port ${PORT}`);
  
  // Initialize Node Cron background publishing checker
  initSchedulerCron();
  console.log('[Scheduler] Background cron scheduler initialized successfully.');
  startWorkerWatchdog();

  // Resume Autopilot background daemons for every account that had it enabled
  startAllEnabledAutopilotLoops();
  console.log('[Autopilot] Background daemon loops initialized successfully.');

  // The campaign runner (processActiveCampaigns) is deliberately NOT started here anymore —
  // it now runs inside the queue worker process instead (see queueWorker.ts). It calls
  // executeLinkedinConnection/checkRelationshipAtUrl/executeFollowUpMessage, all of which need
  // a real, reachable Puppeteer browser handle — but this process's CDP reconnect to the
  // worker's browser is loopback-bound inside the WORKER's own container and can never
  // actually succeed from here (see the NOTE in automation.ts's resolveExistingBrowser). Every
  // campaign tick was silently falling through to launching a second, competing Chromium
  // instance in THIS container against the same account's profile directory — corrupting the
  // session the user had just logged into via the worker's browser. Moving the tick to the
  // worker (the only process that can actually reach the browser) fixes that at the source.

  // Initialize WebSocket server
  initWebSocketServer(server);

  // The queue worker (and, as of the fix above, the campaign runner it now also hosts) is
  // deliberately NOT spawned from here. nodemon kills every process in its watched tree (not
  // just the one it directly manages) on every code-save restart — a worker forked as this
  // process's child, and the Puppeteer browser it launches, both died on every single file
  // save. Run it as its own independent process instead: `npm run worker` (see package.json),
  // in its own terminal, alongside `npm run dev`.
  console.log('[Server] Queue worker (and campaign runner) runs independently — start it separately with `npm run worker` if it is not already running.');
});
