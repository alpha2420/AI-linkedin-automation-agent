import prisma from '../db';
import { classifyWorkerHealth } from './operationsHealth';
import { sendNotification } from './notificationCenter';

/** The API process remains alive when the worker dies, so it can alert affected owners. */
export async function checkWorkerWatchdog(now = new Date()): Promise<void> {
  const heartbeat = await prisma.workerHeartbeat.findUnique({ where: { id: 'queue-worker' } });
  if (classifyWorkerHealth(heartbeat?.updatedAt, now) === 'HEALTHY') return;
  const running = await prisma.campaign.findMany({
    where: { status: 'RUNNING' },
    select: { id: true, userId: true },
    orderBy: { createdAt: 'asc' }
  });
  const affected = new Map(running.map(campaign => [campaign.userId, campaign.id]));
  for (const [userId, campaignId] of affected) {
    const recent = await prisma.notification.findFirst({
      where: { userId, type: 'WORKER_OFFLINE', createdAt: { gte: new Date(now.getTime() - 30 * 60_000) } },
      select: { id: true }
    });
    if (!recent) {
      await sendNotification(userId, campaignId, 'WORKER_OFFLINE',
        'Campaign is marked running but the automation worker has stopped reporting. Check docker compose ps and worker logs; inspect any unconfirmed invitation before resuming.');
    }
  }
}

export function startWorkerWatchdog(): void {
  const timer = setInterval(() => {
    checkWorkerWatchdog().catch(error => console.error('[WorkerWatchdog] Check failed:', error));
  }, 60_000);
  timer.unref();
}
