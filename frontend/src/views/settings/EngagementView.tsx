import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle, Bot, CheckCircle2, Heart, Info, MessageCircle, MessagesSquare, Pause, Play, RotateCcw, Save, Sparkles, UserRoundPen,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { Button } from '../../components/ui/Button';
import { Toggle } from '../../components/ui/Toggle';
import { useBrowserAutomationStatus } from '../../hooks/useBrowserAutomationStatus';
import { ChipInput } from './engagement/ChipInput';
import { ActivityLog } from './engagement/ActivityLog';
import { EngagementFieldError, engagementApi } from './engagementApi';
import {
  RANGES, capsFor, clampSettings, headerInfo, lastRunText, meter, runBlocker, settingsPatch, suggestKeywords, validateSettings,
  type ActivityType, type CommentMode, type EngagementSettings, type EngagementStats, type SettingsErrors, type SettingsResponse,
} from './engagementModel';

const inputCls = 'h-9 w-24 rounded-xl border border-border bg-background px-3 text-sm tabular-nums text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';

const HEADER_TONE = {
  neutral: 'border-border bg-card',
  warning: 'border-amber-200 bg-highlight-soft/60',
  danger: 'border-rose-200 bg-rose-50/70',
  success: 'border-teal-200 bg-teal-50/60',
} as const;

function Meter({ icon: Icon, label, used, limit, sub }: { icon: typeof Heart; label: string; used: number; limit: number; sub?: string }) {
  const m = meter(used, limit);
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><Icon className="h-3.5 w-3.5" aria-hidden /> {label}</div>
      <p className="mt-1 text-lg font-bold tabular-nums text-foreground">{m.label}</p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-label={`${label} used today`} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
        <div className={cn('h-full rounded-full transition-all', m.tone === 'full' ? 'bg-rose-400' : m.tone === 'near' ? 'bg-highlight' : 'bg-primary')} style={{ width: `${m.pct}%` }} />
      </div>
      {sub && <p className="mt-1 truncate text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

function NumberField({ id, label, value, min, max, onChange, error, suffix }: {
  id: string; label: string; value: number; min: number; max: number; onChange: (v: number) => void; error?: string; suffix?: string;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs font-semibold text-muted-foreground">{label}</label>
      <div className="flex items-center gap-2">
        <input id={id} type="number" inputMode="numeric" min={min} max={max} value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
          aria-invalid={!!error} aria-describedby={error ? `${id}-error` : `${id}-range`} className={cn(inputCls, error && 'border-rose-300')} />
        <span id={`${id}-range`} className="text-[11px] text-muted-foreground">{suffix ? `${suffix} · ` : ''}max {max}</span>
      </div>
      {error && <p id={`${id}-error`} role="alert" className="text-[11px] font-medium text-rose-600">{error}</p>}
    </div>
  );
}

/** Segmented radio group (Off / Review first / Automatic). */
function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex w-fit rounded-lg bg-muted p-0.5 text-xs">
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={cn('rounded-md px-3 py-1.5 font-semibold transition', value === v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{l}</button>
      ))}
    </div>
  );
}

function AutoWarning({ children }: { children: ReactNode }) {
  return (
    <div role="note" className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> <span>{children}</span>
    </div>
  );
}

function FeatureCard({ icon: Icon, title, subtitle, enabled, onToggle, disabled, lastRun, runLabel, onRun, runBusy, blocker, children }: {
  icon: typeof Heart; title: string; subtitle: string; enabled: boolean; onToggle: (v: boolean) => void; disabled?: boolean;
  lastRun: string; runLabel: string; onRun: () => void; runBusy: boolean; blocker: string | null; children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <header className="flex items-start gap-3 p-5">
        <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}><Icon className="h-5 w-5" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-foreground">{title}</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{subtitle}</p>
          <p className="mt-1 text-[11px] text-muted-foreground/90">{lastRun}</p>
        </div>
        <Toggle checked={enabled} onChange={onToggle} disabled={disabled} label={title} />
      </header>
      {enabled && <div className="space-y-5 border-t border-border px-5 py-4">{children}</div>}
      <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-5 py-2.5">
        <span className="flex-1 text-[11px] text-muted-foreground">{blocker || 'Runs by itself during your active hours. Run now does one round immediately.'}</span>
        <Button size="sm" variant="secondary" loading={runBusy} disabled={!!blocker} onClick={onRun} title={blocker || undefined}>
          <Play className="h-3.5 w-3.5" /> {runLabel}
        </Button>
      </footer>
    </section>
  );
}

/**
 * Settings → Autopilot: engage with relevant posts (likes, comment drafts) and bring back quiet
 * conversations (re-engagement drafts), with daily limits, a status header and an activity log.
 */
export default function EngagementView({ token, memory, onOpenProfile, onOpenLinkedIn, onOpenInbox }: {
  token: string | null;
  memory?: Record<string, any> | null;
  onOpenProfile?: () => void;
  onOpenLinkedIn?: () => void;
  onOpenInbox?: () => void;
}) {
  const browser = useBrowserAutomationStatus(token);
  // Autopilot needs the browser up AND signed in; "running but signed out" shows a Sign in button.
  const browserRunning = browser.status.status === 'RUNNING' && !!browser.status.loggedIn;
  const [server, setServer] = useState<SettingsResponse | null>(null);
  const [draft, setDraft] = useState<EngagementSettings | null>(null);
  const [stats, setStats] = useState<EngagementStats | null>(null);
  const [loadError, setLoadError] = useState('');
  const [serverErrors, setServerErrors] = useState<SettingsErrors>({});
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<ActivityType | null>(null);
  const [resuming, setResuming] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadStats = useCallback(async () => {
    try { setStats(await engagementApi.stats()); } catch { /* the header still works from settings */ }
  }, []);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const s = await engagementApi.getSettings();
      setServer(s);
      setDraft(s.settings);
    } catch (e: any) {
      setLoadError(e?.message || 'Could not load the autopilot settings.');
    }
    void loadStats();
  }, [loadStats]);

  useEffect(() => { if (token) void load(); }, [token, load]);
  useEffect(() => {
    if (!token) return;
    const t = setInterval(() => void loadStats(), 30_000);
    return () => clearInterval(t);
  }, [token, loadStats]);

  const limits = server?.limits;
  const errors: SettingsErrors = useMemo(() => ({ ...(draft ? validateSettings(draft, limits) : {}), ...serverErrors }), [draft, limits, serverErrors]);
  const patch = useMemo(() => (server && draft ? settingsPatch(server.settings, draft) : {}), [server, draft]);
  const dirty = Object.keys(patch).length > 0;
  const blocked = !server?.profileReady || !server?.aiConfigured;
  const caps = draft ? capsFor(draft, limits) : null;
  const keywordIdeas = useMemo(() => suggestKeywords(memory, draft?.feedKeywords || []), [memory, draft?.feedKeywords]);

  const set = <K extends keyof EngagementSettings>(key: K, value: EngagementSettings[K]) => {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
    setServerErrors((e) => { const { [key]: _, ...rest } = e; return rest; });
  };

  /** Switching to Automatic lowers the cap; keep the number valid instead of showing an error. */
  const setCommentMode = (mode: CommentMode) => setDraft((d) => d && clampSettings({ ...d, feedCommentMode: mode }, limits));
  const setReengageMode = (mode: 'DRAFT' | 'AUTO') => setDraft((d) => d && clampSettings({ ...d, reengageMode: mode }, limits));

  const save = async (next: EngagementSettings | null = draft) => {
    if (!server || !next) return;
    const p = settingsPatch(server.settings, next);
    if (!Object.keys(p).length) return;
    if (Object.keys(validateSettings(next, limits)).length) { showToast('Fix the highlighted fields first.', 'error'); return; }
    setSaving(true);
    try {
      const saved = await engagementApi.saveSettings(p);
      setServer({ ...server, settings: saved });
      setDraft(saved);
      setServerErrors({});
      showToast('Autopilot settings saved.', 'success');
    } catch (e: any) {
      if (e instanceof EngagementFieldError && e.field) setServerErrors({ [e.field]: e.message } as SettingsErrors);
      showToast(e?.message || 'Could not save the settings.', 'error');
    } finally { setSaving(false); }
  };

  /** Master switches save straight away: it is surprising if "on" needs a second click. */
  const toggleFeature = (key: 'feedEnabled' | 'reengageEnabled', value: boolean) => {
    if (!draft) return;
    const next = { ...draft, [key]: value };
    setDraft(next);
    if (!value || Object.keys(validateSettings(next, limits)).length === 0) void save(next);
  };

  const runNow = async (feature: ActivityType) => {
    setRunning(feature);
    try {
      const { jobId } = await engagementApi.run(feature);
      showToast(feature === 'feed' ? 'Looking for relevant posts now…' : 'Checking quiet conversations now…', 'info');
      for (let i = 0; i < 45; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        const job = (await apiRequest<any[]>('/api/automation/jobs').catch(() => [])).find((j) => j.id === jobId);
        if (!job || !['COMPLETED', 'FAILED'].includes(job.status)) continue;
        if (job.status === 'FAILED') showToast(`It stopped: ${job.error || 'unknown error'}`, 'error');
        else showToast('Done. See what it did below.', 'success');
        break;
      }
    } catch (e: any) {
      showToast(e?.message || 'Could not start it.', 'error');
    } finally {
      setRunning(null);
      setRefreshKey((k) => k + 1);
      void loadStats();
      void load();
    }
  };

  const resume = async () => {
    if (!server) return;
    setResuming(true);
    try {
      const settings = await engagementApi.resume();
      setServer({ ...server, settings });
      setDraft((d) => (d ? { ...d, pausedUntil: settings.pausedUntil, pauseReason: settings.pauseReason } : settings));
      void loadStats();
      showToast('Resumed.', 'success');
    } catch (e: any) { showToast(e?.message || 'Could not resume.', 'error'); }
    finally { setResuming(false); }
  };

  if (loadError && !server) {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card px-6 py-12 text-center">
        <AlertTriangle className="h-6 w-6 text-rose-500" aria-hidden />
        <p className="text-sm font-semibold text-foreground">{loadError}</p>
        <Button size="sm" variant="secondary" onClick={() => void load()}><RotateCcw className="h-3.5 w-3.5" /> Try again</Button>
      </div>
    );
  }

  if (!server || !draft || !caps) {
    return (
      <div aria-busy="true" aria-label="Loading autopilot" className="space-y-4">
        {[0, 1, 2].map((i) => <div key={i} className="h-28 animate-pulse rounded-2xl border border-border bg-card" />)}
      </div>
    );
  }

  const header = headerInfo({ settings: { ...server, settings: draft }, stats, browserRunning });
  const today = stats?.today;
  const feedBlocker = runBlocker('feed', { settings: { ...server, settings: server.settings }, browserRunning, running: running !== null });
  const reBlocker = runBlocker('reengage', { settings: { ...server, settings: server.settings }, browserRunning, running: running !== null });
  const HeaderIcon = header.state === 'on' ? CheckCircle2 : header.state === 'paused' ? Pause : header.state === 'off' || header.state === 'loading' ? Bot : AlertTriangle;

  return (
    <div className="space-y-5 pb-20">
      {/* Status header */}
      <section aria-live="polite" className={cn('rounded-2xl border p-5', HEADER_TONE[header.tone])}>
        <div className="flex flex-wrap items-start gap-3">
          <HeaderIcon className={cn('mt-0.5 h-5 w-5 shrink-0', header.tone === 'success' ? 'text-teal-600' : header.tone === 'danger' ? 'text-rose-600' : header.tone === 'warning' ? 'text-amber-600' : 'text-muted-foreground')} aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-foreground">{header.title}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{header.detail}</p>
          </div>
          {header.state === 'profile' && onOpenProfile && <Button size="sm" onClick={onOpenProfile}><UserRoundPen className="h-3.5 w-3.5" /> Open About you</Button>}
          {header.state === 'paused' && <Button size="sm" loading={resuming} onClick={() => void resume()}><Play className="h-3.5 w-3.5" /> Resume</Button>}
          {header.state === 'browser' && (
            browser.status.status === 'RUNNING' && !browser.status.loggedIn && onOpenLinkedIn
              ? <Button size="sm" onClick={onOpenLinkedIn}>Sign in to LinkedIn</Button>
              : <Button size="sm" loading={browser.loading} onClick={() => void browser.launch()}>Start browser</Button>
          )}
        </div>
        {browser.error && <p role="alert" className="mt-2 text-xs text-rose-600">{browser.error}</p>}
        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          <Meter icon={Heart} label="Likes today" used={today?.likes.used ?? 0} limit={today?.likes.limit ?? draft.dailyLikeLimit}
            sub={today?.likes.warmUp ? `${today.likes.warmUp} from campaign warm-up` : 'Shared with campaign warm-up'} />
          <Meter icon={MessageCircle} label="Comments today" used={today?.comments.posted ?? 0} limit={today?.comments.limit ?? draft.dailyCommentLimit}
            sub={`${today?.comments.drafted ?? 0} drafted for review`} />
          <Meter icon={MessagesSquare} label="Re-engage messages today" used={today?.reengage.sent ?? 0} limit={today?.reengage.limit ?? draft.dailyReengageLimit}
            sub={`${today?.reengage.drafted ?? 0} drafted for review`} />
        </div>
      </section>

      {/* Feed engagement */}
      <FeatureCard icon={Heart} title="Engage with relevant posts"
        subtitle="Reads your feed and topic searches, likes posts that match your business, and writes comments in your voice. It never comments on competitors or topics you avoid."
        enabled={draft.feedEnabled} onToggle={(v) => toggleFeature('feedEnabled', v)} disabled={blocked && !draft.feedEnabled}
        lastRun={lastRunText(server.settings.lastFeedRunAt)} runLabel="Run now" onRun={() => void runNow('feed')}
        runBusy={running === 'feed'} blocker={dirty ? 'Save your changes first.' : feedBlocker}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-foreground">Like relevant posts</p>
            <p className="text-xs text-muted-foreground">Automatic, within the daily like limit.</p>
          </div>
          <Toggle checked={draft.feedLikesEnabled} onChange={(v) => set('feedLikesEnabled', v)} label="Like relevant posts" />
        </div>

        <div className="space-y-2">
          <p className="text-sm font-semibold text-foreground">Comments</p>
          <Segmented label="Comments" value={draft.feedCommentMode} onChange={setCommentMode}
            options={[['OFF', 'Off'], ['DRAFT', 'Review first'], ['AUTO', 'Automatic']]} />
          {draft.feedCommentMode === 'DRAFT' && <p className="text-xs text-muted-foreground">Drafts wait in Inbox → Comments. Nothing is posted until you click Post comment.</p>}
          {draft.feedCommentMode === 'AUTO' && <AutoWarning>Comments are posted without you seeing them first, at most {limits?.commentAutoMax ?? 5} a day. Use this only after you have approved a good number of drafts and like how they read.</AutoWarning>}
          {errors.feedCommentMode && <p role="alert" className="text-[11px] font-medium text-rose-600">{errors.feedCommentMode}</p>}
        </div>

        <ChipInput id="engagement-keywords" label="Topics to look for" values={draft.feedKeywords} onChange={(v) => set('feedKeywords', v)}
          placeholder="e.g. cold email, deliverability" suggestions={keywordIdeas} error={errors.feedKeywords}
          hint="Searched on LinkedIn, newest posts first. Up to 3 topics per round, rotating." />

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-foreground">Also read my home feed</p>
            <p className="text-xs text-muted-foreground">Posts from your network, not only topic searches.</p>
          </div>
          <Toggle checked={draft.feedUseHomeFeed} onChange={(v) => set('feedUseHomeFeed', v)} label="Also read my home feed" />
        </div>

        <ChipInput id="engagement-competitors" label="Competitors (never like or comment)" values={draft.competitors} onChange={(v) => set('competitors', v)}
          placeholder="Company or person name" error={errors.competitors} />

        <div className="space-y-1.5">
          <label htmlFor="engagement-relevance" className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>How related a post must be</span><span className="tabular-nums text-foreground">{draft.minRelevance}%</span>
          </label>
          <input id="engagement-relevance" type="range" min={RANGES.minRelevance.min} max={RANGES.minRelevance.max} step={5} value={draft.minRelevance}
            onChange={(e) => set('minRelevance', Number(e.target.value))} className="w-full accent-[hsl(var(--primary))]" aria-describedby="engagement-relevance-hint" />
          <p id="engagement-relevance-hint" className="text-[11px] text-muted-foreground">Higher = fewer, more on-topic posts. Comments need at least {Math.max(draft.minRelevance + 10, 80)}%.</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <NumberField id="engagement-likes" label="Likes a day" value={draft.dailyLikeLimit} min={0} max={caps.likes} onChange={(v) => set('dailyLikeLimit', v)} error={errors.dailyLikeLimit} />
          <NumberField id="engagement-comments" label={draft.feedCommentMode === 'AUTO' ? 'Automatic comments a day' : 'Comments a day'} value={draft.dailyCommentLimit} min={0} max={caps.comments} onChange={(v) => set('dailyCommentLimit', v)} error={errors.dailyCommentLimit} />
          <NumberField id="engagement-age" label="Ignore posts older than" value={draft.maxPostAgeDays} min={RANGES.maxPostAgeDays.min} max={RANGES.maxPostAgeDays.max} onChange={(v) => set('maxPostAgeDays', v)} error={errors.maxPostAgeDays} suffix="days" />
        </div>
        <p className="flex gap-1.5 text-[11px] text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden /> Likes share one daily budget with campaign warm-up, so the account never goes over the limit.</p>
      </FeatureCard>

      {/* Re-engagement */}
      <FeatureCard icon={MessagesSquare} title="Bring back quiet conversations"
        subtitle="Finds conversations that went quiet, checks each person's current role against who your customers are, and writes a personal message that picks up where you left off. People who said no are never contacted."
        enabled={draft.reengageEnabled} onToggle={(v) => toggleFeature('reengageEnabled', v)} disabled={blocked && !draft.reengageEnabled}
        lastRun={lastRunText(server.settings.lastReengageRunAt)} runLabel="Run now" onRun={() => void runNow('reengage')}
        runBusy={running === 'reengage'} blocker={dirty ? 'Save your changes first.' : reBlocker}>
        <div className="space-y-2">
          <p className="text-sm font-semibold text-foreground">Messages</p>
          <Segmented label="Re-engagement messages" value={draft.reengageMode} onChange={setReengageMode}
            options={[['DRAFT', 'Review first'], ['AUTO', 'Automatic']]} />
          {draft.reengageMode === 'DRAFT' && <p className="text-xs text-muted-foreground">Drafts wait in Inbox → Messages with a “Re-engage” badge.</p>}
          {draft.reengageMode === 'AUTO' && <AutoWarning>Messages are sent without you reading them first, at most {limits?.reengageAutoMax ?? 10} a day. If the person wrote in the meantime, it is not sent.</AutoWarning>}
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <NumberField id="engagement-silent" label="Quiet for at least" value={draft.reengageSilentDays} min={RANGES.reengageSilentDays.min} max={RANGES.reengageSilentDays.max} onChange={(v) => set('reengageSilentDays', v)} error={errors.reengageSilentDays} suffix="days" />
          <NumberField id="engagement-cooldown" label="Don't contact the same person again for" value={draft.reengageCooldownDays} min={RANGES.reengageCooldownDays.min} max={RANGES.reengageCooldownDays.max} onChange={(v) => set('reengageCooldownDays', v)} error={errors.reengageCooldownDays} suffix="days" />
          <NumberField id="engagement-reengage" label={draft.reengageMode === 'AUTO' ? 'Automatic messages a day' : 'Messages a day'} value={draft.dailyReengageLimit} min={0} max={caps.reengage} onChange={(v) => set('dailyReengageLimit', v)} error={errors.dailyReengageLimit} />
        </div>
      </FeatureCard>

      <ActivityLog refreshKey={refreshKey} onOpenInbox={onOpenInbox} />

      {/* Save bar */}
      {dirty && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card/95 px-4 py-3 shadow-lg backdrop-blur">
          <Sparkles className="h-4 w-4 text-highlight-foreground" aria-hidden />
          <span className="flex-1 text-sm text-foreground">You have unsaved changes.</span>
          <Button size="sm" variant="ghost" onClick={() => { setDraft(server.settings); setServerErrors({}); }}>Discard</Button>
          <Button size="sm" loading={saving} disabled={Object.keys(errors).length > 0} onClick={() => void save()}><Save className="h-3.5 w-3.5" /> Save changes</Button>
        </div>
      )}
    </div>
  );
}
