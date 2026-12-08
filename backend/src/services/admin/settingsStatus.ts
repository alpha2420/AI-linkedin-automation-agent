import prisma from '../../db';
import { createSecretRedisConnection } from '../../queue/connection';
import { cookieImportAvailable } from '../linkedinCookieImport';
import { classifyWorkerHealth } from '../operationsHealth';
import { PROXY_PASSWORD, PROXY_SERVER, PROXY_USERNAME } from '../automationConfig';

export type SettingsSeverity = 'critical' | 'warning' | 'info';
export interface SettingsCheck { key: string; label: string; ok: boolean; severity: SettingsSeverity; detail: string; fix?: string }
export interface SettingsStatus { nodeEnv: string; adminEmailCount: number; checks: SettingsCheck[] }

// The fallback auth.ts uses when JWT_SECRET is unset outside production. Compared only to
// report "default in use"; neither value is ever returned.
const DEFAULT_JWT_SECRET = 'super-secret-linkedin-assistant-key-13579';
const PROBE_TIMEOUT_MS = 2_500;

function limitFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function withTimeout<T>(promise: Promise<T>, ms = PROBE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function probeRedis(): Promise<boolean> {
  const connection = createSecretRedisConnection();
  connection.on('error', () => { /* reported as unreachable */ });
  try {
    await withTimeout(connection.connect());
    return (await withTimeout(connection.ping())) === 'PONG';
  } catch {
    return false;
  } finally {
    connection.disconnect();
  }
}

export async function probeDatabase(): Promise<boolean> {
  try {
    await withTimeout(prisma.$queryRaw`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Configuration report for the Admin Console. Every check is a boolean or a non-secret number;
 * no secret value (or any prefix/length of one) is ever placed in a detail string.
 */
export async function buildSettingsStatus(now = new Date()): Promise<SettingsStatus> {
  const env = process.env;
  const nodeEnv = env.NODE_ENV || 'development';
  const production = nodeEnv === 'production';
  const adminEmailCount = (env.ADMIN_EMAILS || '').split(',').map(email => email.trim()).filter(Boolean).length;

  const [redisOk, databaseOk, heartbeat] = await Promise.all([
    probeRedis(),
    probeDatabase(),
    prisma.workerHeartbeat.findUnique({ where: { id: 'queue-worker' } }).catch(() => null)
  ]);
  const workerStatus = classifyWorkerHealth(heartbeat?.updatedAt, now);

  const jwt = env.JWT_SECRET || '';
  const jwtDefault = !jwt || jwt === DEFAULT_JWT_SECRET;
  const jwtStrong = !jwtDefault && jwt.length >= 32;

  const burst = limitFromEnv('AI_RATE_LIMIT_PER_15M', 40);
  const daily = limitFromEnv('AI_RATE_LIMIT_PER_DAY', 300);

  const trustProxy = (env.TRUST_PROXY || '').trim();
  const origins = (env.FRONTEND_ORIGIN || '').split(',').map(origin => origin.trim()).filter(Boolean);
  // Saved in Admin → Platform apps (database) or set in backend/.env.
  let linkedInAppSaved = false;
  try {
    linkedInAppSaved = Boolean((await prisma.platformApp.findUnique({ where: { platform: 'LINKEDIN' }, select: { secretEnc: true } }))?.secretEnc);
  } catch { linkedInAppSaved = false; }
  const oauthConfigured = linkedInAppSaved || Boolean(env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET);
  const proxyAuth = Boolean(PROXY_USERNAME && PROXY_PASSWORD);

  const checks: SettingsCheck[] = [
    {
      key: 'jwt_secret', label: 'JWT signing secret (JWT_SECRET)', ok: jwtStrong, severity: 'critical',
      detail: jwtDefault
        ? 'JWT_SECRET is not set; the insecure built-in fallback is in use.'
        : jwtStrong ? 'Configured and not the built-in default.' : 'Configured, but shorter than 32 characters.',
      ...(jwtStrong ? {} : { fix: 'Set JWT_SECRET in backend/.env to a random value of at least 32 characters (e.g. openssl rand -base64 48) and restart. Existing sessions will be signed out.' })
    },
    {
      key: 'public_base_url', label: 'Public media address (PUBLIC_BASE_URL)', ok: /^https?:\/\//i.test((env.PUBLIC_BASE_URL || '').trim()), severity: 'warning',
      detail: /^https?:\/\//i.test((env.PUBLIC_BASE_URL || '').trim())
        ? 'Configured; Instagram can download post media through short-lived signed links.'
        : 'Not set; posting images or videos to Instagram is unavailable.',
      ...(/^https?:\/\//i.test((env.PUBLIC_BASE_URL || '').trim()) ? {} : { fix: 'Set PUBLIC_BASE_URL in backend/.env to the public address of this API (e.g. https://go4database.in/linkedin-api) and restart.' })
    },
    {
      key: 'cookie_import_key', label: 'Cookie import key (LINKEDIN_COOKIE_IMPORT_KEY)', ok: cookieImportAvailable(), severity: 'warning',
      detail: cookieImportAvailable() ? 'A valid 32-byte base64 key is configured.' : 'Missing or not a 32-byte base64 key; LinkedIn cookie import is unavailable.',
      ...(cookieImportAvailable() ? {} : { fix: 'Generate with openssl rand -base64 32, set LINKEDIN_COOKIE_IMPORT_KEY in backend/.env for both backend and worker, and restart.' })
    },
    {
      key: 'gemini_api_key', label: 'AI provider key (GEMINI_API_KEY)', ok: Boolean(env.GEMINI_API_KEY), severity: 'warning',
      detail: env.GEMINI_API_KEY ? 'Configured.' : 'Not configured; AI notes, replies and content generation will fail.',
      ...(env.GEMINI_API_KEY ? {} : { fix: 'Set GEMINI_API_KEY in backend/.env and restart the backend and worker.' })
    },
    {
      key: 'ai_rate_limits', label: 'AI rate limits (AI_RATE_LIMIT_PER_15M / AI_RATE_LIMIT_PER_DAY)', ok: true, severity: 'info',
      detail: `${burst} requests per 15 minutes and ${daily} per day, per user${env.AI_RATE_LIMIT_PER_15M || env.AI_RATE_LIMIT_PER_DAY ? '' : ' (defaults)'}.`
    },
    {
      key: 'trust_proxy', label: 'Reverse proxy trust (TRUST_PROXY)', ok: Boolean(trustProxy) || !production, severity: 'warning',
      detail: trustProxy ? `Set to "${trustProxy.slice(0, 120)}".` : 'Not set; Express trusts loopback only. Behind a containerised reverse proxy every client may share one IP for rate limiting.',
      ...(trustProxy ? {} : { fix: 'Set TRUST_PROXY to the reverse proxy address/subnet (e.g. "loopback, 172.16.0.0/12") or hop count.' })
    },
    {
      key: 'frontend_origin', label: 'Allowed frontend origins (FRONTEND_ORIGIN)', ok: origins.length > 0, severity: 'warning',
      detail: origins.length ? `${origins.length} origin${origins.length === 1 ? '' : 's'} configured.` : 'Not set; the built-in default origin list is in use.',
      ...(origins.length ? {} : { fix: 'Set FRONTEND_ORIGIN to the comma-separated deployed frontend origins.' })
    },
    {
      key: 'linkedin_oauth', label: 'LinkedIn OAuth client (LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET)', ok: oauthConfigured, severity: 'warning',
      detail: oauthConfigured ? 'Client ID and secret are configured.' : 'Not fully configured; LinkedIn API publishing runs in sandbox mode.',
      ...(oauthConfigured ? {} : { fix: 'Set it up once in Admin → Platform apps → LinkedIn (or set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET in backend/.env).' })
    },
    {
      key: 'proxy', label: 'Automation proxy (PROXY_SERVER)', ok: Boolean(PROXY_SERVER), severity: 'warning',
      detail: PROXY_SERVER ? 'A proxy is configured for automation browsers.' : 'No proxy; LinkedIn traffic uses the server IP, which raises sign-out risk.',
      ...(PROXY_SERVER ? {} : { fix: 'Set PROXY_SERVER (host:port) and, if required, PROXY_USERNAME / PROXY_PASSWORD.' })
    },
    {
      key: 'proxy_auth', label: 'Proxy authentication (PROXY_USERNAME / PROXY_PASSWORD)', ok: !PROXY_SERVER || proxyAuth, severity: 'info',
      detail: !PROXY_SERVER ? 'No proxy configured.' : proxyAuth ? 'Proxy credentials are configured.' : 'Proxy has no credentials; this only works with IP-allowlisted proxies.'
    },
    {
      key: 'redis', label: 'Redis (REDIS_URL)', ok: redisOk, severity: 'critical',
      detail: redisOk ? 'Reachable.' : 'Not reachable; queueing, rate limits and account locks fail closed.',
      ...(redisOk ? {} : { fix: 'Check the redis container and REDIS_URL.' })
    },
    {
      key: 'database', label: 'Database (DATABASE_URL)', ok: databaseOk, severity: 'critical',
      detail: databaseOk ? 'Reachable.' : 'Not reachable.',
      ...(databaseOk ? {} : { fix: 'Check the postgres container and DATABASE_URL.' })
    },
    {
      key: 'worker', label: 'Queue worker heartbeat', ok: workerStatus === 'HEALTHY', severity: 'critical',
      detail: workerStatus === 'HEALTHY' ? 'Worker is reporting.' : workerStatus === 'OFFLINE' ? 'No heartbeat has ever been recorded.' : 'Heartbeat is stale.',
      ...(workerStatus === 'HEALTHY' ? {} : { fix: 'Check the worker container logs and restart it.' })
    },
    {
      key: 'notifications', label: 'External alert channel (email / Slack)', ok: false, severity: 'info',
      detail: 'Alerts are in-app only. Email and Slack delivery are not implemented (SLACK_WEBHOOK_URL is not read by the server), so check this console regularly.'
    }
  ];

  return { nodeEnv, adminEmailCount, checks };
}
