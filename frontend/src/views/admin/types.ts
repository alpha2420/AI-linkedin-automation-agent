// Shared types for the Admin Console. Response shapes mirror backend/src/routes/admin.ts and
// adminUsers.ts; the attention/search/settings/emergency-stop shapes follow the admin API contract.

export type AdminSection =
  | 'command' | 'health'
  | 'accounts' | 'campaigns' | 'leads' | 'inbox'
  | 'users' | 'setup' | 'platforms' | 'settings'
  | 'activity';

/** A one-shot request for the target section to focus something (open a review, scroll to an
 *  account, prefill a search). `nonce` changes on every navigation so repeated requests re-run. */
export interface AdminFocus {
  section: AdminSection;
  nonce: number;
  accountId?: string;
  campaignId?: string;
  reviewCampaignId?: string;
  userId?: string;
  userQuery?: string;
  leadQuery?: string;
  openAddAccount?: boolean;
  openImport?: boolean;
}
export type FocusRequest = Omit<AdminFocus, 'section' | 'nonce'>;

export interface User { id: string; name: string; email: string }
export interface CampaignSummary {
  id: string; name: string; status: string; invited?: number; pending?: number; processing?: number;
  failed?: number; skipped?: number; accepted?: number; totalProspects?: number;
}
export interface Account {
  id: string; name: string; username: string; status: string; dailyLimit: number;
  workingDays: string; workingHours: string; timezone: string; owner: User;
  companyName?: string | null; companyLinkedinUrl?: string | null; companyWorkspaceActive: boolean;
  browser: { status?: string; loggedIn?: boolean; loginCheckAvailable?: boolean; liveViewAvailable?: boolean };
  campaigns: CampaignSummary[];
  chatAutomation: { enabled: boolean; lastRunAt: string | null };
}
export interface AccountResponse { users: User[]; accounts: Account[]; unassignedCampaigns: CampaignSummary[] }

export interface CrmLead {
  id: string; firstName?: string | null; lastName?: string | null; fullName?: string | null;
  company?: string | null; jobTitle?: string | null; email?: string | null; linkedinUrl?: string | null;
  status: string; createdAt: string; import?: { fileName: string } | null;
  campaignProspects: Array<{ status: string; errorMessage?: string | null; campaign: { id: string; name: string } }>;
}
export interface LeadResponse { total: number; leads: CrmLead[] }

export interface Campaign {
  id: string; name: string; status: string; dailyLimit: number; user?: User;
  linkedInAccount?: { id: string; name: string; username: string } | null;
  counts?: Record<string, number>;
}
export type InvitationDecision = 'NOT_SENT' | 'INVITED' | 'ACCEPTED';
export interface CampaignReview {
  id: string; firstName?: string | null; lastName?: string | null; linkedinUrl: string | null;
  errorMessage?: string | null; lastAttempt?: string | null;
}
export interface CampaignReviewResponse { total: number; prospects: CampaignReview[] }

export interface Reply {
  id: string; senderName: string; linkedinUrl?: string | null; conversationText: string;
  suggestedText: string; replyCategory: string; status: string; crmReviewStatus: string; qualificationStatus: string;
  summary?: string | null; followUpAction?: string | null; createdAt: string;
  account?: { id: string; name: string; username: string } | null; user: User;
}
export interface InboxThread { key: string; latest: Reply; records: Reply[] }

export interface ActivityItem {
  id: string; type: string; message: string; createdAt: string; accountId?: string | null;
  campaignId?: string | null; accountName?: string | null; campaignName?: string | null;
  /** Missing when the event didn't record a person, or the user was deleted. */
  actor?: ActivityPerson | null; target?: ActivityPerson | null;
}
export interface ActivityPerson { id: string; name: string; email: string }
export interface ActivityFilters { type: string; from: string; to: string; limit: number }

export interface OperationsFailure { id: string; type: string; error?: string | null; updatedAt: string }
export interface OperationsAccount extends Account {
  readiness: { status: 'READY' | 'ATTENTION' | 'BLOCKED'; issues: string[] };
  failures: string[];
}
export type WorkerStatus = 'HEALTHY' | 'STALE' | 'OFFLINE';
export interface OperationsHealth {
  generatedAt: string;
  worker: { status: WorkerStatus; startedAt: string | null; lastHeartbeatAt: string | null };
  queue: { pending: number; processing: number; failedLast24Hours: number; oldestPendingAt: string | null; oldestProcessingAt: string | null };
  proxy: { configured: boolean; authenticationConfigured: boolean };
  warnings: string[];
  failures: OperationsFailure[];
  accounts: OperationsAccount[];
}

export type Severity = 'critical' | 'warning' | 'info';
export type AttentionKind =
  | 'INVITE_REVIEW' | 'FOLLOWUP_REVIEW' | 'CONNECTION_REVIEW' | 'ACCOUNT_DISCONNECTED' | 'ACCOUNT_RESTRICTED'
  | 'WORKER_STALE' | 'JOB_FAILED' | 'POST_FAILED' | 'CAMPAIGN_SAFETY_PAUSED' | 'CONNECT_REQUEST';
export type AttentionActionType =
  | 'OPEN_CAMPAIGN_REVIEW' | 'OPEN_ACCOUNT' | 'OPEN_HEALTH' | 'OPEN_INBOX' | 'OPEN_CAMPAIGNS' | 'RETRY_POST' | 'OPEN_USERS' | 'OPEN_PLATFORMS';
export interface AttentionItem {
  id: string; kind: AttentionKind; severity: Severity; title: string; detail: string; count?: number;
  accountId?: string; accountName?: string; campaignId?: string; campaignName?: string; userId?: string;
  createdAt: string;
  action: { type: AttentionActionType; targetId?: string; label: string };
}
export interface AttentionResponse {
  generatedAt: string;
  counts: Record<Severity, number>;
  items: AttentionItem[];
}

export interface EmergencyStopResult { pausedCampaigns: number; disabledChatAutomation: number; stoppedAt: string }
export interface BulkStatusResult { campaignId: string; ok: boolean; status?: string; error?: string }

export interface SettingsCheck { key: string; label: string; ok: boolean; severity: Severity; detail: string; fix?: string }
export interface SettingsStatus { nodeEnv: string; adminEmailCount: number; checks: SettingsCheck[] }

export interface SearchResults {
  users: Array<{ id: string; name: string; email: string }>;
  accounts: Array<{ id: string; name: string; username: string; status: string }>;
  campaigns: Array<{ id: string; name: string; status: string; accountName?: string | null }>;
  leads: Array<{ id: string; fullName?: string | null; company?: string | null; linkedinUrl?: string | null }>;
}

export interface ManagedUser {
  id: string; email: string; name: string; disabledAt: string | null;
  isAdmin: boolean; accounts: number; campaigns: number; createdAt: string;
  timezone?: string | null;
}
