import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft, BarChart3, BotMessageSquare, Building2, CalendarClock, Check, ChevronRight,
  FileText, Inbox, LayoutDashboard, Link2, Monitor, Pause, Play, RefreshCw,
  Save, Settings2, Sparkles, Square, Trash2, UserRound, UsersRound, X
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { showToast } from '../toast';
import { BrowserLiveView } from '../components/BrowserLiveView';
import { Badge, type BadgeStatus } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Tabs } from '../components/ui/Tabs';
import ContentView from './ContentView';

type WorkspaceTab = 'home' | 'profile' | 'persona' | 'campaigns' | 'inbox' | 'content' | 'automation' | 'analytics';

interface Persona {
  jobTitle?: string | null; companyName?: string | null; industry?: string | null; location?: string | null;
  companyDesc?: string | null; products?: string | null; services?: string | null; targetAudience?: string | null;
  website?: string | null; brandVoice?: string | null; goals?: string | null; writingStyle?: string | null;
  preferredCTA?: string | null; preferredTone?: string | null; avoidTopics?: string | null; knowledgeBase?: string | null;
  schedulingLink?: string | null;
}

interface Account {
  id: string; name: string; username: string; status: string; dailyLimit: number;
  workingDays: string; workingHours: string; timezone: string;
  companyName?: string | null; companyLinkedinUrl?: string | null; companyWorkspaceActive: boolean;
  owner: { id: string; name: string; email: string };
  browser: { status?: string };
  chatAutomation: { enabled: boolean; lastRunAt: string | null };
}

interface Campaign {
  id: string; name: string; status: string; dailyLimit: number; workingDays: string; workingHours: string;
  timezone: string; createdAt: string; updatedAt: string; prospects: number; counts: Record<string, number>;
}

interface Reply {
  id: string; senderName: string; linkedinUrl?: string | null; conversationText: string; suggestedText: string;
  replyCategory: string; status: string; crmReviewStatus: string; qualificationStatus: string;
  summary?: string | null; followUpAction?: string | null; company?: string | null; createdAt: string;
}

interface ActivityItem { id: string; type: string; message: string; createdAt: string }
interface WorkspaceData {
  account: Account; persona: Persona; campaigns: Campaign[]; inbox: Reply[]; activity: ActivityItem[];
  analytics: {
    leads: Record<string, number>; campaignCounts: Record<string, number>;
    campaigns: { total: number; running: number };
    inbox: { total: number; needsReview: number };
    content: { total: number; drafts: number; scheduled: number };
    daily: Array<{ date: string; invited: number }>;
  };
}

const blankPersona: Persona = {
  jobTitle: '', companyName: '', industry: '', location: '', companyDesc: '', products: '', services: '',
  targetAudience: '', website: '', brandVoice: '', goals: '', writingStyle: '', preferredCTA: '',
  preferredTone: '', avoidTopics: '', knowledgeBase: '', schedulingLink: ''
};
const blankProfile = { name: '', username: '', companyName: '', companyLinkedinUrl: '' };
const inputClass = 'mt-1 h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent/10';
const textareaClass = 'mt-1 min-h-28 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-6 text-foreground outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent/10';
const asDate = (value?: string | null) => value ? new Date(value).toLocaleString() : '—';
const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, value) => sum + value, 0);

function tone(value: string): BadgeStatus {
  if (['RUNNING', 'CONNECTED', 'INVITED', 'ACCEPTED', 'APPROVED', 'READY', 'REVIEWED'].includes(value)) return 'success';
  if (['FAILED', 'SKIPPED', 'REJECTED', 'ARCHIVED'].includes(value)) return 'danger';
  if (['PAUSED', 'PENDING', 'PROCESSING', 'QUEUED', 'NEEDS_LINKEDIN', 'DRAFT'].includes(value)) return 'warning';
  if (['NEW', 'POTENTIAL', 'ACTIVE', 'SCHEDULED'].includes(value)) return 'info';
  return 'neutral';
}

function Metric({ label, value, detail, onClick }: { label: string; value: number; detail: string; onClick?: () => void }) {
  return <button type="button" onClick={onClick} className={`rounded-xl border border-border bg-card p-4 text-left shadow-sm ${onClick ? 'transition hover:-translate-y-0.5 hover:border-accent/60 hover:shadow-md' : ''}`}>
    <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
    <p className="mt-1 text-2xl font-bold text-foreground">{value.toLocaleString()}</p>
    <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
  </button>;
}

export function CompanyWorkspaceView({ accountId, token, onBack }: { accountId: string; token: string; onBack: () => void }) {
  const [tab, setTab] = useState<WorkspaceTab>('home');
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [persona, setPersona] = useState<Persona>(blankPersona);
  const [selectedReply, setSelectedReply] = useState<Reply | null>(null);
  const [liveBrowser, setLiveBrowser] = useState(false);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rules, setRules] = useState({ dailyLimit: '15', workingDays: 'Mon,Tue,Wed,Thu,Fri', workingHours: '09:00-18:00', timezone: 'Asia/Kolkata' });
  const [profile, setProfile] = useState(blankProfile);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const next = await apiRequest<WorkspaceData>(`/api/admin/accounts/${accountId}/workspace`);
      setData(next);
      setPersona({ ...blankPersona, ...next.persona });
      setRules({ dailyLimit: String(next.account.dailyLimit), workingDays: next.account.workingDays, workingHours: next.account.workingHours, timezone: next.account.timezone });
      setProfile({ name: next.account.name, username: next.account.username, companyName: next.account.companyName || '', companyLinkedinUrl: next.account.companyLinkedinUrl || '' });
      setSelectedReply((current) => current ? next.inbox.find((reply) => reply.id === current.id) || null : null);
      setError('');
    } catch (cause: any) {
      setError(cause.message || 'Could not load this Company workspace.');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [accountId]);

  useEffect(() => { void load(); }, [load]);

  const account = data?.account;
  const recentActivity = useMemo(() => data?.activity.slice(0, 6) || [], [data]);
  const maxDaily = useMemo(() => Math.max(1, ...(data?.analytics.daily.map((item) => item.invited) || [1])), [data]);
  const activeCampaigns = useMemo(() => data?.campaigns.filter((campaign) => campaign.status === 'RUNNING') || [], [data]);

  const savePersona = async (event: FormEvent) => {
    event.preventDefault(); setBusy('persona');
    try {
      const saved = await apiRequest<Persona>(`/api/admin/accounts/${accountId}/workspace/persona`, { method: 'PUT', body: persona });
      setPersona({ ...blankPersona, ...saved });
      showToast(`AI persona saved for ${account?.name || 'this account'}.`, 'success');
      await load(true);
    } catch (cause: any) { showToast(cause.message || 'Could not save the AI persona.', 'error'); }
    finally { setBusy(''); }
  };

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault(); setBusy('profile');
    try {
      await apiRequest(`/api/admin/accounts/${accountId}`, { method: 'PATCH', body: profile });
      showToast(`Profile saved for ${profile.name || 'this account'}.`, 'success');
      await load(true);
    } catch (cause: any) { showToast(cause.message || 'Could not save this account profile.', 'error'); }
    finally { setBusy(''); }
  };

  const updateCampaign = async (campaign: Campaign, status: 'RUNNING' | 'PAUSED') => {
    setBusy(`campaign:${campaign.id}:${status}`);
    try {
      await apiRequest(`/api/admin/campaigns/${campaign.id}/status`, { method: 'PATCH', body: { status } });
      showToast(`${campaign.name} is now ${status.toLowerCase()}.`, 'success'); await load(true);
    } catch (cause: any) { showToast(cause.message || 'Could not update this campaign.', 'error'); }
    finally { setBusy(''); }
  };

  const updateReview = async (reply: Reply, crmReviewStatus: 'PENDING' | 'REVIEWED') => {
    setBusy(`reply:${reply.id}:${crmReviewStatus}`);
    try {
      await apiRequest(`/api/admin/inbox/${reply.id}`, { method: 'PATCH', body: { crmReviewStatus } });
      showToast(`CRM record marked ${crmReviewStatus.toLowerCase()}. No LinkedIn message was changed.`, 'success'); await load(true);
    } catch (cause: any) { showToast(cause.message || 'Could not update this CRM record.', 'error'); }
    finally { setBusy(''); }
  };

  const deleteReply = async (reply: Reply) => {
    if (!window.confirm(`Delete the CRM copy of ${reply.senderName}'s chat? The LinkedIn conversation will remain unchanged.`)) return;
    setBusy(`reply:${reply.id}:delete`);
    try {
      await apiRequest(`/api/admin/inbox/${reply.id}`, { method: 'DELETE' });
      setSelectedReply(null); showToast('CRM chat record deleted. LinkedIn was not changed.', 'success'); await load(true);
    } catch (cause: any) { showToast(cause.message || 'Could not delete this CRM record.', 'error'); }
    finally { setBusy(''); }
  };

  const browserAction = async (action: 'launch' | 'close') => {
    setBusy(`browser:${action}`);
    try {
      const result = await apiRequest<{ message: string }>(`/api/admin/accounts/${accountId}/browser/${action}`, { method: 'POST' });
      showToast(result.message, 'success');
      window.setTimeout(() => void load(true), 1500);
    } catch (cause: any) { showToast(cause.message || `Could not ${action} the browser.`, 'error'); }
    finally { setBusy(''); }
  };

  const toggleChat = async () => {
    if (!account) return; setBusy('chat');
    try {
      await apiRequest(`/api/admin/accounts/${accountId}/chat-automation`, { method: 'POST', body: { enabled: !account.chatAutomation.enabled } });
      showToast(account.chatAutomation.enabled ? 'Chat automation paused.' : 'Chat automation enabled for this account.', 'success'); await load(true);
    } catch (cause: any) { showToast(cause.message || 'Could not update chat automation.', 'error'); }
    finally { setBusy(''); }
  };

  const toggleCompanyMode = async () => {
    if (!account) return;
    const ending = account.companyWorkspaceActive;
    setBusy('company-mode');
    try {
      const result = await apiRequest<{ message: string }>(`/api/admin/accounts/${accountId}/company/${ending ? 'close' : 'open'}`, { method: 'POST' });
      showToast(result.message, 'success'); window.setTimeout(() => void load(true), ending ? 0 : 1500);
    } catch (cause: any) { showToast(cause.message || 'Could not update Company mode.', 'error'); }
    finally { setBusy(''); }
  };

  const saveRules = async (event: FormEvent) => {
    event.preventDefault(); setBusy('rules');
    try {
      await apiRequest(`/api/admin/accounts/${accountId}`, { method: 'PATCH', body: { ...rules, dailyLimit: Number(rules.dailyLimit) } });
      showToast('Account limits and working hours saved.', 'success'); await load(true);
    } catch (cause: any) { showToast(cause.message || 'Could not save account rules.', 'error'); }
    finally { setBusy(''); }
  };

  const nav = [
    { value: 'home', label: 'Home', icon: <LayoutDashboard className="h-4 w-4" /> },
    { value: 'profile', label: 'Profile', icon: <UserRound className="h-4 w-4" /> },
    { value: 'persona', label: 'AI Persona', icon: <Sparkles className="h-4 w-4" /> },
    { value: 'campaigns', label: 'Campaigns', icon: <UsersRound className="h-4 w-4" /> },
    { value: 'inbox', label: 'Inbox', icon: <Inbox className="h-4 w-4" /> },
    { value: 'content', label: 'Content', icon: <FileText className="h-4 w-4" /> },
    { value: 'automation', label: 'Automation', icon: <Settings2 className="h-4 w-4" /> },
    { value: 'analytics', label: 'Analytics', icon: <BarChart3 className="h-4 w-4" /> }
  ];

  if (loading && !data) return <div className="flex min-h-80 items-center justify-center rounded-2xl border border-border bg-card text-sm text-muted-foreground">Loading Company workspace…</div>;
  if (!data || !account) return <section className="rounded-2xl border border-danger/30 bg-card p-6"><p className="font-semibold text-danger">{error || 'Company workspace unavailable.'}</p><Button className="mt-4" size="sm" variant="secondary" onClick={onBack}><ArrowLeft className="h-4 w-4" /> Back to accounts</Button></section>;

  const companyBlocked = activeCampaigns.length > 0 || account.chatAutomation.enabled;

  return <div className="space-y-5">
    <section className="rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border p-5">
        <div className="flex items-start gap-3"><Button size="icon" variant="ghost" title="Back to all managed accounts" onClick={onBack}><ArrowLeft className="h-4 w-4" /></Button><div><div className="flex flex-wrap items-center gap-2 text-accent"><Building2 className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-wider">LinkedIn Suite workspace</span></div><div className="mt-1 flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold text-foreground">{account.companyName || account.name}</h1><Badge status={tone(account.status)}>{account.status}</Badge><Badge status={account.browser.status === 'RUNNING' ? 'success' : 'neutral'}>{account.browser.status === 'RUNNING' ? 'Browser live' : 'Browser closed'}</Badge>{account.companyWorkspaceActive && <Badge status="info">Manual Company mode</Badge>}</div><p className="mt-1 text-sm text-muted-foreground">Signed in for {account.name} · {account.username} · every item below belongs only to this account.</p></div></div>
        <div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => void load()} loading={loading}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>{account.browser.status === 'RUNNING' ? <Button size="sm" variant="secondary" onClick={() => setLiveBrowser((open) => !open)}><Monitor className="h-3.5 w-3.5" /> {liveBrowser ? 'Hide browser' : 'Live browser'}</Button> : <Button size="sm" loading={busy === 'browser:launch'} onClick={() => browserAction('launch')}><Monitor className="h-3.5 w-3.5" /> Launch browser</Button>}</div>
      </div>
      <Tabs items={nav} value={tab} onChange={(value) => setTab(value as WorkspaceTab)} className="overflow-x-auto px-2" />
    </section>

    {liveBrowser && account.browser.status === 'RUNNING' && <section className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="mb-3 flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-foreground">Live account browser</h2><p className="text-xs text-muted-foreground">This is the isolated browser for {account.name}. Use Company mode before operating the LinkedIn Page manually.</p></div><Button size="sm" variant="secondary" onClick={() => setLiveBrowser(false)}><X className="h-3.5 w-3.5" /> Close view</Button></div><BrowserLiveView token={token} active accountId={account.id} size="lg" /></section>}

    {tab === 'home' && <section className="space-y-5"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5"><Metric label="Campaigns" value={data.analytics.campaigns.total} detail={`${data.analytics.campaigns.running} currently running`} onClick={() => setTab('campaigns')} /><Metric label="Invitations" value={(data.analytics.campaignCounts.INVITED || 0) + (data.analytics.campaignCounts.ACCEPTED || 0)} detail="Recorded campaign sends" onClick={() => setTab('analytics')} /><Metric label="Inbox chats" value={data.analytics.inbox.total} detail={`${data.analytics.inbox.needsReview} need review`} onClick={() => setTab('inbox')} /><Metric label="Content drafts" value={data.analytics.content.drafts} detail={`${data.analytics.content.scheduled} scheduled to post`} onClick={() => setTab('content')} /><Metric label="Account leads" value={Object.values(data.analytics.leads).reduce((sum, value) => sum + value, 0)} detail={`${data.analytics.leads.QUEUED || 0} queued`} onClick={() => setTab('campaigns')} /></div>
      <div className="grid gap-5 xl:grid-cols-[1.2fr_.8fr]"><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-bold text-foreground">Account readiness</h2><p className="mt-1 text-sm text-muted-foreground">Manage this company without crossing into another account’s data or browser.</p></div><Button size="sm" variant="secondary" onClick={() => setTab('automation')}><Settings2 className="h-3.5 w-3.5" /> Manage controls</Button></div><div className="mt-5 grid gap-3 sm:grid-cols-2"><div className="rounded-lg border border-border p-4"><p className="text-xs font-bold text-foreground">AI Persona</p><p className="mt-1 text-xs text-muted-foreground">{persona.companyName || 'Not configured yet'}</p><Button className="mt-3" size="sm" variant="secondary" onClick={() => setTab('persona')}><Sparkles className="h-3.5 w-3.5" /> Edit persona</Button></div><div className="rounded-lg border border-border p-4"><p className="text-xs font-bold text-foreground">Browser & Company Page</p><p className="mt-1 text-xs text-muted-foreground">{account.companyWorkspaceActive ? 'Manual Company mode is active.' : account.browser.status === 'RUNNING' ? 'Browser is ready for manual use.' : 'Launch this account’s browser when needed.'}</p><Button className="mt-3" size="sm" variant="secondary" onClick={() => setTab('automation')}><Monitor className="h-3.5 w-3.5" /> Open controls</Button></div></div></article><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex items-center justify-between"><div><h2 className="font-bold text-foreground">Recent activity</h2><p className="mt-1 text-xs text-muted-foreground">Only this account’s local audit history.</p></div><ChevronRight className="h-4 w-4 text-muted-foreground" /></div><div className="mt-4 space-y-3">{recentActivity.map((item) => <div key={item.id} className="border-l-2 border-accent/40 pl-3"><p className="text-sm text-foreground">{item.message}</p><p className="mt-1 text-[11px] text-muted-foreground">{asDate(item.createdAt)}</p></div>)}{!recentActivity.length && <p className="py-6 text-center text-sm text-muted-foreground">No account activity recorded yet.</p>}</div></article></div></section>}

    {tab === 'profile' && <section className="space-y-5"><div className="grid gap-5 xl:grid-cols-[1.15fr_.85fr]"><form onSubmit={saveProfile} className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><UserRound className="h-5 w-5 text-accent" /><h2 className="font-bold text-foreground">Account profile</h2></div><p className="mt-1 text-sm text-muted-foreground">Update the selected LinkedIn account and its Company Page details from this workspace.</p></div><Button type="submit" size="sm" loading={busy === 'profile'}><Save className="h-3.5 w-3.5" /> Save profile</Button></div><div className="mt-5 grid gap-4 md:grid-cols-2"><label className="text-xs font-semibold text-muted-foreground">Account display name<input required className={inputClass} value={profile.name} onChange={(event) => setProfile({ ...profile, name: event.target.value })} /></label><label className="text-xs font-semibold text-muted-foreground">LinkedIn sign-in email<input required type="email" className={inputClass} value={profile.username} onChange={(event) => setProfile({ ...profile, username: event.target.value })} /></label><label className="text-xs font-semibold text-muted-foreground">Company Page name<input className={inputClass} value={profile.companyName} onChange={(event) => setProfile({ ...profile, companyName: event.target.value })} placeholder="Example: Acme Ltd" /></label><label className="text-xs font-semibold text-muted-foreground">LinkedIn Company Page URL<input type="url" className={inputClass} value={profile.companyLinkedinUrl} onChange={(event) => setProfile({ ...profile, companyLinkedinUrl: event.target.value })} placeholder="https://www.linkedin.com/company/acme/" /></label></div><p className="mt-4 text-xs text-muted-foreground">Passwords, browser sessions, and proxy credentials stay inside the isolated browser and are not displayed here.</p></form><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex items-center gap-2"><Building2 className="h-5 w-5 text-accent" /><h2 className="font-bold text-foreground">Workspace access</h2></div><dl className="mt-5 space-y-4 text-sm"><div><dt className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Platform owner</dt><dd className="mt-1 font-medium text-foreground">{account.owner.name}</dd><dd className="text-muted-foreground">{account.owner.email}</dd></div><div><dt className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">LinkedIn account state</dt><dd className="mt-1"><Badge status={tone(account.status)}>{account.status}</Badge></dd></div><div><dt className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Browser</dt><dd className="mt-1"><Badge status={account.browser.status === 'RUNNING' ? 'success' : 'neutral'}>{account.browser.status === 'RUNNING' ? 'Live' : 'Closed'}</Badge></dd></div><div><dt className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Manual Company mode</dt><dd className="mt-1"><Badge status={account.companyWorkspaceActive ? 'info' : 'neutral'}>{account.companyWorkspaceActive ? 'Active' : 'Off'}</Badge></dd></div></dl><div className="mt-5 rounded-lg bg-muted/40 p-4 text-xs leading-5 text-muted-foreground">Use this workspace for this account’s profile, AI persona, campaigns, conversations, content calendar, automation, and analytics. Return to the master Accounts page to add or choose another LinkedIn account.</div></article></div></section>}

    {tab === 'persona' && <form onSubmit={savePersona} className="space-y-5"><section className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-accent" /><h2 className="font-bold text-foreground">Company AI Persona</h2></div><p className="mt-1 text-sm text-muted-foreground">This context belongs only to {account.name}. It does not replace the owner’s personal assistant profile.</p></div><Button type="submit" loading={busy === 'persona'}><Save className="h-4 w-4" /> Save persona</Button></div><div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-4">{[['companyName', 'Company name'], ['jobTitle', 'Primary role'], ['industry', 'Industry'], ['location', 'Location'], ['website', 'Website'], ['targetAudience', 'Target audience'], ['products', 'Products'], ['services', 'Services'], ['brandVoice', 'Brand voice'], ['writingStyle', 'Writing style'], ['preferredTone', 'Preferred tone'], ['preferredCTA', 'Preferred call to action'], ['goals', 'Business goals'], ['avoidTopics', 'Topics to avoid'], ['schedulingLink', 'Scheduling link']].map(([field, label]) => <label key={field} className="text-xs font-semibold text-muted-foreground">{label}<input className={inputClass} value={String(persona[field as keyof Persona] || '')} onChange={(event) => setPersona({ ...persona, [field]: event.target.value })} /></label>)}</div><div className="mt-4 grid gap-4 xl:grid-cols-2"><label className="text-xs font-semibold text-muted-foreground">Company description<textarea className={textareaClass} value={persona.companyDesc || ''} onChange={(event) => setPersona({ ...persona, companyDesc: event.target.value })} /></label><label className="text-xs font-semibold text-muted-foreground">Knowledge base<textarea className={textareaClass} value={persona.knowledgeBase || ''} onChange={(event) => setPersona({ ...persona, knowledgeBase: event.target.value })} /></label></div></section></form>}

    {tab === 'campaigns' && <section className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-bold text-foreground">Campaigns</h2><p className="mt-1 text-sm text-muted-foreground">Only campaigns assigned to {account.name}. Starting one remains an explicit action and respects its daily limit, work hours, and delays.</p></div><Badge status={activeCampaigns.length ? 'success' : 'neutral'}>{activeCampaigns.length} RUNNING</Badge></div><div className="mt-5 overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><thead className="border-b border-border text-[11px] uppercase tracking-wider text-muted-foreground"><tr><th className="p-2">Campaign</th><th className="p-2">Status</th><th className="p-2">Safety limits</th><th className="p-2">Prospects</th><th className="p-2">Sent / pending / failed</th><th className="p-2">Action</th></tr></thead><tbody>{data.campaigns.map((campaign) => { const canStart = ['PAUSED', 'READY', 'DRAFT', 'WAITING'].includes(campaign.status); return <tr key={campaign.id} className="border-b border-border/70"><td className="p-2"><p className="font-semibold text-foreground">{campaign.name}</p><p className="text-xs text-muted-foreground">Created {asDate(campaign.createdAt)}</p></td><td className="p-2"><Badge status={tone(campaign.status)}>{campaign.status}</Badge></td><td className="p-2 text-xs">{campaign.dailyLimit}/day · {campaign.workingHours}<br />{campaign.timezone}</td><td className="p-2">{campaign.prospects}</td><td className="p-2">{(campaign.counts.INVITED || 0) + (campaign.counts.ACCEPTED || 0)} / {(campaign.counts.PENDING || 0) + (campaign.counts.PROCESSING || 0)} / {campaign.counts.FAILED || 0}</td><td className="p-2">{campaign.status === 'RUNNING' ? <Button size="sm" variant="secondary" loading={busy === `campaign:${campaign.id}:PAUSED`} onClick={() => updateCampaign(campaign, 'PAUSED')}><Pause className="h-3.5 w-3.5" /> Pause</Button> : canStart ? <Button size="sm" loading={busy === `campaign:${campaign.id}:RUNNING`} onClick={() => updateCampaign(campaign, 'RUNNING')}><Play className="h-3.5 w-3.5" /> Start</Button> : <span className="text-xs text-muted-foreground">No action</span>}</td></tr>; })}</tbody></table>{!data.campaigns.length && <p className="py-12 text-center text-sm text-muted-foreground">No campaigns are assigned to this account. Import leads in Admin CRM, then create a paused campaign.</p>}</div></section>}

    {tab === 'inbox' && <section className="grid gap-5 xl:grid-cols-[.8fr_1.2fr]"><article className="rounded-2xl border border-border bg-card p-4 shadow-sm"><div className="border-b border-border pb-3"><h2 className="font-bold text-foreground">Inbox conversations</h2><p className="mt-1 text-xs text-muted-foreground">Saved records for this account only.</p></div><div className="mt-3 max-h-[58rem] space-y-2 overflow-auto pr-1">{data.inbox.map((reply) => <button key={reply.id} type="button" onClick={() => setSelectedReply(reply)} className={`w-full rounded-lg border p-3 text-left transition ${selectedReply?.id === reply.id ? 'border-accent bg-accent/5' : 'border-border hover:bg-muted/50'}`}><div className="flex items-start justify-between gap-2"><p className="truncate font-semibold text-foreground">{reply.senderName}</p><Badge status={tone(reply.crmReviewStatus)} size="xs">{reply.crmReviewStatus === 'PENDING' ? 'NEEDS REVIEW' : 'REVIEWED'}</Badge></div><p className="mt-1 text-xs text-muted-foreground">{reply.replyCategory} · {reply.qualificationStatus}</p><p className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">{reply.conversationText}</p><time className="mt-2 block text-[11px] text-muted-foreground">{asDate(reply.createdAt)}</time></button>)}{!data.inbox.length && <p className="py-12 text-center text-sm text-muted-foreground">No saved inbox records for this account yet.</p>}</div></article><article className="rounded-2xl border border-border bg-card p-5 shadow-sm">{selectedReply ? <><div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4"><div><div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-bold text-foreground">{selectedReply.senderName}</h2><Badge status={tone(selectedReply.status)}>{selectedReply.status}</Badge><Badge status={tone(selectedReply.qualificationStatus)}>{selectedReply.qualificationStatus}</Badge></div><p className="mt-1 text-xs text-muted-foreground">{selectedReply.company || 'Company unavailable'} · {asDate(selectedReply.createdAt)}</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" loading={busy === `reply:${selectedReply.id}:REVIEWED`} onClick={() => updateReview(selectedReply, 'REVIEWED')}><Check className="h-3.5 w-3.5" /> Mark reviewed</Button><Button size="sm" variant="destructive" disabled={['APPROVED', 'PROCESSING'].includes(selectedReply.status)} loading={busy === `reply:${selectedReply.id}:delete`} onClick={() => deleteReply(selectedReply)}><Trash2 className="h-3.5 w-3.5" /> Delete record</Button></div></div><div className="mt-5 space-y-5"><div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Conversation</p><pre className="mt-2 whitespace-pre-wrap rounded-lg bg-muted/40 p-4 font-sans text-sm leading-6 text-foreground">{selectedReply.conversationText}</pre></div><div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Saved AI reply content</p><p className="mt-2 whitespace-pre-wrap rounded-lg bg-accent/5 p-4 text-sm leading-6 text-foreground">{selectedReply.suggestedText}</p></div>{(selectedReply.summary || selectedReply.followUpAction) && <div className="rounded-lg border border-border p-4 text-sm"><p><b>Summary:</b> {selectedReply.summary || '—'}</p><p className="mt-2"><b>Follow-up:</b> {selectedReply.followUpAction || '—'}</p></div>}{selectedReply.linkedinUrl && <a href={selectedReply.linkedinUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold text-foreground hover:bg-muted"><Link2 className="h-4 w-4" /> Open LinkedIn profile</a>}</div></> : <div className="flex min-h-80 items-center justify-center text-center text-sm text-muted-foreground">Choose a conversation to see its saved history and review details.</div>}</article></section>}

    {tab === 'content' && <ContentView
      token={token}
      onPostScheduled={() => void load(true)}
      accountWorkspace={{ accountId: account.id, accountName: account.name }}
    />}

    {tab === 'automation' && <section className="space-y-5"><div className="grid gap-5 lg:grid-cols-2"><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex items-center gap-2"><Monitor className="h-5 w-5 text-accent" /><h2 className="font-bold text-foreground">Account browser</h2></div><p className="mt-1 text-sm text-muted-foreground">Only {account.name}'s isolated browser is controlled here.</p><div className="mt-5 flex flex-wrap gap-2">{account.browser.status === 'RUNNING' ? <><Button size="sm" variant="secondary" onClick={() => setLiveBrowser(true)}><Monitor className="h-3.5 w-3.5" /> Open live browser</Button><Button size="sm" variant="secondary" loading={busy === 'browser:close'} onClick={() => browserAction('close')}><Square className="h-3.5 w-3.5" /> Close browser</Button></> : <Button size="sm" loading={busy === 'browser:launch'} onClick={() => browserAction('launch')}><Monitor className="h-3.5 w-3.5" /> Launch browser</Button>}</div></article><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex items-center gap-2"><BotMessageSquare className="h-5 w-5 text-accent" /><h2 className="font-bold text-foreground">Inbox automation</h2></div><p className="mt-1 text-sm text-muted-foreground">{account.chatAutomation.enabled ? `Enabled${account.chatAutomation.lastRunAt ? ` · last check ${asDate(account.chatAutomation.lastRunAt)}` : ''}` : 'Off for this account.'}</p><Button className="mt-5" size="sm" variant={account.chatAutomation.enabled ? 'secondary' : 'primary'} disabled={account.companyWorkspaceActive} loading={busy === 'chat'} onClick={toggleChat}><BotMessageSquare className="h-3.5 w-3.5" /> {account.chatAutomation.enabled ? 'Pause chat automation' : 'Enable chat automation'}</Button>{account.companyWorkspaceActive && <p className="mt-3 text-xs text-warning">End manual Company mode before enabling chat automation.</p>}</article></div><div className="grid gap-5 lg:grid-cols-2"><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex items-center gap-2"><Building2 className="h-5 w-5 text-accent" /><h2 className="font-bold text-foreground">Manual Company mode</h2></div><p className="mt-1 text-sm text-muted-foreground">Opens the saved LinkedIn Company Page in this account’s browser for manual Page administration.</p><Button className="mt-5" size="sm" variant={account.companyWorkspaceActive ? 'secondary' : 'primary'} disabled={!account.companyWorkspaceActive && (!account.companyLinkedinUrl || companyBlocked)} title={!account.companyWorkspaceActive && companyBlocked ? 'Pause this account’s active campaign and chat automation first.' : undefined} loading={busy === 'company-mode'} onClick={toggleCompanyMode}><Building2 className="h-3.5 w-3.5" /> {account.companyWorkspaceActive ? 'End Company mode' : 'Open as company'}</Button>{!account.companyLinkedinUrl && <p className="mt-3 text-xs text-warning">Save a Company Page URL from the managed Accounts page first.</p>}{companyBlocked && !account.companyWorkspaceActive && <p className="mt-3 text-xs text-warning">Pause this account’s campaign and chat automation before manual Company mode.</p>}{account.companyWorkspaceActive && <p className="mt-3 text-xs text-accent">Company mode is active. Campaign and chat automation remain protected until you end it.</p>}</article><form onSubmit={saveRules} className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div className="flex items-center gap-2"><CalendarClock className="h-5 w-5 text-accent" /><h2 className="font-bold text-foreground">Account rules</h2></div><p className="mt-1 text-sm text-muted-foreground">These limits are used when you create or run campaigns for this account.</p><div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-muted-foreground">Daily limit<input type="number" min="1" max="25" required className={inputClass} value={rules.dailyLimit} onChange={(event) => setRules({ ...rules, dailyLimit: event.target.value })} /></label><label className="text-xs font-semibold text-muted-foreground">Working hours<input required pattern="[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9]" className={inputClass} value={rules.workingHours} onChange={(event) => setRules({ ...rules, workingHours: event.target.value })} /></label><label className="text-xs font-semibold text-muted-foreground">Working days<input required className={inputClass} value={rules.workingDays} onChange={(event) => setRules({ ...rules, workingDays: event.target.value })} /></label><label className="text-xs font-semibold text-muted-foreground">Timezone<input required className={inputClass} value={rules.timezone} onChange={(event) => setRules({ ...rules, timezone: event.target.value })} /></label></div><Button className="mt-4" type="submit" size="sm" loading={busy === 'rules'}><Save className="h-3.5 w-3.5" /> Save account rules</Button></form></div></section>}

    {tab === 'analytics' && <section className="space-y-5"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5"><Metric label="Total prospects" value={total(data.analytics.campaignCounts)} detail="Across this account’s campaigns" /><Metric label="Invited" value={data.analytics.campaignCounts.INVITED || 0} detail="Confirmed invitation records" /><Metric label="Accepted" value={data.analytics.campaignCounts.ACCEPTED || 0} detail="Tracked acceptances" /><Metric label="Failed / skipped" value={(data.analytics.campaignCounts.FAILED || 0) + (data.analytics.campaignCounts.SKIPPED || 0)} detail="Needs campaign review" /><Metric label="Inbox review" value={data.analytics.inbox.needsReview} detail="Saved CRM records awaiting review" /></div><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><div><h2 className="font-bold text-foreground">Last 7 days of recorded invitations</h2><p className="mt-1 text-sm text-muted-foreground">Counts are based on campaign records for this account, not page views or unverified clicks.</p></div><div className="mt-6 grid h-52 grid-cols-7 items-end gap-3 border-b border-border pb-7">{data.analytics.daily.map((item) => <div key={item.date} className="flex h-full flex-col justify-end"><div className="rounded-t-md bg-gradient-to-t from-primary/70 to-primary" style={{ height: `${Math.max(item.invited ? 10 : 2, Math.round((item.invited / maxDaily) * 100))}%` }} title={`${item.invited} invitations`} /><p className="mt-2 text-center text-[11px] text-muted-foreground">{item.date.slice(5)}</p><p className="text-center text-xs font-bold text-foreground">{item.invited}</p></div>)}</div></article><article className="rounded-2xl border border-border bg-card p-5 shadow-sm"><h2 className="font-bold text-foreground">Lead pipeline</h2><div className="mt-4 grid gap-3 sm:grid-cols-3 xl:grid-cols-6">{Object.entries(data.analytics.leads).map(([status, count]) => <div key={status} className="rounded-lg border border-border p-3"><Badge status={tone(status)} size="xs">{status}</Badge><p className="mt-2 text-xl font-bold text-foreground">{count}</p></div>)}{!Object.keys(data.analytics.leads).length && <p className="py-5 text-sm text-muted-foreground">No account-scoped CRM leads yet.</p>}</div></article></section>}
  </div>;
}
