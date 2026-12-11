import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ExternalLink, Heart, MessageCircle, MinusCircle, RotateCcw, Send, UserRound } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { showToast } from '../../../toast';
import { Button } from '../../../components/ui/Button';
import { engagementApi } from '../engagementApi';
import {
  FEED_ACTION, VERDICT, feedReason, formatWhen, isSkippedFeed, isSkippedReengage, relevanceTone, sourceLabel,
  type ActivityTone, type ActivityType, type FeedActivity, type ReengageActivity,
} from '../engagementModel';

const TONE: Record<ActivityTone, string> = {
  success: 'bg-teal-50 text-teal-700 ring-teal-200',
  info: 'bg-sky-50 text-sky-700 ring-sky-200',
  warning: 'bg-amber-50 text-amber-800 ring-amber-200',
  danger: 'bg-rose-50 text-rose-700 ring-rose-200',
  muted: 'bg-slate-100 text-slate-600 ring-slate-200',
};

function Tag({ tone, children }: { tone: ActivityTone; children: React.ReactNode }) {
  return <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset', TONE[tone])}>{children}</span>;
}

function feedIcon(action: string) {
  if (action === 'LIKED' || action === 'ALREADY_LIKED') return Heart;
  if (action === 'COMMENT_DRAFTED' || action === 'COMMENT_POSTED') return MessageCircle;
  if (action === 'FAILED') return AlertTriangle;
  return MinusCircle;
}

function reengageIcon(verdict: string) {
  if (verdict === 'CONTACTED') return Send;
  if (verdict === 'FIT' || verdict === 'PENDING_DRAFT') return CheckCircle2;
  if (verdict === 'UNREACHABLE' || verdict === 'DECLINED') return AlertTriangle;
  return UserRound;
}

function FeedRow({ a, onOpenInbox }: { a: FeedActivity; onOpenInbox?: () => void }) {
  const meta = FEED_ACTION[a.action] || { label: a.action, tone: 'muted' as ActivityTone };
  const Icon = feedIcon(a.action);
  const reason = feedReason(a);
  return (
    <li className="flex gap-3 px-4 py-3">
      <span className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ring-inset', TONE[meta.tone])}><Icon className="h-4 w-4" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Tag tone={meta.tone}>{meta.label}</Tag>
          <span className="truncate text-sm font-semibold text-foreground">{a.authorName || 'Someone'}</span>
          {a.relevance != null && <Tag tone={relevanceTone(a.relevance)}>{a.relevance}% match</Tag>}
          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{formatWhen(a.at)}</span>
        </div>
        {a.authorHeadline && <p className="truncate text-[11px] text-muted-foreground">{a.authorHeadline}</p>}
        {a.excerpt && <p className="mt-1 line-clamp-2 text-xs text-foreground/80">“{a.excerpt}”</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {reason && <span>{reason}</span>}
          <span>{sourceLabel(a.source)}</span>
          {a.postUrl && <a href={a.postUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">Post <ExternalLink className="h-3 w-3" /></a>}
          {a.action === 'COMMENT_DRAFTED' && onOpenInbox && (
            <button type="button" onClick={onOpenInbox} className="font-semibold text-primary hover:underline">Review the draft in Inbox →</button>
          )}
        </div>
      </div>
    </li>
  );
}

function ReengageRow({ a, onOpenInbox, onSkipped }: { a: ReengageActivity; onOpenInbox?: () => void; onSkipped: () => void }) {
  const meta = VERDICT[a.verdict] || { label: a.verdict, tone: 'muted' as ActivityTone };
  const Icon = reengageIcon(a.verdict);
  const [skipping, setSkipping] = useState(false);
  const skip = async () => {
    setSkipping(true);
    try { await engagementApi.skipContact(a.id); showToast(`${a.personName} won't be contacted for now.`, 'success'); onSkipped(); }
    catch (e: any) { showToast(e?.message || 'Could not skip this person.', 'error'); }
    finally { setSkipping(false); }
  };
  const role = [a.currentRole, a.currentCompany].filter(Boolean).join(' at ');
  return (
    <li className="flex gap-3 px-4 py-3">
      <span className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ring-inset', TONE[meta.tone])}><Icon className="h-4 w-4" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Tag tone={meta.tone}>{meta.label}</Tag>
          <span className="truncate text-sm font-semibold text-foreground">{a.personName}</span>
          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{formatWhen(a.at)}</span>
        </div>
        {role && <p className="truncate text-[11px] text-muted-foreground">{role}</p>}
        {a.reason && <p className="mt-1 text-xs text-foreground/80">{a.reason}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {a.lastActivityAt && <span>Quiet since {new Date(a.lastActivityAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
          {a.nextEligibleAt && a.verdict !== 'DECLINED' && <span>Not again before {new Date(a.nextEligibleAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>}
          {a.threadUrl && <a href={a.threadUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">Conversation <ExternalLink className="h-3 w-3" /></a>}
          {a.profileUrl && <a href={a.profileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">Profile <ExternalLink className="h-3 w-3" /></a>}
          {a.verdict === 'PENDING_DRAFT' && onOpenInbox && <button type="button" onClick={onOpenInbox} className="font-semibold text-primary hover:underline">Review the draft in Inbox →</button>}
          {(a.verdict === 'FIT' || a.verdict === 'PENDING_DRAFT') && (
            <button type="button" disabled={skipping} onClick={() => void skip()} className="font-semibold text-muted-foreground hover:text-rose-600 disabled:opacity-50">{skipping ? 'Skipping…' : "Don't contact"}</button>
          )}
        </div>
      </div>
    </li>
  );
}

/** What the autopilot did and why, newest first. Skipped items are folded away by default. */
export function ActivityLog({ refreshKey, onOpenInbox }: { refreshKey: number; onOpenInbox?: () => void }) {
  const [type, setType] = useState<ActivityType>('feed');
  const [items, setItems] = useState<Array<FeedActivity | ReengageActivity>>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadingMore, setLoadingMore] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);

  const load = useCallback(async (t: ActivityType) => {
    setState('loading');
    try {
      const page = await engagementApi.activity(t);
      setItems(page.items || []);
      setCursor(page.nextCursor || null);
      setState('ready');
    } catch { setState('error'); }
  }, []);

  useEffect(() => { void load(type); }, [type, refreshKey, load]);

  const more = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await engagementApi.activity(type, cursor);
      setItems((prev) => [...prev, ...(page.items || [])]);
      setCursor(page.nextCursor || null);
    } catch (e: any) { showToast(e?.message || 'Could not load more.', 'error'); }
    finally { setLoadingMore(false); }
  };

  const skipped = (a: FeedActivity | ReengageActivity) => type === 'feed' ? isSkippedFeed(a as FeedActivity) : isSkippedReengage(a as ReengageActivity);
  const main = items.filter((a) => !skipped(a));
  const folded = items.filter(skipped);
  const shown = showSkipped ? items : main;

  return (
    <section aria-labelledby="engagement-activity" className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <h3 id="engagement-activity" className="text-sm font-bold text-foreground">What it did</h3>
        <div role="tablist" aria-label="Activity type" className="flex rounded-lg bg-muted p-0.5 text-xs">
          {([['feed', 'Posts'], ['reengage', 'Conversations']] as const).map(([v, l]) => (
            <button key={v} type="button" role="tab" aria-selected={type === v} onClick={() => { setType(v); setShowSkipped(false); }}
              className={cn('rounded-md px-3 py-1.5 font-semibold transition', type === v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{l}</button>
          ))}
        </div>
        <button type="button" onClick={() => void load(type)} className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-primary" aria-label="Refresh activity">
          <RotateCcw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {state === 'loading' ? (
        <ul aria-busy="true" aria-label="Loading activity" className="divide-y divide-border">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex gap-3 px-4 py-3">
              <span className="h-8 w-8 animate-pulse rounded-full bg-muted" />
              <span className="flex-1 space-y-2"><span className="block h-3 w-1/3 animate-pulse rounded bg-muted" /><span className="block h-3 w-2/3 animate-pulse rounded bg-muted" /></span>
            </li>
          ))}
        </ul>
      ) : state === 'error' ? (
        <div role="alert" className="flex flex-col items-center gap-2 px-6 py-10 text-center">
          <p className="text-sm font-semibold text-foreground">Could not load the activity.</p>
          <Button size="sm" variant="secondary" onClick={() => void load(type)}><RotateCcw className="h-3.5 w-3.5" /> Try again</Button>
        </div>
      ) : items.length === 0 ? (
        <div className="px-6 py-10 text-center">
          <p className="text-sm font-semibold text-foreground">Nothing yet</p>
          <p className="mt-1 text-xs text-muted-foreground">Turn it on, or click Run now. Everything it likes, drafts or skips shows up here with the reason.</p>
        </div>
      ) : (
        <>
          {shown.length === 0 && <p className="px-4 py-6 text-center text-xs text-muted-foreground">Only skipped items so far.</p>}
          <ul className="divide-y divide-border">
            {shown.map((a) => type === 'feed'
              ? <FeedRow key={a.id} a={a as FeedActivity} onOpenInbox={onOpenInbox} />
              : <ReengageRow key={a.id} a={a as ReengageActivity} onOpenInbox={onOpenInbox} onSkipped={() => void load(type)} />)}
          </ul>
          <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2.5">
            {folded.length > 0 && (
              <button type="button" aria-expanded={showSkipped} onClick={() => setShowSkipped((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground">
                <ChevronDown className={cn('h-3.5 w-3.5 transition', showSkipped && 'rotate-180')} /> {showSkipped ? 'Hide skipped' : `Show skipped (${folded.length})`}
              </button>
            )}
            {cursor && <Button size="sm" variant="ghost" className="ml-auto" loading={loadingMore} onClick={() => void more()}>Load more</Button>}
          </div>
        </>
      )}
    </section>
  );
}
