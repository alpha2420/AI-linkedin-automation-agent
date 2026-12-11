import { useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowRight, CheckCircle2, LayoutGrid, List, Pause, Play, Plus, Rocket, Search, Send, Sparkles, Trash2, Upload, Users, X,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Spinner } from '../../components/ui/Spinner';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { cn } from '../../lib/cn';
import {
  CAMPAIGN_SORTS, CAMPAIGN_STATUS, acceptanceRate, campaignStatus, canDeleteCampaign, canPause, canResume, daysLeft, filterCampaigns,
  invitesSent, progress, sortCampaigns, timeAgo, totals, type CampaignSort, type CampaignStatusKey, type CampaignSummary,
} from './campaignModel';

function StatusPill({ c }: { c: CampaignSummary }) {
  const k = campaignStatus(c);
  const m = CAMPAIGN_STATUS[k];
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset', m.pill)}>
      <span className="relative flex h-1.5 w-1.5">
        {k === 'ACTIVE' && <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', m.dot)} />}
        <span className={cn('relative inline-flex h-1.5 w-1.5 rounded-full', m.dot)} />
      </span>
      {m.label}
    </span>
  );
}

/** One stacked bar: accepted, waiting, ignored, failed, still queued. */
function Funnel({ c, className }: { c: CampaignSummary; className?: string }) {
  const total = Math.max(1, c.totalProspects);
  const parts = [
    { n: c.accepted, cls: 'bg-teal-500', label: 'Accepted' },
    { n: c.sent, cls: 'bg-sky-400', label: 'Waiting' },
    { n: c.ignored || 0, cls: 'bg-slate-300', label: 'Ignored' },
    { n: c.failed + (c.reviewRequired || 0), cls: 'bg-rose-400', label: 'Failed / review' },
  ];
  return (
    <div className={cn('flex h-2 w-full overflow-hidden rounded-full bg-muted', className)} role="img"
      aria-label={parts.map((p) => `${p.label} ${p.n}`).join(', ') + `, queued ${c.pending}`}>
      {parts.map((p) => p.n > 0 && <span key={p.label} className={cn('h-full transition-all', p.cls)} style={{ width: `${(p.n / total) * 100}%` }} />)}
    </div>
  );
}

const LEGEND = [['bg-teal-500', 'Accepted'], ['bg-sky-400', 'Waiting'], ['bg-slate-300', 'Ignored'], ['bg-rose-400', 'Failed'], ['bg-muted ring-1 ring-border', 'In queue']] as const;

/**
 * Campaign home: totals, filters, and every campaign as a card (or table row) with its funnel,
 * acceptance rate and quick Pause / Resume / Delete.
 */
export function CampaignList({ campaigns, loading, onOpen, onCreate, onChanged }: {
  campaigns: CampaignSummary[];
  loading: boolean;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onChanged: () => void;
}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<CampaignStatusKey | 'ALL'>('ALL');
  const [sort, setSort] = useState<CampaignSort>('recent');
  const [view, setView] = useState<'grid' | 'table'>('grid');
  const [busy, setBusy] = useState('');
  const [toDelete, setToDelete] = useState<CampaignSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const sum = useMemo(() => totals(campaigns), [campaigns]);
  const visible = useMemo(() => sortCampaigns(filterCampaigns(campaigns, query, status), sort), [campaigns, query, status, sort]);
  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const c of campaigns) { const k = campaignStatus(c); out[k] = (out[k] || 0) + 1; }
    return out;
  }, [campaigns]);

  const setRunning = async (c: CampaignSummary, run: boolean) => {
    setBusy(c.id);
    try {
      await apiRequest(`/api/linkedin/campaigns/${c.id}/status`, { method: 'PATCH', body: { status: run ? 'RUNNING' : 'PAUSED' } });
      showToast(run ? `“${c.name}” is running.` : `“${c.name}” is paused.`, 'success');
      onChanged();
    } catch (e: any) {
      showToast(e?.message || 'Could not change the campaign.', 'error');
    } finally {
      setBusy('');
    }
  };

  const remove = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/linkedin/campaigns/${toDelete.id}`, { method: 'DELETE' });
      showToast('Campaign deleted.', 'success');
      setToDelete(null);
      onChanged();
    } catch (e: any) {
      showToast(e?.message || 'Could not delete the campaign.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const actions = (c: CampaignSummary, compact?: boolean) => (
    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      {canPause(c) && (
        <Button size="sm" variant="secondary" loading={busy === c.id} onClick={() => void setRunning(c, false)} className="text-amber-700 hover:border-amber-300 hover:bg-amber-50">
          <Pause className="h-3.5 w-3.5" />{!compact && 'Pause'}
        </Button>
      )}
      {canResume(c) && (
        <Button size="sm" variant="secondary" loading={busy === c.id} onClick={() => void setRunning(c, true)} className="text-teal-700 hover:border-teal-300 hover:bg-teal-50">
          <Play className="h-3.5 w-3.5" />{!compact && (c.status === 'PAUSED' ? 'Resume' : 'Start')}
        </Button>
      )}
      {canDeleteCampaign(c) && (
        <button type="button" title="Delete campaign" aria-label={`Delete ${c.name}`} onClick={() => setToDelete(c)}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-rose-50 hover:text-rose-600">
          <Trash2 className="h-4 w-4" />
        </button>
      )}
    </div>
  );

  const tiles = [
    { label: 'Running now', value: sum.active, sub: `${campaigns.length} campaign${campaigns.length === 1 ? '' : 's'} in total`, icon: Rocket, tone: 'bg-teal-50 text-teal-600' },
    { label: 'People in campaigns', value: sum.people.toLocaleString(), sub: 'Everyone you uploaded', icon: Users, tone: 'bg-highlight-soft text-highlight-foreground' },
    { label: 'Invites sent', value: sum.sent.toLocaleString(), sub: 'Delivered on LinkedIn', icon: Send, tone: 'bg-sky-50 text-sky-600' },
    { label: 'Accepted', value: sum.accepted.toLocaleString(), sub: sum.rate === null ? 'No invites yet' : `${sum.rate}% acceptance rate`, icon: CheckCircle2, tone: 'bg-violet-50 text-violet-600' },
  ];

  if (loading && campaigns.length === 0) {
    return <div className="flex h-64 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><Spinner /> Loading your campaigns…</div>;
  }

  if (campaigns.length === 0) {
    return (
      <div className="overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
        <div className="relative bg-gradient-to-br from-highlight-soft via-card to-primary/5 px-8 py-12 text-center">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/25"><Rocket className="h-7 w-7" /></span>
          <h2 className="mt-5 text-2xl font-bold text-foreground">Start your first campaign</h2>
          <p className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">Upload a list of LinkedIn profiles. Co-Pilot writes a personal note for each person and sends a safe number of invites every day.</p>
          <Button size="lg" className="mt-6" onClick={onCreate}><Plus className="h-4 w-4" /> New campaign</Button>
        </div>
        <div className="grid gap-px bg-border sm:grid-cols-3">
          {[[Upload, '1. Upload your list', 'A CSV file with LinkedIn profile links.'], [Sparkles, '2. AI writes the notes', 'A short, personal message for every person.'], [Send, '3. Sent safely each day', 'Daily limits and working hours keep the account safe.']].map(([Icon, t, d]) => {
            const I = Icon as typeof Upload;
            return (
              <div key={t as string} className="flex gap-3 bg-card p-6">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-highlight-soft text-highlight-foreground"><I className="h-5 w-5" /></span>
                <div><p className="text-sm font-semibold text-foreground">{t as string}</p><p className="mt-0.5 text-xs text-muted-foreground">{d as string}</p></div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Summary */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-muted-foreground">{t.label}</span>
              <span className={cn('flex h-8 w-8 items-center justify-center rounded-lg', t.tone)}><t.icon className="h-4 w-4" /></span>
            </div>
            <p className="mt-2 text-2xl font-bold tabular-nums text-foreground">{t.value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{t.sub}</p>
          </div>
        ))}
      </div>

      {sum.attention > 0 && (
        <button type="button" onClick={() => setStatus('ATTENTION')}
          className="flex w-full items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-left text-sm text-rose-800 transition hover:bg-rose-100">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1"><b>{sum.attention} campaign{sum.attention === 1 ? '' : 's'}</b> need a look: invites to review or failed sends.</span>
          <span className="font-semibold">Show</span>
        </button>
      )}

      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        {/* Header + toolbar */}
        <div className="flex flex-col gap-4 border-b border-border p-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-foreground">Your campaigns</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Open one to see every person, the live activity and the results.</p>
          </div>
          <Button onClick={onCreate} className="self-start lg:self-auto"><Plus className="h-4 w-4" /> New campaign</Button>
        </div>
        <div className="flex flex-col gap-3 border-b border-border bg-muted/30 px-5 py-3 md:flex-row md:items-center">
          <div className="flex flex-1 flex-wrap items-center gap-1.5">
            {([['ALL', 'All', campaigns.length], ...(['ACTIVE', 'PAUSED', 'ATTENTION', 'DRAFT', 'COMPLETED', 'STOPPED'] as CampaignStatusKey[])
              .filter((k) => counts[k]).map((k) => [k, CAMPAIGN_STATUS[k].label, counts[k]])] as Array<[CampaignStatusKey | 'ALL', string, number]>).map(([k, label, n]) => (
              <button key={k} type="button" onClick={() => setStatus(k)}
                className={cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition',
                  status === k ? 'bg-foreground text-background shadow-sm' : 'bg-card text-muted-foreground ring-1 ring-border hover:text-foreground')}>
                {k !== 'ALL' && <span className={cn('h-1.5 w-1.5 rounded-full', CAMPAIGN_STATUS[k].dot)} />}
                {label}<span className="tabular-nums opacity-70">{n}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1 md:w-56 md:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search campaigns…" aria-label="Search campaigns"
                className="h-9 w-full rounded-lg border border-border bg-card pl-9 pr-8 text-sm outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10" />
              {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"><X className="h-4 w-4" /></button>}
            </div>
            <select value={sort} onChange={(e) => setSort(e.target.value as CampaignSort)} aria-label="Sort campaigns" className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm outline-none">
              {(Object.keys(CAMPAIGN_SORTS) as CampaignSort[]).map((k) => <option key={k} value={k}>{CAMPAIGN_SORTS[k]}</option>)}
            </select>
            <div className="flex rounded-lg border border-border bg-card p-0.5">
              {([['grid', LayoutGrid], ['table', List]] as const).map(([v, Icon]) => (
                <button key={v} type="button" onClick={() => setView(v)} aria-label={`${v} view`} aria-pressed={view === v}
                  className={cn('flex h-7 w-7 items-center justify-center rounded-md transition', view === v ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground')}>
                  <Icon className="h-4 w-4" />
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-5 py-2 text-[11px] text-muted-foreground">
          {LEGEND.map(([cls, l]) => <span key={l} className="flex items-center gap-1.5"><span className={cn('h-2 w-2 rounded-full', cls)} />{l}</span>)}
        </div>

        {visible.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="font-semibold text-foreground">No campaigns match</p>
            <Button variant="secondary" className="mt-3" onClick={() => { setQuery(''); setStatus('ALL'); }}>Clear filters</Button>
          </div>
        ) : view === 'grid' ? (
          <div className="grid gap-4 p-5 md:grid-cols-2 xl:grid-cols-3">
            {visible.map((c) => {
              const rate = acceptanceRate(c);
              const pct = progress(c);
              const left = daysLeft(c);
              return (
                <article key={c.id} onClick={() => onOpen(c.id)}
                  className="group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-border bg-card transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lg">
                  <span className={cn('absolute inset-x-0 top-0 h-1 bg-gradient-to-r', CAMPAIGN_STATUS[campaignStatus(c)].bar)} />
                  <div className="flex items-start justify-between gap-3 p-5 pb-3">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-semibold text-foreground group-hover:text-primary">{c.name}</h3>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {c.accountName ? `${c.accountName} · ` : ''}{c.dailyLimit ? `${c.dailyLimit}/day` : ''}{c.followUpEnabled ? ' · follow-up on' : ''}
                      </p>
                    </div>
                    <StatusPill c={c} />
                  </div>

                  <div className="grid grid-cols-4 gap-2 px-5">
                    {[['People', c.totalProspects, 'text-foreground'], ['Sent', invitesSent(c), 'text-sky-700'], ['Accepted', c.accepted, 'text-teal-700'], ['Rate', rate === null ? '—' : `${rate}%`, 'text-violet-700']].map(([l, v, cls]) => (
                      <div key={l as string} className="rounded-xl bg-muted/50 px-2 py-2 text-center">
                        <p className={cn('text-base font-bold tabular-nums', cls as string)}>{typeof v === 'number' ? v.toLocaleString() : v}</p>
                        <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{l as string}</p>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-1.5 px-5 pt-4">
                    <div className="flex justify-between text-xs"><span className="font-medium text-muted-foreground">Progress</span><span className="font-semibold tabular-nums text-foreground">{pct}%</span></div>
                    <Funnel c={c} />
                    <p className="text-[11px] text-muted-foreground">
                      {c.pending > 0 ? `${c.pending.toLocaleString()} in queue${left ? ` · about ${left} day${left === 1 ? '' : 's'} left` : ''}` : 'Everyone has been contacted'}
                      {c.reviewRequired > 0 && <span className="font-semibold text-rose-600"> · {c.reviewRequired} to review</span>}
                    </p>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-border px-5 py-3">
                    <span className="text-xs text-muted-foreground">{c.lastSentAt ? `Last invite ${timeAgo(c.lastSentAt)}` : `Created ${timeAgo(c.createdAt)}`}</span>
                    <div className="flex items-center gap-1">
                      {actions(c)}
                      <ArrowRight className="ml-1 h-4 w-4 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-primary" />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-5 py-2.5">Campaign</th><th className="px-3 py-2.5">Status</th><th className="w-48 px-3 py-2.5">Progress</th>
                  <th className="px-3 py-2.5 text-right">People</th><th className="px-3 py-2.5 text-right">Sent</th><th className="px-3 py-2.5 text-right">Accepted</th>
                  <th className="px-3 py-2.5 text-right">Rate</th><th className="px-3 py-2.5">Last invite</th><th className="px-5 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((c) => {
                  const rate = acceptanceRate(c);
                  return (
                    <tr key={c.id} onClick={() => onOpen(c.id)} className="cursor-pointer transition hover:bg-muted/40">
                      <td className="px-5 py-3"><p className="font-semibold text-foreground">{c.name}</p>{c.accountName && <p className="text-xs text-muted-foreground">{c.accountName}</p>}</td>
                      <td className="px-3 py-3"><StatusPill c={c} /></td>
                      <td className="px-3 py-3"><div className="flex items-center gap-2"><Funnel c={c} /><span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{progress(c)}%</span></div></td>
                      <td className="px-3 py-3 text-right tabular-nums">{c.totalProspects.toLocaleString()}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-sky-700">{invitesSent(c).toLocaleString()}</td>
                      <td className="px-3 py-3 text-right font-semibold tabular-nums text-teal-700">{c.accepted.toLocaleString()}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{rate === null ? '—' : `${rate}%`}</td>
                      <td className="px-3 py-3 text-xs text-muted-foreground">{c.lastSentAt ? timeAgo(c.lastSentAt) : '—'}</td>
                      <td className="px-5 py-3"><div className="flex justify-end">{actions(c, true)}</div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!toDelete}
        danger
        busy={deleting}
        title="Delete this campaign?"
        message={<>“{toDelete?.name}” and its list of people will be removed. Invites already sent on LinkedIn stay sent. This can’t be undone.</>}
        confirmLabel="Delete campaign"
        onClose={() => setToDelete(null)}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
