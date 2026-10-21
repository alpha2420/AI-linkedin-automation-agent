import prisma from '../db';
import { getBrowserStatus, replyActiveChat, replyAllUnreadChats } from './automation';
import { withAccountLock } from './accountLock';

const SWEEP_INTERVAL_MS = 60_000;

function isWithinAccountHours(account: { workingDays: string; workingHours: string; timezone: string }): boolean {
  try {
    const now = new Date();
    const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: account.timezone || 'UTC' }).format(now);
    const time = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: account.timezone || 'UTC' }).format(now);
    if (!account.workingDays.split(',').map((value) => value.trim()).includes(day)) return false;
    const [start, end] = account.workingHours.split('-').map((value) => value.trim());
    if (!start || !end) return true;
    return start <= end ? time >= start && time <= end : time >= start || time <= end;
  } catch {
    // Bad time-zone data must never make the service spam an inbox. It will wait until the
    // administrator corrects the account's schedule instead.
    return false;
  }
}

export async function getAccountChatAutomation(accountId: string) {
  const existing = await prisma.accountChatAutomation.findUnique({ where: { accountId } });
  if (existing) return existing;
  return prisma.accountChatAutomation.create({ data: { accountId } });
}

export async function updateAccountChatAutomation(accountId: string, enabled: boolean) {
  const account = await prisma.linkedInAccount.findUnique({ where: { id: accountId }, select: { companyWorkspaceActive: true, status: true } });
  if (!account) throw new Error('Managed account not found.');
  if (enabled && account.status !== 'CONNECTED') {
    throw new Error('Confirm LinkedIn sign-in before enabling chat automation.');
  }
  if (enabled && account.companyWorkspaceActive) {
    throw new Error('End this account’s company workspace before enabling chat automation.');
  }
  return prisma.accountChatAutomation.upsert({
    where: { accountId },
    create: { accountId, enabled },
    update: { enabled }
  });
}

/**
 * Runs inside the existing worker's ten-second campaign tick. Each enabled account is checked
 * no more than once a minute, only inside its configured working hours, and only if its own
 * browser is already running. It never opens a browser or sends campaign invitations.
 */
export async function processAccountChatAutomations() {
  const configurations = await prisma.accountChatAutomation.findMany({
    where: { enabled: true, account: { user: { disabledAt: null } } },
    include: { account: true }
  });

  for (const configuration of configurations) {
    const account = configuration.account;
    if (account.status !== 'CONNECTED' || account.companyWorkspaceActive || !isWithinAccountHours(account)) continue;
    if (configuration.lastRunAt && Date.now() - configuration.lastRunAt.getTime() < SWEEP_INTERVAL_MS) continue;

    // Claim this interval before entering the browser. The campaign worker itself is
    // single-flight, but the claim also keeps a server restart from immediately running the
    // same inbox sweep twice.
    await prisma.accountChatAutomation.update({ where: { id: configuration.id }, data: { lastRunAt: new Date() } });

    try {
      const browser = await getBrowserStatus(account.userId, account.id);
      if (browser.status !== 'RUNNING') continue;

      const outcome = await withAccountLock(account.id, async () => {
        // The configuration list was read before this account's lock was acquired. Check the
        // current flag inside the lock so a Company-mode reservation made in the meantime
        // always wins and no inbox navigation begins in the manual Page session.
        const current = await prisma.linkedInAccount.findUnique({ where: { id: account.id }, select: { companyWorkspaceActive: true, status: true } });
        if (!current || current.companyWorkspaceActive || current.status !== 'CONNECTED') return { skippedForCompanyWorkspace: true, active: null, unread: null };
        const active = await replyActiveChat(account.userId, false, account.id);
        const unread = await replyAllUnreadChats(account.userId, account.id);
        return { skippedForCompanyWorkspace: false, active, unread };
      });
      if (outcome.skippedForCompanyWorkspace) continue;
      const activeReply = outcome.active?.replied ? 1 : 0;
      const unreadReplies = Number(outcome.unread?.repliedCount || 0);
      const replyCount = activeReply + unreadReplies;
      // Empty checks happen every minute. They remain visible as lastRunAt on the account,
      // but keeping each of them in the CRM feed would drown the events that need attention.
      if (replyCount > 0) {
        await prisma.adminActivity.create({
          data: {
            accountId: account.id,
            type: 'CHAT_SWEEP',
            message: `Inbox checked for ${account.name}: ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'} sent.`,
            metadata: JSON.stringify({ activeReply, unreadReplies })
          }
        });
      }
    } catch (error: any) {
      console.error(`[Account Chat Automation] Inbox sweep failed for ${account.id}:`, error.message || error);
      await prisma.adminActivity.create({
        data: {
          accountId: account.id,
          type: 'CHAT_SWEEP_FAILED',
          message: `Inbox check failed for ${account.name}: ${error.message || 'Unknown error'}`
        }
      }).catch(() => {});
    }
  }
}
