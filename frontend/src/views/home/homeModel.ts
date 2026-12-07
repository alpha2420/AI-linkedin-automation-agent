import { latestReplyPerConversation } from '../../lib/inboxGrouping';
import { needsReply } from '../inbox/inboxModel';
import { campaignStatus, type CampaignSummary } from '../campaigns/campaignModel';

export interface HomeInputs {
  threads: Array<{ status: string; senderName: string; linkedinUrl: string | null; createdAt: string; conversationStatus?: string }>;
  comments: Array<{ status: string }>;
  invites: Array<{ status: string }>;
  leads: Array<{ status: string }>;
  campaigns: CampaignSummary[];
}

export type TodoKey = 'messages' | 'comments' | 'invites' | 'inviteIssues' | 'leads' | 'campaigns';

export interface TodoItem { key: TodoKey; count: number; label: string; target: string; urgent?: boolean }

/** Everything waiting for the user, most urgent first. Only non-zero items are returned. */
export function homeTodo(i: HomeInputs): TodoItem[] {
  const threads = latestReplyPerConversation(i.threads);
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  const counts = {
    messages: threads.filter((t) => needsReply(t.status, 'message')).length,
    comments: i.comments.filter((c) => needsReply(c.status)).length,
    invites: i.invites.filter((d) => d.status === 'PENDING').length,
    inviteIssues: i.invites.filter((d) => d.status === 'FAILED' || d.status === 'REVIEW_REQUIRED').length,
    leads: i.leads.filter((p) => p.status === 'QUALIFIED' || p.status === 'DISCOVERED').length,
    campaigns: i.campaigns.filter((c) => campaignStatus(c) === 'ATTENTION').length,
  };
  const items: TodoItem[] = [
    { key: 'campaigns', count: counts.campaigns, label: plural(counts.campaigns, 'Campaign needs a review', 'Campaigns need a review'), target: 'connections', urgent: true },
    { key: 'inviteIssues', count: counts.inviteIssues, label: plural(counts.inviteIssues, 'Invite needs attention', 'Invites need attention'), target: 'connections', urgent: true },
    { key: 'messages', count: counts.messages, label: plural(counts.messages, 'Message to reply to', 'Messages to reply to'), target: 'inbox' },
    { key: 'comments', count: counts.comments, label: plural(counts.comments, 'Comment to reply to', 'Comments to reply to'), target: 'inbox' },
    { key: 'invites', count: counts.invites, label: plural(counts.invites, 'Single invite ready to send', 'Single invites ready to send'), target: 'connections' },
    { key: 'leads', count: counts.leads, label: plural(counts.leads, 'New lead to review', 'New leads to review'), target: 'inbox' },
  ];
  return items.filter((t) => t.count > 0);
}

/** Running campaigns first, then the ones that need review, then paused; at most `limit`. */
export function campaignsToShow(list: CampaignSummary[], limit = 4): CampaignSummary[] {
  const rank: Record<string, number> = { ATTENTION: 0, ACTIVE: 1, PAUSED: 2, DRAFT: 3, COMPLETED: 4, STOPPED: 5 };
  return [...list].sort((a, b) => (rank[campaignStatus(a)] ?? 9) - (rank[campaignStatus(b)] ?? 9)).slice(0, limit);
}

export function greeting(hour: number): string {
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
