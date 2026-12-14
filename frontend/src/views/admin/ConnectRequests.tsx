import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Trash2, UserPlus, UserRoundSearch } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { ACCESS_GUIDE, inviteMessage } from '../posts/platforms/accessGuide';
import { CopyValue } from '../posts/platforms/GuideSteps';
import { PlatformLogo } from '../posts/platforms/PlatformLogo';
import { platformAccessApi, type AccessReport, type AccessRequest } from '../posts/platforms/platformsApi';
import { useConfirm } from './useConfirm';
import { InlineError, Panel, RelativeTime, SectionHeader } from './ui';

async function copyText(value: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(value); return true; } catch { return false; }
}

const appUrl = () => `${window.location.origin}${window.location.pathname}`;

/**
 * People asking to connect Facebook or Instagram while Meta only lets invited testers in: their
 * ID to copy, the page to add them on, and what to tell them next.
 */
export function ConnectRequests({ waiting, configured, onChanged }: {
  /** Both only trigger a reload: a new request arrived, or an app was just set up or removed. */
  waiting: number; configured: number; onChanged?: () => void;
}) {
  const [report, setReport] = useState<AccessReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const load = useCallback(async () => {
    setLoading(true);
    try { setReport(await platformAccessApi.list()); setError(''); }
    catch (e: any) { setError(e?.message || 'Could not load the requests.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load, waiting, configured]);

  const change = async (key: string, run: () => Promise<AccessReport>, done: string) => {
    setBusy(key);
    try { setReport(await run()); showToast(done, 'success'); onChanged?.(); }
    catch (e: any) { showToast(e?.message || 'Could not save that.', 'error'); void load(); }
    finally { setBusy(null); }
  };

  const remove = async (r: AccessRequest) => {
    const ok = await confirm({ title: `Remove ${r.user.name || r.user.email}’s request?`, message: 'It leaves this list. They can ask again. If you already added them on Meta, remove them there too.', confirmLabel: 'Remove', tone: 'danger' });
    if (ok) await change(r.id, () => platformAccessApi.remove(r.id), 'Request removed.');
  };

  const setMode = async (app: AccessReport['apps'][number]) => {
    const name = ACCESS_GUIDE[app.platform].name;
    const ok = await confirm(app.inviteOnly
      ? { title: `Open ${name} to everyone?`, message: `Only do this after Meta has approved the app and it is Live. People will go straight to ${name} with no invitation.`, confirmLabel: 'Open to everyone' }
      : { title: `Go back to invitations for ${name}?`, message: 'New people will have to ask for an invitation before connecting. Existing connections keep working.', confirmLabel: 'Use invitations' });
    if (ok) await change(`mode-${app.platform}`, () => platformAccessApi.setMode(app.platform, app.inviteOnly), app.inviteOnly ? `${name} is open to everyone.` : `${name} needs an invitation again.`);
  };

  if (error && !report) return <InlineError title="Connect requests unavailable" message={error} onRetry={() => void load()} retrying={loading} />;
  // Nothing to invite people to until Facebook or Instagram is set up.
  if (!report || (!report.apps.length && !report.requests.length)) return null;

  const toInvite = report.requests.filter((r) => !r.connected && r.status === 'PENDING');
  const waitingOnThem = report.requests.filter((r) => !r.connected && r.status !== 'PENDING');
  const connected = report.requests.filter((r) => r.connected);
  const rolesUrl = report.apps[0]?.rolesUrl || 'https://developers.facebook.com/apps/';
  const row = (r: AccessRequest) => <RequestRow key={r.id} r={r} rolesUrl={rolesUrl} busy={busy === r.id} onRemove={() => void remove(r)}
    onStatus={(status, done) => void change(r.id, () => platformAccessApi.setStatus(r, status), done)} />;

  return (
    <Panel tone={toInvite.length ? 'warning' : undefined}>
      {confirmDialog}
      <SectionHeader icon={<UserPlus className="h-5 w-5" />} title="People who want to connect"
        description={`Until Meta approves the app, only people you add as testers can connect Facebook or Instagram (up to ${report.testerLimit}). They should work with you or have agreed to test. Customers need Meta’s App Review first.`}
        actions={toInvite.length > 0 ? <Badge status="warning">{toInvite.length} to invite</Badge> : undefined} />

      {toInvite.length > 0 && (
        <div className="mt-5">
          <ol className="mb-3 grid gap-x-6 gap-y-1 rounded-xl bg-muted/50 px-4 py-3 text-xs text-muted-foreground md:grid-cols-3">
            <li><b className="text-foreground">1.</b> Click <b className="text-foreground">Copy ID and open Meta</b>.</li>
            <li><b className="text-foreground">2.</b> There: Add People, pick the role shown, paste, Add.</li>
            <li><b className="text-foreground">3.</b> Back here: click <b className="text-foreground">I added them</b>.</li>
          </ol>
          <ul className="space-y-3">{toInvite.map(row)}</ul>
        </div>
      )}

      {waitingOnThem.length > 0 && (
        <div className="mt-5">
          <h3 className="mb-2 text-sm font-semibold text-foreground">Waiting for them</h3>
          <ul className="space-y-3">{waitingOnThem.map(row)}</ul>
        </div>
      )}

      {connected.length > 0 && (
        <details className="mt-5 rounded-xl border border-border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-foreground">Connected ({connected.length})</summary>
          <ul className="space-y-3 border-t border-border p-3">{connected.map(row)}</ul>
        </details>
      )}

      {!report.requests.length && <p className="mt-4 rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">No requests yet. When someone clicks Connect Facebook or Instagram, they show up here with their ID.</p>}

      {report.apps.length > 0 && (
        <div className="mt-5 space-y-2 border-t border-border pt-4">
          {report.apps.map((app) => (
            <div key={app.platform} className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              <PlatformLogo platform={app.platform} size={20} title="" />
              <p className="min-w-0 flex-1 text-muted-foreground"><span className="font-semibold text-foreground">{ACCESS_GUIDE[app.platform].name}:</span> {app.inviteOnly ? 'invited people only' : 'open to everyone'}</p>
              {app.canOpen && <Button size="sm" variant="ghost" loading={busy === `mode-${app.platform}`} onClick={() => void setMode(app)}>{app.inviteOnly ? 'Meta approved it? Open to everyone' : 'Use invitations again'}</Button>}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function RequestRow({ r, rolesUrl, busy, onStatus, onRemove }: {
  r: AccessRequest; rolesUrl: string; busy: boolean; onStatus: (status: 'PENDING' | 'INVITED' | 'SENT_BACK', done: string) => void; onRemove: () => void;
}) {
  const guide = ACCESS_GUIDE[r.platform];
  const name = r.user.name || r.user.email;
  const [copied, setCopied] = useState(false);
  const copyMessage = async () => {
    if (await copyText(inviteMessage(r.platform, r.user.name, appUrl()))) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
    else showToast('Your browser blocked copying.', 'error');
  };

  return (
    <li aria-label={`${name}, ${guide.name}`} className="rounded-2xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start gap-3">
        <PlatformLogo platform={r.platform} size={32} title="" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-foreground">{name}</p>
          <p className="truncate text-xs text-muted-foreground">{r.user.email} · asked <RelativeTime value={r.requestedAt} /></p>
        </div>
        <Button size="sm" variant="ghost" aria-label={`Remove ${name}’s request`} disabled={busy} onClick={onRemove}><Trash2 className="h-3.5 w-3.5" /></Button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {r.connected ? <Badge status="success">Connected</Badge>
          : r.status === 'INVITED' ? <Badge status="info">Invited</Badge>
          : r.status === 'SENT_BACK' ? <Badge status="neutral">Asked for a new link</Badge>
          : <Badge status="warning">Role: {guide.role}</Badge>}
        <CopyValue label={guide.idLabel} value={r.handle || ''} className="w-full sm:w-auto sm:min-w-64" />
        {r.profileUrl && <a href={r.profileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 px-1 text-xs font-semibold text-primary hover:underline">View profile <ExternalLink className="h-3 w-3" aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>}
      </div>

      {!r.connected && r.status === 'PENDING' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <a href={rolesUrl} target="_blank" rel="noreferrer" onClick={() => void copyText(r.handle || '')}
            className={cn('inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition hover:bg-primary/90 focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/20')}>
            <Copy className="h-3.5 w-3.5" aria-hidden /> Copy ID and open Meta
          </a>
          <Button size="sm" variant="secondary" loading={busy} onClick={() => onStatus('INVITED', `${name} can now accept the invitation.`)}><Check className="h-3.5 w-3.5" /> I added them</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onStatus('SENT_BACK', `${name} will be asked for a new link.`)}><UserRoundSearch className="h-3.5 w-3.5" /> Can’t find them</Button>
        </div>
      )}
      {!r.connected && r.status === 'INVITED' && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void copyMessage()}>{copied ? <><Check className="h-3.5 w-3.5" /> Copied</> : <><Copy className="h-3.5 w-3.5" /> Copy message for them</>}</Button>
          <Button size="sm" variant="ghost" loading={busy} onClick={() => onStatus('PENDING', 'Moved back to your list.')}>Not added yet</Button>
        </div>
      )}
    </li>
  );
}
