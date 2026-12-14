import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Plug, RefreshCw, Sparkles, Unplug, UserRoundCog, Wrench, X as XIcon } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { cn } from '../../../lib/cn';
import { showToast } from '../../../toast';
import { ConnectDrawer } from './ConnectDrawer';
import { PlatformLogo } from './PlatformLogo';
import { platformsApi } from './platformsApi';
import { usePlatforms } from './usePlatforms';
import { PLATFORM_META, PLATFORM_ORDER, type Connection, type PlatformId, type PlatformInfo } from './platformModel';
import { whenLabel } from '../postModel';
import { accessCard } from './accessGuide';
import { connectPlan, connectReturnMessage, parseConnectReturn, type ConnectReturn } from './connectGuides';

/** Posts → Platforms: connect, test and remove every place the user publishes to. */
export function ConnectionsView({ state = undefined, isAdmin = false, onOpenAdmin }: {
  state?: ReturnType<typeof usePlatforms>;
  isAdmin?: boolean;
  /** Opens Admin Console → Platform apps (admins only). */
  onOpenAdmin?: () => void;
}) {
  const own = usePlatforms(!state);
  const { platforms, loading, error, reload, setPlatforms } = state || own;
  const [connecting, setConnecting] = useState<PlatformId | null>(null);
  const [returned, setReturned] = useState<ConnectReturn | null>(null);

  // A sign-in just came back (e.g. "#content?platforms=connected&p=instagram"): show the result
  // once, refresh, and clean the address so a reload doesn't show it again.
  useEffect(() => {
    const r = parseConnectReturn(window.location.hash, window.location.search);
    if (!r) return;
    setReturned(r);
    const msg = connectReturnMessage(r);
    showToast(`${msg.title}. ${msg.detail}`, msg.tone);
    window.history.replaceState(null, '', `${window.location.pathname}#content`);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [removing, setRemoving] = useState<Connection | null>(null);
  const [removingLinkedIn, setRemovingLinkedIn] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const disconnectLinkedIn = async () => {
    setBusy('LINKEDIN');
    try {
      const res = await platformsApi.disconnectLinkedIn();
      showToast(res.scheduledPosts
        ? `LinkedIn disconnected. ${res.scheduledPosts} scheduled LinkedIn post${res.scheduledPosts === 1 ? ' is' : 's are'} kept: reconnect before ${res.scheduledPosts === 1 ? 'it is' : 'they are'} due, or ${res.scheduledPosts === 1 ? 'it' : 'they'} will fail.`
        : 'LinkedIn disconnected.', 'success');
      setRemovingLinkedIn(false);
      await reload();
    } catch (e: any) {
      showToast(e?.message || 'Could not disconnect LinkedIn.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const test = async (c: Connection) => {
    setBusy(c.id);
    try {
      const res = await platformsApi.test(c.id);
      if (res.ok) showToast(`${PLATFORM_META[c.platform].name} works: ${res.label}.`, 'success');
      else showToast(res.error, 'error');
      await reload();
    } catch (e: any) {
      showToast(e?.message || 'Could not test the connection.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(removing.id);
    try {
      const res = await platformsApi.disconnect(removing.id);
      showToast(res.cancelledTargets
        ? `Disconnected. ${res.cancelledTargets} scheduled post${res.cancelledTargets === 1 ? '' : 's'} for it ${res.cancelledTargets === 1 ? 'was' : 'were'} cancelled.`
        : 'Disconnected.', 'success');
      setRemoving(null);
      await reload();
    } catch (e: any) {
      showToast(e?.message || 'Could not disconnect.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const byId = new Map(platforms.map((p) => [p.id, p]));
  const connectedCount = platforms.filter((p) => p.connected).length;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-foreground">Where you post</h2>
          <p className="mt-1 text-sm text-muted-foreground">Connect each platform once. Then pick any of them when you create a post.</p>
        </div>
        {!loading && !error && <span className="rounded-full bg-highlight-soft px-3 py-1 text-xs font-semibold text-highlight-foreground">{connectedCount} of {platforms.length} connected</span>}
      </div>

      {returned && <ReturnBanner result={returned} onClose={() => setReturned(null)} onRetry={returned.platform ? () => { setConnecting(returned.platform); setReturned(null); } : undefined} />}

      {isAdmin && onOpenAdmin && !loading && platforms.some((p) => connectPlan(p).needsAdminSetup) && (
        <div className="flex flex-col gap-3 rounded-3xl border border-highlight/50 bg-highlight-soft/60 p-4 sm:flex-row sm:items-center">
          <Sparkles className="h-5 w-5 shrink-0 text-highlight-foreground" aria-hidden />
          <p className="flex-1 text-sm text-foreground">
            <span className="font-semibold">Make connecting one click for everyone.</span>{' '}
            <span className="text-muted-foreground">Set up {platforms.filter((p) => connectPlan(p).needsAdminSetup).map((p) => PLATFORM_META[p.id].name).join(', ')} once; then users just click Connect.</span>
          </p>
          <Button size="sm" onClick={onOpenAdmin}><UserRoundCog className="h-3.5 w-3.5" /> Set up platform apps</Button>
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertTriangle className="h-4 w-4 shrink-0" /> <span className="flex-1">{error}</span>
          <Button size="sm" variant="secondary" onClick={() => void reload()}><RefreshCw className="h-3.5 w-3.5" /> Try again</Button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {loading
          ? PLATFORM_ORDER.map((id) => <div key={id} className="h-44 animate-pulse rounded-3xl border border-border bg-muted/50" aria-hidden />)
          : PLATFORM_ORDER.filter((id) => byId.has(id)).map((id) => (
            <PlatformCard key={id} info={byId.get(id)!} busy={busy} isAdmin={isAdmin} onOpenAdmin={onOpenAdmin} onConnect={() => setConnecting(id)} onTest={(c) => void test(c)} onRemove={setRemoving} onRemoveLinkedIn={() => setRemovingLinkedIn(true)} />
          ))}
      </div>

      <ConnectDrawer
        platform={connecting ? byId.get(connecting) || null : null}
        isAdmin={isAdmin}
        onOpenAdmin={onOpenAdmin ? () => { setConnecting(null); onOpenAdmin(); } : undefined}
        onClose={() => setConnecting(null)}
        onAccessChange={(id, access) => setPlatforms((all) => all.map((p) => (p.id === id ? { ...p, access } : p)))}
        onConnected={(c) => { setConnecting(null); showToast(`${PLATFORM_META[c.platform].name} connected: ${c.label}.`, 'success'); void reload(); }}
      />

      <ConfirmDialog
        open={!!removing}
        busy={!!removing && busy === removing.id}
        danger
        title={removing ? `Disconnect ${PLATFORM_META[removing.platform].name}?` : ''}
        message={removing ? <>“{removing.label}” will be removed. Posts scheduled for it are cancelled; posts already live stay live.</> : ''}
        confirmLabel="Disconnect"
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
      />

      <ConfirmDialog
        open={removingLinkedIn}
        busy={busy === 'LINKEDIN'}
        danger
        title="Disconnect LinkedIn?"
        message={<>Go4 Reach stops posting to your LinkedIn profile. Posts already live stay live, and scheduled LinkedIn posts are kept: reconnect before they are due or they will fail. Campaigns and Autopilot are not affected.</>}
        confirmLabel="Disconnect"
        onClose={() => setRemovingLinkedIn(false)}
        onConfirm={() => void disconnectLinkedIn()}
      />
    </section>
  );
}

function PlatformCard({ info, busy, isAdmin, onOpenAdmin, onConnect, onTest, onRemove, onRemoveLinkedIn }: {
  info: PlatformInfo;
  busy: string | null;
  isAdmin: boolean;
  onOpenAdmin?: () => void;
  onConnect: () => void;
  onTest: (c: Connection) => void;
  onRemove: (c: Connection) => void;
  onRemoveLinkedIn: () => void;
}) {
  const meta = PLATFORM_META[info.id];
  const broken = info.connections.find((c) => c.status === 'ERROR');
  const plan = connectPlan(info);
  const access = plan.primary === 'oauth' && info.access ? accessCard(info.access.status, meta.name) : null;
  const viaSignIn = plan.primary === 'oauth' || plan.primary === 'shared_bot';
  return (
    <article className={cn('flex flex-col gap-3 rounded-3xl border bg-card p-5 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md', broken ? 'border-rose-200' : info.connected ? 'border-success/30 ring-1 ring-success/10' : 'border-border')} aria-label={meta.name}>
      <header className="flex items-center gap-3">
        <span className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl', info.connected ? 'bg-muted/60' : 'bg-muted/40')}>
          <PlatformLogo platform={info.id} size={30} mono={!info.connected} className={cn(!info.connected && 'text-muted-foreground/40')} title="" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-foreground">{meta.name}</h3>
          <p className="truncate text-xs text-muted-foreground">{meta.tagline}</p>
        </div>
        {info.connected && !broken && <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-[11px] font-semibold text-success"><CheckCircle2 className="h-3 w-3" /> Connected</span>}
        {broken && <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700"><AlertTriangle className="h-3 w-3" /> Needs a fix</span>}
      </header>

      {info.id === 'LINKEDIN' && info.connected ? (
        <div className="mt-auto space-y-2">
          <p className="text-sm text-muted-foreground">Signed in with LinkedIn. Posts publish from your profile.</p>
          <div className="flex gap-1.5">
            <Button size="sm" variant="secondary" onClick={onConnect}><RefreshCw className="h-3.5 w-3.5" /> Reconnect</Button>
            <Button size="sm" variant="ghost" loading={busy === 'LINKEDIN'} onClick={onRemoveLinkedIn} className="text-rose-700 hover:bg-rose-50 hover:text-rose-800"><Unplug className="h-3.5 w-3.5" /> Disconnect</Button>
          </div>
        </div>
      ) : info.connections.length ? (
        <ul className="space-y-2">
          {info.connections.map((c) => (
            <li key={c.id} className="rounded-2xl bg-muted/40 p-3">
              <p className="truncate text-sm font-semibold text-foreground">{c.label}</p>
              <p className="text-[11px] text-muted-foreground">{c.secretHint ? `Key ••••${c.secretHint.replace(/^•+/, '')}` : 'Signed in'}{c.lastCheckedAt ? ` · checked ${whenLabel(c.lastCheckedAt)}` : ''}</p>
              {c.status === 'ERROR' && c.lastError && <p className="mt-1 text-xs text-rose-700">{c.lastError}</p>}
              <div className="mt-2 flex gap-1.5">
                <Button size="sm" variant="secondary" loading={busy === c.id} onClick={() => onTest(c)}>Test</Button>
                {c.status === 'ERROR' && <Button size="sm" variant="secondary" onClick={onConnect}><Wrench className="h-3.5 w-3.5" /> {viaSignIn ? 'Reconnect' : 'Fix'}</Button>}
                <Button size="sm" variant="ghost" aria-label={`Disconnect ${c.label}`} onClick={() => onRemove(c)} className="text-rose-700 hover:bg-rose-50 hover:text-rose-800"><Unplug className="h-3.5 w-3.5" /> Disconnect</Button>
              </div>
            </li>
          ))}
          <li><button type="button" onClick={onConnect} className="text-xs font-semibold text-primary hover:underline">+ Add another {meta.name}</button></li>
        </ul>
      ) : access ? (
        <div className="mt-auto space-y-2">
          <p className={cn('text-xs', access.attention ? 'font-medium text-foreground' : 'text-muted-foreground')}>{access.text}</p>
          <Button size="sm" variant={access.waiting ? 'secondary' : 'primary'} onClick={onConnect}>{access.waiting ? <Clock className="h-3.5 w-3.5" /> : <Plug className="h-3.5 w-3.5" />} {access.button}</Button>
        </div>
      ) : plan.primary ? (
        <div className="mt-auto space-y-2">
          <p className="text-xs text-muted-foreground">{plan.primary === 'oauth' ? 'One click: sign in and allow.' : plan.primary === 'shared_bot' ? 'Add our bot to your channel. No setup.' : 'Takes about 2 minutes with the steps.'}</p>
          <Button size="sm" onClick={onConnect}><Plug className="h-3.5 w-3.5" /> Connect {meta.name}</Button>
        </div>
      ) : (
        <div className="mt-auto space-y-2">
          <p className="text-xs text-muted-foreground">{isAdmin ? 'Needs a one-time setup for everyone.' : 'Not available yet. Ask your admin to set it up.'}</p>
          {isAdmin && onOpenAdmin
            ? <Button size="sm" variant="secondary" onClick={onOpenAdmin}><UserRoundCog className="h-3.5 w-3.5" /> Set up for everyone</Button>
            : <Button size="sm" variant="secondary" onClick={onConnect}>How to enable</Button>}
        </div>
      )}
    </article>
  );
}

function ReturnBanner({ result, onClose, onRetry }: { result: ConnectReturn; onClose: () => void; onRetry?: () => void }) {
  const msg = connectReturnMessage(result);
  const ok = msg.tone === 'success';
  return (
    <div role={ok ? 'status' : 'alert'} className={cn('flex items-start gap-3 rounded-2xl border p-4', ok ? 'border-success/30 bg-success/10' : 'border-rose-200 bg-rose-50')}>
      {result.platform ? <PlatformLogo platform={result.platform} size={28} title="" /> : (ok ? <CheckCircle2 className="h-6 w-6 text-success" /> : <AlertTriangle className="h-6 w-6 text-rose-600" />)}
      <div className="min-w-0 flex-1">
        <p className={cn('font-semibold', ok ? 'text-success' : 'text-rose-800')}>{msg.title}</p>
        <p className={cn('mt-0.5 text-sm', ok ? 'text-foreground' : 'text-rose-800')}>{msg.detail}</p>
        {!ok && onRetry && <Button size="sm" variant="secondary" className="mt-2" onClick={onRetry}>Try again</Button>}
      </div>
      <button type="button" onClick={onClose} aria-label="Dismiss" className="rounded-lg p-1 text-muted-foreground hover:bg-muted"><XIcon className="h-4 w-4" /></button>
    </div>
  );
}
