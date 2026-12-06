import { NextFunction, Request, Response } from 'express';

export class CorsRejectedError extends Error {
  status = 403;
  type = 'cors.rejected';
  constructor() {
    super('Origin not allowed');
  }
}

/**
 * Last-resort Express error handler.
 *
 * - Never logs the error object wholesale: body-parser attaches the raw request body to
 *   `err.body` (login passwords, pasted LinkedIn cookie exports), and V8's JSON SyntaxError
 *   message quotes a snippet of the input. For body-parser errors only `type` and `status` are
 *   logged.
 * - Client errors (malformed JSON -> 400, oversized body -> 413, CORS -> 403) keep their status
 *   instead of being reported as a 500, with generic text.
 * - Never echoes `err.message` to the client.
 */
export function globalErrorHandler(err: any, _req: Request, res: Response, next: NextFunction) {
  const rawStatus = Number(err?.status ?? err?.statusCode);
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
  const type = typeof err?.type === 'string' ? err.type : undefined;
  const fromBodyParser = !!type && (type.startsWith('entity.') || type.startsWith('request.') || type === 'charset.unsupported' || type === 'encoding.unsupported' || type === 'parameters.too.many' || type === 'stream.encoding.set' || type === 'stream.not.readable');

  if (fromBodyParser || status < 500) {
    console.warn('[Global Error]', JSON.stringify({ type: type || err?.name || 'error', status }));
  } else {
    console.error('[Global Error]', JSON.stringify({ type: type || err?.name || 'error', status, message: String(err?.message || '').slice(0, 500) }), err?.stack ? String(err.stack).split('\n').slice(1, 6).join('\n') : '');
  }

  if (res.headersSent) return next(err);

  let message = 'Internal server error';
  if (status === 400) message = 'Malformed request body';
  else if (status === 403) message = 'Forbidden';
  else if (status === 413) message = 'Request body too large';
  else if (status === 415) message = 'Unsupported request encoding';
  else if (status < 500) message = 'Bad request';
  return res.status(status).json({ error: message });
}

/**
 * For route catch blocks: returns the error's message only when it is on an explicit list of
 * intentionally user-facing texts, otherwise the supplied generic fallback.
 */
export function publicErrorMessage(err: unknown, fallback: string, userFacing: Array<string | RegExp> = []): string {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (message && userFacing.some((m) => (typeof m === 'string' ? m === message : m.test(message)))) return message;
  return fallback;
}
