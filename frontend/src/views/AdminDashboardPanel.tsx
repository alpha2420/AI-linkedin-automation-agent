import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, AlertTriangle, ArrowRight, Download, FileSpreadsheet, Inbox, RefreshCw, Search, Send, UsersRound } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { csvCell } from '../lib/csv';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';

type Destination = 'health' | 'setup' | 'accounts' | 'leads' | 'campaigns' | 'inbox';
interface CampaignRow {
  id: string; name: string; status: string; accountId: string | null; effectiveAccountId: string | null; createdAt: string;
  prospects: number; queued: number; invited: number; failed: number; reviewRequired: number;
  sent: number; acceptedFromSent: number; accepted: number; followUps: number;
}
interface SenderRow {
  id: string; name: string; username: string; status: string; campaigns: number; running: number;
  sent: number; acceptedFromSent: number; reviewRequired: number; inboxRecords: number;
}
interface DashboardData {
  generatedAt: string; start: string; end: string; days: number; campaignTotal: number;
  summary: {
    sent: number; acceptedFromSent: number; accepted: number; followUps: number;
    queued: number; invited: number; failed: number; reviewRequired: number; running: number;
    campaigns: number; accounts: number; inboxRecords: number; sentReplies: number; needsInboxReview: number;
  };
  daily: Array<{ date: string; sent: number; accepted: number }>;
  senders: SenderRow[];
  campaigns: CampaignRow[];
}
interface HealthData {
  worker: { status: string };
  queue: { pending: number; failedLast24Hours: number };
  warnings: string[];
  accounts: Array<{ id: string; readiness: { status: string; issues: string[] }; browser: { status?: string; loggedIn?: boolean } }>;
}
interface Props {
  accountScope: string;
  health: HealthData | null;
  onNavigate: (destination: Destination) => void;
  onOpenAccount: (accountId: string) => void;
  /** Headline metrics only (used at the top of the Command center). */
  compact?: boolean;
}

const fmt = (value: number) => value.toLocaleString();
const rate = (part: number, whole: number) => whole ? `${Math.round(part / whole * 100)}%` : '—';
const dateLabel = (value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
function Metric({ label, value, detail, onClick }: { label: string; value: string | number; detail: string; onClick?: () => void }) {
  return <button type="button" onClick={onClick} disabled={!onClick} className="rounded-2xl border border-border bg-card p-5 text-left shadow-sm transition hover:border-accent/40 disabled:cursor-default disabled:hover:border-border">
    <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
    <p className="mt-2 text-3xl font-bold tabular-nums text-foreground">{typeof value === 'number' ? fmt(value) : value}</p>
    <p className="mt-2 text-xs leading-5 text-muted-foreground">{detail}</p>
  </button>;
}

export function AdminDashboardPanel({ accountScope, health, onNavigate, onOpenAccount, compact = false }: Props) {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const requestId = useRef(0);

  const refresh = useCallback(async (quiet = false) => {
    const current = ++requestId.current;
    if (!quiet) setLoading(true);
    try {
      const report = await apiRequest<DashboardData>(`/api/admin/dashboard?days=${days}&accountId=${encodeURIComponent(accountScope)}`);
      if (current !== requestId.current) return;
      setData(report);
      setError('');
    } catch (cause: any) {
      if (current !== requestId.current) return;
      setError(cause.message || 'The dashboard could not be loaded.');
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [accountScope, days]);

  useEffect(() => {
    setData(null);
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(true); }, 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const visibleCampaigns = useMemo(() => data?.campaigns.filter(campaign => {
    const account = data.senders.find(sender => sender.id === campaign.effectiveAccountId);
    return `${campaign.name} ${account?.name || ''} ${campaign.status}`.toLowerCase().includes(search.trim().toLowerCase());
  }) || [], [data, search]);
  const readiness = useMemo(() => new Map(health?.accounts.map(account => [account.id, account]) || []), [health]);

  const exportCsv = () => {
    if (!data) return;
    const rows = [
      ['Campaign', 'Account', 'Status', 'Prospects', 'Invites sent in range', 'Accepted from those invites', 'Acceptance rate', 'Accepted in range', 'Queued now', 'Failed now', 'Needs review now'],
      ...visibleCampaigns.map(campaign => [
        campaign.name, data.senders.find(sender => sender.id === campaign.effectiveAccountId)?.name || 'Unassigned',
        campaign.status, campaign.prospects, campaign.sent, campaign.acceptedFromSent,
        rate(campaign.acceptedFromSent, campaign.sent), campaign.accepted, campaign.queued,
        campaign.failed, campaign.reviewRequired
      ])
    ];
    const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n');
    const href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = `linkedin-admin-campaigns-${data.days}d-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  };

  if (loading && !data && compact) return <div role="status" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6"><span className="sr-only">Loading the admin dashboard…</span>{[0, 1, 2, 3, 4, 5].map(key => <div key={key} aria-hidden className="h-28 animate-pulse rounded-2xl bg-muted" />)}</div>;
  if (loading && !data) return <div className="rounded-2xl border border-border bg-card p-12 text-center text-sm text-muted-foreground">Loading the admin dashboard…</div>;
  if (!data) return <div className="rounded-2xl border border-danger/30 bg-card p-8"><p className="font-semibold text-foreground">Dashboard unavailable</p><p className="mt-2 text-sm text-muted-foreground">{error}</p><Button className="mt-4" onClick={() => void refresh()}>Retry</Button></div>;

  const summary = data.summary;
  const accountsNeedingAttention = health?.accounts.filter(account =>
    (accountScope === 'ALL' || account.id === accountScope) && account.readiness.status !== 'READY'
  ).length || 0;
  const problemCount = summary.reviewRequired + summary.needsInboxReview +
    (health?.queue.failedLast24Hours || 0) + accountsNeedingAttention +
    (health && health.worker.status !== 'HEALTHY' ? 1 : 0);
  return <section className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div><div className="flex items-center gap-2"><Activity className="h-5 w-5 text-accent" /><h2 className="text-xl font-bold text-foreground">Workspace dashboard</h2></div><p className="mt-1 text-sm text-muted-foreground">Real campaign and inbox records across {accountScope === 'ALL' ? 'all managed accounts' : data.senders[0]?.name || 'this account'}.</p><p className="mt-2 text-xs text-muted-foreground">{dateLabel(data.start.slice(0, 10))} – {dateLabel(new Date(new Date(data.end).getTime() - 86_400_000).toISOString().slice(0, 10))} · UTC reporting days · updated {new Date(data.generatedAt).toLocaleTimeString()}</p></div>
      <div className="flex flex-wrap items-center gap-2">{!compact && <Button size="sm" onClick={() => onNavigate('setup')}>Setup & launch <ArrowRight className="h-3.5 w-3.5" /></Button>}<label className="text-xs font-semibold text-muted-foreground">Period <select aria-label="Reporting period" value={days} onChange={event => setDays(Number(event.target.value) as 7 | 30 | 90)} className="ml-2 h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground"><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select></label><Button size="sm" variant="secondary" onClick={() => void refresh()} loading={loading}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>{!compact && <Button size="sm" variant="secondary" onClick={exportCsv}><Download className="h-3.5 w-3.5" /> Export CSV</Button>}</div>
      {error && <p role="alert" className="w-full text-xs text-danger">Showing the last successful report. Refresh failed: {error}</p>}
    </div>

    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
      <Metric label="Invitations sent" value={summary.sent} detail="Confirmed sends in this period" onClick={() => onNavigate('campaigns')} />
      <Metric label="Accepted from sends" value={summary.acceptedFromSent} detail={`${rate(summary.acceptedFromSent, summary.sent)} of invitations sent in this period`} onClick={() => onNavigate('campaigns')} />
      <Metric label="Follow-up attempts" value={summary.followUps} detail="Recorded follow-up attempts in this period" onClick={() => onNavigate('campaigns')} />
      <Metric label="Inbox records" value={summary.inboxRecords} detail={`${fmt(summary.sentReplies)} records marked replied`} onClick={() => onNavigate('inbox')} />
      <Metric label="Running campaigns" value={summary.running} detail={`${fmt(summary.campaigns)} campaigns across this scope`} onClick={() => onNavigate('campaigns')} />
      <Metric label="Needs attention" value={problemCount} detail="Review, account and worker signals" onClick={() => onNavigate('health')} />
    </div>

    {!compact && <>
    <div className="grid gap-5 xl:grid-cols-[1.5fr_.8fr]">
      <article className="min-w-0 rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-bold text-foreground">Invitation activity</h3><p className="mt-1 text-xs text-muted-foreground">Sent and accepted events by UTC day. An acceptance can belong to an invitation sent earlier.</p></div><Badge status={summary.sent ? 'info' : 'neutral'}>{fmt(summary.sent)} sent</Badge></div><div className="mt-6 h-72 w-full"><ResponsiveContainer width="100%" height="100%"><AreaChart data={data.daily} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}><defs><linearGradient id="adminSent" x1="0" x2="0" y1="0" y2="1"><stop offset="5%" stopColor="#0d9488" stopOpacity={0.22} /><stop offset="95%" stopColor="#0d9488" stopOpacity={0} /></linearGradient></defs><CartesianGrid strokeDasharray="3 3" stroke="#94a3a0" opacity={0.18} /><XAxis dataKey="date" tickFormatter={dateLabel} tick={{ fontSize: 11 }} minTickGap={22} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip labelFormatter={label => String(label)} /><Area name="Invitations sent" type="monotone" dataKey="sent" stroke="#0d9488" strokeWidth={2} fill="url(#adminSent)" /><Area name="Accepted" type="monotone" dataKey="accepted" stroke="#0284c7" strokeWidth={2} fill="none" /></AreaChart></ResponsiveContainer></div><div className="mt-2 flex gap-4 text-xs text-muted-foreground"><span><span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-primary" /> Invitations sent</span><span><span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-info" /> Accepted</span></div></article>
      <article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-warning" /><h3 className="font-bold text-foreground">Action queue</h3></div><p className="mt-1 text-xs text-muted-foreground">Current backlog, independent of the date filter.</p><div className="mt-5 space-y-2">
        <button onClick={() => onNavigate('campaigns')} className="flex w-full items-center justify-between rounded-xl border border-border p-3 text-left hover:bg-muted/40"><span><b className="block text-sm text-foreground">Invitation outcomes to review</b><small className="text-muted-foreground">Check LinkedIn before retrying</small></span><span className="flex items-center gap-1 font-bold text-foreground">{fmt(summary.reviewRequired)} <ArrowRight className="h-4 w-4" /></span></button>
        <button onClick={() => onNavigate('inbox')} className="flex w-full items-center justify-between rounded-xl border border-border p-3 text-left hover:bg-muted/40"><span><b className="block text-sm text-foreground">Inbox records to review</b><small className="text-muted-foreground">CRM review does not send a message</small></span><span className="flex items-center gap-1 font-bold text-foreground">{fmt(summary.needsInboxReview)} <ArrowRight className="h-4 w-4" /></span></button>
        <button onClick={() => onNavigate('health')} className="flex w-full items-center justify-between rounded-xl border border-border p-3 text-left hover:bg-muted/40"><span><b className="block text-sm text-foreground">Worker and queue</b><small className="text-muted-foreground">{health ? `${health.worker.status.toLowerCase()} worker · ${health.queue.pending} queued` : 'Checking health'}</small></span><Badge status={health?.worker.status === 'HEALTHY' ? 'success' : 'warning'}>{health?.queue.failedLast24Hours || 0} failed</Badge></button>
        <button onClick={() => onNavigate('health')} className="flex w-full items-center justify-between rounded-xl border border-border p-3 text-left hover:bg-muted/40"><span><b className="block text-sm text-foreground">Accounts needing attention</b><small className="text-muted-foreground">Review browser login and account readiness</small></span><span className="flex items-center gap-1 font-bold text-foreground">{fmt(accountsNeedingAttention)} <ArrowRight className="h-4 w-4" /></span></button>
      </div><div className="mt-5 flex flex-wrap gap-2"><Button size="sm" onClick={() => onNavigate('leads')}><FileSpreadsheet className="h-3.5 w-3.5" /> Import leads</Button><Button size="sm" variant="secondary" onClick={() => onNavigate('accounts')}><UsersRound className="h-3.5 w-3.5" /> Manage accounts</Button></div></article>
    </div>

    <article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-bold text-foreground">LinkedIn accounts</h3><p className="mt-1 text-xs text-muted-foreground">Compare account activity and open a workspace directly.</p></div><Button size="sm" variant="ghost" onClick={() => onNavigate('accounts')}>All accounts <ArrowRight className="h-3.5 w-3.5" /></Button></div><div className="mt-4 overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="border-b border-border uppercase tracking-wide text-muted-foreground"><tr><th className="p-3">Account</th><th className="p-3">Readiness</th><th className="p-3">Campaigns</th><th className="p-3">Sent</th><th className="p-3">Accepted from sends</th><th className="p-3">Inbox</th><th className="p-3">Review</th><th className="p-3">Action</th></tr></thead><tbody>{data.senders.map(sender => { const accountHealth = readiness.get(sender.id); return <tr key={sender.id} className="border-b border-border/60 last:border-0"><td className="p-3"><b className="block text-sm text-foreground">{sender.name}</b><span className="text-muted-foreground">{sender.username}</span></td><td className="p-3"><Badge status={accountHealth?.readiness.status === 'READY' ? 'success' : accountHealth?.readiness.status === 'BLOCKED' ? 'danger' : accountHealth?.readiness.status === 'ATTENTION' ? 'warning' : sender.status === 'CONNECTED' ? 'success' : 'neutral'}>{accountHealth?.readiness.status || sender.status}</Badge></td><td className="p-3">{sender.running} running / {sender.campaigns} total</td><td className="p-3 font-semibold tabular-nums">{fmt(sender.sent)}</td><td className="p-3">{fmt(sender.acceptedFromSent)} · {rate(sender.acceptedFromSent, sender.sent)}</td><td className="p-3">{fmt(sender.inboxRecords)}</td><td className="p-3">{sender.reviewRequired ? <Badge status="warning">{sender.reviewRequired} reviews</Badge> : '—'}</td><td className="p-3"><Button size="sm" variant="secondary" onClick={() => onOpenAccount(sender.id)}>Open workspace</Button></td></tr>; })}</tbody></table>{!data.senders.length && <p className="py-8 text-center text-sm text-muted-foreground">No account is available in this scope.</p>}</div></article>

    <article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><Send className="h-4 w-4 text-accent" /><h3 className="font-bold text-foreground">Campaign performance</h3></div><p className="mt-1 text-xs text-muted-foreground">Sending and acceptance counts follow the selected date range; queued, failed and review counts are current.</p></div><label className="flex items-center gap-2 rounded-lg border border-border bg-background px-3"><Search className="h-3.5 w-3.5 text-muted-foreground" /><input aria-label="Search campaigns" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search campaigns" className="h-9 w-48 bg-transparent text-sm outline-none" /></label></div><div className="mt-4 overflow-x-auto"><table className="w-full min-w-[860px] text-left text-xs"><thead className="border-b border-border uppercase tracking-wide text-muted-foreground"><tr><th className="p-3">Campaign</th><th className="p-3">Status</th><th className="p-3">Progress</th><th className="p-3">Sent</th><th className="p-3">Accepted</th><th className="p-3">Failed</th><th className="p-3">Review</th></tr></thead><tbody>{visibleCampaigns.map(campaign => { const done = Math.max(0, campaign.prospects - campaign.queued - campaign.reviewRequired); return <tr key={campaign.id} className="border-b border-border/60 last:border-0"><td className="p-3"><b className="block text-sm text-foreground">{campaign.name}</b><span className="text-muted-foreground">{data.senders.find(sender => sender.id === campaign.effectiveAccountId)?.name || 'Unassigned'}</span></td><td className="p-3"><Badge status={campaign.status === 'RUNNING' ? 'success' : campaign.status === 'FAILED' ? 'danger' : campaign.status === 'PAUSED' ? 'warning' : 'neutral'}>{campaign.status}</Badge></td><td className="p-3"><span className="font-semibold tabular-nums">{done}/{campaign.prospects}</span><div className="mt-1.5 h-1.5 w-28 rounded-full bg-muted"><div className="h-full rounded-full bg-accent" style={{ width: `${campaign.prospects ? Math.round(done / campaign.prospects * 100) : 0}%` }} /></div></td><td className="p-3 font-semibold tabular-nums">{fmt(campaign.sent)}</td><td className="p-3">{fmt(campaign.acceptedFromSent)} · {rate(campaign.acceptedFromSent, campaign.sent)}</td><td className="p-3">{fmt(campaign.failed)}</td><td className="p-3">{campaign.reviewRequired ? <button onClick={() => onNavigate('campaigns')} className="font-bold text-warning underline">{campaign.reviewRequired} needs review</button> : '—'}</td></tr>; })}</tbody></table>{!visibleCampaigns.length && <p className="py-10 text-center text-sm text-muted-foreground">No campaigns match this account and search.</p>}</div>{data.campaignTotal > data.campaigns.length && <p className="mt-3 text-xs text-muted-foreground">Showing the newest {data.campaigns.length} of {data.campaignTotal} campaigns. Summary totals include all campaigns.</p>}<div className="mt-4 flex justify-end"><Button size="sm" variant="secondary" onClick={() => onNavigate('campaigns')}>Manage campaigns <ArrowRight className="h-3.5 w-3.5" /></Button></div></article>
    <p className="text-xs text-muted-foreground"><Inbox className="mr-1 inline h-3.5 w-3.5" /> Inbox records count saved CRM interactions, not every LinkedIn message. No InMail metric is shown because this application does not record InMail activity.</p>
    </>}
  </section>;
}
