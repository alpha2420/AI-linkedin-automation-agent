// Plain-language names for activity events, and the pure logic behind the Activity log.
import {
  Bot, Building2, CircleAlert, CircleCheck, CirclePause, CirclePlay, CirclePlus, CircleX, Clock, FileCheck, FilePen, FilePlus, FileSpreadsheet,
  FileText, FileX, Gauge, History, Inbox, KeyRound, Link, LogIn, LogOut, MailCheck, MessageSquare, OctagonX, RotateCcw, SearchCheck, Send,
  ShieldAlert, SkipForward, SlidersHorizontal, Sparkles, Trash2, TriangleAlert, UserCheck, UserPen, UserPlus, UserSearch, UserX, type LucideIcon
} from 'lucide-react';
import type { ActivityItem } from './types';

export type ActivityTone = 'neutral' | 'good' | 'notice' | 'problem';
export interface ActivityMeta {
  label: string; Icon: LucideIcon; tone: ActivityTone;
  /** A robot step, hidden until asked for. */
  technical?: boolean;
  /** The stored sentence adds nothing once we can name the person. */
  generic?: boolean;
}
type Entry = [label: string, Icon: LucideIcon, tone: ActivityTone, generic?: boolean];

const GROUPS: Array<{ label: string; events: Record<string, Entry> }> = [
  { label: 'People and access', events: {
    IMPERSONATION_STARTED: ['Started viewing as a user', LogIn, 'notice', true],
    IMPERSONATION_ENDED: ['Stopped viewing as a user', LogOut, 'neutral', true],
    USER_CREATED: ['User created', UserPlus, 'good', true],
    USER_UPDATED: ['User profile updated', UserPen, 'neutral', true],
    USER_DEACTIVATED: ['User deactivated', UserX, 'notice', true],
    USER_REACTIVATED: ['User reactivated', UserCheck, 'good', true],
    USER_DELETED: ['User deleted', Trash2, 'notice'],
    USER_PASSWORD_RESET: ['Password reset issued', KeyRound, 'neutral', true],
    PASSWORD_RESET_REQUESTED: ['Password reset requested', KeyRound, 'notice'],
    CONNECT_ACCESS_REQUESTED: ['Asked to connect a platform', UserPlus, 'notice'],
    CONNECT_ACCESS_INVITED: ['Invited to connect a platform', MailCheck, 'good'],
    CONNECT_ACCESS_MODE_CHANGED: ['Who can connect changed', SlidersHorizontal, 'notice']
  } },
  { label: 'Campaigns and leads', events: {
    EMERGENCY_STOP: ['Emergency stop used', OctagonX, 'problem'],
    CAMPAIGN_CREATED: ['Campaign created', CirclePlus, 'neutral'],
    CAMPAIGN_STARTED: ['Campaign started', CirclePlay, 'good'],
    CAMPAIGN_RESUMED: ['Campaign resumed automatically', CirclePlay, 'good'],
    CAMPAIGN_PAUSED: ['Campaign paused', CirclePause, 'notice'],
    ACCOUNT_CAMPAIGNS_PAUSED: ['Pause all campaigns for an account', CirclePause, 'notice'],
    CAMPAIGN_FINISHED: ['Campaign finished', CircleCheck, 'good'],
    CAMPAIGN_DELETED: ['Campaign deleted', Trash2, 'notice'],
    DAILY_LIMIT_HIT: ['Daily limit reached', Gauge, 'notice'],
    LEADS_IMPORTED: ['Leads imported', FileSpreadsheet, 'good'],
    LEAD_DELETED: ['Lead deleted', Trash2, 'notice']
  } },
  { label: 'Outreach', events: {
    INVITE_SENT: ['Invitation sent', Send, 'good'],
    INVITE_ACCEPTED: ['Invitation accepted', UserCheck, 'good'],
    INVITE_EXPIRED: ['Invitation expired', Clock, 'neutral'],
    INVITE_FAILED: ['Invitation failed', CircleX, 'problem'],
    INVITE_RECONCILED: ['Invitation outcome reviewed', SearchCheck, 'neutral'],
    CONNECTED_DETECTED: ['Already connected', UserCheck, 'neutral'],
    PENDING_DETECTED: ['Invitation already pending', Clock, 'neutral'],
    PROFILE_SKIPPED: ['Profile skipped', SkipForward, 'neutral'],
    PROFILE_NOT_FOUND: ['Profile did not load', UserSearch, 'problem'],
    NOTE_FALLBACK: ['Continuing without a note', MessageSquare, 'notice'],
    WARMUP: ['Warm-up activity', Sparkles, 'neutral'],
    FOLLOWUP_SENT: ['Follow-up sent', Send, 'good'],
    FOLLOWUP_SKIPPED: ['Follow-up skipped', SkipForward, 'neutral'],
    FOLLOWUP_ERROR: ['Follow-up problem', CircleAlert, 'problem'],
    MESSAGE_ERROR: ['Message drafting problem', CircleAlert, 'notice'],
    WARNING: ['Warning', TriangleAlert, 'notice']
  } },
  { label: 'LinkedIn account', events: {
    LINKEDIN_SESSION_IMPORTED: ['LinkedIn session imported', Link, 'neutral'],
    SESSION_EXPIRED: ['LinkedIn sign-in expired', CircleAlert, 'problem'],
    CAPTCHA_DETECTED: ['LinkedIn security check needed', ShieldAlert, 'problem'],
    RESTRICTION_DETECTED: ['LinkedIn invitation limit detected', ShieldAlert, 'problem'],
    CONNECTION_ERROR: ['Browser connection failed', CircleX, 'problem'],
    INTERRUPTION: ['Run interrupted by an error', CircleAlert, 'problem'],
    COMPANY_WORKSPACE_QUEUED: ['Company workspace queued', Building2, 'neutral'],
    COMPANY_WORKSPACE_OPENED: ['Company workspace opened', Building2, 'neutral'],
    COMPANY_WORKSPACE_CLOSED: ['Company workspace closed', Building2, 'neutral']
  } },
  { label: 'Content and publishing', events: {
    ACCOUNT_POST_CREATED: ['Post created', FilePlus, 'neutral'],
    ACCOUNT_POST_SUBMITTED: ['Post sent for approval', FileText, 'neutral'],
    ACCOUNT_POST_RESUBMITTED: ['Post sent for approval again', FilePen, 'neutral'],
    ACCOUNT_PDF_POSTS_SUBMITTED: ['PDF posts sent for approval', FileText, 'neutral'],
    ACCOUNT_POST_APPROVED: ['Post approved', FileCheck, 'good'],
    ACCOUNT_POST_REJECTED: ['Post rejected', FileX, 'notice'],
    ACCOUNT_POST_RETRY_QUEUED: ['Post retry queued', RotateCcw, 'notice'],
    ACCOUNT_POST_PUBLISHED: ['Post published', Send, 'good'],
    COMPANY_CONTENT_CREATED: ['Company draft created', FilePlus, 'neutral'],
    COMPANY_CONTENT_UPDATED: ['Company draft updated', FilePen, 'neutral'],
    COMPANY_CONTENT_DELETED: ['Company draft deleted', Trash2, 'notice'],
    COMPANY_PERSONA_UPDATED: ['Company AI persona updated', Bot, 'neutral']
  } },
  { label: 'Inbox and chat', events: {
    CHAT_SWEEP: ['Inbox checked', Inbox, 'neutral'],
    CHAT_SWEEP_FAILED: ['Inbox check failed', CircleX, 'problem'],
    INBOX_REVIEW_UPDATED: ['Conversation review updated', MailCheck, 'neutral'],
    INBOX_RECORD_DELETED: ['Inbox record deleted', Trash2, 'notice']
  } }
];

const TECHNICAL = new Set([
  'ADAPTIVE_EXCEPTION', 'ADAPTIVE_RECOGNITION', 'BUTTON_FOUND', 'BUTTON_MISSING', 'BUTTON_SEARCHING', 'CONNECT_DIALOG_STATE', 'EXEC_STEP',
  'EXEC_SUMMARY', 'FOLLOWUP_GENERATED', 'FOLLOWUP_GENERATING', 'INVITE_SENDING', 'MESSAGE_GENERATED', 'MESSAGE_GENERATING', 'MESSAGE_INPUT_STATE',
  'MESSAGE_TYPING', 'OVERFLOW_OPENING', 'PROFILE_OPENING', 'RECOVERY', 'RETRY_SCHEDULED', 'RETRY_SEQUENCE', 'SESSION_CHECK', 'STATE_CHECKING',
  'UNRELATED_MODAL_DETECTED', 'URL_TRACE'
]);

const KNOWN = new Map(GROUPS.flatMap((group) => Object.entries(group.events)));

export function humanizeType(type: string): string {
  const words = type.replaceAll('_', ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Event';
}

/** Unknown types are never hidden: they get a readable name and keep their message. */
export function activityMeta(type: string): ActivityMeta {
  const entry = KNOWN.get(type);
  if (entry) return { label: entry[0], Icon: entry[1], tone: entry[2], generic: entry[3] };
  if (TECHNICAL.has(type)) return { label: humanizeType(type), Icon: SlidersHorizontal, tone: 'neutral', technical: true };
  return { label: humanizeType(type), Icon: History, tone: /FAILED|ERROR|EXCEPTION/.test(type) ? 'problem' : 'neutral' };
}

export interface TypeOptionGroup { label: string; options: Array<{ value: string; label: string }> }

export function activityTypeOptions(loadedTypes: string[]): TypeOptionGroup[] {
  const option = (value: string) => ({ value, label: activityMeta(value).label });
  const other = [...new Set(loadedTypes)].filter((type) => !KNOWN.has(type) && !TECHNICAL.has(type)).sort();
  return [
    ...GROUPS.map((group) => ({ label: group.label, options: Object.keys(group.events).map(option) })),
    ...(other.length ? [{ label: 'Other', options: other.map(option) }] : []),
    { label: 'Technical steps', options: [...TECHNICAL].map(option) }
  ];
}

/** "By Asha · User: Ben", with whichever half was recorded. */
export function peopleText(item: ActivityItem): string {
  const name = (person: ActivityItem['actor']) => person?.name || person?.email || '';
  return [name(item.actor) && `By ${name(item.actor)}`, name(item.target) && `User: ${name(item.target)}`].filter(Boolean).join(' · ');
}

/** Same event repeated back to back; items[0] is the newest. */
export interface ActivityRun { key: string; items: ActivityItem[] }
export interface ActivityDay { day: string; count: number; runs: ActivityRun[] }

const sameEvent = (a: ActivityItem, b: ActivityItem) =>
  a.type === b.type && a.message === b.message && a.accountId === b.accountId && a.campaignId === b.campaignId
  && a.actor?.id === b.actor?.id && a.target?.id === b.target?.id;

/** Groups newest-first events by UTC day (the same days the filters and CSV use). */
export function groupActivity(items: ActivityItem[]): ActivityDay[] {
  const days: ActivityDay[] = [];
  for (const item of items) {
    const day = item.createdAt.slice(0, 10);
    let group = days[days.length - 1];
    if (!group || group.day !== day) { group = { day, count: 0, runs: [] }; days.push(group); }
    group.count += 1;
    const run = group.runs[group.runs.length - 1];
    if (run && sameEvent(run.items[0], item)) { run.items.push(item); run.key = item.id; }
    else group.runs.push({ key: item.id, items: [item] });
  }
  return days;
}

export function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
