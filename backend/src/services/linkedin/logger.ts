import prisma from '../../db';
import { broadcastToUser } from '../websocket';

/**
 * Emit execution log to WebSocket and console
 */
export function emitExecutionLog(userId: string, campaignId: string, text: string) {
  const timestamp = new Date().toLocaleTimeString();
  console.log(`[Campaign ${campaignId}] ${text}`);
  broadcastToUser(userId, 'execution.log', { campaignId, text, timestamp });
}

/**
 * Log outreach timeline events in the DB and emit to WebSockets
 */
export async function logOutreachEvent(
  userId: string,
  campaignId: string,
  prospectId: string | null,
  type: string,
  message: string
) {
  try {
    const event = await prisma.outreachEvent.create({
      data: { campaignId, prospectId, type, message }
    });
    emitExecutionLog(userId, campaignId, `[${type}] ${message}`);
    broadcastToUser(userId, 'campaign.event', { campaignId, event });
    return event;
  } catch (error) {
    console.error('[OutreachEvent] Failed to save outreach event:', error);
  }
}
