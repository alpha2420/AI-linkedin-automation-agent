import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';
import { dailyTrend, percent, topCampaigns } from '../services/analyticsReport';

const router = Router();

router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.userId!;

  try {
    // 1. Gather overall counts
    const totalPostsCreated = await prisma.scheduledPost.count({ where: { userId } });
    const totalPostsPublished = await prisma.scheduledPost.count({ where: { userId, status: 'PUBLISHED' } });
    const totalRepliesGenerated = await prisma.suggestedReply.count({ where: { userId } });
    const totalCommentsHandled = await prisma.commentSuggestion.count({ where: { userId } });

    // Real acceptance rate: accepted vs. all resolved (accepted/ignored/failed) invitations across this user's campaigns
    const userCampaignIds = (await prisma.campaign.findMany({ where: { userId }, select: { id: true } })).map(c => c.id);
    const acceptedCount = await prisma.campaignProspect.count({ where: { campaignId: { in: userCampaignIds }, status: 'ACCEPTED' } });
    // FAILED attempts never reached LinkedIn as invitations, so they are not "resolved" invites.
    const resolvedCount = await prisma.campaignProspect.count({ where: { campaignId: { in: userCampaignIds }, status: { in: ['ACCEPTED', 'IGNORED'] } } });
    const acceptanceRate = resolvedCount > 0 ? Math.round((acceptedCount / resolvedCount) * 100) : 0;

    // Connection invites actually sent: a recorded sentAt, or a status that implies one
    // (legacy rows). FAILED attempts are not sends.
    const connectionsSent = await prisma.campaignProspect.count({
      where: { campaignId: { in: userCampaignIds }, OR: [{ sentAt: { not: null } }, { status: { in: ['INVITED', 'ACCEPTED', 'IGNORED'] } }] }
    });

    // Inbox threads the AI has flagged as a qualified lead
    const qualifiedLeads = await prisma.suggestedReply.count({ where: { userId, qualificationStatus: 'Qualified' } });

    // 2. Classifications Breakdown
    const inboxReplies = await prisma.suggestedReply.findMany({
      where: { userId },
      select: { replyCategory: true }
    });

    const categoryBreakdown: Record<string, number> = {
      Sales: 0,
      'Job Opportunity': 0,
      Client: 0,
      Networking: 0,
      Support: 0,
      Spam: 0
    };

    inboxReplies.forEach(r => {
      if (categoryBreakdown[r.replyCategory] !== undefined) {
        categoryBreakdown[r.replyCategory]++;
      } else {
        categoryBreakdown[r.replyCategory] = 1;
      }
    });

    // 3. Sentiment Breakdown
    const comments = await prisma.commentSuggestion.findMany({
      where: { userId },
      select: { sentiment: true }
    });

    const sentimentBreakdown: Record<string, number> = {
      Positive: 0,
      Neutral: 0,
      Negative: 0,
      Question: 0
    };

    comments.forEach(c => {
      if (sentimentBreakdown[c.sentiment] !== undefined) {
        sentimentBreakdown[c.sentiment]++;
      } else {
        sentimentBreakdown[c.sentiment] = 1;
      }
    });

    // 4. Weekly Trend (Mock dates or aggregate logs from last 7 days)
    // We'll create a nice structure for the past 7 days to represent publishing trends
    const weeklyTrend = [];
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const today = new Date();

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(today.getDate() - i);
      const dayName = days[d.getDay()];
      
      // Count posts published or scheduled for this day
      const startOfDay = new Date(d.setHours(0, 0, 0, 0));
      const endOfDay = new Date(d.setHours(23, 59, 59, 999));

      const publishedCount = await prisma.scheduledPost.count({
        where: {
          userId,
          status: 'PUBLISHED',
          scheduledTime: {
            gte: startOfDay,
            lte: endOfDay
          }
        }
      });

      const generatedCount = await prisma.analyticsLog.count({
        where: {
          userId,
          actionType: 'post_generated',
          createdAt: {
            gte: startOfDay,
            lte: endOfDay
          }
        }
      });

      weeklyTrend.push({
        day: dayName,
        published: publishedCount,
        generated: generatedCount
      });
    }

    // 5. Outreach: campaign invites + single invites together, the numbers users ask about first.
    const since = new Date();
    since.setDate(since.getDate() - 13);
    since.setHours(0, 0, 0, 0);
    const [singleSent, singleAccepted, singleWaiting, campaignWaiting, followUpsSent, repliesSent, campaignRows, singleRows, campaigns, grouped] = await Promise.all([
      prisma.connectionRequest.count({ where: { userId, OR: [{ sentAt: { not: null } }, { status: { in: ['SENT', 'ACCEPTED'] } }] } }),
      prisma.connectionRequest.count({ where: { userId, status: 'ACCEPTED' } }),
      prisma.connectionRequest.count({ where: { userId, status: 'SENT' } }),
      prisma.campaignProspect.count({ where: { campaignId: { in: userCampaignIds }, status: 'INVITED' } }),
      prisma.campaignProspect.count({ where: { campaignId: { in: userCampaignIds }, followUpSentAt: { not: null } } }),
      prisma.suggestedReply.count({ where: { userId, status: 'REPLIED' } }),
      prisma.campaignProspect.findMany({
        where: { campaignId: { in: userCampaignIds }, OR: [{ sentAt: { gte: since } }, { acceptedAt: { gte: since } }] },
        select: { sentAt: true, acceptedAt: true },
      }),
      prisma.connectionRequest.findMany({
        where: { userId, OR: [{ sentAt: { gte: since } }, { acceptedAt: { gte: since } }] },
        select: { sentAt: true, acceptedAt: true },
      }),
      prisma.campaign.findMany({ where: { userId }, select: { id: true, name: true, status: true } }),
      prisma.campaignProspect.groupBy({ by: ['campaignId', 'status'], where: { campaignId: { in: userCampaignIds } }, _count: { _all: true } }),
    ]);
    const perCampaign = campaigns.map((c) => {
      const rows = grouped.filter((g) => g.campaignId === c.id);
      const n = (statuses: string[]) => rows.filter((g) => statuses.includes(g.status)).reduce((sum, g) => sum + g._count._all, 0);
      return { ...c, sent: n(['INVITED', 'ACCEPTED', 'IGNORED']), accepted: n(['ACCEPTED']) };
    });
    const invitesSent = connectionsSent + singleSent;
    const invitesAccepted = acceptedCount + singleAccepted;

    return res.json({
      outreach: {
        invitesSent,
        accepted: invitesAccepted,
        acceptanceRate: percent(invitesAccepted, invitesSent),
        waiting: campaignWaiting + singleWaiting,
        followUpsSent,
        repliesSent,
        bySource: {
          campaigns: { sent: connectionsSent, accepted: acceptedCount },
          single: { sent: singleSent, accepted: singleAccepted },
        },
        daily: dailyTrend([...campaignRows, ...singleRows], 14),
        topCampaigns: topCampaigns(perCampaign),
      },
      summary: {
        postsCreated: totalPostsCreated,
        postsPublished: totalPostsPublished,
        repliesGenerated: totalRepliesGenerated,
        commentsHandled: totalCommentsHandled,
        acceptanceRate,
        connectionsSent,
        qualifiedLeads
      },
      categoryBreakdown: Object.entries(categoryBreakdown).map(([name, value]) => ({ name, value })),
      sentimentBreakdown: Object.entries(sentimentBreakdown).map(([name, value]) => ({ name, value })),
      weeklyTrend
    });
  } catch (error) {
    console.error('Analytics aggregation error:', error);
    return res.status(500).json({ error: 'Failed to aggregate analytics' });
  }
});

export default router;
