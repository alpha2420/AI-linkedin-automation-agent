import { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, GripVertical, Plus, Trash2, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { PostThumb, StatusPill, type PostActions } from './PostBits';
import { PlatformLogo } from './platforms/PlatformLogo';
import { TargetStatusChips } from './platforms/TargetStatusChips';
import { PLATFORM_META, postPlatforms } from './platforms/platformModel';
import { PostingRules } from './PostingRules';
import { STATUS_META, canDelete, canEdit, dayKey, monthGrid, moveToDay, postsByDay, statusOf, type Post, type StatusKey } from './postModel';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LEGEND: StatusKey[] = ['SCHEDULED', 'PUBLISHED', 'DRAFT', 'FAILED', 'MISSED'];
const time = (v: string) => new Date(v).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/**
 * Month calendar of scheduled and published posts. Drag a post to another day to move it
 * (same time of day); click a day to see and manage its posts on the right.
 */
export function CalendarBoard({ posts, workspace, actions, schedulerBase, onCreate }: {
  posts: Post[];
  workspace: boolean;
  actions: PostActions;
  schedulerBase: string;
  onCreate: () => void;
}) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);
  const [showDrafts, setShowDrafts] = useState(false);

  const onCalendar = useMemo(() => posts.filter((p) => showDrafts || p.status !== 'DRAFT'), [posts, showDrafts]);
  const byDay = useMemo(() => postsByDay(onCalendar), [onCalendar]);
  const grid = useMemo(() => monthGrid(month), [month]);
  const todayKey = dayKey(new Date());

  const inMonth = onCalendar.filter((p) => { const d = new Date(p.scheduledTime); return d.getMonth() === month.getMonth() && d.getFullYear() === month.getFullYear(); });
  const monthCounts = { scheduled: inMonth.filter((p) => p.status === 'SCHEDULED').length, published: inMonth.filter((p) => p.status === 'PUBLISHED').length, issues: inMonth.filter((p) => ['FAILED', 'MISSED'].includes(p.status)).length };
  const emptyAhead = grid.filter((d) => d.getMonth() === month.getMonth() && dayKey(d) >= todayKey && !byDay.has(dayKey(d))).length;

  const upcoming = useMemo(() => posts.filter((p) => p.status === 'SCHEDULED' && new Date(p.scheduledTime).getTime() >= Date.now())
    .sort((a, b) => new Date(a.scheduledTime).getTime() - new Date(b.scheduledTime).getTime()).slice(0, 8), [posts]);

  const shift = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const goToday = () => { const n = new Date(); setMonth(new Date(n.getFullYear(), n.getMonth(), 1)); setSelectedDay(todayKey); };

  const drop = async (day: Date) => {
    const post = posts.find((p) => p.id === dragId);
    setDragId(null); setOverDay(null);
    if (!post || dayKey(post.scheduledTime) === dayKey(day)) return;
    await actions.reschedule(post, moveToDay(post.scheduledTime, day));
  };

  const dayPosts = selectedDay ? byDay.get(selectedDay) || [] : [];
  const selectedDate = selectedDay ? new Date(`${selectedDay}T00:00:00`) : null;

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_320px]">
      <div className="overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
        {/* Header */}
        <div className="flex flex-col gap-3 border-b border-border p-5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold text-foreground">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
            <div className="flex items-center overflow-hidden rounded-xl border border-border">
              <button type="button" onClick={() => shift(-1)} aria-label="Previous month" className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:text-foreground"><ChevronLeft className="h-4 w-4" /></button>
              <button type="button" onClick={goToday} className="h-8 border-x border-border px-3 text-xs font-semibold text-foreground hover:bg-muted">Today</button>
              <button type="button" onClick={() => shift(1)} aria-label="Next month" className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:text-foreground"><ChevronRight className="h-4 w-4" /></button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-sky-50 px-2.5 py-1 font-semibold text-sky-700">{monthCounts.scheduled} scheduled</span>
            <span className="rounded-full bg-teal-50 px-2.5 py-1 font-semibold text-teal-700">{monthCounts.published} published</span>
            {monthCounts.issues > 0 && <span className="rounded-full bg-rose-50 px-2.5 py-1 font-semibold text-rose-700">{monthCounts.issues} need a fix</span>}
            {emptyAhead > 0 && <span className="rounded-full bg-muted px-2.5 py-1 font-semibold text-muted-foreground">{emptyAhead} empty days ahead</span>}
          </div>
        </div>

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-muted/30 px-5 py-2 text-xs text-muted-foreground">
          {LEGEND.map((k) => <span key={k} className="flex items-center gap-1.5"><span className={cn('h-2 w-2 rounded-full', STATUS_META[k].dot)} />{STATUS_META[k].label}</span>)}
          <label className="ml-auto flex cursor-pointer items-center gap-1.5"><input type="checkbox" checked={showDrafts} onChange={(e) => setShowDrafts(e.target.checked)} className="accent-[hsl(var(--primary))]" /> Show drafts</label>
          <span className="hidden items-center gap-1 md:flex"><GripVertical className="h-3.5 w-3.5" /> Drag a post to move it</span>
        </div>

        {/* Grid */}
        <div className="grid grid-cols-7 gap-1.5 px-2.5 pt-3 text-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {WEEKDAYS.map((w) => <div key={w} className="py-1">{w}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-1.5 p-2.5">
          {grid.map((day) => {
            const k = dayKey(day);
            const list = byDay.get(k) || [];
            const other = day.getMonth() !== month.getMonth();
            const past = k < todayKey;
            const isToday = k === todayKey;
            const canDrop = !past && dragId !== null;
            return (
              <div key={k}
                onClick={() => setSelectedDay(k)}
                onDragOver={(e) => { if (canDrop) { e.preventDefault(); setOverDay(k); } }}
                onDragLeave={() => setOverDay((d) => (d === k ? null : d))}
                onDrop={(e) => { e.preventDefault(); if (canDrop) void drop(day); }}
                className={cn('group relative min-h-[108px] cursor-pointer rounded-2xl border p-1.5 transition',
                  other ? 'border-transparent bg-muted/30' : past ? 'border-border/60 bg-muted/15' : 'border-border/70 bg-card',
                  isToday && 'border-primary/40 bg-primary/[0.04]',
                  selectedDay === k && 'ring-2 ring-primary/50',
                  overDay === k && 'bg-primary/10 ring-2 ring-primary',
                  'hover:border-primary/30 hover:bg-muted/40 hover:shadow-sm')}>
                <div className="mb-1 flex items-center justify-between px-0.5">
                  <span className={cn('flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-semibold',
                    isToday ? 'bg-primary text-primary-foreground' : other ? 'text-muted-foreground/50' : past ? 'text-muted-foreground' : 'text-foreground')}>{day.getDate()}</span>
                  {!past && <button type="button" aria-label="New post" onClick={(e) => { e.stopPropagation(); onCreate(); }} className="hidden h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-primary/10 hover:text-primary group-hover:flex"><Plus className="h-3.5 w-3.5" /></button>}
                </div>
                <div className="space-y-1">
                  {list.slice(0, 3).map((p) => {
                    const s = statusOf(p, workspace);
                    const draggable = canEdit(p);
                    return (
                      <button key={p.id} type="button" draggable={draggable}
                        onDragStart={(e) => { setDragId(p.id); e.dataTransfer.effectAllowed = 'move'; }}
                        onDragEnd={() => { setDragId(null); setOverDay(null); }}
                        onClick={(e) => { e.stopPropagation(); actions.open(p); }}
                        title={`${time(p.scheduledTime)} · ${p.title}${p.targets?.length ? ` · ${postPlatforms(p).map((id) => PLATFORM_META[id].name).join(', ')}` : ''}`}
                        className={cn('block w-full truncate rounded-lg border-l-[3px] px-2 py-1 text-left text-[11px] font-medium transition hover:shadow-sm',
                          STATUS_META[s].chip, draggable && 'cursor-grab active:cursor-grabbing', dragId === p.id && 'opacity-40')}>
                        {p.targets?.length ? (
                          <span className="mr-1 inline-flex translate-y-[2px] items-center -space-x-0.5 align-baseline">
                            {postPlatforms(p).slice(0, 3).map((id) => <PlatformLogo key={id} platform={id} size={11} className="rounded-[3px] ring-1 ring-white" title="" />)}
                            {postPlatforms(p).length > 3 && <span className="pl-1 text-[9px] font-bold">+{postPlatforms(p).length - 3}</span>}
                          </span>
                        ) : null}
                        <span className="font-semibold tabular-nums opacity-70">{time(p.scheduledTime)}</span> {p.title}
                      </button>
                    );
                  })}
                  {list.length > 3 && <span className="block px-1.5 text-[11px] font-semibold text-primary">+{list.length - 3} more</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Side panel */}
      <div className="space-y-5">
        <div className="overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
          {selectedDate ? (
            <>
              <div className="flex items-start justify-between gap-2 border-b border-border p-4">
                <div>
                  <p className="text-xs font-semibold text-muted-foreground">{selectedDay === todayKey ? 'Today' : selectedDate.toLocaleDateString(undefined, { weekday: 'long' })}</p>
                  <p className="text-base font-semibold text-foreground">{selectedDate.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
                </div>
                <button type="button" onClick={() => setSelectedDay(null)} aria-label="Close day" className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-4 w-4" /></button>
              </div>
              <div className="max-h-[420px] divide-y divide-border overflow-y-auto">
                {dayPosts.length === 0 ? (
                  <div className="p-6 text-center">
                    <p className="text-sm text-muted-foreground">Nothing on this day.</p>
                    {selectedDay! >= todayKey && <Button size="sm" className="mt-3" onClick={onCreate}><Plus className="h-3.5 w-3.5" /> New post</Button>}
                  </div>
                ) : dayPosts.map((p) => (
                  <div key={p.id} onClick={() => actions.open(p)} className="group flex cursor-pointer gap-3 p-4 transition hover:bg-muted/40">
                    <PostThumb post={p} className="h-11 w-11" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-foreground">{p.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2"><span className="text-xs tabular-nums text-muted-foreground">{time(p.scheduledTime)}</span><StatusPill status={statusOf(p, workspace)} />{p.targets?.length ? <TargetStatusChips targets={p.targets} compact /> : null}</div>
                    </div>
                    {canDelete(p, workspace) && (
                      <button type="button" aria-label={`Delete ${p.title}`} onClick={(e) => { e.stopPropagation(); actions.remove([p]); }}
                        className="self-center rounded-lg p-1.5 text-muted-foreground opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100"><Trash2 className="h-4 w-4" /></button>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-3 border-b border-border p-4">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-50 text-sky-600"><CalendarDays className="h-4 w-4" /></span>
                <div><p className="text-sm font-semibold text-foreground">Up next</p><p className="text-xs text-muted-foreground">Your next scheduled posts</p></div>
              </div>
              <div className="max-h-[420px] divide-y divide-border overflow-y-auto">
                {upcoming.length === 0 ? (
                  <div className="p-6 text-center">
                    <p className="text-sm text-muted-foreground">Nothing scheduled yet.</p>
                    <Button size="sm" className="mt-3" onClick={onCreate}><Plus className="h-3.5 w-3.5" /> Plan posts</Button>
                  </div>
                ) : upcoming.map((p) => {
                  const d = new Date(p.scheduledTime);
                  return (
                    <button key={p.id} type="button" onClick={() => actions.open(p)} className="flex w-full items-center gap-3 p-3.5 text-left transition hover:bg-muted/40">
                      <span className="flex w-11 shrink-0 flex-col items-center rounded-xl bg-sky-50 py-1 text-sky-700">
                        <span className="text-[10px] font-semibold uppercase">{d.toLocaleDateString(undefined, { month: 'short' })}</span>
                        <span className="text-base font-bold leading-none">{d.getDate()}</span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-foreground">{p.title}</span>
                        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">{d.toLocaleDateString(undefined, { weekday: 'short' })} · {time(p.scheduledTime)}{p.targets?.length ? <TargetStatusChips targets={p.targets} compact max={4} /> : null}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <PostingRules schedulerBase={schedulerBase} />
      </div>
    </div>
  );
}
