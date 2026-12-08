import { useEffect, useMemo, useState } from 'react';
import { Check, Eye, FileText, LayoutGrid, List, MessageCircle, Pencil, Plus, Search, Send, RefreshCw, ThumbsUp, Trash2, X } from 'lucide-react';
import { showToast } from '../../toast';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { PostThumb, StatusPill, type PostActions } from './PostBits';
import { TargetStatusChips } from './platforms/TargetStatusChips';
import { PLATFORM_META, platformsUsed, type PlatformId } from './platforms/platformModel';
import { STATUS_META, SORTS, canDelete, canEdit, countByStatus, filterPosts, sortPosts, statusOf, whenLabel, type Post, type SortKey, type StatusKey } from './postModel';

const PAGE = 30;

function Checkbox({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate?: boolean; onChange: () => void; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={indeterminate ? 'mixed' : checked} aria-label={label} onClick={(e) => { e.stopPropagation(); onChange(); }}
      className={cn('flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border transition',
        checked || indeterminate ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/60')}>
      {indeterminate ? <span className="h-0.5 w-2 rounded bg-current" /> : checked && <Check className="h-3 w-3" strokeWidth={3} />}
    </button>
  );
}

function IconAction({ label, onClick, tone = 'default', children }: { label: string; onClick: () => void; tone?: 'default' | 'primary' | 'danger'; children: React.ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={cn('flex h-8 w-8 items-center justify-center rounded-lg transition',
        tone === 'danger' ? 'text-muted-foreground hover:bg-rose-50 hover:text-rose-600'
          : tone === 'primary' ? 'text-muted-foreground hover:bg-primary/10 hover:text-primary'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground')}>
      {children}
    </button>
  );
}

/**
 * Drafts and All posts: search, status filters, sort, list/grid view, and multi-select with
 * bulk delete. `mode="drafts"` shows only posts that aren't scheduled yet.
 */
export function PostLibrary({ posts, mode, workspace, actions, onCreate, onRefreshStats }: {
  posts: Post[];
  mode: 'drafts' | 'all';
  workspace: boolean;
  actions: PostActions;
  onCreate: () => void;
  /** Reads views / likes / comments back from LinkedIn. Shown on "All posts" only. */
  onRefreshStats?: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusKey | 'ALL'>('ALL');
  const [platform, setPlatform] = useState<PlatformId | 'ALL'>('ALL');
  const [sort, setSort] = useState<SortKey>(mode === 'drafts' ? 'recent' : 'date');
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);

  const base = useMemo(() => mode === 'drafts' ? posts.filter((p) => p.status === 'DRAFT') : posts, [posts, mode]);
  const counts = useMemo(() => countByStatus(base, workspace), [base, workspace]);
  const visible = useMemo(() => sortPosts(filterPosts(base, { query, status, workspace, platform }), sort), [base, query, status, sort, workspace, platform]);
  // Only offer the platform filter when posts actually go to more than one platform.
  const usedPlatforms = useMemo(() => platformsUsed(base), [base]);

  // Drop selections that no longer exist (deleted, or filtered away) and reset paging on new filters.
  useEffect(() => { setSelected((prev) => new Set([...prev].filter((id) => visible.some((p) => p.id === id)))); }, [visible]);
  useEffect(() => { setShown(PAGE); }, [query, status, sort, mode, platform]);

  const lastStatsAt = useMemo(() => base.reduce<string | null>((m, p) => p.statsSyncedAt && (!m || p.statsSyncedAt > m) ? p.statsSyncedAt : m, null), [base]);
  const deletable = visible.filter((p) => canDelete(p, workspace));
  const allSelected = deletable.length > 0 && deletable.every((p) => selected.has(p.id));
  const someSelected = selected.size > 0 && !allSelected;
  const toggle = (id: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(deletable.map((p) => p.id)));
  const selectedPosts = visible.filter((p) => selected.has(p.id));

  const filters: Array<{ key: StatusKey | 'ALL'; label: string; count: number; dot?: string }> = mode === 'drafts'
    ? [{ key: 'ALL', label: 'All drafts', count: base.length }, ...(workspace ? [{ key: 'REVIEW' as StatusKey, label: 'Needs approval', count: counts.REVIEW, dot: STATUS_META.REVIEW.dot }] : [])]
    : [
      { key: 'ALL', label: 'All', count: base.length },
      ...(['SCHEDULED', 'PUBLISHED', 'PARTIAL', 'DRAFT', 'REVIEW', 'PROCESSING', 'FAILED', 'MISSED'] as StatusKey[])
        .filter((k) => k !== 'REVIEW' || workspace)
        .filter((k) => counts[k] > 0 || ['SCHEDULED', 'PUBLISHED', 'DRAFT'].includes(k))
        .map((k) => ({ key: k, label: STATUS_META[k].label, count: counts[k], dot: STATUS_META[k].dot })),
    ];

  const title = mode === 'drafts' ? 'Drafts' : 'All posts';
  const subtitle = mode === 'drafts'
    ? 'Saved posts that aren’t scheduled yet. Open one to edit it, give it a date, or publish it now.'
    : 'Every post in one place: what’s coming up, what went out, and anything that needs a fix.';

  return (
    <div className="space-y-5">
      {/* Summary tiles (All posts) */}
      {mode === 'all' && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(['SCHEDULED', 'PUBLISHED', 'DRAFT', 'FAILED'] as StatusKey[]).map((k) => {
            const n = k === 'FAILED' ? counts.FAILED + counts.MISSED : k === 'DRAFT' ? counts.DRAFT + counts.REVIEW : counts[k];
            const m = STATUS_META[k];
            const active = status === k;
            return (
              <button key={k} type="button" onClick={() => setStatus(active ? 'ALL' : k)}
                className={cn('rounded-2xl bg-gradient-to-br p-4 text-left ring-1 transition hover:-translate-y-0.5 hover:shadow-md', m.tile, active && 'ring-2 shadow-md')}>
                <span className="flex items-center gap-1.5 text-xs font-semibold opacity-80"><span className={cn('h-2 w-2 rounded-full', m.dot)} />{k === 'FAILED' ? 'Needs a fix' : k === 'DRAFT' ? 'Drafts' : m.label}</span>
                <span className="mt-1 block text-2xl font-bold tabular-nums">{n}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        {/* Header */}
        <div className="flex flex-col gap-4 border-b border-border p-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-foreground">{title} <span className="ml-1 rounded-full bg-muted px-2 py-0.5 align-middle text-xs font-semibold text-muted-foreground">{base.length}</span></h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
          </div>
          <div className="flex items-center gap-2 self-start lg:self-auto">
            {onRefreshStats && base.some((p) => p.status === 'PUBLISHED') && (
              <Button variant="secondary" loading={refreshing} title={lastStatsAt ? `Last read from LinkedIn ${whenLabel(lastStatsAt)}` : 'Read views, likes and comments from LinkedIn'}
                onClick={async () => {
                  setRefreshing(true);
                  try { await onRefreshStats(); } catch (e: any) { showToast(e?.message || 'Could not read the numbers from LinkedIn.', 'error'); } finally { setRefreshing(false); }
                }}>
                <RefreshCw className="h-4 w-4" /> {refreshing ? 'Reading LinkedIn…' : 'Refresh numbers'}
              </Button>
            )}
            <Button onClick={onCreate}><Plus className="h-4 w-4" /> New post</Button>
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex flex-col gap-3 border-b border-border bg-muted/30 px-5 py-3 md:flex-row md:items-center">
          <div className="flex flex-1 flex-wrap items-center gap-1.5">
            {filters.map((f) => (
              <button key={f.key} type="button" onClick={() => setStatus(f.key)}
                className={cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition',
                  status === f.key ? 'bg-foreground text-background shadow-sm' : 'bg-card text-muted-foreground ring-1 ring-border hover:text-foreground')}>
                {f.dot && <span className={cn('h-1.5 w-1.5 rounded-full', f.dot)} />}
                {f.label}<span className="tabular-nums opacity-70">{f.count}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1 md:w-56 md:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search posts…" aria-label="Search posts"
                className="h-9 w-full rounded-lg border border-border bg-card pl-9 pr-8 text-sm outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10" />
              {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>}
            </div>
            {usedPlatforms.length > 1 && (
              <select value={platform} onChange={(e) => setPlatform(e.target.value as PlatformId | 'ALL')} aria-label="Filter by platform"
                className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary/60">
                <option value="ALL">All platforms</option>
                {usedPlatforms.map((id) => <option key={id} value={id}>{PLATFORM_META[id].name}</option>)}
              </select>
            )}
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort posts"
              className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary/60">
              {(Object.keys(SORTS) as SortKey[]).map((k) => <option key={k} value={k}>{SORTS[k]}</option>)}
            </select>
            <div className="flex rounded-lg border border-border bg-card p-0.5">
              {([['list', List], ['grid', LayoutGrid]] as const).map(([v, Icon]) => (
                <button key={v} type="button" onClick={() => setView(v)} aria-label={`${v} view`} aria-pressed={view === v}
                  className={cn('flex h-7 w-7 items-center justify-center rounded-md transition', view === v ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground')}>
                  <Icon className="h-4 w-4" />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Select-all row */}
        {visible.length > 0 && (
          <div className="flex items-center gap-3 border-b border-border px-5 py-2.5 text-xs text-muted-foreground">
            <Checkbox checked={allSelected} indeterminate={someSelected} onChange={toggleAll} label="Select all" />
            <span>{selected.size ? <><b className="text-foreground">{selected.size}</b> selected</> : `Select all ${deletable.length}`}</span>
            {(query || status !== 'ALL' || platform !== 'ALL') && <span className="ml-auto">Showing {visible.length} of {base.length}</span>}
          </div>
        )}

        {/* Posts */}
        {visible.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-highlight-soft text-highlight-foreground ring-1 ring-highlight/40"><FileText className="h-6 w-6" /></span>
            <p className="mt-4 font-semibold text-foreground">{base.length ? 'No posts match' : mode === 'drafts' ? 'No drafts yet' : 'No posts yet'}</p>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">{base.length ? 'Try another filter or search word.' : 'Create one post, or plan a whole month at once.'}</p>
            {base.length
              ? <Button variant="secondary" className="mt-4" onClick={() => { setQuery(''); setStatus('ALL'); setPlatform('ALL'); }}>Clear filters</Button>
              : <Button className="mt-4" onClick={onCreate}><Plus className="h-4 w-4" /> Create a post</Button>}
          </div>
        ) : view === 'list' ? (
          <ul className="divide-y divide-border">
            {visible.slice(0, shown).map((p) => {
              const s = statusOf(p, workspace);
              const isSel = selected.has(p.id);
              return (
                <li key={p.id} onClick={() => actions.open(p)}
                  className={cn('group flex cursor-pointer items-center gap-4 px-5 py-3.5 transition', isSel ? 'bg-primary/5' : 'hover:bg-muted/40')}>
                  {canDelete(p, workspace) ? <Checkbox checked={isSel} onChange={() => toggle(p.id)} label={`Select ${p.title}`} /> : <span className="w-[18px]" />}
                  <PostThumb post={p} className="h-12 w-12" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-semibold text-foreground">{p.title || 'Untitled post'}</p>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{p.content.replace(/\s+/g, ' ')}</p>
                    {(s === 'FAILED' && p.lastError) && <p className="mt-0.5 truncate text-xs font-medium text-rose-600">{p.lastError}</p>}
                    {p.targets?.length ? <span className="mt-1 flex md:hidden"><TargetStatusChips targets={p.targets} compact max={4} /></span> : null}
                  </div>
                  <div className="hidden w-48 shrink-0 flex-col items-start gap-1 md:flex">
                    <span className="flex items-center gap-2"><StatusPill status={s} />{p.targets?.length ? <TargetStatusChips targets={p.targets} compact max={4} /> : null}</span>
                    <span className="text-xs text-muted-foreground">{s === 'DRAFT' || s === 'REVIEW' ? `Edited ${whenLabel(p.updatedAt || p.createdAt)}` : whenLabel(p.publishedAt || p.scheduledTime)}</span>
                  </div>
                  {mode === 'all' && (
                    <div className="hidden w-36 shrink-0 items-center gap-3 text-xs text-muted-foreground xl:flex">
                      {(s === 'PUBLISHED' || s === 'PARTIAL') && <>
                        <span className="flex items-center gap-1" title={p.statsSyncedAt ? `Views · read from LinkedIn ${whenLabel(p.statsSyncedAt)}` : 'Views · not read from LinkedIn yet (Refresh numbers)'}><Eye className="h-3.5 w-3.5" />{p.statsSyncedAt ? p.impressions : '–'}</span>
                        <span className="flex items-center gap-1" title="Reactions"><ThumbsUp className="h-3.5 w-3.5" />{p.statsSyncedAt ? p.likes : '–'}</span>
                        <span className="flex items-center gap-1" title="Comments"><MessageCircle className="h-3.5 w-3.5" />{p.statsSyncedAt ? p.comments : '–'}</span>
                      </>}
                    </div>
                  )}
                  <div className="flex w-[104px] shrink-0 items-center justify-end gap-0.5 opacity-70 transition group-hover:opacity-100">
                    <IconAction label={canEdit(p) ? 'Edit' : 'View'} onClick={() => actions.open(p)}>{canEdit(p) ? <Pencil className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</IconAction>
                    {canEdit(p) && s !== 'REVIEW' && <IconAction label="Publish now" tone="primary" onClick={() => actions.publish(p)}><Send className="h-4 w-4" /></IconAction>}
                    {canDelete(p, workspace) && <IconAction label="Delete" tone="danger" onClick={() => actions.remove([p])}><Trash2 className="h-4 w-4" /></IconAction>}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="grid gap-4 p-5 sm:grid-cols-2 xl:grid-cols-3">
            {visible.slice(0, shown).map((p) => {
              const s = statusOf(p, workspace);
              const isSel = selected.has(p.id);
              return (
                <article key={p.id} onClick={() => actions.open(p)}
                  className={cn('group flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-card transition hover:-translate-y-0.5 hover:shadow-lg',
                    isSel ? 'border-primary ring-2 ring-primary/20' : 'border-border')}>
                  <div className="relative">
                    <PostThumb post={p} className="h-36 w-full rounded-none border-0 border-b" />
                    {canDelete(p, workspace) && <div className="absolute left-3 top-3"><Checkbox checked={isSel} onChange={() => toggle(p.id)} label={`Select ${p.title}`} /></div>}
                    <div className="absolute right-3 top-3"><StatusPill status={s} className="bg-white/95 shadow-sm" /></div>
                  </div>
                  <div className="flex flex-1 flex-col gap-1.5 p-4">
                    <p className="line-clamp-1 text-sm font-semibold text-foreground">{p.title || 'Untitled post'}</p>
                    <p className="line-clamp-3 flex-1 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">{p.content}</p>
                  </div>
                  <div className="flex items-center justify-between border-t border-border px-4 py-2">
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      {p.targets?.length ? <TargetStatusChips targets={p.targets} compact max={4} /> : null}
                      {s === 'DRAFT' || s === 'REVIEW' ? 'No date yet' : whenLabel(p.publishedAt || p.scheduledTime)}
                    </span>
                    <div className="flex items-center">
                      {canEdit(p) && s !== 'REVIEW' && <IconAction label="Publish now" tone="primary" onClick={() => actions.publish(p)}><Send className="h-4 w-4" /></IconAction>}
                      {canDelete(p, workspace) && <IconAction label="Delete" tone="danger" onClick={() => actions.remove([p])}><Trash2 className="h-4 w-4" /></IconAction>}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {visible.length > shown && (
          <div className="flex items-center justify-center gap-3 border-t border-border p-4 text-sm text-muted-foreground">
            Showing {shown} of {visible.length}
            <Button variant="secondary" size="sm" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, visible.length - shown)} more</Button>
            <Button variant="ghost" size="sm" onClick={() => setShown(visible.length)}>Show all</Button>
          </div>
        )}
      </div>

      {/* Floating bulk action bar */}
      {selected.size > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto flex w-fit items-center gap-3 rounded-2xl bg-slate-900 py-2 pl-5 pr-2 text-sm text-white shadow-2xl shadow-slate-900/30">
          <span><b>{selected.size}</b> selected</span>
          <span className="h-5 w-px bg-white/20" />
          <button type="button" onClick={() => setSelected(new Set())} className="rounded-lg px-3 py-1.5 font-medium text-white/80 transition hover:bg-white/10 hover:text-white">Clear</button>
          {!allSelected && deletable.length > selected.size && (
            <button type="button" onClick={toggleAll} className="rounded-lg px-3 py-1.5 font-medium text-white/80 transition hover:bg-white/10 hover:text-white">Select all {deletable.length}</button>
          )}
          <button type="button" onClick={() => actions.remove(selectedPosts)} className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500 px-4 py-2 font-semibold text-white transition hover:bg-rose-600">
            <Trash2 className="h-4 w-4" /> Delete {selected.size}
          </button>
        </div>
      )}
    </div>
  );
}
