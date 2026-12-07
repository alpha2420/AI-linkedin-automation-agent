import prisma from '../../db';

const LIMIT = 5;

export function parseSearchQuery(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const q = value.trim();
  return q.length >= 2 && q.length <= 100 ? q : null;
}

/** Global admin search. Returns identifiers and display fields only; never credentials. */
export async function globalSearch(q: string) {
  const contains = { contains: q, mode: 'insensitive' as const };
  const [users, accounts, campaigns, leads] = await Promise.all([
    prisma.user.findMany({ where: { OR: [{ name: contains }, { email: contains }] }, select: { id: true, name: true, email: true }, orderBy: { createdAt: 'desc' }, take: LIMIT }),
    prisma.linkedInAccount.findMany({ where: { OR: [{ name: contains }, { username: contains }] }, select: { id: true, name: true, username: true, status: true }, orderBy: { createdAt: 'desc' }, take: LIMIT }),
    prisma.campaign.findMany({ where: { name: contains }, select: { id: true, name: true, status: true, linkedInAccount: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: LIMIT }),
    prisma.crmLead.findMany({
      where: { OR: [{ fullName: contains }, { firstName: contains }, { lastName: contains }, { company: contains }, { email: contains }, { linkedinUrl: contains }] },
      select: { id: true, fullName: true, firstName: true, lastName: true, company: true, linkedinUrl: true },
      orderBy: { createdAt: 'desc' }, take: LIMIT
    })
  ]);
  return {
    users,
    accounts,
    campaigns: campaigns.map(campaign => ({ id: campaign.id, name: campaign.name, status: campaign.status, accountName: campaign.linkedInAccount?.name || null })),
    leads: leads.map(lead => ({
      id: lead.id,
      fullName: lead.fullName || [lead.firstName, lead.lastName].filter(Boolean).join(' ') || null,
      company: lead.company,
      linkedinUrl: lead.linkedinUrl
    }))
  };
}
