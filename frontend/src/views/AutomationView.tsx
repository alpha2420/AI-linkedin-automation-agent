import { useCallback, useEffect, useState } from 'react';
import {
  Bot, MessageSquare, UserPlus, MessagesSquare, PenSquare, Clock, RefreshCw, ChevronDown, Webhook, Save,
  CheckCircle2, XCircle, Loader2, ListChecks,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Toggle } from '../components/ui/Toggle';
import { Badge } from '../components/ui/Badge';
import { LinkedInStatusBar } from '../components/LinkedInStatusBar';
import { apiRequest } from '../lib/apiClient';
import { usePolling } from '../hooks/usePolling';
import { scheduleTimeZoneLabel } from '../lib/timezone';
import { announceCopilot, onCopilotChange } from '../lib/copilot';
import { showToast } from '../toast';
import { cn } from '../lib/cn';
import {
  JOB_STATUS, POST_INTERVALS, activeHoursError, activeHoursText, countByStatus, hourLabel, jobDetail, jobLabel, type Job,
} from './settings/automationModel';

interface N8nConfig {
  automationEngine: 'LOCAL' | 'N8N';
  n8nPublishPostWebhook: string;
  n8nSendConnectionWebhook: string;
  n8nReplyMessageWebhook: string;
  n8nReplyCommentWebhook: string;
  n8nQualifiedLeadWebhook: string;
}

interface AutopilotStatus { enabled: boolean; status?: string; activeHoursStart?: number; activeHoursEnd?: number; timezone?: string; lastRun?: string | null }

interface AutomationViewProps {
  token: string | null;
  onOpenLinkedIn?: () => void;
}

const selectClass = 'w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/15';
const HOURS = Array.from({ length: 25 }, (_, h) => h);

const WEBHOOKS: Array<{ key: keyof N8nConfig; label: string }> = [
  { key: 'n8nPublishPostWebhook', label: 'Publish a post' },
  { key: 'n8nSendConnectionWebhook', label: 'Send an invite' },
  { key: 'n8nReplyMessageWebhook', label: 'Reply to a message' },
  { key: 'n8nReplyCommentWebhook', label: 'Reply to a comment' },
  { key: 'n8nQualifiedLeadWebhook', label: 'New qualified lead (CRM)' },
];

const COPILOT_DOES = [
  { icon: MessageSquare, text: 'Reads new messages and drafts replies in your Inbox' },
  { icon: MessagesSquare, text: 'Brings new comments on your posts into the Inbox' },
  { icon: UserPlus, text: 'Accepts incoming connection requests' },
  { icon: Bot, text: 'Sends the replies and invites you approved' },
  { icon: PenSquare, text: 'Publishes posts, if auto-posting is on below' },
];

function statusIcon(status: string) {
  if (status === 'COMPLETED') return <CheckCircle2 className="h-3.5 w-3.5" />;
  if (status === 'FAILED') return <XCircle className="h-3.5 w-3.5" />;
  if (status === 'PROCESSING') return <Loader2 className="h-3.5 w-3.5 animate-spin" />;
  return <Clock className="h-3.5 w-3.5" />;
}

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export default function AutomationView({ token, onOpenLinkedIn }: AutomationViewProps) {
  const [copilot, setCopilot] = useState<AutopilotStatus>({ enabled: false, activeHoursStart: 8, activeHoursEnd: 22 });
  const [autoPost, setAutoPost] = useState({ enabled: false, interval: 8 });
  const [busy, setBusy] = useState<string | null>(null);
  const [workflow, setWorkflow] = useState<N8nConfig | null>(null);
  const [workflowSaving, setWorkflowSaving] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const loadCopilot = useCallback(async () => {
    try {
      const [a, p] = await Promise.all([
        apiRequest<AutopilotStatus>('/api/automation/autopilot/status'),
        apiRequest<{ autoPostEnabled: boolean; autoPostIntervalHours?: number }>('/api/automation/autopilot/autopost/status'),
      ]);
      setCopilot(a);
      setAutoPost({ enabled: p.autoPostEnabled, interval: p.autoPostIntervalHours ?? 8 });
    } catch (e) { console.error(e); }
  }, []);

  const loadJobs = useCallback(async () => {
    setJobsLoading(true);
    try { setJobs(await apiRequest<Job[]>('/api/automation/jobs')); } catch (e) { console.error(e); } finally { setJobsLoading(false); }
  }, []);

  useEffect(() => {
    if (!token) return;
    loadCopilot();
    loadJobs();
    apiRequest<N8nConfig>('/api/n8n/config').then(setWorkflow).catch((e) => console.error(e));
  }, [token, loadCopilot, loadJobs]);

  useEffect(() => onCopilotChange((on) => setCopilot((c) => ({ ...c, enabled: on }))), []);
  usePolling(loadJobs, 8000, !!token);
  usePolling(loadCopilot, 15000, !!token);

  const start = copilot.activeHoursStart ?? 8;
  const end = copilot.activeHoursEnd ?? 22;
  const tz = scheduleTimeZoneLabel(copilot.timezone ?? null);

  // Every control saves on change, so nothing is lost by forgetting a Save button.
  const saveCopilot = async (next: { enabled?: boolean; start?: number; end?: number }) => {
    const body = { enabled: next.enabled ?? copilot.enabled, activeHoursStart: next.start ?? start, activeHoursEnd: next.end ?? end };
    const err = activeHoursError(body.activeHoursStart, body.activeHoursEnd);
    if (err) { showToast(err, 'error'); return; }
    setBusy('copilot');
    try {
      const r = await apiRequest<{ status: AutopilotStatus }>('/api/automation/autopilot/toggle', { method: 'POST', body });
      setCopilot((c) => ({ ...c, ...r.status }));
      if (next.enabled !== undefined) {
        announceCopilot(r.status.enabled);
        showToast(r.status.enabled ? 'Co-Pilot is on.' : 'Co-Pilot is off.', 'success');
      } else {
        showToast(`Co-Pilot works ${activeHoursText(body.activeHoursStart, body.activeHoursEnd)}.`, 'success');
      }
    } catch (e: any) {
      showToast(e?.message || 'Could not save.', 'error');
    } finally { setBusy(null); }
  };

  const saveAutoPost = async (next: { enabled?: boolean; interval?: number }) => {
    const body = { enabled: next.enabled ?? autoPost.enabled, intervalHours: next.interval ?? autoPost.interval };
    setBusy('autopost');
    try {
      const r = await apiRequest<{ status: { autoPostEnabled: boolean; autoPostIntervalHours: number } }>('/api/automation/autopilot/autopost/toggle', { method: 'POST', body });
      setAutoPost({ enabled: r.status.autoPostEnabled, interval: r.status.autoPostIntervalHours });
      showToast(r.status.autoPostEnabled ? 'Auto-posting saved.' : 'Auto-posting is off.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not save.', 'error');
    } finally { setBusy(null); }
  };

  const saveWorkflow = async () => {
    if (!workflow) return;
    setWorkflowSaving(true);
    try {
      setWorkflow(await apiRequest<N8nConfig>('/api/n8n/config', { method: 'POST', body: workflow }));
      showToast('Integration settings saved.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not save.', 'error');
    } finally { setWorkflowSaving(false); }
  };

  const counts = countByStatus(jobs);
  const copilotState = !copilot.enabled ? 'Off'
    : copilot.status === 'SWEEPING' ? 'Checking LinkedIn now'
      : copilot.status === 'SLEEPING' ? 'Resting outside active hours' : 'On';

  return (
    <div className="space-y-6">
      {token && <LinkedInStatusBar token={token} onManage={onOpenLinkedIn} />}

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Co-Pilot */}
        <Card padding="lg" className="rounded-2xl lg:col-span-3">
          <div className="flex items-start justify-between gap-4">
            <div className="flex gap-3">
              <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', copilot.enabled ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
                <Bot className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-bold text-foreground">Co-Pilot</h2>
                <p className="text-sm text-muted-foreground">Works in the background while the LinkedIn browser is running.</p>
              </div>
            </div>
            <Toggle checked={copilot.enabled} onChange={(v) => void saveCopilot({ enabled: v })} disabled={busy === 'copilot'} label="Turn Co-Pilot on or off" />
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Badge status={copilot.enabled ? 'success' : 'neutral'} pulse={copilot.enabled}>{copilotState}</Badge>
            {copilot.lastRun && <span className="text-xs text-muted-foreground">Last check {timeAgo(copilot.lastRun)}</span>}
          </div>

          <ul className="mt-5 grid gap-2 sm:grid-cols-2">
            {COPILOT_DOES.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-start gap-2.5 rounded-xl bg-muted/50 px-3 py-2.5 text-sm text-foreground">
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> {text}
              </li>
            ))}
          </ul>

          <div className="mt-5 rounded-xl border border-border p-4">
            <p className="text-sm font-semibold text-foreground">Active hours</p>
            <p className="mb-3 text-xs text-muted-foreground">Co-Pilot only works between these times ({tz}), so activity looks human.</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs text-muted-foreground">
                From
                <select value={start} disabled={busy === 'copilot'} onChange={(e) => void saveCopilot({ start: Number(e.target.value) })} className={selectClass}>
                  {HOURS.filter((h) => h < 24).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
              </label>
              <label className="space-y-1 text-xs text-muted-foreground">
                Until
                <select value={end} disabled={busy === 'copilot'} onChange={(e) => void saveCopilot({ end: Number(e.target.value) })} className={selectClass}>
                  {HOURS.filter((h) => h > 0).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
              </label>
            </div>
          </div>
        </Card>

        {/* Auto-posting */}
        <Card padding="lg" className="rounded-2xl lg:col-span-2">
          <div className="flex items-start justify-between gap-4">
            <div className="flex gap-3">
              <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', autoPost.enabled ? 'bg-highlight text-highlight-foreground' : 'bg-muted text-muted-foreground')}>
                <PenSquare className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-bold text-foreground">Auto-posting</h2>
                <p className="text-sm text-muted-foreground">The AI writes and publishes posts using your About you profile.</p>
              </div>
            </div>
            <Toggle checked={autoPost.enabled} onChange={(v) => void saveAutoPost({ enabled: v })} disabled={busy === 'autopost'} label="Turn auto-posting on or off" />
          </div>
          <label className="mt-5 block space-y-1 text-xs text-muted-foreground">
            How often
            <select value={autoPost.interval} disabled={busy === 'autopost'} onChange={(e) => void saveAutoPost({ interval: Number(e.target.value) })} className={selectClass}>
              {!POST_INTERVALS.some((o) => o.value === autoPost.interval) && <option value={autoPost.interval}>Every {autoPost.interval} hours</option>}
              {POST_INTERVALS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <p className="mt-3 rounded-xl bg-highlight-soft/60 px-3 py-2.5 text-xs text-foreground">
            Needs Co-Pilot on. Prefer to check posts first? Leave this off and schedule posts from the Posts page.
          </p>
        </Card>
      </div>

      {/* Activity */}
      <Card padding="lg" className="rounded-2xl">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-foreground"><ListChecks className="h-4 w-4 text-primary" /> Recent background tasks</h2>
            <p className="text-sm text-muted-foreground">
              Everything the app did on LinkedIn for you, newest first.
              {counts.FAILED ? <span className="text-danger"> {counts.FAILED} failed.</span> : null}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={loadJobs} disabled={jobsLoading}>
            <RefreshCw className={cn('h-4 w-4', jobsLoading && 'animate-spin')} /> Refresh
          </Button>
        </div>
        {jobs.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Nothing yet. Tasks appear here when you send invites, replies or posts.</p>
        ) : (
          <ul className="divide-y divide-border">
            {jobs.slice(0, 25).map((job) => {
              const st = JOB_STATUS[job.status] || { label: job.status, tone: 'neutral' as const };
              const detail = jobDetail(job.payload);
              return (
                <li key={job.id} className="flex items-center gap-3 py-2.5">
                  <Badge status={st.tone} icon={statusIcon(job.status)}>{st.label}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-foreground">
                      <span className="font-medium">{jobLabel(job.type)}</span>
                      {detail && <span className="text-muted-foreground"> · {detail}</span>}
                    </p>
                    {job.status === 'FAILED' && job.error && <p className="truncate text-xs text-danger" title={job.error}>{job.error}</p>}
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(job.updatedAt)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {/* Advanced */}
      <Card padding="none" className="rounded-2xl">
        <button type="button" onClick={() => setShowAdvanced((v) => !v)} className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left" aria-expanded={showAdvanced}>
          <span className="flex items-center gap-3">
            <Webhook className="h-4 w-4 text-muted-foreground" />
            <span>
              <span className="block text-sm font-semibold text-foreground">Advanced: external workflows (n8n)</span>
              <span className="block text-xs text-muted-foreground">Only for teams that run their own n8n. Most people never need this.</span>
            </span>
          </span>
          <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform', showAdvanced && 'rotate-180')} />
        </button>
        {showAdvanced && workflow && (
          <div className="space-y-4 border-t border-border px-6 py-5">
            <label className="block space-y-1 text-xs text-muted-foreground">
              Who does the LinkedIn work
              <select value={workflow.automationEngine} onChange={(e) => setWorkflow({ ...workflow, automationEngine: e.target.value as N8nConfig['automationEngine'] })} className={selectClass}>
                <option value="LOCAL">This app's LinkedIn browser (default)</option>
                <option value="N8N">My n8n workflows (webhooks)</option>
              </select>
            </label>
            {workflow.automationEngine === 'N8N' && (
              <div className="grid gap-4 md:grid-cols-2">
                {WEBHOOKS.map((w) => (
                  <label key={w.key} className="block space-y-1 text-xs text-muted-foreground">
                    {w.label}
                    <input
                      type="url"
                      value={workflow[w.key] || ''}
                      onChange={(e) => setWorkflow({ ...workflow, [w.key]: e.target.value })}
                      placeholder="https://n8n.yourcompany.com/webhook/…"
                      className={selectClass}
                    />
                  </label>
                ))}
              </div>
            )}
            <div className="flex justify-end">
              <Button size="sm" onClick={saveWorkflow} loading={workflowSaving}>{!workflowSaving && <Save className="h-4 w-4" />} Save</Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
