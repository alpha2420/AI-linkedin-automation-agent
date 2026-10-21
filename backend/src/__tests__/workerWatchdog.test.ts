import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  workerHeartbeat: { findUnique: vi.fn() },
  campaign: { findMany: vi.fn() },
  notification: { findFirst: vi.fn() }
}));
vi.mock('../db', () => ({ default: db }));
vi.mock('../services/notificationCenter', () => ({ sendNotification: vi.fn() }));

import { checkWorkerWatchdog } from '../services/workerWatchdog';
import { sendNotification } from '../services/notificationCenter';

describe('worker liveness alerts', () => {
  const now = new Date('2026-09-24T10:00:00.000Z');
  beforeEach(() => {
    vi.clearAllMocks();
    db.campaign.findMany.mockResolvedValue([{ id: 'campaign-a', userId: 'owner-a' }]);
    db.notification.findFirst.mockResolvedValue(null);
  });

  it('does not alert when the worker is healthy', async () => {
    db.workerHeartbeat.findUnique.mockResolvedValue({ updatedAt: new Date('2026-09-24T09:59:50.000Z') });
    await checkWorkerWatchdog(now);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('alerts an affected owner with an action and avoids repeat alerts', async () => {
    db.workerHeartbeat.findUnique.mockResolvedValue({ updatedAt: new Date('2026-09-24T09:58:00.000Z') });
    await checkWorkerWatchdog(now);
    expect(sendNotification).toHaveBeenCalledWith('owner-a', 'campaign-a', 'WORKER_OFFLINE', expect.stringContaining('docker compose ps'));
    db.notification.findFirst.mockResolvedValue({ id: 'earlier-alert' });
    await checkWorkerWatchdog(now);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });
});
