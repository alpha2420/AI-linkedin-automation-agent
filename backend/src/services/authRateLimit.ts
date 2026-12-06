import { createHash } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import IORedis from 'ioredis';

const WINDOW_SECONDS = 15 * 60;
const COUNTER = `local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n`;
let redis: IORedis | null = null;
let connecting: Promise<void> | null = null;

/**
 * Minimal fixed-window counter store. The production implementation is Redis (shared by every
 * API process, so limits hold across restarts and replicas); tests inject an in-memory one.
 * Every method may throw when the backing store is unreachable — callers decide whether that
 * fails closed (auth, AI) or is ignored (best-effort bookkeeping).
 */
export interface CounterStore {
  incr(key: string, windowSeconds: number): Promise<number>;
  get(key: string): Promise<number>;
  del(key: string): Promise<void>;
}

async function redisClient(): Promise<IORedis> {
  if (!redis) {
    redis = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 3000, enableOfflineQueue: false
    });
    redis.on('error', () => { /* Requests fail closed in the callers. */ });
  }
  if (redis.status === 'wait') connecting ??= redis.connect().finally(() => { connecting = null; });
  if (connecting) await connecting;
  return redis;
}

const redisStore: CounterStore = {
  async incr(key, windowSeconds) {
    return Number(await (await redisClient()).eval(COUNTER, 1, key, windowSeconds));
  },
  async get(key) {
    return Number((await (await redisClient()).get(key)) || 0);
  },
  async del(key) {
    await (await redisClient()).del(key);
  }
};

let testStore: CounterStore | null = null;

/** Test-only: route every limiter in this module through an in-memory store. */
export function __setCounterStoreForTests(store: CounterStore | null): void {
  testStore = store;
}

/**
 * The store to use, or null when limiting is disabled (NODE_ENV=test without an injected store,
 * which keeps the existing route tests independent of Redis).
 */
export function getCounterStore(): CounterStore | null {
  if (testStore) return testStore;
  if (process.env.NODE_ENV === 'test') return null;
  return redisStore;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function authRateLimit(kind: 'login' | 'signup' | 'password-change' | 'admin-mutation') {
  // Admins may provision many customers at once; keep a separate ceiling from
  // the much tighter public login and password-change limits.
  const limit = kind === 'signup' ? 5 : kind === 'admin-mutation' ? 100 : 10;
  return async (req: Request, res: Response, next: NextFunction) => {
    const store = getCounterStore();
    if (!store) return next();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const identity = kind === 'login' && typeof req.body?.email === 'string'
      ? req.body.email.trim().toLowerCase()
      : kind === 'admin-mutation' ? (req as Request & { userId?: string }).userId || '' : '';
    const key = hash(`${kind}|${ip}|${identity}`);
    const ipKey = hash(`${kind}|${ip}`);
    try {
      const [count, ipCount] = await Promise.all([
        store.incr(`linkedin:auth:${key}`, WINDOW_SECONDS),
        store.incr(`linkedin:auth:ip:${ipKey}`, WINDOW_SECONDS)
      ]);
      if (count > limit || ipCount > (kind === 'login' ? 60 : limit * 2)) {
        res.setHeader('Retry-After', String(WINDOW_SECONDS));
        return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
      }
      return next();
    } catch {
      return res.status(503).json({ error: 'Authentication is temporarily unavailable.' });
    }
  };
}

// --- Per-email failed-login lockout -------------------------------------------------------
// Independent of the caller's IP: if the reverse proxy is misconfigured (every client appears
// as the same gateway address) the per-IP counters above degrade into one global bucket, and
// a distributed attacker rotating IPs never trips them at all. Counting failures per account
// closes both gaps. Only FAILED attempts count, and a success clears the counter.
const LOGIN_FAILURE_LIMIT = Number(process.env.LOGIN_FAILURE_LIMIT) || 10;
const LOGIN_FAILURE_WINDOW_SECONDS = 15 * 60;

function loginFailureKey(email: string): string {
  return `linkedin:auth:login-fail:${hash(email.trim().toLowerCase())}`;
}

/** Throws when the store is unreachable so the caller can fail closed. */
export async function isLoginLockedForEmail(email: string): Promise<boolean> {
  const store = getCounterStore();
  if (!store) return false;
  return (await store.get(loginFailureKey(email))) >= LOGIN_FAILURE_LIMIT;
}

export async function recordLoginFailure(email: string): Promise<void> {
  const store = getCounterStore();
  if (!store) return;
  try { await store.incr(loginFailureKey(email), LOGIN_FAILURE_WINDOW_SECONDS); } catch { /* best effort */ }
}

export async function clearLoginFailures(email: string): Promise<void> {
  const store = getCounterStore();
  if (!store) return;
  try { await store.del(loginFailureKey(email)); } catch { /* best effort */ }
}

export const LOGIN_LOCKOUT_RETRY_AFTER_SECONDS = LOGIN_FAILURE_WINDOW_SECONDS;
