import type { Prisma } from '@prisma/client';
import prisma from '../../db';

export interface ActivityFilter {
  type?: string | null;
  from?: Date | null;
  /** Exclusive upper bound. */
  to?: Date | null;
  /** Rows taken from each source before merging. */
  perSource: number;
  /** Rows returned after merging. */
  limit: number;
}

export interface ActivityRow {
  id: string;
  type: string;
  message: string;
  createdAt: Date;
  accountId: string | null;
  campaignId: string | null;
  leadId: string | null;
  metadata: string | null;
  accountName: string | null;
  campaignName: string | null;
  /** Who did it, and whose account it was about. Null when not recorded or the user is gone. */
  actor: ActivityPerson | null;
  target: ActivityPerson | null;
}

export interface ActivityPerson { id: string; name: string; email: string }

/** Reads { actorId, targetUserId } out of an event's metadata; anything unexpected means "not recorded". */
function peopleIds(metadata: string | null): { actorId?: string; targetUserId?: string } {
  try {
    const value = JSON.parse(metadata || '{}');
    return {
      ...(typeof value?.actorId === 'string' && value.actorId ? { actorId: value.actorId } : {}),
      ...(typeof value?.targetUserId === 'string' && value.targetUserId ? { targetUserId: value.targetUserId } : {})
    };
  } catch {
    return {};
  }
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Parses a YYYY-MM-DD query value as a UTC calendar day. Returns undefined when invalid. */
export function parseDay(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? undefined : date;
}

export const dayAfter = (date: Date) => new Date(date.getTime() + DAY_MS);
export const formatDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Merged admin-activity + outreach-event feed. With the default filter (no type/from/to,
 * 150 per source, 200 total) this is exactly the original GET /activity behaviour.
 */
export async function loadActivity(filter: ActivityFilter): Promise<ActivityRow[]> {
  const range = filter.from || filter.to ? { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lt: filter.to } : {}) } : undefined;
  const adminWhere: Prisma.AdminActivityWhereInput = {
    ...(filter.type ? { type: filter.type } : {}),
    ...(range ? { createdAt: range } : {})
  };
  const outreachWhere: Prisma.OutreachEventWhereInput = {
    ...(filter.type ? { type: filter.type } : {}),
    ...(range ? { timestamp: range } : {})
  };
  const [adminEvents, outreachEvents, accountNames, campaignNames] = await Promise.all([
    prisma.adminActivity.findMany({ where: adminWhere, orderBy: { createdAt: 'desc' }, take: filter.perSource }),
    prisma.outreachEvent.findMany({
      where: outreachWhere,
      include: { campaign: { select: { id: true, name: true, accountId: true, linkedInAccount: { select: { name: true } } } } },
      orderBy: { timestamp: 'desc' }, take: filter.perSource
    }),
    prisma.linkedInAccount.findMany({ select: { id: true, name: true } }),
    prisma.campaign.findMany({ select: { id: true, name: true } })
  ]);
  const accountNameById = new Map(accountNames.map((account) => [account.id, account.name]));
  const campaignNameById = new Map(campaignNames.map((campaign) => [campaign.id, campaign.name]));
  const people = new Map(adminEvents.map((event) => [event.id, peopleIds(event.metadata)]));
  const userIds = [...new Set([...people.values()].flatMap((ids) => [ids.actorId, ids.targetUserId]).filter((id): id is string => !!id))];
  const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } }) : [];
  const userById = new Map(users.map((user) => [user.id, user]));
  const person = (id?: string): ActivityPerson | null => (id && userById.get(id)) || null;
  return [
    ...adminEvents.map((event) => ({ id: `admin:${event.id}`, type: event.type, message: event.message, createdAt: event.createdAt, accountId: event.accountId, campaignId: event.campaignId, leadId: event.leadId, metadata: event.metadata, accountName: event.accountId ? accountNameById.get(event.accountId) || null : null, campaignName: event.campaignId ? campaignNameById.get(event.campaignId) || null : null, actor: person(people.get(event.id)?.actorId), target: person(people.get(event.id)?.targetUserId) })),
    ...outreachEvents.map((event) => ({ id: `outreach:${event.id}`, type: event.type, message: event.message, createdAt: event.timestamp, accountId: event.campaign.accountId, campaignId: event.campaignId, leadId: null, metadata: JSON.stringify({ prospectId: event.prospectId }), accountName: event.campaign.linkedInAccount?.name || null, campaignName: event.campaign.name, actor: null, target: null }))
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, filter.limit);
}

/** RFC 4180 quoting plus spreadsheet formula-injection neutralisation. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function activityCsv(rows: ActivityRow[]): string {
  const lines = [['time', 'type', 'account', 'campaign', 'message'].join(',')];
  for (const row of rows) {
    lines.push([row.createdAt.toISOString(), row.type, row.accountName, row.campaignName, row.message].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
