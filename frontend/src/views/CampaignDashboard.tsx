import { WS_BASE_URL } from '../config';
import { showToast } from '../toast';
import { apiRequest } from '../lib/apiClient';
import { usePolling } from '../hooks/usePolling';
import { toCsv } from '../lib/csv';
import { reconnectDelay, shouldReconnect } from '../lib/wsReconnect';
import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Pause,
  Trash2,
  TrendingUp,
  Clock,
  Users,
  CheckCircle2,
  XCircle,
  ChevronLeft,
  RefreshCw,
  FileSpreadsheet,
  Send,
  AlertTriangle,
  CalendarClock,
  Activity,
  Hand,
  MessageCircle,
  Mail
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer
} from 'recharts';
import { Card } from '../components/ui/Card';
import { Badge, type BadgeStatus } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { cn } from '../lib/cn';
import { Tabs } from '../components/ui/Tabs';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { Spinner } from '../components/ui/Spinner';

interface CampaignDashboardProps {
  campaignId: string;
  token: string;
  onBackToList: () => void;
}

interface Prospect {
  id: string;
  linkedinUrl: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  jobTitle: string | null;
  email: string | null;
  location: string | null;
  status: string; // PENDING, PROCESSING, REVIEW_REQUIRED, INVITED, ACCEPTED, IGNORED, FAILED, SKIPPED, BLOCKED
  personalizedMessage: string | null;
  errorMessage: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
  followUpSentAt: string | null;
  followUpMessage: string | null;
  followUpError: string | null;
  /** They wrote to us after the invite; follow-ups stop. */
  repliedAt?: string | null;
  /** Warm-up visit done; the invite waits warmUpWaitHours after it. */
  warmedAt?: string | null;
  warmUpResult?: string | null;
}

interface Metrics {
  total: number;
  sent: number;
  accepted: number;
  ignored: number;
  failed: number;
  reviewRequired: number;
  pending: number;
  successRate: number;
  daysEstimated: number;
  estimatedCompletion: string;
}

interface CampaignRuntime {
  workerHealth: 'HEALTHY' | 'STALE' | 'OFFLINE';
  scheduleOpen: boolean;
  sentToday: number | null;
  campaignLimit: number;
  accountSentToday: number | null;
  accountLimit: number | null;
  /** Invites from this LinkedIn account in the last 7 days, all sources (older servers omit it). */
  accountWeek?: number | null;
  weeklyLimit?: number | null;
  slowedBecause?: string | null;
  outstandingInvites: number;
  maxPending: number;
  waitReason: string;
}

interface CampaignDetail {
  id: string;
  name: string;
  status: string; // RUNNING, PAUSED, COMPLETED
  dailyLimit: number;
  workingDays: string;
  workingHours: string;
  randomDelay: number;
  timezone: string;
  messageOption: string;
  messageTemplate: string | null;
  followUpEnabled: boolean;
  warmUpEnabled?: boolean;
  warmUpWaitHours?: number;
  createdAt: string;
}

const PROSPECT_LABEL: Record<string, string> = {
  PENDING: 'In queue', PROCESSING: 'Sending…', REVIEW_REQUIRED: 'Needs review', INVITED: 'Invited', ACCEPTED: 'Accepted',
  FAILED: 'Failed', IGNORED: 'Ignored', SKIPPED: 'Skipped', BLOCKED: 'Blocked', CONNECTED: 'Already connected',
};
const WARMUP_LABEL: Record<string, string> = {
  LIKED: 'Visited, liked their post', ALREADY_LIKED: 'Visited, post already liked', VISITED: 'Visited profile',
  NO_RECENT_POST: 'Visited (no recent post to like)', UNAVAILABLE: 'Profile could not be opened', FAILED: 'Warm-up did not work',
};
const PROSPECT_FILTERS = ['PENDING', 'INVITED', 'ACCEPTED', 'REVIEW_REQUIRED', 'FAILED', 'IGNORED', 'SKIPPED', 'BLOCKED', 'PROCESSING'];

const prospectStatusBadge: Record<string, BadgeStatus> = {
  ACCEPTED: 'success',
  INVITED: 'info',
  PENDING: 'neutral',
  PROCESSING: 'warning',
  FAILED: 'danger',
  IGNORED: 'neutral',
  SKIPPED: 'neutral',
  BLOCKED: 'danger',
  REVIEW_REQUIRED: 'warning',
};

export default function CampaignDashboard({ campaignId, onBackToList }: CampaignDashboardProps) {
  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [runtime, setRuntime] = useState<CampaignRuntime | null>(null);
  const [logs, setLogs] = useState<{ text: string; timestamp: string }[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggleLoading, setToggleLoading] = useState(false);

  // Search & Filters for leads
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<'terminal' | 'timeline' | 'notifications'>('terminal');

  const logsEndRef = useRef<HTMLDivElement>(null);

  // Fetch campaign details
  const fetchCampaignDetails = async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const data = await apiRequest<{ campaign: CampaignDetail; prospects: Prospect[]; metrics: Metrics; runtime: CampaignRuntime; logs: { text: string; timestamp: string }[] }>(`/api/linkedin/campaigns/${campaignId}`);
      setCampaign(data.campaign);
      setProspects(data.prospects);
      setMetrics(data.metrics);
      setRuntime(data.runtime);
      setLogs(data.logs);

      // Fetch timeline events
      const timelineData = await apiRequest<any[]>(`/api/linkedin/campaigns/${campaignId}/timeline`);
      setEvents(timelineData);

      // Fetch notifications
      const notifData = await apiRequest<any[]>(`/api/linkedin/campaigns/notifications/unread`);
      setNotifications(notifData);
    } catch (e) {
      console.error('Fetch campaign details error:', e);
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  // Listen for WebSocket updates in real-time
  useEffect(() => {
    fetchCampaignDetails(true);

    let socket: WebSocket | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let attempt = 0;
    let failedConnects = 0;

    const connectWS = () => {
      if (disposed) return;
      // Authenticated by the httpOnly session cookie, which the browser sends with the upgrade
      // request — the token is deliberately not put in the URL (logs, proxies, history).
      const wsUrl = WS_BASE_URL + '/ws';
      let opened = false;
      socket = new WebSocket(wsUrl);

      socket.onopen = () => {
        opened = true;
        attempt = 0;
        failedConnects = 0;
        console.log('[WebSocket] Connected to Campaign Dashboard.');
      };

      socket.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          const { event: eventName, data: payload } = parsed;

          if (payload.campaignId !== campaignId) return;

          switch (eventName) {
            case 'execution.log':
              setLogs((prev) => {
                const exists = prev.some(l => l.text === payload.text && l.timestamp === payload.timestamp);
                if (exists) return prev;
                return [...prev, { text: payload.text, timestamp: payload.timestamp }];
              });
              break;

            case 'prospect.updated':
              setProspects((prev) =>
                prev.map((p) => p.id === payload.prospect.id ? payload.prospect : p)
              );
              break;

            case 'campaign.updated':
              setCampaign((prev) => prev ? { ...prev, status: payload.status } : null);
              setMetrics(payload.metrics);
              break;

            case 'campaign.event':
              setEvents((prev) => [payload.event, ...prev.filter((e: any) => e.id !== payload.event.id)]);
              break;

            case 'notification.received':
              setNotifications((prev) => [payload, ...prev.filter((n: any) => n.id !== payload.id)]);
              break;
          }
        } catch (e) {
          console.error('[WebSocket] Message parsing error:', e);
        }
      };

      socket.onclose = (e) => {
        if (disposed) return;
        if (!opened) failedConnects++;
        if (!shouldReconnect(e.code, failedConnects)) {
          console.warn('[WebSocket] Not reconnecting (code ' + e.code + '). Falling back to polling.', e.reason);
          return;
        }
        const delay = reconnectDelay(attempt++);
        console.log(`[WebSocket] Connection closed. Reconnecting in ${Math.round(delay / 1000)}s...`, e.reason);
        reconnectTimeout = setTimeout(connectWS, delay);
      };

      socket.onerror = (err) => {
        console.error('[WebSocket] Socket error:', err);
      };
    };

    connectWS();

    return () => {
      disposed = true;
      if (reconnectTimeout) {
        clearTimeout(reconnectTimeout);
      }
      if (socket) {
        socket.onclose = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.close();
      }
    };
  }, [campaignId]);

  // Secondary safety polling (every 15s instead of 4s to reduce overhead) — catches anything a
  // dropped/missed WebSocket message would otherwise leave stale.
  usePolling(() => fetchCampaignDetails(false), 15000);

  // Scroll logs terminal to bottom when new logs arrive
  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const [warmUpSaving, setWarmUpSaving] = useState(false);
  const toggleWarmUp = async () => {
    if (!campaign) return;
    setWarmUpSaving(true);
    try {
      const next = await apiRequest<{ warmUpEnabled: boolean; warmUpWaitHours: number }>(`/api/linkedin/campaigns/${campaign.id}/warm-up`, {
        method: 'PATCH',
        body: { enabled: !campaign.warmUpEnabled, waitHours: campaign.warmUpWaitHours ?? 24 },
      });
      setCampaign((prev) => prev ? { ...prev, ...next } : prev);
      showToast(next.warmUpEnabled
        ? `Warm-up on: each person gets a profile visit and a like first, then the invite ${next.warmUpWaitHours}h later.`
        : 'Warm-up off: invites go out directly.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not change the warm-up setting.', 'error');
    } finally {
      setWarmUpSaving(false);
    }
  };

  const toggleCampaignStatus = async () => {
    if (!campaign || toggleLoading) return;
    setToggleLoading(true);

    const newStatus = campaign.status === 'RUNNING' ? 'PAUSED' : 'RUNNING';
    try {
      await apiRequest(`/api/linkedin/campaigns/${campaignId}/status`, {
        method: 'PATCH',
        body: { status: newStatus }
      });
      await fetchCampaignDetails(false);
    } catch (e: any) {
      console.error(e);
      showToast(e?.message || `Failed to ${newStatus === 'RUNNING' ? 'resume' : 'pause'} campaign`, 'error');
    } finally {
      setToggleLoading(false);
    }
  };

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteCampaign = async () => {
    setDeleting(true);
    try {
      await apiRequest(`/api/linkedin/campaigns/${campaignId}`, { method: 'DELETE' });
      onBackToList();
    } catch (e: any) {
      // e.g. the 409 guard against deleting a RUNNING campaign or one with a prospect still
      // mid-flight — previously silently did nothing, leaving the campaign sitting there with
      // no indication why the delete didn't go through.
      console.error(e);
      showToast(e?.message || 'Failed to delete campaign', 'error');
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const markNotificationRead = async (nid: string) => {
    try {
      await apiRequest(`/api/linkedin/campaigns/notifications/${nid}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.filter((n) => n.id !== nid));
    } catch (e: any) {
      console.error(e);
      showToast(e?.message || 'Failed to mark notification as read', 'error');
    }
  };

  const retryLead = async (pid: string) => {
    try {
      await apiRequest(`/api/linkedin/campaigns/prospects/${pid}/retry`, { method: 'POST' });
      await fetchCampaignDetails(false);
    } catch (e: any) {
      console.error(e);
      showToast(e?.message || 'Failed to retry prospect', 'error');
    }
  };

  const reconcileLead = async (prospect: Prospect, decision: 'NOT_SENT' | 'INVITED' | 'ACCEPTED') => {
    const label = decision === 'NOT_SENT' ? 'not sent and ready to retry' : decision.toLowerCase();
    if (!window.confirm(`Check ${prospect.linkedinUrl} on LinkedIn first. Confirm this invitation is ${label}?`)) return;
    try {
      await apiRequest(`/api/linkedin/campaigns/prospects/${prospect.id}/reconcile`, {
        method: 'POST',
        body: { decision, confirmedOnLinkedIn: true }
      });
      await fetchCampaignDetails(false);
      showToast('Invitation outcome saved. Resume the campaign when all reviews are done.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not save the invitation outcome', 'error');
    }
  };

  const exportProspectsCSV = () => {
    if (prospects.length === 0) return;

    const csvContent = toCsv([
      ['First Name', 'Last Name', 'Company', 'Job Title', 'Email', 'Location', 'Status', 'LinkedIn URL', 'Message Sent', 'Sent At'],
      ...prospects.map((p) => [
        p.firstName, p.lastName, p.company, p.jobTitle, p.email, p.location,
        p.status, p.linkedinUrl, p.personalizedMessage, p.sentAt
      ])
    ]);

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `${campaign?.name.replace(/\s+/g, '_')}_prospects_report.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  // Real per-day breakdown computed from each prospect's actual sentAt/acceptedAt
  // timestamps — no fabricated ratios or hardcoded placeholder numbers. Days with zero
  // activity genuinely show zero, which is the honest signal a trend chart should give.
  const getChartData = () => {
    const days: { name: string; Sent: number; Accepted: number }[] = [];
    const today = new Date();

    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const dayName = d.toLocaleDateString(undefined, { weekday: 'short' });

      const sentCount = prospects.filter(p => p.sentAt && isSameDay(new Date(p.sentAt), d)).length;
      const acceptedCount = prospects.filter(p => p.acceptedAt && isSameDay(new Date(p.acceptedAt), d)).length;

      days.push({ name: dayName, Sent: sentCount, Accepted: acceptedCount });
    }

    return days;
  };

  if (loading || !campaign || !metrics) {
    return (
      <div className="h-96 flex flex-col justify-center items-center gap-4 text-xs text-muted-foreground">
        <Spinner size="lg" />
        <span>Syncing Real-Time Campaign Context...</span>
      </div>
    );
  }

  // Calculate Progress Percent
  const progressPercent = metrics.total > 0 ? Math.round(((metrics.total - metrics.pending - (metrics.reviewRequired || 0)) / metrics.total) * 100) : 0;

  const invitesOut = metrics.sent + metrics.accepted + (metrics.ignored || 0);
  const acceptRate = invitesOut > 0 ? Math.round((metrics.accepted / invitesOut) * 100) : null;
  const followUpsSent = prospects.filter(p => p.followUpSentAt).length;
  const repliedCount = prospects.filter(p => p.repliedAt).length;
  const isRunning = ['RUNNING', 'WAITING'].includes(campaign.status);
  const funnel = [
    { label: 'People', value: metrics.total, sub: 'in this campaign', icon: Users, tone: 'from-slate-50 text-slate-700 ring-slate-200', bar: 'bg-slate-400' },
    { label: 'Invites sent', value: invitesOut, sub: metrics.total ? `${Math.round((invitesOut / metrics.total) * 100)}% of people` : '—', icon: Send, tone: 'from-sky-50 text-sky-700 ring-sky-200', bar: 'bg-sky-500' },
    { label: 'Accepted', value: metrics.accepted, sub: acceptRate === null ? 'No invites yet' : `${acceptRate}% acceptance`, icon: CheckCircle2, tone: 'from-teal-50 text-teal-700 ring-teal-200', bar: 'bg-teal-500' },
    { label: 'Follow-ups', value: followUpsSent, sub: !campaign.followUpEnabled ? 'follow-up is off' : repliedCount ? `${repliedCount} replied first, skipped` : 'messages after accept', icon: TrendingUp, tone: 'from-violet-50 text-violet-700 ring-violet-200', bar: 'bg-violet-500' },
  ];
  const failedCount = prospects.filter(p => p.status === 'FAILED').length;

  const filteredProspects = prospects.filter(p => statusFilter === 'all' || p.status === statusFilter);

  const columns: DataTableColumn<Prospect>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (p) => (
        <>
          <a href={p.linkedinUrl} target="_blank" rel="noreferrer" className="hover:underline text-accent font-bold">
            {`${p.firstName || ''} ${p.lastName || ''}`.trim() || 'LinkedIn Member'}
          </a>
          {p.email && <span className="block text-[11px] text-muted-foreground font-normal mt-0.5">{p.email}</span>}
        </>
      ),
    },
    { key: 'company', header: 'Company', render: (p) => p.company || '-' },
    { key: 'jobTitle', header: 'Job title', render: (p) => p.jobTitle || '-' },
    { key: 'location', header: 'Location', render: (p) => p.location || '-' },
    {
      key: 'message',
      header: 'Note',
      className: 'max-w-[200px] truncate',
      render: (p) => p.personalizedMessage
        ? <span title={p.personalizedMessage}>{p.personalizedMessage}</span>
        : <span className="text-muted-foreground italic">No message generated</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (p) => (
        <>
          <Badge status={prospectStatusBadge[p.status] || 'neutral'} size="xs" pulse={p.status === 'PROCESSING'}>
            {PROSPECT_LABEL[p.status] || p.status}
          </Badge>
          {p.status === 'FAILED' && (
            <button
              onClick={() => retryLead(p.id)}
              className="ml-2 px-1.5 py-0.5 text-[10px] bg-accent/10 hover:bg-accent/20 text-accent rounded transition-colors font-bold"
            >
              Retry
            </button>
          )}
          {p.status === 'REVIEW_REQUIRED' && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              <button onClick={() => reconcileLead(p, 'NOT_SENT')} className="rounded border border-border px-1.5 py-1 text-[11px] font-semibold hover:bg-muted">Not sent</button>
              <button onClick={() => reconcileLead(p, 'INVITED')} className="rounded border border-border px-1.5 py-1 text-[11px] font-semibold hover:bg-muted">Invited</button>
              <button onClick={() => reconcileLead(p, 'ACCEPTED')} className="rounded border border-border px-1.5 py-1 text-[11px] font-semibold hover:bg-muted">Accepted</button>
            </div>
          )}
          {p.errorMessage && (
            <span className="block text-[10px] text-danger mt-1 max-w-[120px] truncate" title={p.errorMessage}>
              Error: {p.errorMessage}
            </span>
          )}
          {p.warmedAt && (p.status === 'PENDING' || p.warmUpResult === 'LIKED') && (
            <span className="block text-[10px] text-highlight-foreground mt-1 font-bold" title={`Warm-up ${new Date(p.warmedAt).toLocaleString()}`}>
              <Hand className="mr-0.5 inline h-3 w-3 align-[-2px]" aria-hidden /> {WARMUP_LABEL[p.warmUpResult || ''] || 'Warmed up'}
              {p.status === 'PENDING' && campaign.warmUpEnabled && (() => {
                const at = new Date(new Date(p.warmedAt).getTime() + (campaign.warmUpWaitHours ?? 24) * 3600_000);
                return at.getTime() > Date.now() ? ` · invite after ${at.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ' · invite next';
              })()}
            </span>
          )}
          {p.status === 'ACCEPTED' && p.repliedAt && !p.followUpSentAt ? (
            <span className="block text-[10px] text-primary mt-1 font-bold" title="They wrote to you, so no follow-up is sent. Continue in the Inbox.">
              <MessageCircle className="mr-0.5 inline h-3 w-3 align-[-2px]" aria-hidden /> Replied, follow-up skipped
            </span>
          ) : p.status === 'ACCEPTED' && campaign.followUpEnabled && (
            p.followUpSentAt ? (
              <span className="block text-[10px] text-success mt-1 font-bold" title={p.followUpMessage || ''}>
                <Mail className="mr-0.5 inline h-3 w-3 align-[-2px]" aria-hidden /> Follow-up sent
              </span>
            ) : p.followUpError ? (
              <span className="block text-[10px] text-danger mt-1 max-w-[120px] truncate" title={p.followUpError}>
                Follow-up error: {p.followUpError}
              </span>
            ) : (
              <span className="block text-[10px] text-muted-foreground mt-1">Follow-up pending</span>
            )
          )}
        </>
      ),
    },
    {
      key: 'sentAt',
      header: 'Sent',
      className: 'text-muted-foreground text-[11px] whitespace-nowrap',
      render: (p) => p.sentAt ? new Date(p.sentAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—',
    },
  ];

  return (
    <div className="space-y-6">

      {/* Header */}
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="bg-gradient-to-r from-highlight-soft/80 via-card to-card px-6 pt-5 pb-6">
          <button onClick={onBackToList} className="mb-3 inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground transition hover:text-primary">
            <ChevronLeft className="h-3.5 w-3.5" /> All campaigns
          </button>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="truncate text-2xl font-bold text-foreground">{campaign.name}</h2>
                <Badge status={(metrics.reviewRequired || 0) > 0 ? 'danger' : isRunning ? 'success' : campaign.status === 'COMPLETED' ? 'info' : campaign.status === 'PAUSED' ? 'warning' : 'neutral'} pulse={isRunning}>
                  {(metrics.reviewRequired || 0) > 0 ? 'Needs review' : isRunning ? 'Running' : campaign.status === 'PAUSED' ? 'Paused' : campaign.status === 'COMPLETED' ? 'Completed' : campaign.status.charAt(0) + campaign.status.slice(1).toLowerCase()}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1"><Send className="h-3.5 w-3.5" /> {campaign.dailyLimit} invites / day</span>
                <span className="inline-flex items-center gap-1"><CalendarClock className="h-3.5 w-3.5" /> {campaign.workingDays.replace(/,/g, ', ')} · {campaign.workingHours} {campaign.timezone}</span>
                <span>Note: {campaign.messageOption === 'AI' ? 'written by AI' : campaign.messageOption === 'CUSTOM' ? 'your template' : 'no note'}</span>
                {campaign.followUpEnabled && <span className="rounded-full bg-violet-50 px-2 py-0.5 font-semibold text-violet-700">Follow-up on</span>}
                <button type="button" onClick={() => void toggleWarmUp()} disabled={warmUpSaving}
                  title={campaign.warmUpEnabled ? 'Click to turn warm-up off' : 'Visit each profile and like their latest post before inviting'}
                  className={cn('rounded-full px-2 py-0.5 font-semibold transition disabled:opacity-50',
                    campaign.warmUpEnabled ? 'bg-highlight-soft text-highlight-foreground ring-1 ring-highlight/40 hover:bg-highlight/30' : 'border border-dashed border-border text-muted-foreground hover:border-primary/40 hover:text-primary')}>
                  <Hand className="mr-1 inline h-3 w-3 align-[-2px]" aria-hidden />{campaign.warmUpEnabled ? `Warm-up on · invite ${campaign.warmUpWaitHours ?? 24}h later` : 'Turn on warm-up'}
                </button>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {campaign.status !== 'COMPLETED' && (
                <Button
                  variant={isRunning ? 'secondary' : 'primary'}
                  loading={toggleLoading}
                  disabled={!isRunning && (metrics.reviewRequired || 0) > 0}
                  onClick={toggleCampaignStatus}
                  className={isRunning ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' : ''}
                >
                  {isRunning ? <><Pause className="h-4 w-4" /> Pause</> : <><Play className="h-4 w-4" /> {campaign.status === 'PAUSED' ? 'Resume' : 'Start'}</>}
                </Button>
              )}
              <Button variant="secondary" onClick={exportProspectsCSV} title="Download every person and their status as CSV">
                <FileSpreadsheet className="h-4 w-4" /> <span className="hidden md:inline">Export</span>
              </Button>
              <button type="button" onClick={() => setConfirmDelete(true)} title="Delete campaign" aria-label="Delete campaign"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Progress */}
        <div className="border-t border-border px-6 py-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="font-semibold text-foreground">Progress <span className="ml-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">{progressPercent}%</span></span>
            <span className="text-xs text-muted-foreground">
              {metrics.reviewRequired > 0 ? 'Waiting for invitation review'
                : metrics.pending > 0 ? `${metrics.pending.toLocaleString()} in queue · done around ${metrics.estimatedCompletion} (${metrics.daysEstimated} day${metrics.daysEstimated === 1 ? '' : 's'})`
                : 'Everyone has been contacted'}
            </span>
          </div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
            {[[metrics.accepted, 'bg-teal-500'], [metrics.sent, 'bg-sky-400'], [metrics.ignored || 0, 'bg-slate-300'], [metrics.failed + (metrics.reviewRequired || 0), 'bg-rose-400']].map(([n, cls], i) =>
              (n as number) > 0 ? <span key={i} className={cn('h-full transition-all duration-700', cls as string)} style={{ width: `${((n as number) / Math.max(1, metrics.total)) * 100}%` }} /> : null)}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-teal-500" />Accepted {metrics.accepted}</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-sky-400" />Waiting {metrics.sent}</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-slate-300" />Ignored {metrics.ignored || 0}</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-rose-400" />Failed / review {metrics.failed + (metrics.reviewRequired || 0)}</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-muted ring-1 ring-border" />In queue {metrics.pending}</span>
          </div>
        </div>
      </div>

      {(metrics.reviewRequired || 0) > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="flex-1">
            <strong>{metrics.reviewRequired} invitation{metrics.reviewRequired === 1 ? '' : 's'} need review.</strong>{' '}
            A send was interrupted or LinkedIn didn’t confirm it. Open each profile, check whether the invite went out, then record the result below. The campaign stays paused until every review is done.
          </div>
          <Button size="sm" variant="secondary" onClick={() => setStatusFilter('REVIEW_REQUIRED')}>Show reviews</Button>
        </div>
      )}

      {/* Funnel */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {funnel.map((f) => (
          <div key={f.label} className={cn('rounded-2xl bg-gradient-to-br to-card p-4 ring-1', f.tone)}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold opacity-80">{f.label}</span>
              <f.icon className="h-4 w-4 opacity-70" />
            </div>
            <p className="mt-2 text-3xl font-bold tabular-nums text-foreground">{f.value.toLocaleString()}</p>
            <p className="mt-0.5 text-xs opacity-80">{f.sub}</p>
          </div>
        ))}
      </div>

      {runtime && (
        <div className="rounded-2xl border border-border bg-card p-4 shadow-sm" aria-label="Campaign operating status">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-highlight-soft text-highlight-foreground"><Activity className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">Right now</p>
              <p className="text-xs text-muted-foreground">{runtime.waitReason}</p>
            </div>
            <Badge status={runtime.workerHealth === 'HEALTHY' ? 'success' : 'danger'} size="xs">{runtime.workerHealth === 'HEALTHY' ? 'Sender online' : `Sender ${runtime.workerHealth.toLowerCase()}`}</Badge>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
            {[
              ['Sent today (campaign)', runtime.sentToday === null ? '—' : `${runtime.sentToday} / ${runtime.campaignLimit}`, runtime.sentToday !== null ? runtime.sentToday / Math.max(1, runtime.campaignLimit) : 0],
              ['Sent today (account)', runtime.accountSentToday === null ? '—' : `${runtime.accountSentToday} / ${runtime.accountLimit}`, runtime.accountSentToday !== null && runtime.accountLimit ? runtime.accountSentToday / runtime.accountLimit : 0],
              ['This week (account)', runtime.accountWeek == null || !runtime.weeklyLimit ? '—' : `${runtime.accountWeek} / ${runtime.weeklyLimit}`, runtime.accountWeek != null && runtime.weeklyLimit ? runtime.accountWeek / runtime.weeklyLimit : 0],
              ['Waiting for answer', `${runtime.outstandingInvites} / ${runtime.maxPending}`, runtime.outstandingInvites / Math.max(1, runtime.maxPending)],
              ['Working hours', runtime.scheduleOpen ? 'Open now' : 'Closed now', runtime.scheduleOpen ? 1 : 0],
            ].map(([label, value, ratio]) => (
              <div key={label as string} className="rounded-xl bg-muted/50 px-3 py-2.5">
                <p className="text-[11px] font-medium text-muted-foreground">{label as string}</p>
                <p className="mt-0.5 text-sm font-bold tabular-nums text-foreground">{value as string}</p>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-border"><div className={cn('h-full rounded-full', (ratio as number) >= 1 ? 'bg-amber-500' : 'bg-primary')} style={{ width: `${Math.min(100, (ratio as number) * 100)}%` }} /></div>
              </div>
            ))}
          </div>
          {runtime.accountWeek != null && runtime.weeklyLimit ? (
            <p className="mt-3 text-xs text-muted-foreground">
              Every invite from this LinkedIn account counts toward the weekly limit, including single invites, Co-Pilot and lead-finder invites. {Math.max(0, runtime.weeklyLimit - runtime.accountWeek)} left in the last 7 days; older invites drop off day by day.
            </p>
          ) : null}
          {runtime.slowedBecause && <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">{runtime.slowedBecause}</p>}
          {failedCount > 0 && <p className="mt-3 text-xs text-rose-600">{failedCount} send{failedCount === 1 ? '' : 's'} failed. Filter by “Failed” below to retry them.</p>}
        </div>
      )}

      {/* Main Charts & Live Log Terminal split */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Left Area Chart */}
        <Card className="lg:col-span-3 space-y-4">
          <div className="flex justify-between items-center">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-foreground">Last 7 days</h4>
              <p className="text-xs text-muted-foreground">Invites sent and accepted each day.</p>
            </div>
            <div className="flex gap-3 text-[11px] font-bold">
              <span className="flex items-center gap-1 text-sky-600">
                <span className="w-2 h-2 rounded bg-sky-500" /> Invites sent
              </span>
              <span className="flex items-center gap-1 text-success">
                <span className="w-2 h-2 rounded bg-success" /> Accepted
              </span>
            </div>
          </div>

          <div className="h-52 w-full text-[11px] font-mono">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={getChartData()} margin={{ top: 5, right: 5, left: -25, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorSent" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.25}/>
                    <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0}/>
                  </linearGradient>
                  <linearGradient id="colorAccepted" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0d9488" stopOpacity={0.2}/>
                    <stop offset="95%" stopColor="#0d9488" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.1} />
                <XAxis dataKey="name" stroke="#64748b" />
                <YAxis stroke="#64748b" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#042f2e',
                    borderColor: '#134e4a',
                    borderRadius: '8px',
                    color: '#f8fafc',
                    fontSize: '10px'
                  }}
                />
                <Area type="monotone" dataKey="Sent" stroke="#0ea5e9" strokeWidth={2} fillOpacity={1} fill="url(#colorSent)" />
                <Area type="monotone" dataKey="Accepted" stroke="#0d9488" strokeWidth={2} fillOpacity={1} fill="url(#colorAccepted)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>

        {/* Right Live Log & Timeline Panel — intentionally kept as a dark terminal surface in
            both light/dark app themes, matching a console/code-editor convention rather than
            the flat-card default used everywhere else. */}
        <div className="lg:col-span-2 p-5 bg-teal-950 border border-teal-900 rounded-xl flex flex-col justify-between h-[290px] shadow-xl relative overflow-hidden">
          <div className="absolute top-0 right-0 w-24 h-24 bg-teal-500/5 rounded-full blur-xl pointer-events-none" />

          <div className="flex justify-between items-center pb-2 border-b border-teal-900 shrink-0 relative z-10">
            <Tabs
              items={[
                { value: 'terminal', label: 'Terminal' },
                { value: 'timeline', label: 'Timeline' },
                {
                  value: 'notifications',
                  label: 'Alerts',
                  badge: notifications.length > 0 ? <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" /> : undefined,
                },
              ]}
              value={activeTab}
              onChange={(v) => setActiveTab(v as typeof activeTab)}
              variant="underline"
              className="border-b-0 [&_button]:text-slate-500 [&_button]:hover:text-slate-300 [&_button.text-accent]:text-teal-400"
            />
            <span className="w-2 h-2 rounded-full bg-teal-500 animate-pulse" />
          </div>

          {/* Tab content area */}
          <div className="flex-1 overflow-y-auto font-mono text-[11px] text-slate-300 py-3 space-y-2 relative z-10">
            {activeTab === 'terminal' && (
              logs.length === 0 ? (
                <span className="text-slate-500 italic block text-center py-20">Waiting for background runner events...</span>
              ) : (
                logs.map((log, index) => (
                  <div key={index} className="flex gap-2 items-start hover:bg-slate-800/20 py-0.5 px-1 rounded transition-colors">
                    <span className="text-slate-600 shrink-0">[{log.timestamp}]</span>
                    <span className="leading-relaxed whitespace-pre-wrap">{log.text}</span>
                  </div>
                ))
              )
            )}

            {activeTab === 'timeline' && (
              events.length === 0 ? (
                <span className="text-slate-500 italic block text-center py-20">No timeline events recorded yet.</span>
              ) : (
                events.map((evt, idx) => (
                  <div key={idx} className="flex gap-2 items-start border-l border-slate-800 pl-2 ml-1 py-0.5 hover:bg-slate-800/10 transition-colors">
                    <span className="text-slate-500 font-bold shrink-0">{new Date(evt.timestamp).toLocaleTimeString()}</span>
                    <span className={`px-1 py-0.5 rounded text-[10px] font-bold ${
                      evt.type.includes('SENT') || evt.type.includes('SUCCESS')
                        ? 'bg-teal-500/15 text-teal-400 border border-teal-500/10'
                        : evt.type.includes('ERROR') || evt.type.includes('FAILED')
                          ? 'bg-rose-500/15 text-rose-400 border border-rose-500/10'
                          : 'bg-teal-500/15 text-teal-300 border border-teal-500/10'
                    }`}>{evt.type}</span>
                    <span className="text-slate-300 leading-relaxed">{evt.message}</span>
                  </div>
                ))
              )
            )}

            {activeTab === 'notifications' && (
              notifications.length === 0 ? (
                <span className="text-slate-500 italic block text-center py-20">Zero active system notifications. All clear!</span>
              ) : (
                notifications.map((notif, index) => (
                  <div key={index} className="p-2 border border-slate-800/60 bg-slate-950/40 rounded flex justify-between items-start gap-2">
                    <div className="space-y-0.5">
                      <span className="text-rose-400 font-bold text-[10px] uppercase tracking-wider block">{notif.type}</span>
                      <p className="text-slate-300 leading-normal">{notif.message}</p>
                    </div>
                    <button
                      onClick={() => markNotificationRead(notif.id)}
                      className="text-[10px] bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold px-1.5 py-0.5 rounded transition-colors shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                ))
              )
            )}
            <div ref={logsEndRef} />
          </div>
        </div>
      </div>

      {/* Campaign Prospects leads table */}
      <Card className="space-y-4">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
          <div className="space-y-0.5">
            <h4 className="text-sm font-semibold text-foreground">People in this campaign</h4>
            <p className="text-xs text-muted-foreground">Everyone you uploaded, the note they get, and where they are now.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[['all', 'All', prospects.length] as const, ...PROSPECT_FILTERS.map((k) => [k, PROSPECT_LABEL[k], prospects.filter(p => p.status === k).length] as const).filter(([, , n]) => n > 0)].map(([k, label, n]) => (
            <button key={k} type="button" onClick={() => setStatusFilter(k)}
              className={cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition', statusFilter === k ? 'bg-foreground text-background' : 'bg-card text-muted-foreground ring-1 ring-border hover:text-foreground')}>
              {label}<span className="tabular-nums opacity-70">{n}</span>
            </button>
          ))}
        </div>

        <DataTable
          columns={columns}
          rows={filteredProspects}
          rowKey={(p) => p.id}
          searchable
          searchPlaceholder="Search prospects..."
          searchFields={(p) => [`${p.firstName || ''} ${p.lastName || ''}`, p.company, p.jobTitle]}
          maxHeight="max-h-[300px]"
          emptyState={<div className="text-center py-16 text-muted-foreground text-xs">No prospects match this filter.</div>}
        />
      </Card>

      <ConfirmDialog
        open={confirmDelete}
        danger
        busy={deleting}
        title="Delete this campaign?"
        message={<>“{campaign.name}”, its people and its activity log will be removed. Invites already sent on LinkedIn stay sent. A running campaign must be paused first.</>}
        confirmLabel="Delete campaign"
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void deleteCampaign()}
      />
    </div>
  );
}
