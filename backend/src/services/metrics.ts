import prisma from '../db';
import { getActiveQueueLength } from './queueManager';
import { getActiveBrowserCount } from './automation';

export interface CampaignMetricsReport {
  campaignId: string;
  name: string;
  totalProspects: number;
  sentCount: number;
  acceptedCount: number;
  ignoredCount: number;
  failedCount: number;
  pendingCount: number;
  successRate: number;
  acceptanceRate: number;
  failureReasonBreakdown: Record<string, number>;
  averageExecutionTimeSeconds: number;
}

export interface SystemMetricsReport {
  campaignsCount: number;
  prospectsCount: number;
  totalSentCount: number;
  totalAcceptedCount: number;
  totalFailedCount: number;
  successRatePercent: number;
  acceptanceRatePercent: number;
  queueLength: number;
  activeSessions: number;
  dailySendsCount: number;
  hourlyThroughput: number;
  failureReasons: Record<string, number>;
}

/**
 * Fetch detailed metrics for a specific campaign
 */
export async function getCampaignMetrics(campaignId: string): Promise<CampaignMetricsReport | null> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: { prospects: true }
  });

  if (!campaign) return null;

  const total = campaign.prospects.length;
  const sent = campaign.prospects.filter(p => p.status === 'INVITED').length;
  const accepted = campaign.prospects.filter(p => p.status === 'ACCEPTED').length;
  const ignored = campaign.prospects.filter(p => p.status === 'IGNORED').length;
  const failed = campaign.prospects.filter(p => p.status === 'FAILED').length;
  const pending = campaign.prospects.filter(p => p.status === 'PENDING' || p.status === 'PROCESSING').length;

  // FAILED attempts never became invitations; they are reported separately, not as sends.
  const totalOutbound = sent + accepted + ignored;
  const successRate = totalOutbound > 0 ? Math.round((accepted / totalOutbound) * 100) : 0;
  const acceptanceRate = totalOutbound > 0 ? Math.round((accepted / totalOutbound) * 100) : 0;

  // Failure reasons breakdown
  const failureReasonBreakdown: Record<string, number> = {};
  campaign.prospects.forEach((p) => {
    if (p.status === 'FAILED' && p.errorMessage) {
      // Extract error code, e.g. [CAPTCHA_TRIGGERED]
      const match = p.errorMessage.match(/^\[(.*?)\]/);
      const code = match ? match[1] : 'UNKNOWN_ERROR';
      failureReasonBreakdown[code] = (failureReasonBreakdown[code] || 0) + 1;
    }
  });

  // Real execution-duration tracking (start-to-finish per prospect) isn't captured yet —
  // report 0 rather than a fabricated constant until that instrumentation exists.
  const averageExecutionTimeSeconds = 0;

  return {
    campaignId,
    name: campaign.name,
    totalProspects: total,
    sentCount: sent,
    acceptedCount: accepted,
    ignoredCount: ignored,
    failedCount: failed,
    pendingCount: pending,
    successRate,
    acceptanceRate,
    failureReasonBreakdown,
    averageExecutionTimeSeconds
  };
}

/**
 * Fetch global system metrics for monitoring
 */
export async function getGlobalSystemMetrics(): Promise<SystemMetricsReport> {
  const campaignsCount = await prisma.campaign.count();
  const prospectsCount = await prisma.campaignProspect.count();
  const totalSentCount = await prisma.campaignProspect.count({ where: { status: 'INVITED' } });
  const totalAcceptedCount = await prisma.campaignProspect.count({ where: { status: 'ACCEPTED' } });
  const totalFailedCount = await prisma.campaignProspect.count({ where: { status: 'FAILED' } });

  const totalOutbound = await prisma.campaignProspect.count({
    where: { OR: [{ sentAt: { not: null } }, { status: { in: ['INVITED', 'ACCEPTED', 'IGNORED'] } }] }
  });
  const successRatePercent = totalOutbound > 0 ? Math.round((totalAcceptedCount / totalOutbound) * 100) : 0;
  const acceptanceRatePercent = totalOutbound > 0 ? Math.round((totalAcceptedCount / totalOutbound) * 100) : 0;

  const queueLength = getActiveQueueLength();
  const activeSessions = getActiveBrowserCount();

  // Hourly / Daily throughput
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  // UTC day, matching the documented reporting window. sentAt is the confirmed send time;
  // updatedAt also moves on acceptance checks and failures, so it is not a send metric.
  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);

  const hourlyThroughput = await prisma.campaignProspect.count({
    where: { sentAt: { gte: oneHourAgo } }
  });

  const dailySendsCount = await prisma.campaignProspect.count({
    where: { sentAt: { gte: startOfToday } }
  });

  // Failure reasons aggregation across all campaigns
  const failureReasons: Record<string, number> = {};
  const failedProspects = await prisma.campaignProspect.findMany({
    where: { status: 'FAILED' },
    select: { errorMessage: true }
  });

  failedProspects.forEach((p) => {
    if (p.errorMessage) {
      const match = p.errorMessage.match(/^\[(.*?)\]/);
      const code = match ? match[1] : 'UNKNOWN_ERROR';
      failureReasons[code] = (failureReasons[code] || 0) + 1;
    }
  });

  return {
    campaignsCount,
    prospectsCount,
    totalSentCount,
    totalAcceptedCount,
    totalFailedCount,
    successRatePercent,
    acceptanceRatePercent,
    queueLength,
    activeSessions,
    dailySendsCount,
    hourlyThroughput,
    failureReasons
  };
}
