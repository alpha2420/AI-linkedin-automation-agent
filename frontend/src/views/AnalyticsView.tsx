import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend } from 'recharts';
import { UserPlus, CheckCircle2, Clock, Reply, MessageSquare, PenSquare, RefreshCw, Rocket, BarChart3, Heart, Send } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { cn } from '../lib/cn';
import {
  EMPTY_OUTREACH, acceptanceVerdict, nonZero, share, windowTotals, type AnalyticsData,
} from './analytics/resultsModel';

interface AnalyticsViewProps {
  /** What App loaded at startup; shown at once, then refreshed. */
  analytics: AnalyticsData | null;
  onNavigate?: (target: string) => void;
}

const PRIMARY = 'var(--color-primary)';
const HIGHLIGHT = 'var(--color-highlight)';
const tooltipStyle = { background: 'var(--color-card)', border: '1px solid var(--color-border)', borderRadius: 12, fontSize: 12, color: 'var(--color-foreground)' };

function Kpi({ icon, label, value, hint, tone = 'default' }: { icon: ReactNode; label: string; value: ReactNode; hint: string; tone?: 'default' | 'highlight' }) {
  return (
    <div className={cn('rounded-2xl border p-4', tone === 'highlight' ? 'border-highlight/50 bg-highlight-soft/60' : 'border-border bg-card')}>
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">{icon}</span>
        {label}
      </div>
      <p className="mt-3 font-outfit text-3xl font-bold tracking-tight text-foreground">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function Section({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card padding="lg" className="rounded-2xl">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-foreground">{title}</h2>
          {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

function BarRow({ label, value, total, suffix }: { label: string; value: number; total: number; suffix?: string }) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-sm">
        <span className="text-foreground">{label}</span>
        <span className="font-semibold tabular-nums text-foreground">{value}{suffix}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${share(value, total)}%` }} />
      </div>
    </div>
  );
}

export default function AnalyticsView({ analytics, onNavigate }: AnalyticsViewProps) {
  const [data, setData] = useState<AnalyticsData | null>(analytics);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await apiRequest<AnalyticsData>('/api/analytics'));
      setError('');
    } catch (e: any) {
      setError(e?.message || 'Could not load results.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const o = data?.outreach || EMPTY_OUTREACH;
  const s = data?.summary || {};
  const totals = windowTotals(o.daily);
  const categories = nonZero(data?.categoryBreakdown);
  const sentiment = nonZero(data?.sentimentBreakdown);
  const categoryTotal = categories.reduce((t, c) => t + c.value, 0);
  const sentimentTotal = sentiment.reduce((t, c) => t + c.value, 0);
  const weekly = data?.weeklyTrend || [];
  const hasPosts = weekly.some((d) => d.published > 0 || d.generated > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {error ? <span className="text-danger">{error}</span> : 'All numbers include campaigns and single invites.'}
        </p>
        <Button variant="secondary" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} /> {loading ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      {/* 1. Outreach headline numbers */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Kpi icon={<UserPlus className="h-4 w-4" />} label="Invites sent" value={o.invitesSent} hint="Connection requests that reached LinkedIn" />
        <Kpi icon={<CheckCircle2 className="h-4 w-4" />} label="Accepted" value={o.accepted} hint="People who connected with you" />
        <Kpi icon={<BarChart3 className="h-4 w-4" />} label="Acceptance rate" value={`${o.acceptanceRate}%`} hint={acceptanceVerdict(o.acceptanceRate, o.invitesSent)} tone="highlight" />
        <Kpi icon={<Clock className="h-4 w-4" />} label="Waiting" value={o.waiting} hint="Invites not answered yet" />
        <Kpi icon={<Reply className="h-4 w-4" />} label="Messages sent" value={o.followUpsSent + o.repliesSent} hint={`${o.followUpsSent} follow-ups · ${o.repliesSent} replies`} />
      </div>

      {/* 2. Trend + where results come from */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Section title="Last 14 days" subtitle={`${totals.sent} invites sent · ${totals.accepted} accepted`}>
            <div className="h-[260px] text-muted-foreground">
              {totals.sent + totals.accepted > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={o.daily} barGap={2}>
                    <CartesianGrid stroke="currentColor" strokeDasharray="3 3" opacity={0.12} vertical={false} />
                    <XAxis dataKey="label" stroke="currentColor" fontSize={11} tickLine={false} axisLine={false} interval="preserveStartEnd" />
                    <YAxis stroke="currentColor" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} width={28} />
                    <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'currentColor', opacity: 0.06 }} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="sent" name="Sent" fill={PRIMARY} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="accepted" name="Accepted" fill={HIGHLIGHT} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <EmptyState
                  icon={<Send className="h-5 w-5" />}
                  title="No invites in the last 14 days"
                  description="Start a campaign or send single invites, and daily results will show up here."
                  action={onNavigate && <Button size="sm" onClick={() => onNavigate('connections')}><Rocket className="h-4 w-4" /> Go to Campaigns</Button>}
                />
              )}
            </div>
          </Section>
        </div>

        <Section title="Where results come from" subtitle="Sent and accepted, by source">
          <div className="space-y-5">
            {([['Campaigns', o.bySource.campaigns], ['Single invites', o.bySource.single]] as const).map(([name, src]) => (
              <div key={name} className="rounded-xl border border-border p-3">
                <div className="flex items-baseline justify-between">
                  <p className="text-sm font-semibold text-foreground">{name}</p>
                  <p className="text-xs text-muted-foreground">{share(src.accepted, src.sent)}% accepted</p>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{src.sent} sent · {src.accepted} accepted</p>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-highlight" style={{ width: `${share(src.accepted, src.sent)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Section>
      </div>

      {/* 3. Best campaigns */}
      <Section
        title="Best campaigns"
        subtitle="Ranked by acceptance rate"
        action={onNavigate && <Button variant="ghost" size="sm" onClick={() => onNavigate('connections')}>All campaigns →</Button>}
      >
        {o.topCampaigns.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="pb-2 font-medium">Campaign</th>
                  <th className="pb-2 text-right font-medium">Sent</th>
                  <th className="pb-2 text-right font-medium">Accepted</th>
                  <th className="pb-2 pl-6 font-medium w-1/3">Acceptance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {o.topCampaigns.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-foreground">{c.name}</p>
                      <p className="text-xs capitalize text-muted-foreground">{c.status.toLowerCase()}</p>
                    </td>
                    <td className="py-2.5 text-right tabular-nums">{c.sent}</td>
                    <td className="py-2.5 text-right tabular-nums">{c.accepted}</td>
                    <td className="py-2.5 pl-6">
                      <div className="flex items-center gap-2">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                          <div className="h-full rounded-full bg-primary" style={{ width: `${c.rate}%` }} />
                        </div>
                        <span className="w-10 text-right text-xs font-semibold tabular-nums">{c.rate}%</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="py-6 text-center text-sm text-muted-foreground">No campaign has sent invites yet.</p>
        )}
      </Section>

      {/* 4. Conversations + posts */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Conversations" subtitle={`${s.repliesGenerated ?? 0} AI reply drafts · ${s.qualifiedLeads ?? 0} qualified leads`}>
          {categories.length ? (
            <div className="space-y-3">
              {categories.map((c) => <BarRow key={c.name} label={c.name} value={c.value} total={categoryTotal} />)}
            </div>
          ) : (
            <EmptyState icon={<MessageSquare className="h-5 w-5" />} title="No conversations yet" description="Messages the AI reads in your Inbox are sorted here by type." />
          )}
        </Section>

        <Section title="Comments on your posts" subtitle={`${s.commentsHandled ?? 0} comments handled`}>
          {sentiment.length ? (
            <div className="space-y-3">
              {sentiment.map((c) => <BarRow key={c.name} label={c.name} value={share(c.value, sentimentTotal)} total={100} suffix="%" />)}
            </div>
          ) : (
            <EmptyState icon={<Heart className="h-5 w-5" />} title="No comments yet" description="When people comment on your posts, you will see how they feel here." />
          )}
        </Section>
      </div>

      <Section title="Posts this week" subtitle={`${s.postsPublished ?? 0} published of ${s.postsCreated ?? 0} written in total`}>
        <div className="h-[220px] text-muted-foreground">
          {hasPosts ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={weekly} barGap={2}>
                <CartesianGrid stroke="currentColor" strokeDasharray="3 3" opacity={0.12} vertical={false} />
                <XAxis dataKey="day" stroke="currentColor" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis stroke="currentColor" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} width={28} />
                <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'currentColor', opacity: 0.06 }} />
                <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="generated" name="Written" fill={HIGHLIGHT} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="published" name="Published" fill={PRIMARY} radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState
              icon={<PenSquare className="h-5 w-5" />}
              title="No posts this week"
              description="Write and schedule a post to see it here."
              action={onNavigate && <Button size="sm" variant="secondary" onClick={() => onNavigate('content')}>Write a post</Button>}
            />
          )}
        </div>
      </Section>
    </div>
  );
}
