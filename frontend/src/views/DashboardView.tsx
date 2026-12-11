import { apiRequest } from '../lib/apiClient';
import { announceCopilot, onCopilotChange } from '../lib/copilot';
import { showToast } from '../toast';
import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Send, Zap, CheckCircle2, AlertCircle, Link2, ArrowRight, Sparkles, UserPlus, Users,
  ShieldCheck, Flame, Target, Bell, MessageSquare, MessagesSquare, PenSquare, Rocket, UserSearch, Settings as SettingsIcon
} from 'lucide-react';
import { LinkedInStatusBar } from '../components/LinkedInStatusBar';
import { cn } from '../lib/cn';
import { CAMPAIGN_STATUS, acceptanceRate, campaignStatus, invitesSent, progress, type CampaignSummary } from './campaigns/campaignModel';
import { campaignsToShow, greeting, homeTodo, type TodoKey } from './home/homeModel';
import { canOpenPage } from '../components/layout/navConfig';
import { Button } from '../components/ui/Button';
import { Toggle } from '../components/ui/Toggle';
import { Spinner } from '../components/ui/Spinner';
import { AnimatedCounter } from '../components/ui/AnimatedCounter';

interface DashboardViewProps {
  analytics: any;
  memory: any;
  recentActivity: any[];
  onNavigate: (view: string) => void;
  user?: any;
  token?: string | null;
}

const timeAgo = (dateStr: string) => {
  const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

const formatActivityItem = (item: any) => {
  let name = 'Someone';
  try {
    const details = JSON.parse(item.details || '{}');
    name = details.senderName || details.commenterName || 'Someone';
  } catch { /* keep default */ }
  const isComment = typeof item.actionType === 'string' && item.actionType.startsWith('comment_');
  return `${isComment ? 'Comment' : 'Message'} from ${name}`;
};

const askSuggestions = [
  'Write a storytelling post about lead databases',
  'Write a post about database performance tips',
  'Turn on autopilot',
];

/**
 * Home answers three questions, in this order:
 *   1. What should I do next?   (setup steps until everything is ready)
 *   2. What needs me today?     (AI replies and invites waiting for approval)
 *   3. How is it going?         (four real numbers + recent activity; details live in Results)
 * Settings such as active hours and auto-posting live only in Settings → Automation, so each
 * switch exists in exactly one place.
 */
export default function DashboardView({ analytics, memory, recentActivity, onNavigate, user, token }: DashboardViewProps) {
  const [autopilotEnabled, setAutopilotEnabled] = useState(false);
  const [autopilotStatus, setAutopilotStatus] = useState('OFF');
  const [sessionLoggedIn, setSessionLoggedIn] = useState(false);
  const [browserRunning, setBrowserRunning] = useState(false);
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [threads, setThreads] = useState<any[]>([]);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [comments, setComments] = useState<any[]>([]);
  const [leads, setLeads] = useState<any[]>([]);
  const [loaded, setLoaded] = useState(false);

  const [commandText, setCommandText] = useState('');
  const [commandLoading, setCommandLoading] = useState(false);
  const [commandResult, setCommandResult] = useState<{ type: string; message: string } | null>(null);

  const fetchStatuses = async () => {
    if (!token) return;
    // Independent calls: one failing endpoint never blanks the others.
    await Promise.all([
      apiRequest<any>('/api/automation/autopilot/status').then((d) => {
        setAutopilotEnabled(!!d.enabled); setAutopilotStatus(d.status || 'OFF');
      }).catch((e) => console.error(e)),
      apiRequest<any>('/api/automation/status').then((d) => {
        setSessionLoggedIn(!!d.loggedIn); setBrowserRunning(d.status === 'RUNNING');
      }).catch((e) => console.error(e)),
      apiRequest<any[]>('/api/linkedin/campaigns').then((d) => setCampaigns(Array.isArray(d) ? d : [])).catch((e) => console.error(e)),
    ]);
    setLoaded(true);
  };

  const fetchWork = async () => {
    if (!token) return;
    await Promise.all([
      apiRequest<any[]>('/api/inbox/history').then((d) => setThreads(Array.isArray(d) ? d : [])).catch((e) => console.error(e)),
      // This endpoint returns { drafts, count24h, dailyLimit }, not a bare array.
      apiRequest<any>('/api/linkedin/connections').then((d) => setDrafts(Array.isArray(d?.drafts) ? d.drafts : [])).catch((e) => console.error(e)),
      apiRequest<any[]>('/api/comments/history').then((d) => setComments(Array.isArray(d) ? d : [])).catch((e) => console.error(e)),
      apiRequest<any[]>('/api/prospects').then((d) => setLeads(Array.isArray(d) ? d : [])).catch((e) => console.error(e)),
    ]);
  };

  useEffect(() => {
    fetchStatuses();
    fetchWork();
    const interval = setInterval(fetchStatuses, 10000);
    const work = setInterval(fetchWork, 60000);
    return () => { clearInterval(interval); clearInterval(work); };
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => onCopilotChange((on) => { setAutopilotEnabled(on); setAutopilotStatus(on ? 'ACTIVE' : 'OFF'); }), []);

  const handleToggleAutopilot = async () => {
    if (!token) return;
    const next = !autopilotEnabled;
    try {
      await apiRequest('/api/automation/autopilot/toggle', { method: 'POST', body: { enabled: next } });
      setAutopilotEnabled(next);
      setAutopilotStatus(next ? 'ACTIVE' : 'OFF');
      announceCopilot(next);
      showToast(next ? 'Co-Pilot is on.' : 'Co-Pilot is off.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not change Co-Pilot.', 'error');
    }
  };

  const handleSendCommand = async (e?: React.FormEvent, customCmd?: string) => {
    if (e) e.preventDefault();
    const cmd = customCmd || commandText;
    if (!cmd.trim() || !token) return;
    setCommandLoading(true);
    setCommandResult(null);
    try {
      const data = await apiRequest<any>('/api/command', { method: 'POST', body: { command: cmd } });
      setCommandResult(data);
      setCommandText('');
      fetchStatuses();
    } catch (err: any) {
      setCommandResult({ type: 'error', message: err.message || 'Something went wrong while processing the request.' });
    } finally {
      setCommandLoading(false);
    }
  };

  // --- Derived state ----------------------------------------------------------------------
  const kbWords = memory?.knowledgeBase?.trim() ? memory.knowledgeBase.trim().split(/\s+/).length : 0;
  const profileReady = kbWords > 15 && !!(memory?.jobTitle && memory?.companyName);
  const hasCampaign = campaigns.length > 0;
  const runningCampaigns = campaigns.filter((c) => c.status === 'RUNNING' || c.status === 'WAITING').length;
  const openConversations = threads.filter((t) => t.conversationStatus !== 'CLOSED').length;
  // Pages an admin turned off for this user: Home never points at them.
  const can = (page: string) => canOpenPage(user, page);
  const todo = homeTodo({ threads, comments, invites: drafts, leads, campaigns }).filter((t) => can(t.target));
  const shownCampaigns = campaignsToShow(campaigns);

  const steps = ([
    {
      key: 'linkedin', page: 'settings', icon: Link2, done: sessionLoggedIn,
      title: 'Connect your LinkedIn',
      description: 'Start the private LinkedIn browser and sign in once. Everything else runs through it.',
      action: browserRunning ? 'Finish signing in' : 'Connect LinkedIn',
      go: () => onNavigate('settings/linkedin'),
    },
    {
      key: 'profile', page: 'settings', icon: Target, done: profileReady,
      title: 'Tell the AI about you',
      description: 'Your job title, company and a short description of what you offer, so every message sounds like you.',
      action: 'Fill in your profile',
      go: () => onNavigate('settings/profile'),
    },
    {
      key: 'campaign', page: 'connections', icon: UserPlus, done: hasCampaign,
      title: 'Start your first campaign',
      description: 'Upload a CSV list of people. AI writes a personal note for each connection request.',
      action: 'Create a campaign',
      go: () => onNavigate('connections'),
    },
    {
      key: 'copilot', page: 'settings', icon: Zap, done: autopilotEnabled,
      title: 'Turn on Co-Pilot',
      description: 'Lets the app work in the background during your active hours: sending approved invites and replying to messages.',
      action: '', go: handleToggleAutopilot,
    },
  ]).filter((st) => can(st.page));
  const doneCount = steps.filter((s) => s.done).length;
  const nextStep = steps.find((s) => !s.done);
  const setupComplete = !nextStep;

  const TODO_ICON: Record<TodoKey, typeof MessageSquare> = {
    messages: MessageSquare, comments: MessagesSquare, invites: UserPlus, inviteIssues: AlertCircle, leads: UserSearch, campaigns: Rocket,
  };

  const raw = analytics?.summary || {};
  const stats = [
    { label: 'Invites sent', value: analytics?.outreach?.invitesSent ?? raw.connectionsSent ?? 0, icon: UserPlus },
    { label: 'Acceptance rate', value: analytics?.outreach?.acceptanceRate ?? raw.acceptanceRate ?? 0, suffix: '%', icon: ShieldCheck },
    { label: 'Open conversations', value: openConversations, icon: Users },
    { label: 'Qualified leads', value: raw.qualifiedLeads ?? 0, icon: Flame },
  ];

  const firstName = user?.name ? user.name.split(' ')[0] : 'there';
  const hello = greeting(new Date().getHours());
  const statusLine = !loaded ? 'Checking your account…'
    : setupComplete
      ? `Everything is set up. ${runningCampaigns ? `${runningCampaigns} campaign${runningCampaigns === 1 ? ' is' : 's are'} running` : 'No campaign is running right now'}${todo.length ? `, and ${todo.length === 1 ? 'one thing needs' : `${todo.length} things need`} you.` : '.'}`
      : `You are ${doneCount} of ${steps.length} steps away from automated outreach. Next: ${nextStep!.title}.`;

  const quickActions = [
    { label: 'New campaign', hint: 'Invite a list of people', icon: Rocket, page: 'connections', go: () => onNavigate('connections') },
    { label: 'Write a post', hint: 'AI drafts it for you', icon: PenSquare, page: 'content', go: () => onNavigate('content') },
    { label: 'Open inbox', hint: 'Messages and comments', icon: MessageSquare, page: 'inbox', go: () => onNavigate('inbox') },
    { label: 'Settings', hint: 'Hours, limits, profile', icon: SettingsIcon, page: 'settings', go: () => onNavigate('settings/automation') },
  ].filter((a) => can(a.page));

  return (
    <div className="space-y-6">
      {/* 1. Greeting, status in one sentence, the one thing to do next */}
      <section className="relative overflow-hidden rounded-3xl border border-primary/10 bg-gradient-to-br from-card via-card to-highlight-soft/70 p-6 shadow-[0_16px_40px_-28px_hsl(var(--primary)/0.5)] sm:p-8">
        <span className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-primary/10 blur-3xl" aria-hidden />
        <span className="pointer-events-none absolute -bottom-24 right-1/3 h-48 w-48 rounded-full bg-highlight/25 blur-3xl" aria-hidden />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl space-y-3">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
            <h1 className="font-outfit text-3xl font-bold tracking-tight text-foreground sm:text-4xl">{hello}, {firstName}</h1>
            <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">{statusLine}</p>
            {!setupComplete && loaded && (
              <div className="flex items-center gap-3 pt-1">
                <div className="h-2 w-48 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div className="h-full rounded-full bg-gradient-to-r from-[hsl(173_80%_38%)] to-[hsl(178_75%_24%)] transition-all" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
                </div>
                <span className="text-xs font-semibold text-muted-foreground">{doneCount}/{steps.length} set up</span>
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2.5">
            {nextStep && nextStep.key !== 'copilot' ? (
              <Button size="lg" onClick={nextStep.go}>{nextStep.action} <ArrowRight className="h-4 w-4" /></Button>
            ) : can('connections') ? (
              <Button size="lg" onClick={() => onNavigate('connections')}><Rocket className="h-4 w-4" /> New campaign</Button>
            ) : null}
            {can('content') && <Button size="lg" variant="secondary" onClick={() => onNavigate('content')}><PenSquare className="h-4 w-4" /> Write a post</Button>}
          </div>
        </div>
      </section>

      {/* 2. How it is going: four numbers, details live in Results */}
      {can('analytics') && <section aria-label="Results" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {stats.map((stat, i) => (
          <button key={stat.label} type="button" onClick={() => onNavigate('analytics')}
            className="group flex items-center gap-4 rounded-3xl border border-border bg-card p-5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md">
            <span className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl', STAT_TONES[i % STAT_TONES.length])}>
              <stat.icon className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block font-outfit text-2xl font-bold tabular-nums text-foreground"><AnimatedCounter value={stat.value} suffix={stat.suffix} /></span>
              <span className="block truncate text-xs font-medium text-muted-foreground">{stat.label}</span>
            </span>
          </button>
        ))}
      </section>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* 3. Setup steps (only until everything is ready) */}
          {!setupComplete && (
            <Panel title="Get set up" subtitle={`${doneCount} of ${steps.length} done · about 10 minutes`}>
              {doneCount > 0 && (
                <ul className="mb-3 flex flex-wrap gap-2">
                  {steps.filter((st) => st.done).map((st) => (
                    <li key={st.key}>
                      <button type="button" onClick={st.go} title="Change"
                        className="flex items-center gap-1.5 rounded-full bg-success/10 px-3 py-1.5 text-xs font-semibold text-success transition hover:bg-success/15">
                        <CheckCircle2 className="h-3.5 w-3.5" /> {st.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <ol className="grid gap-3 sm:grid-cols-2">
                {steps.filter((st) => !st.done).map((step) => {
                  const current = step === nextStep;
                  const n = steps.indexOf(step) + 1;
                  return (
                    <li key={step.key} className={cn('flex flex-col gap-3 rounded-2xl border p-4 transition-colors',
                      current ? 'border-primary/40 bg-primary/[0.05] shadow-sm' : 'border-border', steps.length - doneCount === 1 && 'sm:col-span-2')}>
                      <div className="flex items-center gap-3">
                        <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold', current ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>{n}</span>
                        <p className="flex-1 text-sm font-semibold text-foreground">{step.title}</p>
                        {step.key === 'copilot' && <Toggle checked={autopilotEnabled} onChange={handleToggleAutopilot} label="Turn Co-Pilot on or off" />}
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">{step.description}</p>
                      {step.key !== 'copilot' && (
                        <div className="mt-auto">
                          <Button size="sm" variant={current ? 'primary' : 'secondary'} onClick={step.go}>{step.action} <ArrowRight className="h-3.5 w-3.5" /></Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </Panel>
          )}

          {/* 4. What needs the user today */}
          <Panel title="Needs you today" subtitle={todo.length ? `${todo.length} ${todo.length === 1 ? 'item' : 'items'} waiting` : 'Nothing waiting'}>
            {todo.length === 0 ? (
              <div className="flex items-center gap-4 rounded-2xl bg-success/[0.07] p-5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-success/15 text-success"><CheckCircle2 className="h-5 w-5" /></span>
                <div>
                  <p className="text-sm font-semibold text-foreground">You are all caught up</p>
                  <p className="text-xs text-muted-foreground">New messages, comments, invites and leads that need you will show up here.</p>
                </div>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {todo.map((item) => {
                  const Icon = TODO_ICON[item.key];
                  return (
                    <li key={item.key}>
                      <button type="button" onClick={() => onNavigate(item.target)}
                        className={cn('group flex w-full items-center gap-4 rounded-2xl border p-4 text-left transition-all',
                          item.urgent ? 'border-rose-200 bg-rose-50/60 hover:bg-rose-50' : 'border-border hover:border-primary/40 hover:bg-primary/[0.04]')}>
                        <span className={cn('flex h-10 w-10 items-center justify-center rounded-xl', item.urgent ? 'bg-rose-100 text-rose-600' : 'bg-primary/10 text-primary')}><Icon className="h-4 w-4" /></span>
                        <span className="flex-1 text-sm font-semibold text-foreground">{item.label}</span>
                        <span className={cn('min-w-8 rounded-full px-2.5 py-1 text-center text-xs font-bold tabular-nums', item.urgent ? 'bg-rose-600 text-white' : 'bg-primary text-primary-foreground')}>{item.count}</span>
                        <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          {/* 5. Campaigns at a glance */}
          {shownCampaigns.length > 0 && can('connections') && (
            <Panel title="Campaigns" action={{ label: 'All campaigns', go: () => onNavigate('connections') }}>
              <ul className="grid gap-3 sm:grid-cols-2">
                {shownCampaigns.map((c) => {
                  const meta = CAMPAIGN_STATUS[campaignStatus(c)];
                  const rate = acceptanceRate(c);
                  return (
                    <li key={c.id}>
                      <button type="button" onClick={() => onNavigate('connections')} className="h-full w-full rounded-2xl border border-border p-4 text-left transition-all hover:border-primary/40 hover:shadow-sm">
                        <div className="flex items-center gap-2">
                          <span className={cn('h-2 w-2 shrink-0 rounded-full', meta.dot)} />
                          <span className="flex-1 truncate text-sm font-semibold text-foreground">{c.name}</span>
                          <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset', meta.pill)}>{meta.label}</span>
                        </div>
                        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
                          <div className={cn('h-full rounded-full bg-gradient-to-r', meta.bar)} style={{ width: `${progress(c)}%` }} />
                        </div>
                        <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span><b className="tabular-nums text-foreground">{invitesSent(c)}</b> of {c.totalProspects} invited</span>
                          <span><b className="tabular-nums text-foreground">{c.accepted}</b> accepted{rate !== null ? ` (${rate}%)` : ''}</span>
                          {c.reviewRequired > 0 && <span className="font-semibold text-rose-600">{c.reviewRequired} to review</span>}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          )}
        </div>

        {/* Right column: status, shortcuts, activity */}
        <div className="space-y-6">
          <Panel title="Status">
            <div className="space-y-3">
              {token && <LinkedInStatusBar token={token} compact onManage={can('settings') ? () => onNavigate('settings/linkedin') : undefined} />}
              <div className={cn('flex items-center gap-3 rounded-xl border p-3', autopilotEnabled ? 'border-success/30 bg-success/[0.07]' : 'border-border bg-card')}>
                <span className={cn('flex h-9 w-9 items-center justify-center rounded-xl', autopilotEnabled ? 'bg-success text-white' : 'bg-muted text-muted-foreground')}><Zap className="h-4 w-4" /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-foreground">Co-Pilot {autopilotEnabled ? 'is on' : 'is off'}</p>
                  <p className="truncate text-[11px] text-muted-foreground">{autopilotEnabled ? (autopilotStatus && autopilotStatus !== 'ACTIVE' ? autopilotStatus.toLowerCase() : 'Working in your active hours') : 'Turn on to run in the background'}</p>
                </div>
                {can('settings') && <Toggle checked={autopilotEnabled} onChange={handleToggleAutopilot} size="sm" label="Turn Co-Pilot on or off" />}
              </div>
            </div>
          </Panel>

          {quickActions.length > 0 && (
          <Panel title="Quick actions">
            <div className="grid grid-cols-2 gap-2.5">
              {quickActions.map((a) => (
                <button key={a.label} type="button" onClick={a.go}
                  className="group flex flex-col items-start gap-2 rounded-2xl border border-border p-3.5 text-left transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/[0.04]">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground"><a.icon className="h-4 w-4" /></span>
                  <span>
                    <span className="block text-sm font-semibold text-foreground">{a.label}</span>
                    <span className="block text-[11px] text-muted-foreground">{a.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </Panel>
          )}

          <Panel title="Recent activity" icon={Bell}>
            {recentActivity && recentActivity.length > 0 ? (
              <ul className="space-y-1">
                {recentActivity.slice(0, 6).map((item, i) => (
                  <li key={item.id || i} className="flex items-center gap-3 rounded-xl px-2 py-2 text-sm transition-colors hover:bg-muted/50">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-primary/60" aria-hidden />
                    <span className="flex-1 truncate text-foreground/85">{formatActivityItem(item)}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.createdAt ? timeAgo(item.createdAt) : ''}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-2xl bg-muted/40 p-4 text-sm text-muted-foreground">Nothing yet. New messages and comments will show up here.</p>
            )}
          </Panel>
        </div>
      </div>

      {/* 6. Ask Co-Pilot in plain English */}
      <section className="rounded-3xl border border-border bg-card p-6 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
          <div className="flex items-center gap-3 lg:w-64 lg:shrink-0">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[hsl(173_80%_38%)] to-[hsl(178_80%_20%)] text-white shadow-sm"><Sparkles className="h-5 w-5" /></span>
            <div>
              <h2 className="text-base font-bold text-foreground">Ask Co-Pilot</h2>
              <p className="text-xs text-muted-foreground">Say what you want in plain English.</p>
            </div>
          </div>
          <form onSubmit={handleSendCommand} className="relative flex flex-1 items-center">
            <input
              type="text"
              value={commandText}
              onChange={(e) => setCommandText(e.target.value)}
              disabled={commandLoading}
              aria-label="Ask Co-Pilot"
              className="w-full rounded-2xl border border-border bg-muted/30 px-4 py-3.5 pr-14 text-sm text-foreground outline-none transition focus:border-primary/60 focus:bg-card focus:ring-4 focus:ring-primary/10"
              placeholder="e.g. Write a post about how we clean B2B data"
            />
            <button type="submit" aria-label="Send" disabled={commandLoading || !commandText.trim()}
              className="absolute right-2 rounded-xl bg-primary p-2.5 text-primary-foreground transition disabled:opacity-30">
              {commandLoading ? <Spinner size="sm" /> : <Send className="h-4 w-4" />}
            </button>
          </form>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 lg:pl-[17rem]">
          {askSuggestions.map((s) => (
            <button key={s} type="button" disabled={commandLoading} onClick={() => handleSendCommand(undefined, s)}
              className="rounded-full border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground transition hover:border-primary/40 hover:bg-primary/[0.06] hover:text-primary">
              {s}
            </button>
          ))}
        </div>
        <AnimatePresence>
          {commandResult && (
            <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className={`mt-4 flex items-start gap-2.5 rounded-2xl border p-4 text-sm ${commandResult.type === 'error' ? 'border-danger/20 bg-danger/10 text-danger' : 'border-success/20 bg-success/10 text-foreground'}`}>
              {commandResult.type === 'error' ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />}
              <p className="whitespace-pre-wrap">{commandResult.message}</p>
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </div>
  );
}

const STAT_TONES = [
  'bg-sky-50 text-sky-600 dark:bg-sky-500/15',
  'bg-teal-50 text-teal-600 dark:bg-teal-500/15',
  'bg-violet-50 text-violet-600 dark:bg-violet-500/15',
  'bg-amber-50 text-amber-600 dark:bg-amber-500/15',
];

/** One consistent section card for Home: title row (optional icon, subtitle, link) + content. */
function Panel({ title, subtitle, icon: Icon, action, children }: {
  title: string;
  subtitle?: string;
  icon?: typeof Bell;
  action?: { label: string; go: () => void };
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-bold text-foreground">{Icon && <Icon className="h-4 w-4 text-primary" />}{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {action && (
          <button type="button" onClick={action.go} className="flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold text-primary transition hover:bg-primary/10">
            {action.label} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {children}
    </section>
  );
}
