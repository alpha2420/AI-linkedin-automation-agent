import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, History, ListFilter, LoaderCircle } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import { activityMeta, activityTypeOptions, dayLabel, groupActivity, peopleText, plural, type ActivityRun, type ActivityTone } from './activityCatalog';
import { useAdmin } from './adminContext';
import { activityExportUrl, activityQuery } from './format';
import type { ActivityFilters, ActivityItem } from './types';
import { useAdminPolling } from './useAdminPolling';
import { FieldLabel, InlineError, Panel, RelativeTime } from './ui';

const DEFAULT_FILTERS: ActivityFilters = { type: '', from: '', to: '', limit: 200 };
const LIMITS = [100, 200, 500, 1000];

const ring = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-card';
const field = cn('h-10 w-full min-w-0 rounded-xl border border-border bg-card px-3 text-base text-foreground hover:border-primary/30 @2xl:text-sm', ring);
const btn = cn('inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-3 text-sm font-semibold transition-colors motion-reduce:transition-none disabled:opacity-50', ring);
const outline = 'border border-border bg-card text-foreground hover:border-primary/30 hover:bg-muted';

const TONE: Record<ActivityTone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  good: 'bg-success/10 text-success',
  notice: 'bg-highlight-soft text-highlight-foreground',
  problem: 'bg-danger/10 text-danger'
};

function ActivityRow({ run }: { run: ActivityRun }) {
  const item = run.items[0];
  const meta = activityMeta(item.type);
  const people = peopleText(item);
  const showMessage = Boolean(item.message) && !(meta.generic && item.actor);
  const context = [item.accountName && `Account: ${item.accountName}`, item.campaignName && `Campaign: ${item.campaignName}`].filter(Boolean).join(' · ');
  return (
    <li className="flex gap-3 px-4 py-3 hover:bg-muted/30 [contain-intrinsic-size:auto_64px] [content-visibility:auto] @2xl:px-6">
      <span aria-hidden className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', TONE[meta.tone])}><meta.Icon className="h-4 w-4" /></span>
      <div className="min-w-0 flex-1 @2xl:flex @2xl:gap-4">
        <div className="min-w-0 flex-1">
          <p title={item.type} className="text-sm font-semibold leading-5 text-foreground">{meta.label}</p>
          {people && <p title={[item.actor?.email, item.target?.email].filter(Boolean).join(' → ')} className="text-sm leading-5 text-foreground [overflow-wrap:anywhere]">{people}</p>}
          {showMessage && <p className="whitespace-pre-line text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">{item.message}</p>}
          {context && <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{context}</p>}
          {run.items.length > 1 && (
            <details className="group mt-1 text-xs text-muted-foreground">
              <summary className={cn('inline-flex min-h-10 cursor-pointer list-none items-center gap-1 rounded-md font-medium text-foreground @2xl:min-h-6 [&::-webkit-details-marker]:hidden', ring)}>
                {run.items.length} times <ChevronDown aria-hidden className="h-3.5 w-3.5 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
              </summary>
              <ol className="space-y-1 pb-1 tabular-nums">
                {run.items.map((event) => <li key={event.id}><time dateTime={event.createdAt}>{event.createdAt.slice(11, 19)} UTC</time></li>)}
              </ol>
            </details>
          )}
        </div>
        <p className="mt-1 flex shrink-0 gap-1.5 text-xs tabular-nums text-muted-foreground @2xl:mt-0 @2xl:w-24 @2xl:flex-col @2xl:items-end @2xl:gap-0">
          <RelativeTime value={item.createdAt} /><span>{item.createdAt.slice(11, 16)} UTC</span>
        </p>
      </div>
    </li>
  );
}

export function ActivityPanel({ active }: { active: boolean }) {
  const { accountScope, activeAccounts } = useAdmin();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<ActivityFilters>(DEFAULT_FILTERS);
  const [applied, setApplied] = useState<ActivityFilters>(DEFAULT_FILTERS);
  const [knownTypes, setKnownTypes] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [technicalOn, setTechnicalOn] = useState(false);
  const requestId = useRef(0);
  const manualInFlight = useRef(false);

  const load = useCallback(async (quiet = false, filters = applied) => {
    // A background refresh must not cancel a load the person asked for (Apply would spin forever).
    if (quiet && manualInFlight.current) return;
    const current = ++requestId.current;
    if (!quiet) { manualInFlight.current = true; setLoading(true); }
    try {
      const query = activityQuery(filters);
      const result = await apiRequest<ActivityItem[] | { items: ActivityItem[] }>(`/api/admin/activity${query ? `?${query}` : ''}`);
      if (current !== requestId.current) return;
      const rows = Array.isArray(result) ? result : result?.items || [];
      setItems(rows);
      setError('');
      setKnownTypes((types) => [...new Set([...types, ...rows.map((row) => row.type)])].sort());
    } catch (cause: any) {
      if (current === requestId.current && !quiet) setError(cause.message || 'Could not load activity.');
    } finally {
      if (current === requestId.current && !quiet) { manualInFlight.current = false; setLoading(false); }
    }
  }, [applied]);

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useAdminPolling(() => load(true), active);

  const scoped = useMemo(() => (items || []).filter((item) => accountScope === 'ALL' || item.accountId === accountScope), [items, accountScope]);
  const technicalCount = useMemo(() => scoped.filter((item) => activityMeta(item.type).technical).length, [scoped]);
  const showTechnical = technicalOn || Boolean(applied.type && activityMeta(applied.type).technical);
  const visible = useMemo(() => showTechnical ? scoped : scoped.filter((item) => !activityMeta(item.type).technical), [scoped, showTechnical]);
  const days = useMemo(() => groupActivity(visible), [visible]);
  const typeGroups = useMemo(() => activityTypeOptions(knownTypes), [knownTypes]);

  const apply = (event: React.FormEvent) => { event.preventDefault(); setApplied(draft); setFiltersOpen(false); void load(false, draft); };
  const reset = () => { setDraft(DEFAULT_FILTERS); setApplied(DEFAULT_FILTERS); void load(false, DEFAULT_FILTERS); };
  const rangeInvalid = Boolean(draft.from && draft.to && draft.from > draft.to);
  const activeCount = [applied.type, applied.from, applied.to, applied.limit !== DEFAULT_FILTERS.limit].filter(Boolean).length;
  const today = new Date().toISOString().slice(0, 10);

  const accountName = activeAccounts.find((account) => account.id === accountScope)?.name || 'this account';
  const countText = !items ? (loading ? 'Loading events…' : '')
    : accountScope !== 'ALL' ? `${scoped.length.toLocaleString()} of ${plural(items.length, 'loaded event')} ${scoped.length === 1 ? 'is' : 'are'} for ${accountName}.`
    : items.length >= applied.limit ? `Newest ${plural(items.length, 'event')} loaded. Older ones may exist: raise Show or narrow the dates.`
    : `${plural(items.length, 'event')} loaded.`;

  return (
    <Panel labelledBy="activity-log-title" className="@container p-0 sm:p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 @2xl:px-6 @2xl:pt-5">
        <div className="min-w-0">
          <h2 id="activity-log-title" className="font-outfit text-base font-bold text-foreground">Event log</h2>
          <p role="status" className="text-xs text-muted-foreground">{countText}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" aria-expanded={filtersOpen} aria-controls="activity-filters" onClick={() => setFiltersOpen((open) => !open)} className={cn(btn, outline, '@2xl:hidden')}>
            <ListFilter aria-hidden className="h-4 w-4" /> Filters{activeCount > 0 && ` (${activeCount})`}
          </button>
          <a href={activityExportUrl(applied)} download aria-label="Export CSV" title="Export CSV" className={cn(btn, outline)}>
            <Download aria-hidden className="h-4 w-4" /><span className="hidden @md:inline">Export CSV</span>
          </a>
        </div>
      </div>

      <form id="activity-filters" aria-label="Filter activity" onSubmit={apply} className={cn('px-4 pb-4 pt-3 @2xl:block @2xl:px-6', !filtersOpen && 'hidden')}>
        <div className="grid gap-3 @2xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)] @4xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)_auto]">
          <FieldLabel label="Event type">
            <select value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value })} className={field}>
              <option value="">All events</option>
              {typeGroups.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </optgroup>
              ))}
            </select>
          </FieldLabel>
          <FieldLabel label="From (UTC)"><input type="date" value={draft.from} max={draft.to || undefined} onChange={(event) => setDraft({ ...draft, from: event.target.value })} className={field} /></FieldLabel>
          <FieldLabel label="To (UTC, inclusive)"><input type="date" value={draft.to} min={draft.from || undefined} onChange={(event) => setDraft({ ...draft, to: event.target.value })} className={field} /></FieldLabel>
          <FieldLabel label="Show">
            <select value={draft.limit} onChange={(event) => setDraft({ ...draft, limit: Number(event.target.value) })} className={field}>
              {LIMITS.map((limit) => <option key={limit} value={limit}>{limit} events</option>)}
            </select>
          </FieldLabel>
          <div className="flex items-end gap-2 @2xl:col-span-full @2xl:justify-end @4xl:col-span-1">
            <button type="submit" disabled={rangeInvalid || loading} className={cn(btn, 'flex-1 border border-primary/50 bg-primary/5 text-foreground hover:bg-primary/10 @2xl:flex-none')}>
              {loading ? <LoaderCircle aria-hidden className="h-4 w-4 motion-safe:animate-spin" /> : <ListFilter aria-hidden className="h-4 w-4" />} Apply
            </button>
            <button type="button" onClick={reset} className={cn(btn, 'text-muted-foreground hover:bg-muted hover:text-foreground')}>Reset</button>
          </div>
        </div>
        {rangeInvalid && <p role="alert" className="mt-3 text-sm text-danger">The start date must be on or before the end date.</p>}
        <p className="mt-3 text-xs text-muted-foreground">
          Days run midnight to midnight UTC. The CSV covers all accounts and uses the applied type and dates. Without a start date it covers 30 days.
        </p>
      </form>

      <div className={cn('border-t border-border pb-2', !filtersOpen && 'mt-4 @2xl:mt-0')}>
        {error && <div className="m-4"><InlineError title="Could not load activity" message={error} onRetry={() => void load()} retrying={loading} /></div>}

        {!items && !error && (
          <div role="status" className="divide-y divide-border/60">
            <span className="sr-only">Loading activity…</span>
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} aria-hidden className="flex gap-3 px-4 py-3 motion-safe:animate-pulse @2xl:px-6">
                <div className="h-8 w-8 rounded-lg bg-muted" />
                <div className="flex-1 space-y-2 py-1"><div className="h-3 w-40 max-w-full rounded bg-muted" /><div className="h-3 w-3/5 rounded bg-muted" /></div>
              </div>
            ))}
          </div>
        )}

        {technicalCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 bg-muted/40 px-4 py-1 text-xs text-muted-foreground @2xl:px-6">
            <span>{plural(technicalCount, 'technical step')} {showTechnical ? 'shown' : 'hidden'}</span>
            {!(applied.type && activityMeta(applied.type).technical) && (
              <button type="button" aria-pressed={technicalOn} onClick={() => setTechnicalOn((on) => !on)} className={cn(btn, 'px-2 text-xs text-foreground hover:bg-muted')}>
                {technicalOn ? 'Hide' : 'Show'} technical steps
              </button>
            )}
          </div>
        )}

        <div aria-busy={loading} className={cn(loading && items && 'opacity-60')}>
          {days.map(({ day, count, runs }) => (
            <section key={day} aria-labelledby={`activity-day-${day}`}>
              <h3 id={`activity-day-${day}`} className="flex flex-wrap items-baseline gap-x-2 border-b border-border/60 px-4 pb-2 pt-5 text-sm font-semibold text-foreground @2xl:px-6">
                <time dateTime={day}>{dayLabel(day)}</time>
                <span className="text-xs font-normal text-muted-foreground">{day === today ? 'Today, UTC' : 'UTC'} · {plural(count, 'event')}</span>
              </h3>
              <ol className="divide-y divide-border/60">{runs.map((run) => <ActivityRow key={run.key} run={run} />)}</ol>
            </section>
          ))}
        </div>

        {items && !visible.length && (
          <div className="p-4">
            {technicalCount > 0 ? <EmptyState icon={<History className="h-5 w-5" />} title="Only technical steps here" description="Use “Show technical steps” above to see them." />
              : accountScope !== 'ALL' && items.length > 0 ? <EmptyState icon={<History className="h-5 w-5" />} title="No loaded events for this account" description="User and sign-in events aren’t tied to an account. Choose All accounts in the header to see them." />
              : <EmptyState icon={<History className="h-5 w-5" />} title="No events match" description="Try a wider date range or a different event type." action={<button type="button" onClick={reset} className={cn(btn, outline)}>Reset filters</button>} />}
          </div>
        )}
      </div>
    </Panel>
  );
}
