import prisma from '../../db';
import { classifyWorkerHealth } from '../operationsHealth';
import { isApprovedAccountPost } from '../accountPublishing';
import { redactOperationalMessage } from './redact';

export type AttentionSeverity = 'critical' | 'warning' | 'info';
export type AttentionKind =
  | 'INVITE_REVIEW' | 'FOLLOWUP_REVIEW' | 'CONNECTION_REVIEW' | 'ACCOUNT_DISCONNECTED' | 'ACCOUNT_RESTRICTED'
  | 'WORKER_STALE' | 'JOB_FAILED' | 'POST_FAILED' | 'CAMPAIGN_SAFETY_PAUSED' | 'CONNECT_REQUEST';
export type AttentionActionType = 'OPEN_CAMPAIGN_REVIEW' | 'OPEN_ACCOUNT' | 'OPEN_HEALTH' | 'OPEN_INBOX' | 'OPEN_CAMPAIGNS' | 'RETRY_POST' | 'OPEN_USERS' | 'OPEN_PLATFORMS';

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  severity: AttentionSeverity;
  title: string;
  detail: string;
  count?: number;
  accountId?: string | null;
  accountName?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  userId?: string | null;
  createdAt: string;
  action: { type: AttentionActionType; targetId?: string | null; label: string };
}

export interface AttentionReport {
  generatedAt: string;
  counts: Record<AttentionSeverity, number>;
  items: AttentionItem[];
}

const MAX_ITEMS = 200;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SEVERITY_RANK: Record<AttentionSeverity, number> = { critical: 0, warning: 1, info: 2 };
const ACTIVE_CAMPAIGN_STATES = ['RUNNING', 'WAITING', 'PAUSED'];
// Window for restriction signals. LinkedIn restrictions are usually lifted within days; an old
// signal on an account that has since sent normally would only be noise.
const RESTRICTION_WINDOW_MS = 3 * DAY;
// A runner auto-pause is recognised only when its CAMPAIGN_PAUSED outreach event is the last
// thing that changed the campaign (campaign.updatedAt is bumped by every later edit/resume).
const SAFETY_PAUSE_WINDOW_MS = 14 * DAY;
const SAFETY_PAUSE_SLACK_MS = 5 * 60 * 1000;

const plural = (count: number, word: string, suffix = 's') => `${count} ${word}${count === 1 ? '' : suffix}`;
const iso = (value: Date | null | undefined, fallback: Date) => (value || fallback).toISOString();
const clip = (value: string, max = 240) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

export function sortAttentionItems(items: AttentionItem[]): AttentionItem[] {
  return [...items].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    || a.id.localeCompare(b.id));
}

export async function buildAttentionReport(now = new Date()): Promise<AttentionReport> {
  const lastDay = new Date(now.getTime() - DAY);
  const lastWeek = new Date(now.getTime() - 7 * DAY);
  const [inviteReviews, followUpReviews, connectionReviews, disconnectedAccounts, restrictionEvents, heartbeat, failedJobs, failedPosts, pausedCampaigns, connectRequests] = await Promise.all([
    prisma.campaignProspect.groupBy({ by: ['campaignId'], where: { status: 'REVIEW_REQUIRED' }, _count: { _all: true }, _max: { updatedAt: true } }),
    prisma.campaignProspect.groupBy({ by: ['campaignId'], where: { followUpError: { startsWith: 'FOLLOWUP_REVIEW_REQUIRED' } }, _count: { _all: true }, _max: { updatedAt: true } }),
    prisma.connectionRequest.groupBy({ by: ['userId'], where: { status: 'REVIEW_REQUIRED' }, _count: { _all: true }, _max: { createdAt: true } }),
    prisma.linkedInAccount.findMany({
      where: { status: 'DISCONNECTED' },
      select: {
        id: true, name: true, userId: true, updatedAt: true,
        campaigns: { where: { status: { in: ACTIVE_CAMPAIGN_STATES } }, select: { id: true } },
        chatAutomation: { select: { enabled: true } }
      }
    }),
    prisma.outreachEvent.findMany({
      where: {
        timestamp: { gte: new Date(now.getTime() - RESTRICTION_WINDOW_MS) },
        OR: [
          { type: 'RESTRICTION_DETECTED' },
          { type: 'CAMPAIGN_PAUSED', message: { contains: 'restriction', mode: 'insensitive' } }
        ]
      },
      select: { campaignId: true, message: true, timestamp: true, campaign: { select: { accountId: true, userId: true, linkedInAccount: { select: { name: true, status: true } } } } },
      orderBy: { timestamp: 'desc' },
      take: 500
    }),
    prisma.workerHeartbeat.findUnique({ where: { id: 'queue-worker' } }),
    prisma.job.groupBy({ by: ['type'], where: { status: 'FAILED', updatedAt: { gte: lastDay } }, _count: { _all: true }, _max: { updatedAt: true } }),
    prisma.scheduledPost.findMany({
      where: { status: 'FAILED', updatedAt: { gte: lastWeek } },
      select: { id: true, title: true, userId: true, linkedInAccountId: true, reviewStatus: true, lastError: true, updatedAt: true, linkedInAccount: { select: { name: true, status: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 100
    }),
    prisma.campaign.findMany({
      where: { status: 'PAUSED', updatedAt: { gte: new Date(now.getTime() - SAFETY_PAUSE_WINDOW_MS) } },
      select: { id: true, name: true, userId: true, accountId: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 500
    }),
    prisma.platformAccessRequest.findMany({
      where: { status: 'PENDING', user: { disabledAt: null } },
      select: { id: true, platform: true, userId: true, requestedAt: true, user: { select: { name: true, email: true } } },
      orderBy: { requestedAt: 'desc' },
      take: 100
    })
  ]);

  const items: AttentionItem[] = [];

  for (const request of connectRequests) {
    const platform = request.platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook';
    items.push({
      id: `connect-request:${request.id}`, kind: 'CONNECT_REQUEST', severity: 'warning',
      title: `${request.user.name || request.user.email} wants to connect ${platform}`,
      detail: 'Add them as a tester in the Meta app, then mark the invitation as sent.',
      accountId: null, accountName: null, campaignId: null, campaignName: null, userId: request.userId,
      createdAt: request.requestedAt.toISOString(),
      action: { type: 'OPEN_PLATFORMS', targetId: request.id, label: 'Open request' }
    });
  }

  // Campaign names/accounts for every campaign-grouped source, loaded once.
  const campaignIds = [...new Set([...inviteReviews, ...followUpReviews].map(row => row.campaignId))];
  const campaignRows = campaignIds.length
    ? await prisma.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true, name: true, userId: true, accountId: true, linkedInAccount: { select: { name: true } } } })
    : [];
  const campaignById = new Map(campaignRows.map(row => [row.id, row]));
  const campaignRefs = (campaignId: string) => {
    const campaign = campaignById.get(campaignId);
    return {
      campaignId,
      campaignName: campaign?.name || null,
      accountId: campaign?.accountId || null,
      accountName: campaign?.linkedInAccount?.name || null,
      userId: campaign?.userId || null
    };
  };

  for (const row of inviteReviews) {
    const count = row._count._all;
    const refs = campaignRefs(row.campaignId);
    items.push({
      id: `invite-review:${row.campaignId}`, kind: 'INVITE_REVIEW', severity: 'critical',
      title: `${plural(count, 'invitation')} need${count === 1 ? 's' : ''} review`,
      detail: `${refs.campaignName || 'A campaign'}: LinkedIn did not confirm ${count === 1 ? 'an invitation' : 'these invitations'}. Check LinkedIn and record the outcome; sending stays paused on this account until then.`,
      count, ...refs, createdAt: iso(row._max.updatedAt, now),
      action: { type: 'OPEN_CAMPAIGN_REVIEW', targetId: row.campaignId, label: 'Review invitations' }
    });
  }

  for (const row of followUpReviews) {
    const count = row._count._all;
    const refs = campaignRefs(row.campaignId);
    items.push({
      id: `followup-review:${row.campaignId}`, kind: 'FOLLOWUP_REVIEW', severity: 'warning',
      title: `${plural(count, 'follow-up')} need${count === 1 ? 's' : ''} review`,
      detail: `${refs.campaignName || 'A campaign'}: a follow-up send could not be confirmed. Check the LinkedIn conversation before sending again.`,
      count, ...refs, createdAt: iso(row._max.updatedAt, now),
      action: { type: 'OPEN_CAMPAIGNS', targetId: row.campaignId, label: 'Open campaign' }
    });
  }

  if (connectionReviews.length) {
    const users = await prisma.user.findMany({ where: { id: { in: connectionReviews.map(row => row.userId) } }, select: { id: true, name: true, email: true } });
    const userById = new Map(users.map(user => [user.id, user]));
    for (const row of connectionReviews) {
      const count = row._count._all;
      const user = userById.get(row.userId);
      items.push({
        id: `connection-review:${row.userId}`, kind: 'CONNECTION_REVIEW', severity: 'warning',
        title: `${plural(count, 'autopilot connection request')} need${count === 1 ? 's' : ''} review`,
        detail: `${user?.name || user?.email || 'A user'}: LinkedIn did not confirm ${count === 1 ? 'a connection request' : 'these connection requests'} sent by autopilot.`,
        count, userId: row.userId, accountId: null, accountName: null, campaignId: null, campaignName: null,
        createdAt: iso(row._max.createdAt, now),
        action: { type: 'OPEN_USERS', targetId: row.userId, label: 'Open user' }
      });
    }
  }

  for (const account of disconnectedAccounts) {
    const activeCampaigns = account.campaigns.length;
    const chatEnabled = Boolean(account.chatAutomation?.enabled);
    const urgent = activeCampaigns > 0 || chatEnabled;
    const reasons = [
      activeCampaigns ? `${plural(activeCampaigns, 'running, waiting or paused campaign')}` : null,
      chatEnabled ? 'chat automation enabled' : null
    ].filter(Boolean).join(' and ');
    items.push({
      id: `account-disconnected:${account.id}`, kind: 'ACCOUNT_DISCONNECTED', severity: urgent ? 'critical' : 'info',
      title: `${account.name} is signed out of LinkedIn`,
      detail: urgent
        ? `This account has ${reasons}. Automation cannot run until LinkedIn sign-in is confirmed.`
        : 'No campaign or chat automation depends on this account right now.',
      count: urgent ? activeCampaigns : undefined,
      accountId: account.id, accountName: account.name, userId: account.userId, campaignId: null, campaignName: null,
      createdAt: account.updatedAt.toISOString(),
      action: { type: 'OPEN_ACCOUNT', targetId: account.id, label: 'Open account' }
    });
  }

  // Restrictions are not stored on the account; the runner records them as outreach events.
  const restrictions = new Map<string, { latest: (typeof restrictionEvents)[number]; count: number }>();
  for (const event of restrictionEvents) {
    if (event.campaign.linkedInAccount?.status === 'ARCHIVED') continue;
    const key = event.campaign.accountId || `campaign:${event.campaignId}`;
    const existing = restrictions.get(key);
    if (existing) existing.count++;
    else restrictions.set(key, { latest: event, count: 1 });
  }
  for (const [key, { latest, count }] of restrictions) {
    const accountId = latest.campaign.accountId || null;
    const accountName = latest.campaign.linkedInAccount?.name || null;
    items.push({
      id: `account-restricted:${key}`, kind: 'ACCOUNT_RESTRICTED', severity: 'critical',
      title: `${accountName || 'A LinkedIn account'} hit a LinkedIn restriction`,
      detail: clip(`${redactOperationalMessage(latest.message)} Keep its campaigns paused until the limit clears.`),
      count, accountId, accountName, userId: latest.campaign.userId, campaignId: latest.campaignId, campaignName: null,
      createdAt: latest.timestamp.toISOString(),
      action: accountId ? { type: 'OPEN_ACCOUNT', targetId: accountId, label: 'Open account' } : { type: 'OPEN_CAMPAIGNS', targetId: latest.campaignId, label: 'Open campaign' }
    });
  }

  const workerStatus = classifyWorkerHealth(heartbeat?.updatedAt, now);
  if (workerStatus !== 'HEALTHY') {
    items.push({
      id: 'worker:queue-worker', kind: 'WORKER_STALE', severity: 'critical',
      title: workerStatus === 'OFFLINE' ? 'Queue worker has never reported' : 'Queue worker heartbeat is stale',
      detail: workerStatus === 'OFFLINE'
        ? 'No worker heartbeat exists. Campaigns, publishing and inbox automation will not run.'
        : `Last heartbeat ${heartbeat?.updatedAt.toISOString()}. Check the worker container.`,
      accountId: null, accountName: null, campaignId: null, campaignName: null, userId: null,
      createdAt: iso(heartbeat?.updatedAt, now),
      action: { type: 'OPEN_HEALTH', targetId: null, label: 'Open health' }
    });
  }

  for (const row of failedJobs) {
    const count = row._count._all;
    items.push({
      id: `job-failed:${row.type}`, kind: 'JOB_FAILED', severity: 'warning',
      title: `${plural(count, `${row.type} job`)} failed in the last 24 hours`,
      detail: 'Open operations health to see the most recent errors.',
      count, accountId: null, accountName: null, campaignId: null, campaignName: null, userId: null,
      createdAt: iso(row._max.updatedAt, now),
      action: { type: 'OPEN_HEALTH', targetId: null, label: 'Open health' }
    });
  }

  for (const post of failedPosts) {
    // POST /accounts/:accountId/workspace/publishing/:postId/retry only accepts approved
    // managed-account posts on a non-archived account; anything else is opened instead.
    const retryable = Boolean(post.linkedInAccountId) && post.linkedInAccount?.status !== 'ARCHIVED' && isApprovedAccountPost(post.reviewStatus);
    items.push({
      id: `post-failed:${post.id}`, kind: 'POST_FAILED', severity: 'warning',
      title: `Post “${clip(post.title, 80)}” failed to publish`,
      detail: clip(redactOperationalMessage(post.lastError) || 'Publishing failed without an error message.'),
      accountId: post.linkedInAccountId, accountName: post.linkedInAccount?.name || null, userId: post.userId, campaignId: null, campaignName: null,
      createdAt: post.updatedAt.toISOString(),
      action: retryable
        ? { type: 'RETRY_POST', targetId: post.id, label: 'Retry post' }
        : { type: 'OPEN_ACCOUNT', targetId: post.linkedInAccountId, label: 'Open account' }
    });
  }

  // Automatic safety pauses: the runner logs a CAMPAIGN_PAUSED outreach event when it stops a
  // campaign for an unconfirmed invite, sign-out, restriction, browser/proxy failure or three
  // consecutive failures. Manual admin pauses/starts after that event cancel the signal.
  const reviewCampaigns = new Set(inviteReviews.map(row => row.campaignId));
  const candidates = pausedCampaigns.filter(campaign => !reviewCampaigns.has(campaign.id));
  if (candidates.length) {
    const ids = candidates.map(campaign => campaign.id);
    const since = new Date(now.getTime() - SAFETY_PAUSE_WINDOW_MS);
    const [pauseEvents, adminChanges, accounts] = await Promise.all([
      prisma.outreachEvent.findMany({ where: { campaignId: { in: ids }, type: 'CAMPAIGN_PAUSED', timestamp: { gte: since } }, select: { campaignId: true, message: true, timestamp: true }, orderBy: { timestamp: 'desc' } }),
      prisma.adminActivity.findMany({ where: { campaignId: { in: ids }, type: { in: ['CAMPAIGN_STARTED', 'CAMPAIGN_PAUSED'] }, createdAt: { gte: since } }, select: { campaignId: true, createdAt: true } }),
      prisma.linkedInAccount.findMany({ where: { id: { in: candidates.map(c => c.accountId).filter((id): id is string => Boolean(id)) } }, select: { id: true, name: true } })
    ]);
    const latestPause = new Map<string, (typeof pauseEvents)[number]>();
    for (const event of pauseEvents) if (!latestPause.has(event.campaignId)) latestPause.set(event.campaignId, event);
    const accountName = new Map(accounts.map(account => [account.id, account.name]));
    for (const campaign of candidates) {
      const event = latestPause.get(campaign.id);
      if (!event) continue;
      if (campaign.updatedAt.getTime() - event.timestamp.getTime() > SAFETY_PAUSE_SLACK_MS) continue;
      if (adminChanges.some(change => change.campaignId === campaign.id && change.createdAt.getTime() >= event.timestamp.getTime())) continue;
      items.push({
        id: `safety-pause:${campaign.id}`, kind: 'CAMPAIGN_SAFETY_PAUSED', severity: 'warning',
        title: `${campaign.name} was paused automatically`,
        detail: clip(redactOperationalMessage(event.message)),
        campaignId: campaign.id, campaignName: campaign.name, accountId: campaign.accountId,
        accountName: campaign.accountId ? accountName.get(campaign.accountId) || null : null, userId: campaign.userId,
        createdAt: event.timestamp.toISOString(),
        action: { type: 'OPEN_CAMPAIGNS', targetId: campaign.id, label: 'Open campaign' }
      });
    }
  }

  const counts: Record<AttentionSeverity, number> = { critical: 0, warning: 0, info: 0 };
  for (const item of items) counts[item.severity]++;
  return { generatedAt: now.toISOString(), counts, items: sortAttentionItems(items).slice(0, MAX_ITEMS) };
}
