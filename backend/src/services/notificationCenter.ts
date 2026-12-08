import prisma from '../db';
import { broadcastToUser } from './websocket';

export type NotificationType =
  | 'CAMPAIGN_STARTED'
  | 'CAMPAIGN_COMPLETED'
  | 'DAILY_LIMIT_REACHED'
  | 'BROWSER_DISCONNECTED'
  | 'SESSION_EXPIRED'
  | 'CAMPAIGN_FAILED'
  | 'CAMPAIGN_REVIEW_REQUIRED'
  | 'WORKER_OFFLINE'
  | 'QUEUE_FINISHED'
  | 'ENGAGEMENT_PAUSED';

/**
 * Send a notification to the user, storing it in the database and emitting it over WebSockets.
 */
export async function sendNotification(
  userId: string,
  campaignId: string | null,
  type: NotificationType,
  message: string
) {
  try {
    // 1. Persist to SQLite
    const notification = await prisma.notification.create({
      data: {
        userId,
        campaignId,
        type,
        message,
        read: false
      }
    });

    console.log(`[NotificationCenter] User ${userId} | Type ${type} | ${message}`);

    // 2. Broadcast via WebSockets
    broadcastToUser(userId, 'notification.received', notification);

    // 3. Mock Slack & Email integrations
    triggerSlackIntegrationMock(type, message);
    triggerEmailIntegrationMock(type, message);

    return notification;
  } catch (error) {
    console.error('[NotificationCenter] Failed to send notification:', error);
  }
}

function triggerSlackIntegrationMock(type: string, message: string) {
  // In production, this would make an Axios POST request to a Slack webhook url
  // e.g. axios.post(process.env.SLACK_WEBHOOK_URL, { text: `[${type}] ${message}` })
  // console.log(`[Slack Mock Webhook] Sending: [${type}] ${message}`);
}

function triggerEmailIntegrationMock(type: string, message: string) {
  // In production, this would send an email using SendGrid/Nodemailer
  // console.log(`[Email Mock Integration] Sending alerts to user email.`);
}
