import { NextFunction, Request, Response } from 'express';
import { getCounterStore } from './authRateLimit';

/**
 * Per-user quota for endpoints that call the paid LLM API. Two fixed windows: a short burst
 * window and a daily ceiling. Keyed by the authenticated userId (so it must run AFTER
 * authenticateToken), never by IP — a single account cannot multiply its quota by rotating
 * addresses, and users behind one NAT do not share a bucket.
 *
 * Fails CLOSED (503) when Redis is unreachable, matching authRateLimit: an unmetered AI
 * endpoint is exactly the cost-abuse hole this exists to close.
 */
const BURST_WINDOW_SECONDS = 15 * 60;
const DAY_SECONDS = 24 * 60 * 60;

function limitFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function aiRateLimit(bucket = 'ai') {
  return async (req: Request, res: Response, next: NextFunction) => {
    const store = getCounterStore();
    if (!store) return next();
    const userId = (req as Request & { userId?: string }).userId;
    if (!userId) return res.status(401).json({ error: 'Access token required' });
    const burstLimit = limitFromEnv('AI_RATE_LIMIT_PER_15M', 40);
    const dailyLimit = limitFromEnv('AI_RATE_LIMIT_PER_DAY', 300);
    try {
      const [burst, daily] = await Promise.all([
        store.incr(`linkedin:ai:${bucket}:15m:${userId}`, BURST_WINDOW_SECONDS),
        store.incr(`linkedin:ai:${bucket}:day:${userId}`, DAY_SECONDS)
      ]);
      if (burst > burstLimit || daily > dailyLimit) {
        res.setHeader('Retry-After', String(daily > dailyLimit ? DAY_SECONDS : BURST_WINDOW_SECONDS));
        return res.status(429).json({ error: 'AI usage limit reached. Please try again later.' });
      }
      return next();
    } catch {
      return res.status(503).json({ error: 'AI features are temporarily unavailable.' });
    }
  };
}

/**
 * Rejects a request whose listed body fields are present but not strings, or longer than the
 * given number of characters. Keeps prompt size (and therefore per-call cost) bounded.
 */
export function limitBodyStrings(limits: Record<string, number>) {
  return (req: Request, res: Response, next: NextFunction) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    for (const [field, max] of Object.entries(limits)) {
      const value = body[field];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string') {
        return res.status(400).json({ error: `${field} must be a string` });
      }
      if (value.length > max) {
        return res.status(413).json({ error: `${field} is too long (maximum ${max} characters)` });
      }
    }
    return next();
  };
}
