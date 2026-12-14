import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, Check, Clock, ExternalLink, RefreshCw } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { platformsApi } from './platformsApi';
import { ACCESS_GUIDE, type AccessPlatform } from './accessGuide';
import type { PlatformAccess } from './platformModel';

const STEPS = ['Send your profile', 'Accept the invitation', 'Connect'];
const linkButton = 'inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground shadow-sm transition hover:border-primary/30 hover:bg-muted focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/20';
const textButton = 'text-xs font-semibold text-primary hover:underline';

/**
 * Being invited before connecting: send your profile → we add you → accept on Facebook/Instagram
 * → the normal Connect button (`children`). Anyone already invited can skip straight to it.
 */
export function AccessGate({ platform, initial, onChange, children }: {
  platform: AccessPlatform;
  initial: PlatformAccess;
  onChange: (access: PlatformAccess | null) => void;
  children: ReactNode;
}) {
  const guide = ACCESS_GUIDE[platform];
  const [access, setAccess] = useState<PlatformAccess | null>(initial);
  const [editing, setEditing] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const notify = useRef(onChange);
  notify.current = onChange;

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const next = await platformsApi.access(platform);
      setAccess(next);
      setCheckError('');
      notify.current(next);
    } catch (e: any) {
      setCheckError(e?.message || 'Could not check. Please try again.');
    } finally {
      setChecking(false);
    }
  }, [platform]);

  // The page behind may be old, and people leave this tab to accept: check on open and on return.
  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  if (!access) return <>{children}</>;
  if (skipped) {
    return (
      <div className="space-y-4">
        <button type="button" onClick={() => setSkipped(false)} className={cn(textButton, 'inline-flex items-center gap-1')}><ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back</button>
        {children}
      </div>
    );
  }

  const status = access.status;
  const asking = editing || status === 'NONE' || status === 'SENT_BACK';
  const step = asking || status === 'PENDING' ? 0 : 1;

  return (
    <div className="space-y-5">
      <Progress current={step} />

      {asking ? (
        <ProfileForm platform={platform} access={access} sentBack={status === 'SENT_BACK'} onCancel={editing ? () => setEditing(false) : undefined}
          onSent={(next) => { setAccess(next); setEditing(false); onChange(next); }} />
      ) : status === 'PENDING' ? (
        <section aria-label="Request sent" className="rounded-2xl border border-highlight/40 bg-highlight-soft/50 p-5">
          <p className="flex items-center gap-2 font-semibold text-foreground"><Clock className="h-5 w-5 text-highlight-foreground" aria-hidden /> Request sent</p>
          <p className="mt-1.5 text-sm text-muted-foreground">
            We’ll invite <span className="break-all font-semibold text-foreground">{access.handle}</span> on {guide.name}. Come back here later: this page will show the link to accept.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button size="sm" variant="secondary" loading={checking} onClick={() => void refresh()}><RefreshCw className="h-3.5 w-3.5" /> Check again</Button>
            <button type="button" onClick={() => setEditing(true)} className={textButton}>Wrong profile? Change it</button>
          </div>
        </section>
      ) : (
        <div className="space-y-5">
          <section aria-label="Accept the invitation" className="rounded-2xl border border-highlight/40 bg-highlight-soft/50 p-5">
            <p className="font-semibold text-foreground">First, accept your invitation</p>
            <p className="mt-1.5 text-sm text-muted-foreground">Sign in to {guide.name} as <span className="break-all font-semibold text-foreground">{access.handle}</span>. {guide.accept.how}</p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <a href={guide.accept.href} target="_blank" rel="noreferrer" className={linkButton}>Open my invitation <ExternalLink className="h-4 w-4" aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>
              {guide.accept.fallback && <a href={guide.accept.fallback.href} target="_blank" rel="noreferrer" className={textButton}>{guide.accept.fallback.label}</a>}
            </div>
          </section>
          <section aria-label="Connect" className="space-y-3">
            <p className="font-semibold text-foreground">Accepted? Now connect</p>
            {children}
            <p className="text-center text-xs text-muted-foreground">If {guide.name} says the app isn’t available, the invitation hasn’t been accepted yet.</p>
          </section>
        </div>
      )}

      {checkError && <p role="alert" className="text-xs font-medium text-rose-700">{checkError}</p>}
      {step === 0 && !editing && (
        <p className="text-center text-xs text-muted-foreground">
          Already accepted an invitation? <button type="button" onClick={() => setSkipped(true)} className={textButton}>Connect now</button>
        </p>
      )}
    </div>
  );
}

function Progress({ current }: { current: number }) {
  return (
    <ol aria-label="Steps" className="grid grid-cols-3 gap-2">
      {STEPS.map((label, i) => (
        <li key={label} aria-current={i === current ? 'step' : undefined} className="space-y-1.5">
          <span aria-hidden className={cn('block h-1.5 rounded-full', i < current ? 'bg-primary' : i === current ? 'bg-highlight' : 'bg-muted')} />
          <span className={cn('flex items-start gap-1 text-xs', i === current ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
            {i < current ? <Check className="mt-px h-3.5 w-3.5 shrink-0 text-primary" aria-label="Done" /> : <span>{i + 1}.</span>} {label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ProfileForm({ platform, access, sentBack, onSent, onCancel }: {
  platform: AccessPlatform; access: PlatformAccess; sentBack: boolean; onSent: (a: PlatformAccess) => void; onCancel?: () => void;
}) {
  const guide = ACCESS_GUIDE[platform];
  const [profile, setProfile] = useState('');
  const [error, setError] = useState(sentBack ? `We couldn’t find “${access.handle}” on ${guide.name}. Please check it and send it again.` : '');
  const [sending, setSending] = useState(false);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError('');
    try { onSent(await platformsApi.requestAccess(platform, profile)); }
    catch (err: any) { setError(err?.message || 'Could not send your request. Please try again.'); setSending(false); }
  };

  return (
    <form onSubmit={(e) => void send(e)} noValidate className="space-y-4">
      <p className="text-sm text-muted-foreground">{guide.name} only lets invited people connect right now. Tell us who you are and we’ll invite you. You only do this once.</p>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <label htmlFor={`access-${platform}`} className="text-sm font-semibold text-foreground">{guide.inputLabel}</label>
          {platform === 'FACEBOOK' && <a href={guide.ownProfile} target="_blank" rel="noreferrer" className={cn(textButton, 'inline-flex items-center gap-1')}>Open my profile <ExternalLink className="h-3 w-3" aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>}
        </div>
        <input id={`access-${platform}`} value={profile} onChange={(e) => { setProfile(e.target.value); setError(''); }} placeholder={guide.placeholder}
          autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={`access-${platform}-help${error ? ` access-${platform}-error` : ''}`}
          className={cn('w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground outline-none transition focus:ring-4', error ? 'border-rose-400 focus:ring-rose-100' : 'border-border focus:border-primary/60 focus:ring-primary/10')} />
        {error && <p id={`access-${platform}-error`} role="alert" className="text-xs font-medium text-rose-700">{error}</p>}
        <p id={`access-${platform}-help`} className="text-xs text-muted-foreground">{guide.howToFind}</p>
      </div>
      <div className="flex gap-2">
        {onCancel && <Button variant="ghost" size="lg" onClick={onCancel} type="button">Cancel</Button>}
        <Button type="submit" size="lg" className="flex-1" loading={sending} disabled={!profile.trim()}>Send my request</Button>
      </div>
      <p className="text-xs text-muted-foreground">By sending this, you agree to be added as a tester for our {guide.name} connection. We never ask for your {guide.name} password.</p>
    </form>
  );
}
