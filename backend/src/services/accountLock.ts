import { randomUUID } from 'crypto';
import IORedis from 'ioredis';
import prisma from '../db';

// Legacy jobs use a user ID, while newer jobs use an account ID. Normalize both to the
// owner so API and worker containers cannot drive the same user's browser concurrently.
const localChains = new Map<string, Promise<unknown>>();
const LEASE_MS = 30 * 60_000;
const WAIT_MS = 2 * 60_000;
const RENEW_MS = 30_000;
const RENEW = `if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('PEXPIRE',KEYS[1],ARGV[2]) else return 0 end`;
const RELEASE = `if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end`;
let redis: IORedis | null = null;

/** Thrown before `fn` runs: no browser action happened, so callers can safely retry later. */
export class LockBusyError extends Error {
  constructor() {
    super('This LinkedIn account is busy. Try again after the current action finishes.');
    this.name = 'LockBusyError';
  }
}

/**
 * Thrown after `fn` completed while the lease had lapsed. `fn` DID run; `result` carries its
 * return value so a caller can tell a confirmed send apart from a failure instead of retrying.
 */
export class LockLeaseLostError<T = unknown> extends Error {
  constructor(public readonly result: T) {
    super('Browser lock renewal failed; the outcome needs review before retrying.');
    this.name = 'LockLeaseLostError';
  }
}
let connecting: Promise<void> | null = null;

async function connection(): Promise<IORedis> {
  if (!redis) {
    redis = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 3000, enableOfflineQueue: false
    });
    redis.on('error', () => { /* Acquisition fails closed; avoid logging Redis credentials. */ });
  }
  if (redis.status === 'wait') connecting ??= redis.connect().finally(() => { connecting = null; });
  if (connecting) await connecting;
  return redis;
}

async function ownerKey(key: string): Promise<string> {
  const account = await prisma.linkedInAccount.findUnique({ where: { id: key }, select: { userId: true } });
  return account?.userId || key;
}

async function sharedLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const client = await connection();
  const lockKey = `linkedin:browser-lock:${key}`;
  const token = randomUUID();
  const deadline = Date.now() + WAIT_MS;
  while (true) {
    if (await client.set(lockKey, token, 'PX', LEASE_MS, 'NX') === 'OK') break;
    if (Date.now() >= deadline) throw new LockBusyError();
    await new Promise(resolve => setTimeout(resolve, 500 + Math.floor(Math.random() * 500)));
  }

  let leaseLost = false;
  const renewal = setInterval(() => {
    void client.eval(RENEW, 1, lockKey, token, LEASE_MS).then(result => {
      if (Number(result) !== 1) leaseLost = true;
    }).catch(() => { leaseLost = true; });
  }, RENEW_MS);
  renewal.unref();
  try {
    const result = await fn();
    if (leaseLost) throw new LockLeaseLostError(result);
    return result;
  } finally {
    clearInterval(renewal);
    await client.eval(RELEASE, 1, lockKey, token).catch(() => { /* Lease expiry is the crash fallback. */ });
  }
}

export function withAccountLock<T>(accountOrUserId: string, fn: () => Promise<T>): Promise<T> {
  const previous = localChains.get(accountOrUserId) || Promise.resolve();
  const run = previous.then(async () => {
    if (process.env.NODE_ENV === 'test') return fn();
    return sharedLock(await ownerKey(accountOrUserId), fn);
  }, async () => {
    if (process.env.NODE_ENV === 'test') return fn();
    return sharedLock(await ownerKey(accountOrUserId), fn);
  });
  localChains.set(accountOrUserId, run);
  void run.finally(() => { if (localChains.get(accountOrUserId) === run) localChains.delete(accountOrUserId); }).catch(() => {});
  return run;
}
