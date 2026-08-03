import { describe, it, expect } from 'vitest';
import { VALID_POST_STATUSES } from '../routes/scheduler';
import { VALID_CONNECTION_STATUSES } from '../routes/connections';
import { VALID_REPLY_STATUSES } from '../routes/inbox';

// These arrays are the resend-guard fix: PATCH /status/:id routes reject anything not in here,
// so a caller can't bounce a SENT/REPLIED/FAILED row back to a re-sendable status and trigger a
// duplicate real LinkedIn action. The real regression risk is someone editing one of these lists
// later and silently dropping a status value that's actually written elsewhere in the codebase
// (queueWorker.ts, autopilot.ts, automation.ts) — these tests pin the values each list MUST
// contain for those call sites to keep working, not just "the array exists."
describe('resend-guard status allow-lists', () => {
  it('scheduler: includes every status the cron publisher and manual edits actually write', () => {
    for (const status of ['DRAFT', 'SCHEDULED', 'PUBLISHED', 'FAILED', 'MISSED']) {
      expect(VALID_POST_STATUSES).toContain(status);
    }
  });

  it('connections: includes every status queueWorker/autopilot/the reject action actually write', () => {
    // PROCESSING (autopilot's N8N sweep), SENT (queueWorker's SEND_CONNECT + autopilot's local
    // sweep), REJECTED (the reject action) and FAILED (a genuine send failure) are the ones a
    // schema-comment-only read would have missed — see connections.ts's own comment on this.
    for (const status of ['PENDING', 'APPROVED', 'PROCESSING', 'SENT', 'ACCEPTED', 'REJECTED', 'FAILED']) {
      expect(VALID_CONNECTION_STATUSES).toContain(status);
    }
  });

  it('inbox: includes every status automation.ts/autopilot/queueWorker actually write', () => {
    for (const status of ['PENDING', 'APPROVED', 'PROCESSING', 'REPLIED', 'REJECTED', 'FAILED']) {
      expect(VALID_REPLY_STATUSES).toContain(status);
    }
  });
});
