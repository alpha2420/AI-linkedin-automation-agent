import { Queue } from 'bullmq';
import prisma from '../db';
import { QUEUE_NAME, createRedisConnection } from './connection';

// The Prisma `Job` row remains the durable status/audit record — routes/automation.ts's
// waitForJob(), the /api/jobs list, and every persistWithRetry-guarded status transition this
// app relies on are all built around it, and none of that needed to change. BullMQ (Redis) is
// only the DISPATCH mechanism now: instead of queueWorker.ts polling the Job table every 2
// seconds (real latency, and another source of the DB write contention this app has had several
// bugs from), a job becomes available to the worker the instant it's enqueued, with BullMQ's own
// backoff/priority/rate-limiting available if this app ever needs them.
const queue = new Queue(QUEUE_NAME, { connection: createRedisConnection() });

export async function queueJob(type: string, payload: any, userId?: string) {
  const ownerId = userId ?? payload?.userId;
  if (ownerId && type !== 'CLOSE_BROWSER') {
    const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { disabledAt: true } });
    if (!owner || owner.disabledAt) throw new Error('User account is inactive; new work cannot be queued.');
  }
  const job = await prisma.job.create({
    data: {
      userId: ownerId ?? null,
      type,
      payload: JSON.stringify(payload),
      status: 'PENDING'
    }
  });

  // attempts: 1 — deliberately NO automatic retry on BullMQ's side. Every job type here performs
  // a real, non-idempotent, often irreversible action (send a message, connect, post) — an
  // automatic retry after a worker crash mid-job could re-run an action that already actually
  // happened on LinkedIn (exactly the duplicate-send bug persistOutcome.ts/the resend guards
  // exist to prevent). A failed/stalled job stays FAILED and only gets re-attempted through this
  // app's own explicit, guarded resend paths — never silently by the queue itself.
  // jobId makes BullMQ itself refuse a second delivery for the same durable Job row.
  try {
    await queue.add(type, { jobId: job.id }, {
      jobId: job.id,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { age: 24 * 60 * 60 }
    });
  } catch (error: any) {
    // Without this, the Job row would sit PENDING forever (and callers polling it would hang
    // until their own timeout) even though nothing will ever run it.
    await prisma.job.update({
      where: { id: job.id },
      data: { status: 'FAILED', error: `Could not enqueue: ${error?.message || String(error)}` }
    }).catch(() => {});
    throw error;
  }

  console.log(`[Queue] Queued job ${job.id} | Type: ${job.type}`);
  return job;
}

export { queue };
