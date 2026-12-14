import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Calendar as CalendarIcon, CheckCircle2, LayoutGrid, Plug, RefreshCw, Save, Send, Sparkles } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { apiRequest } from '../../../lib/apiClient';
import { cn } from '../../../lib/cn';
import { showToast } from '../../../toast';
import { ConnectDrawer } from './ConnectDrawer';
import { FeedOverview } from './FeedOverview';
import { PlatformLogo } from './PlatformLogo';
import { PlatformPicker } from './PlatformPicker';
import { TargetCard } from './TargetCard';
import { TargetStatusChips } from './TargetStatusChips';
import { createPost, platformsApi } from './platformsApi';
import type { usePlatforms } from './usePlatforms';
import {
  PLATFORM_META, PLATFORM_ORDER, blockedReason, buildTargets, earliest, hasErrors, isInFlight, mergeIssues, submitBlockers, summaryLine,
  toLocalValue, validateLocal, type MediaType, type PlatformId, retryChoicesFrom, type RetryChoices, type SuggestedTime, type Target, type TargetDraft, type ValidationIssue,
} from './platformModel';

type Mode = 'now' | 'schedule';
const POLL_MS = 5000;
const POLL_LIMIT_MS = 2 * 60 * 1000;

/**
 * Steps 3–5 of the composer: pick platforms, adjust each one, choose when, then publish or
 * schedule. After "Publish now" it shows each platform's live status until all are done.
 */
export function PublishPanel({ content, title, imageUrl, images = [], previews, mediaPending = null, videoUrl, mediaType, aspect, videoBytes, authorName, platformsState, onSaved }: {
  content: string;
  title: string;
  /** The PDF, or the first picture. */
  imageUrl: string;
  /** Every picture on the server, in order. */
  images?: string[];
  /** The same pictures for the previews (shown before they finish uploading). */
  previews?: string[];
  /** Why the pictures are not ready to post yet, or null. */
  mediaPending?: string | null;
  videoUrl: string;
  mediaType: MediaType;
  aspect: number | null;
  videoBytes: number | null;
  authorName: string;
  platformsState: ReturnType<typeof usePlatforms>;
  /** Called after a successful save/publish so the parent can clear the composer. */
  onSaved: () => void;
}) {
  const { platforms, loading, error, reload } = platformsState;
  const [drafts, setDrafts] = useState<TargetDraft[]>([]);
  const [mode, setMode] = useState<Mode>('schedule');
  const [tab, setTab] = useState<PlatformId | 'ALL'>('ALL');
  const [adapting, setAdapting] = useState(false);
  const [serverIssues, setServerIssues] = useState<Partial<Record<PlatformId, ValidationIssue[]>>>({});
  const [suggestions, setSuggestions] = useState<Partial<Record<PlatformId, SuggestedTime[]>>>({});
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<PlatformId | null>(null);
  const [saving, setSaving] = useState<'' | 'now' | 'schedule' | 'draft'>('');
  const [result, setResult] = useState<{ postId: string; targets: Target[] } | null>(null);
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [retryChoices, setRetryChoices] = useState<RetryChoices | null>(null);
  const preselected = useRef(false);

  const info = useMemo(() => new Map(platforms.map((p) => [p.id, p])), [platforms]);
  const selected = drafts.map((d) => d.platform);

  // LinkedIn is preselected the first time, when it is connected (the app's original behaviour).
  useEffect(() => {
    if (preselected.current || loading || !platforms.length) return;
    preselected.current = true;
    const li = info.get('LINKEDIN');
    if (li?.connected && !blockedReason('LINKEDIN', li.capabilities, mediaType)) {
      setDrafts([{ platform: 'LINKEDIN', connectionId: null, contentOverride: null, time: '' }]);
    }
  }, [loading, platforms, info, mediaType]);

  const blocked = useMemo(() => Object.fromEntries(platforms.map((p) => [p.id, blockedReason(p.id, p.capabilities, mediaType)])) as Partial<Record<PlatformId, string | null>>, [platforms, mediaType]);

  // Media changed to something a selected platform can't take: turn it off and say so.
  useEffect(() => {
    const drop = drafts.filter((d) => blocked[d.platform]);
    if (!drop.length) return;
    setDrafts((ds) => ds.filter((d) => !blocked[d.platform]));
    showToast(drop.map((d) => blocked[d.platform]).join(' '), 'info');
  }, [blocked]); // eslint-disable-line react-hooks/exhaustive-deps

  const issues = useMemo(() => {
    const out: Partial<Record<PlatformId, ValidationIssue[]>> = {};
    for (const d of drafts) {
      const p = info.get(d.platform);
      if (!p) continue;
      const local = validateLocal(d.platform, p.capabilities, { text: d.contentOverride ?? content, mediaType, aspect, videoBytes, connected: p.connected });
      out[d.platform] = mergeIssues(local, serverIssues[d.platform]);
    }
    return out;
  }, [drafts, info, content, mediaType, aspect, videoBytes, serverIssues]);

  // Server validation, debounced. Local checks already cover typing; this adds server-only rules.
  const validateKey = JSON.stringify([content, mediaType, imageUrl, images, videoUrl, drafts.map((d) => [d.platform, d.contentOverride])]);
  useEffect(() => {
    if (!drafts.length) { setServerIssues({}); return; }
    const t = setTimeout(() => {
      platformsApi.validate({ content, mediaType, imageUrl: imageUrl || null, imageUrls: images, videoUrl: videoUrl || null, targets: drafts.map((d) => ({ platform: d.platform, contentOverride: d.contentOverride })) })
        .then((r) => setServerIssues(Object.fromEntries(r.results.map((x) => [x.platform, x.issues]))))
        .catch(() => setServerIssues({}));
    }, 600);
    return () => clearTimeout(t);
  }, [validateKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Suggested times whenever the set of platforms changes; empty time pickers get the top one.
  const suggestKey = [...selected].sort().join(',');
  useEffect(() => {
    if (!selected.length) return;
    let alive = true;
    setSuggestLoading(true);
    setSuggestError(null);
    platformsApi.bestTimes(selected, { days: 7 })
      .then((r) => {
        if (!alive) return;
        const map = Object.fromEntries(r.suggestions.map((s) => [s.platform, s.times])) as Partial<Record<PlatformId, SuggestedTime[]>>;
        setSuggestions((prev) => ({ ...prev, ...map }));
        setDrafts((ds) => ds.map((d) => (d.time || !map[d.platform]?.[0] ? d : { ...d, time: toLocalValue(new Date(map[d.platform]![0].at)) })));
      })
      .catch((e) => alive && setSuggestError(e?.message || 'unavailable'))
      .finally(() => alive && setSuggestLoading(false));
    return () => { alive = false; };
  }, [suggestKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // While anything is publishing, poll the post list for this post's targets.
  useEffect(() => {
    if (!result || !isInFlight(result.targets)) return;
    const started = Date.now();
    const iv = setInterval(async () => {
      if (Date.now() - started > POLL_LIMIT_MS) { clearInterval(iv); return; }
      try {
        const posts = await apiRequest<Array<{ id: string; targets?: Target[] }>>('/api/scheduler');
        const mine = posts.find((p) => p.id === result.postId);
        if (mine?.targets) setResult((r) => (r ? { ...r, targets: mine.targets! } : r));
      } catch { /* try again next tick */ }
    }, POLL_MS);
    return () => clearInterval(iv);
  }, [result?.postId, result && isInFlight(result.targets)]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: PlatformId) => {
    if (drafts.some((d) => d.platform === id)) {
      const next = drafts.filter((d) => d.platform !== id);
      setDrafts(next);
      if (tab === id) setTab('ALL');
      return;
    }
    const p = info.get(id);
    const top = suggestions[id]?.[0];
    const draft: TargetDraft = { platform: id, connectionId: p?.connections[0]?.id ?? null, contentOverride: null, time: top ? toLocalValue(new Date(top.at)) : '' };
    setDrafts([...drafts, draft].sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform)));
    setTab('ALL');
  };

  const update = (next: TargetDraft) => setDrafts((ds) => ds.map((d) => (d.platform === next.platform ? next : d)));

  const useAllSuggested = () => {
    setDrafts((ds) => ds.map((d) => { const top = suggestions[d.platform]?.[0]; return top ? { ...d, time: toLocalValue(new Date(top.at)) } : d; }));
    showToast('Suggested times applied. You can still change any of them.', 'success');
  };

  /** Rewrites the shared text for each platform that still uses it. LinkedIn keeps the original: it was written for it. */
  const adaptAll = async () => {
    if (!content.trim()) { showToast('Write the post first.', 'error'); return; }
    const todo = drafts.filter((d) => d.contentOverride === null && d.platform !== 'LINKEDIN').map((d) => d.platform);
    setAdapting(true);
    const done = await Promise.allSettled(todo.map((id) => platformsApi.rewrite(content, id, mediaType)));
    const texts = new Map<PlatformId, string>();
    done.forEach((r, i) => { if (r.status === 'fulfilled' && r.value.text.trim()) texts.set(todo[i], r.value.text); });
    // Only where the user has not started their own version in the meantime.
    setDrafts((ds) => ds.map((d) => (d.contentOverride === null && texts.has(d.platform) ? { ...d, contentOverride: texts.get(d.platform)! } : d)));
    setAdapting(false);
    const missed = todo.filter((id) => !texts.has(id)).map((id) => PLATFORM_META[id].name);
    if (missed.length) {
      const first = done.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      showToast(`Could not adapt the text for ${missed.join(', ')}. ${first?.reason?.message || 'Try again in a moment.'}`, 'error');
    } else showToast('Each feed has its own text now. Read it through before you post.', 'success');
  };

  const blockersFor = (kind: 'now' | 'schedule' | 'draft') => [...(mediaPending ? [mediaPending] : []), ...submitBlockers(drafts, issues, kind)];
  const blockers = blockersFor(mode);

  const submit = async (kind: 'now' | 'schedule' | 'draft') => {
    const why = blockersFor(kind);
    if (why.length) { showToast(why[0], 'error'); return; }
    setSaving(kind);
    try {
      const targets = buildTargets(drafts, content, kind);
      const firstLine = content.trim().split('\n')[0] || '';
      const post = await createPost({
        title: (title.trim() || firstLine).slice(0, 60) || 'Post',
        content: content.trim(),
        imageUrl: mediaType === 'IMAGE' || mediaType === 'DOCUMENT' ? imageUrl || null : null,
        ...(mediaType === 'IMAGE' ? { imageUrls: images } : {}),
        videoUrl: mediaType === 'VIDEO' ? videoUrl || null : null,
        mediaType,
        scheduledTime: earliest(targets, new Date(Date.now() + 86_400_000)).toISOString(),
        status: kind === 'schedule' ? 'SCHEDULED' : 'DRAFT',
        targets,
      });
      if (kind === 'now') {
        const res = await platformsApi.publishNow(post.id);
        setResult({ postId: post.id, targets: res.targets });
        showToast(`Publishing to ${res.targets.length} platform${res.targets.length === 1 ? '' : 's'}…`, 'success');
        return;
      }
      showToast(kind === 'schedule'
        ? `Scheduled on ${drafts.map((d) => PLATFORM_META[d.platform].name).join(', ')}.`
        : 'Saved to Drafts.', 'success');
      setDrafts([]); preselected.current = false;
      onSaved();
    } catch (e: any) {
      showToast(e?.message || 'Could not save the post.', 'error');
    } finally {
      setSaving('');
    }
  };

  const retry = async (t: Target, connectionId?: string) => {
    setBusyTarget(t.id);
    try {
      const { target } = await platformsApi.retry(t.id, connectionId);
      setRetryChoices(null);
      setResult((r) => (r ? { ...r, targets: r.targets.map((x) => (x.id === target.id ? target : x)) } : r));
    } catch (e: any) {
      const choices = retryChoicesFrom(t.id, e);
      setRetryChoices(choices);
      if (!choices) showToast(e?.message || 'Could not retry.', 'error');
    } finally {
      setBusyTarget(null);
    }
  };

  if (result) {
    const done = !isInFlight(result.targets);
    const live = result.targets.filter((t) => t.status === 'PUBLISHED').length;
    const failed = result.targets.filter((t) => t.status === 'FAILED' || t.status === 'MISSED').length;
    return (
      <div className="space-y-4 rounded-2xl border border-border bg-card p-5" aria-live="polite">
        <div className="flex items-start gap-3">
          {done && !failed ? <CheckCircle2 className="h-6 w-6 shrink-0 text-success" /> : done ? <AlertTriangle className="h-6 w-6 shrink-0 text-amber-600" /> : <RefreshCw className="h-6 w-6 shrink-0 animate-spin text-primary" />}
          <div>
            <p className="font-semibold text-foreground">
              {!done ? `Publishing to ${result.targets.length} platform${result.targets.length === 1 ? '' : 's'}…` : !failed ? 'Live everywhere you chose' : live ? `Live on ${live}, ${failed} failed` : 'Publishing failed'}
            </p>
            <p className="text-sm text-muted-foreground">{!done ? 'Each platform publishes on its own; one failing never stops the others.' : failed ? 'Fix the problem shown and press Retry. Platforms that are live are never posted twice.' : 'Open each post to see it on the platform.'}</p>
          </div>
        </div>
        <TargetStatusChips targets={result.targets} retryChoices={retryChoices} onRetry={(t, connectionId) => void retry(t, connectionId)} busyId={busyTarget} />
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => { setResult(null); setDrafts([]); preselected.current = false; onSaved(); }}>Create another post</Button>
        </div>
      </div>
    );
  }

  const noneConnected = !loading && !error && !platforms.some((p) => p.connected);
  const active = drafts.find((d) => d.platform === tab) ?? null;
  const pictures = mediaType === 'IMAGE' ? previews ?? images : [];

  return (
    <div className="space-y-6">
      {/* WHERE */}
      <section className="space-y-3" aria-labelledby="where-heading">
        <div className="flex items-end justify-between gap-2">
          <div>
            <h3 id="where-heading" className="text-base font-bold text-foreground">Where should it go?</h3>
            <p className="text-sm text-muted-foreground">Pick one or more. Each platform gets its own check and time.</p>
          </div>
        </div>
        {error ? (
          <div role="alert" className="flex items-center gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
            <AlertTriangle className="h-4 w-4 shrink-0" /><span className="flex-1">{error}</span>
            <Button size="sm" variant="secondary" onClick={() => void reload()}>Try again</Button>
          </div>
        ) : (
          <>
            {noneConnected && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-highlight/50 bg-highlight-soft/60 p-4">
                <span className="flex -space-x-1.5">{PLATFORM_ORDER.map((id) => <PlatformLogo key={id} platform={id} size={22} className="rounded-md ring-2 ring-card" title="" />)}</span>
                <p className="flex-1 text-sm text-foreground"><b>Connect where you post.</b> Tap a platform below to connect it in a minute.</p>
                <Plug className="h-4 w-4 text-highlight-foreground" aria-hidden />
              </div>
            )}
            <PlatformPicker platforms={platforms} selected={selected} issues={issues} blocked={blocked} loading={loading} onToggle={toggle} onConnect={setConnecting} />
          </>
        )}
      </section>

      {/* PER PLATFORM + WHEN */}
      {drafts.length > 0 && (
        <section className="space-y-4" aria-labelledby="adjust-heading">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 id="adjust-heading" className="text-base font-bold text-foreground">How it looks in each feed</h3>
              <p className="text-sm text-muted-foreground">One post for every platform. Open a platform to change its text or time.</p>
            </div>
            <div className="inline-flex rounded-xl border border-border bg-card p-1" role="radiogroup" aria-label="When to post">
              {([['schedule', 'Schedule'], ['now', 'Publish now']] as const).map(([id, label]) => (
                <button key={id} type="button" role="radio" aria-checked={mode === id} onClick={() => setMode(id)}
                  className={cn('rounded-lg px-3 py-1.5 text-xs font-semibold transition', mode === id ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-border bg-card">
            <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-muted/30 px-2" role="tablist" aria-label="Platforms">
              <button type="button" role="tab" aria-selected={!active} onClick={() => setTab('ALL')}
                className={cn('relative flex items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-sm font-semibold transition', !active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                <LayoutGrid className="h-4 w-4" aria-hidden /> All feeds
                {!active && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" />}
              </button>
              {drafts.map((d) => {
                const bad = hasErrors(issues[d.platform]);
                const warn = !bad && !!issues[d.platform]?.length;
                const on = d.platform === active?.platform;
                return (
                  <button key={d.platform} type="button" role="tab" aria-selected={on} onClick={() => setTab(d.platform)}
                    className={cn('relative flex items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-sm font-semibold transition', on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                    <PlatformLogo platform={d.platform} size={16} title="" /> {PLATFORM_META[d.platform].name}
                    {(bad || warn) && <span className={cn('h-1.5 w-1.5 rounded-full', bad ? 'bg-rose-500' : 'bg-amber-500')} aria-label={bad ? 'has problems' : 'has warnings'} />}
                    {on && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full" style={{ background: PLATFORM_META[d.platform].color }} />}
                  </button>
                );
              })}
              {mode === 'schedule' && drafts.length > 1 && Object.keys(suggestions).length > 0 && (
                <button type="button" onClick={useAllSuggested} className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-highlight-foreground hover:bg-highlight-soft">
                  <Sparkles className="h-3.5 w-3.5" /> Use suggested for all
                </button>
              )}
            </div>
            <div className="p-4 sm:p-5" role="tabpanel">
              {!active || !info.get(active.platform) ? (
                <FeedOverview drafts={drafts} info={info} content={content} images={pictures} aspect={aspect} videoUrl={mediaType === 'VIDEO' ? videoUrl : null}
                  issues={issues} mode={mode} authorName={authorName} adapting={adapting} onAdaptAll={() => void adaptAll()}
                  onResetText={() => setDrafts((ds) => ds.map((d) => ({ ...d, contentOverride: null })))} onEdit={setTab} />
              ) : <TargetCard
                key={active.platform}
                draft={active}
                info={info.get(active.platform)!}
                content={content}
                mediaType={mediaType}
                images={pictures}
                aspect={aspect}
                videoUrl={videoUrl}
                issues={issues[active.platform] || []}
                mode={mode}
                suggestions={suggestions[active.platform]}
                suggestionsLoading={suggestLoading && !suggestions[active.platform]}
                suggestionsError={suggestError}
                authorName={authorName}
                onChange={update}
              />}
            </div>
          </div>
        </section>
      )}

      {/* FOOTER */}
      <div className="sticky bottom-3 z-10 flex flex-col gap-3 rounded-2xl border border-border bg-card/95 p-3 shadow-lg backdrop-blur sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className="flex -space-x-1">{drafts.map((d) => <PlatformLogo key={d.platform} platform={d.platform} size={18} className="rounded ring-2 ring-card" title="" />)}</span>
            {summaryLine(drafts, issues)}
          </p>
          {blockers.length > 0 && (drafts.length > 0 || mediaPending) && <p className="truncate text-xs text-rose-700" title={blockers.join('\n')}>{blockers[0]}{blockers.length > 1 ? ` (+${blockers.length - 1} more)` : ''}</p>}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1 sm:flex-none" disabled={!!saving} loading={saving === 'draft'} onClick={() => void submit('draft')}><Save className="h-4 w-4" /> Save draft</Button>
          <Button size="lg" className="flex-1 sm:flex-none" disabled={!!saving || blockers.length > 0} loading={saving === mode} title={blockers.join('\n') || undefined} onClick={() => void submit(mode)}>
            {mode === 'now' ? <><Send className="h-4 w-4" /> Publish now</> : <><CalendarIcon className="h-4 w-4" /> Schedule</>}
          </Button>
        </div>
      </div>

      <ConnectDrawer
        platform={connecting ? info.get(connecting) || null : null}
        onClose={() => setConnecting(null)}
        onConnected={async (c) => {
          setConnecting(null);
          showToast(`${PLATFORM_META[c.platform].name} connected: ${c.label}.`, 'success');
          await reload();
          setDrafts((ds) => (ds.some((d) => d.platform === c.platform) ? ds : [...ds, { platform: c.platform, connectionId: c.id, contentOverride: null, time: '' }]
            .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform))));
          setTab('ALL');
        }}
      />
    </div>
  );
}
