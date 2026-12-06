import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
  analyticsLog: { create: vi.fn() },
  accountPublishingConfig: { upsert: vi.fn() },
  autopilotConfig: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  linkedInAccount: { findFirst: vi.fn() },
  connectionRequest: { count: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() }
}));
const automation = vi.hoisted(() => ({ getBrowserStatus: vi.fn() }));
vi.mock('../db', () => ({ default: db }));
vi.mock('../queue/queue', () => ({ queueJob: vi.fn() }));
vi.mock('../services/automation', () => ({
  getBrowserStatus: automation.getBrowserStatus, replyAllUnreadChats: vi.fn(), replyActiveChat: vi.fn(),
  acceptPendingInvites: vi.fn(), sendInvite: vi.fn(), sendCommentReply: vi.fn(), getActiveBrowserCount: vi.fn()
}));

import { runScheduledPublishing } from '../routes/scheduler';
import { publishPost } from '../services/publisher';
import { countAutopilotSendsToday, executeAutopilotSweepLocal, isPostingDayAllowed, isWithinActiveHours } from '../services/autopilot';

const legacyPost = { id: 'post-1', userId: 'u1', title: 'Hello', linkedInAccountId: null, linkedInAccount: null, reviewStatus: 'APPROVED', scheduledTime: new Date() };

describe('scheduled publishing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.user.findUnique.mockResolvedValue({ timezone: 'UTC' });
    db.autopilotConfig.findUnique.mockResolvedValue({ postsPerDay: 3, postingFrequency: 'daily', allowedWeekDays: '1,3,5', allowedMonthDay: 1 });
    db.scheduledPost.count.mockResolvedValue(0);
  });

  it('skips a minute while the previous run is still publishing', async () => {
    let release!: (value: unknown[]) => void;
    db.scheduledPost.findMany.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const publish = vi.fn();
    const first = runScheduledPublishing(publish);
    await runScheduledPublishing(publish);
    release([]);
    await first;
    expect(db.scheduledPost.findMany).toHaveBeenCalledTimes(1);
  });

  it('publishes only after winning the SCHEDULED -> PROCESSING claim', async () => {
    db.scheduledPost.findMany.mockResolvedValue([legacyPost]);
    db.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    const publish = vi.fn();
    await runScheduledPublishing(publish);
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'post-1', status: 'SCHEDULED' }, data: expect.objectContaining({ status: 'PROCESSING' })
    }));
    expect(publish).not.toHaveBeenCalled();
  });

  it('never marks a recorded publish FAILED', async () => {
    db.scheduledPost.findMany.mockResolvedValue([legacyPost]);
    db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
    await runScheduledPublishing(vi.fn().mockRejectedValue(new Error('boom')));
    expect(db.scheduledPost.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'post-1', status: { in: ['SCHEDULED', 'PROCESSING'] } },
      data: { status: 'FAILED', lastError: 'boom' }
    });
  });

  it('keeps a successful publish successful when bookkeeping writes fail', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'u1', linkedinAccessToken: 'mock_token', linkedinId: 'member' });
    db.scheduledPost.findUnique.mockResolvedValue({ id: 'post-1', userId: 'u1', status: 'PROCESSING', title: 'Hello', imageUrl: null });
    db.scheduledPost.update.mockRejectedValue(new Error('db busy'));
    db.analyticsLog.create.mockRejectedValue(new Error('db busy'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(publishPost('post-1', 'u1')).resolves.toMatchObject({ success: true });
  });

  it('evaluates posting days in the given timezone', () => {
    // 2026-12-06T20:00Z is Sunday in UTC but Monday in Asia/Tokyo.
    const instant = new Date('2026-12-06T20:00:00Z');
    expect(isPostingDayAllowed('weekly', instant, '1', 1, 'UTC')).toBe(false);
    expect(isPostingDayAllowed('weekly', instant, '1', 1, 'Asia/Tokyo')).toBe(true);
  });
});

describe('autopilot clock and cap', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses the user timezone and supports overnight windows', () => {
    const overnight = { activeHoursStart: 22, activeHoursEnd: 6 };
    expect(isWithinActiveHours(overnight, 'UTC', new Date('2026-12-07T23:00:00Z'))).toBe(true);
    expect(isWithinActiveHours(overnight, 'UTC', new Date('2026-12-07T03:00:00Z'))).toBe(true);
    expect(isWithinActiveHours(overnight, 'UTC', new Date('2026-12-07T12:00:00Z'))).toBe(false);
    // 03:00 UTC is 08:30 in Kolkata.
    expect(isWithinActiveHours({ activeHoursStart: 8, activeHoursEnd: 22 }, 'Asia/Kolkata', new Date('2026-12-07T03:00:00Z'))).toBe(true);
    expect(isWithinActiveHours({ activeHoursStart: 0, activeHoursEnd: 24 }, 'UTC')).toBe(true);
    expect(isWithinActiveHours({ activeHoursStart: 8, activeHoursEnd: 8 }, 'UTC')).toBe(false);
  });

  it('counts delivered invites, not drafts', async () => {
    db.connectionRequest.count.mockResolvedValue(4);
    expect(await countAutopilotSendsToday('u1', 'UTC')).toBe(4);
    const where = db.connectionRequest.count.mock.calls[0][0].where;
    expect(where.OR[0].sentAt.gte).toBeInstanceOf(Date);
    expect(where.OR[1].status).toEqual({ in: ['SENT', 'ACCEPTED'] });
  });

  it('pauses for the day at the cap instead of disabling autopilot', async () => {
    db.autopilotConfig.findUnique.mockResolvedValue({ userId: 'u1', enabled: true, activeHoursStart: 0, activeHoursEnd: 24, automationEngine: 'LOCAL' });
    db.linkedInAccount.findFirst.mockResolvedValue(null);
    db.user.findUnique.mockResolvedValue({ timezone: 'UTC' });
    db.connectionRequest.count.mockResolvedValue(15);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await executeAutopilotSweepLocal('u1');

    expect(db.autopilotConfig.update).not.toHaveBeenCalled();
    expect(automation.getBrowserStatus).not.toHaveBeenCalled();
  });
});
