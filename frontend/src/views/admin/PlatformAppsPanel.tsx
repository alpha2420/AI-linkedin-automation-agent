import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, Eye, EyeOff, Lock, Plug, RefreshCw, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { GuideSteps } from '../posts/platforms/GuideSteps';
import { PlatformLogo } from '../posts/platforms/PlatformLogo';
import { FieldError, platformAppsApi } from '../posts/platforms/platformsApi';
import { PLATFORM_APP_META, PLATFORM_APP_ORDER, adminGuide, checkAppField, type PlatformApp, type PlatformAppId } from '../posts/platforms/connectGuides';
import { ConnectRequests } from './ConnectRequests';
import { useConfirm } from './useConfirm';
import { InlineError, Panel, SectionHeader, SkeletonCards } from './ui';

const inputCls = 'w-full rounded-xl border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:ring-4';

/**
 * Admin → Platform apps: set up LinkedIn, Meta (Facebook + Instagram), X and the shared Telegram
 * bot once, so every user connects with one click. Secrets are write-only.
 */
export function PlatformAppsPanel({ waiting = 0, onRequestsChanged }: {
  /** People waiting to be invited, from the console's own refresh: a change reloads the list. */
  waiting?: number;
  onRequestsChanged?: () => void;
} = {}) {
  const [apps, setApps] = useState<PlatformApp[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setApps(await platformAppsApi.list()); setError(''); }
    catch (cause: any) { setError(cause?.message || 'Could not load the platform apps.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const byId = new Map((apps || []).map((a) => [a.platform, a]));
  const done = (apps || []).filter((a) => a.configured).length;

  return (
    <div className="space-y-5">
      <Panel>
        <SectionHeader
          icon={<Plug className="h-5 w-5" />}
          title="Platform apps"
          description="Set each platform up once for everyone. After that, users connect Instagram, Facebook, X and LinkedIn with one click, and Telegram by adding your bot to their channel."
          actions={<Button size="sm" variant="secondary" loading={loading} onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>}
        />
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {apps && <Badge status={done === PLATFORM_APP_ORDER.length ? 'success' : 'warning'}>{done} of {PLATFORM_APP_ORDER.length} set up</Badge>}
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="h-3.5 w-3.5" aria-hidden /> Secrets are stored encrypted and never shown again. Values in the server file still work; saving here takes priority.</p>
        </div>
      </Panel>

      <ConnectRequests waiting={waiting} configured={(apps || []).filter((a) => a.configured).length} onChanged={onRequestsChanged} />

      {error && <InlineError title="Platform apps unavailable" message={error} onRetry={() => void load()} retrying={loading} />}
      {!apps && !error && <SkeletonCards count={2} label="Loading platform apps" />}

      {apps && PLATFORM_APP_ORDER.map((id) => (
        <AppCard key={id} id={id} app={byId.get(id) || { platform: id, configured: false, source: null, clientIdMasked: null, redirectUris: [] }} onChanged={() => void load()} />
      ))}
    </div>
  );
}

function AppCard({ id, app, onChanged }: { id: PlatformAppId; app: PlatformApp; onChanged: () => void }) {
  const meta = PLATFORM_APP_META[id];
  const [open, setOpen] = useState(!app.configured);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [reveal, setReveal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [formError, setFormError] = useState<{ message: string; field?: string } | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const idCheck = meta.idLabel ? checkAppField(id, 'clientId', clientId) : { ok: true };
  const secretCheck = meta.secretLabel ? checkAppField(id, 'secret', secret) : { ok: true };
  const ready = idCheck.ok && secretCheck.ok;
  const steps = adminGuide(id, app.redirectUris);
  const missingUris = id !== 'TELEGRAM_BOT' && app.redirectUris.length === 0;

  const test = async () => {
    setTesting(true);
    try {
      const r = await platformAppsApi.test(id);
      setResult(r);
    } catch (e: any) {
      setResult({ ok: false, message: e?.message || 'The test could not run.' });
    } finally {
      setTesting(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) { setFormError({ message: 'Paste every value so each shows a green tick.' }); return; }
    setSaving(true);
    setFormError(null);
    try {
      await platformAppsApi.save(id, { ...(meta.idLabel ? { clientId: clientId.trim() } : {}), ...(meta.secretLabel ? { secret: secret.trim() } : {}) });
      setClientId(''); setSecret('');
      showToast(`${meta.name} saved. Testing it now…`, 'success');
      onChanged();
      await test();
    } catch (err: any) {
      setFormError({ message: err?.message || 'Could not save.', field: err instanceof FieldError ? err.field : undefined });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const ok = await confirm({ title: `Remove the ${meta.name}?`, message: 'Users can no longer connect with one click. Existing connections keep working until their sign-in expires.', confirmLabel: 'Remove', tone: 'danger' });
    if (!ok) return;
    try { await platformAppsApi.remove(id); setResult(null); showToast(`${meta.name} removed.`, 'success'); onChanged(); }
    catch (e: any) { showToast(e?.message || 'Could not remove.', 'error'); }
  };

  return (
    <Panel tone={app.configured ? undefined : 'warning'}>
      {confirmDialog}
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex -space-x-2">
          {meta.covers.map((p) => <span key={p} className="rounded-xl bg-card p-0.5 ring-2 ring-card"><PlatformLogo platform={p} size={34} title="" /></span>)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-foreground">{meta.name}</h3>
            {app.configured
              ? <Badge status="success">{app.source === 'env' ? 'Set up (server file)' : 'Set up'}</Badge>
              : <Badge status="warning">Not set up</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {app.configured
              ? <>{meta.idLabel ? `${meta.idLabel} ${app.clientIdMasked || '••••'}` : app.extra?.botUsername ? `Bot @${app.extra.botUsername.replace(/^@/, '')}` : 'Token saved'}. Users can connect.</>
              : 'Users can’t connect this yet. Follow the steps below (about 10 minutes).'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {app.configured && <Button size="sm" variant="secondary" loading={testing} onClick={() => void test()}><ShieldCheck className="h-3.5 w-3.5" /> Test</Button>}
          {app.source === 'db' && <Button size="sm" variant="ghost" aria-label={`Remove ${meta.name}`} onClick={() => void remove()}><Trash2 className="h-3.5 w-3.5" /></Button>}
          <Button size="sm" variant={app.configured ? 'ghost' : 'primary'} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {app.configured ? (open ? 'Hide steps' : 'Change') : (open ? 'Hide steps' : 'Set up')} <ChevronDown className={cn('h-3.5 w-3.5 transition', open && 'rotate-180')} />
          </Button>
        </div>
      </div>

      {result && (
        <p role={result.ok ? 'status' : 'alert'} className={cn('mt-4 flex items-start gap-2 rounded-xl px-3 py-2 text-sm', result.ok ? 'bg-success/10 text-success' : 'bg-rose-50 text-rose-700')}>
          {result.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" />} {result.message}
        </p>
      )}

      {open && (
        <div className="mt-5 grid gap-6 lg:grid-cols-[1.3fr_1fr]">
          <div className="space-y-3">
            {missingUris && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> The server has no PUBLIC_BASE_URL, so the redirect URL can’t be shown. Set it in backend/.env (e.g. https://go4database.in/linkedin-api) and restart.
              </p>
            )}
            <GuideSteps steps={steps} />
            {meta.note && <p className="rounded-xl bg-muted/50 px-3 py-2 text-xs text-muted-foreground">{meta.note}</p>}
          </div>

          <form onSubmit={(e) => void save(e)} className="space-y-3 self-start rounded-2xl border border-border bg-muted/20 p-4" noValidate>
            <p className="text-sm font-semibold text-foreground">{meta.secretLabel ? 'Paste the keys' : `Paste the ${meta.idLabel?.toLowerCase()}`}</p>
            {meta.idLabel && (
              <AppInput id={`app-${id}-id`} label={meta.idLabel} value={clientId} onChange={setClientId} check={idCheck}
                serverError={formError?.field === 'clientId' ? formError.message : undefined} />
            )}
            {meta.secretLabel && (
              <AppInput id={`app-${id}-secret`} label={meta.secretLabel} value={secret} onChange={setSecret} check={secretCheck} secret reveal={reveal} onToggle={() => setReveal((r) => !r)}
                serverError={formError?.field === 'secret' ? formError.message : undefined} />
            )}
            {formError && !formError.field && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{formError.message}</p>}
            <Button type="submit" className="w-full" loading={saving} disabled={saving || !ready}>{saving ? 'Saving…' : app.configured ? 'Replace and test' : 'Save and test'}</Button>
          </form>
        </div>
      )}
    </Panel>
  );
}

function AppInput({ id, label, value, onChange, check, secret, reveal, onToggle, serverError }: {
  id: string; label: string; value: string; onChange: (v: string) => void; check: { ok: boolean; message?: string };
  secret?: boolean; reveal?: boolean; onToggle?: () => void; serverError?: string;
}) {
  const problem = serverError || check.message;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="flex items-center gap-1 text-xs font-semibold text-muted-foreground">{secret && <Lock className="h-3 w-3" aria-hidden />} {label}</label>
      <div className="relative">
        <input id={id} type={secret && !reveal ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)}
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-err` : undefined}
          className={cn(inputCls, 'pr-16', problem ? 'border-rose-400 focus:ring-rose-100' : check.ok ? 'border-success/50 focus:ring-success/10' : 'border-border focus:border-primary/60 focus:ring-primary/10')} />
        <span className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {!problem && check.ok && <CheckCircle2 className="h-4 w-4 text-success" aria-label="Looks right" />}
          {secret && onToggle && (
            <button type="button" onClick={onToggle} aria-label={reveal ? `Hide ${label}` : `Show ${label}`} className="rounded p-1 text-muted-foreground hover:text-foreground">
              {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          )}
        </span>
      </div>
      {problem && <p id={`${id}-err`} className={cn('text-xs font-medium', serverError ? 'text-rose-700' : 'text-amber-700')}>{problem}</p>}
    </div>
  );
}
