import IORedis from 'ioredis';

// Shared by queue.ts (enqueues) and queueWorker.ts (processes) — both must use the exact same
// queue name and Redis connection, so this is the one place either of those constants change.
export const QUEUE_NAME = 'automation-jobs';

// maxRetriesPerRequest: null is BullMQ's own documented requirement for the connection it's
// given (it manages retries/blocking commands itself) — passing a regular ioredis connection
// without this throws at runtime the moment a Worker tries to use it.
export function createRedisConnection(): IORedis {
  const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  return new IORedis(url, { maxRetriesPerRequest: null });
}

// Session imports are HTTP requests carrying sensitive one-time material. Fail quickly when
// Redis is unavailable instead of leaving the request waiting through BullMQ's retry policy.
export function createSecretRedisConnection(): IORedis {
  const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  return new IORedis(url, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 5000, enableOfflineQueue: false });
}
