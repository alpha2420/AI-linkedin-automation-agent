import { useEffect, useState } from 'react';
import { Network, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { OptionCard } from './OptionCard';

const inputCls = 'w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';

interface ProxyInfo { source: 'account' | 'server' | 'none'; server: string | null; username: string; hasPassword: boolean; passwordReadable: boolean; restartNeeded?: boolean }

/** Proxy for this account's LinkedIn browser. The password is write-only. */
export function ProxyCard({ running, onRestart, restarting }: { running: boolean; onRestart: () => Promise<void>; restarting: boolean }) {
  const [info, setInfo] = useState<ProxyInfo | null>(null);
  const [server, setServer] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'remove'>('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [restartNeeded, setRestartNeeded] = useState(false);
  const [open, setOpen] = useState(false);

  const apply = (data: ProxyInfo) => {
    setInfo(data);
    setServer(data.source === 'account' ? data.server || '' : '');
    setUsername(data.source === 'account' ? data.username : '');
    setPassword('');
    if (data.restartNeeded) setRestartNeeded(true);
  };
  useEffect(() => { apiRequest<ProxyInfo>('/api/automation/proxy').then(apply).catch(() => {}); }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save');
    try {
      apply(await apiRequest<ProxyInfo>('/api/automation/proxy', { method: 'PUT', body: { server, username, password } }));
      showToast('Proxy saved.', 'success');
      setOpen(false);
    } catch (err: any) {
      showToast(err?.message || 'Could not save the proxy.', 'error');
    } finally { setBusy(''); }
  };

  const remove = async () => {
    setBusy('remove');
    try {
      apply(await apiRequest<ProxyInfo>('/api/automation/proxy', { method: 'DELETE' }));
      showToast('Proxy removed.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not remove the proxy.', 'error');
    } finally { setBusy(''); setConfirmRemove(false); }
  };

  const own = info?.source === 'account';
  return (
    <OptionCard icon={<Network className="h-[18px] w-[18px]" />} title="Internet connection (proxy)" description="Optional. Use your own IP address for this account."
      badge={info && <Badge status={own ? 'success' : info.source === 'server' ? 'info' : 'neutral'} className={own ? 'text-emerald-800' : info.source === 'server' ? 'text-sky-800' : ''}>{own ? 'Your proxy' : info.source === 'server' ? 'Server proxy' : 'Standard'}</Badge>}>

      {info && !open && (
        <div className="rounded-2xl bg-muted/50 p-4 text-xs leading-relaxed text-muted-foreground">
          {own ? <>Using <b className="font-mono text-foreground">{info.server}</b>{info.username ? <> as <b className="text-foreground">{info.username}</b></> : null}{info.hasPassword ? ' with a saved password' : ''}.</>
            : info.source === 'server' ? 'Using the proxy already set up on the server.'
            : 'Using the server’s own connection.'}
          {own && !info.passwordReadable && <p className="mt-1 font-semibold text-rose-700">Please enter your proxy password again.</p>}
        </div>
      )}

      {restartNeeded && running && (
        <div className="flex items-center gap-3 rounded-2xl bg-highlight-soft p-4 text-xs text-highlight-foreground">
          <span className="flex-1">Restart the browser to use the new proxy setting.</span>
          <Button size="sm" loading={restarting} onClick={async () => { await onRestart(); setRestartNeeded(false); }}><RotateCcw className="h-3.5 w-3.5" /> Restart</Button>
        </div>
      )}

      {open ? (
        <form onSubmit={save} className="space-y-3">
          <label className="block space-y-1"><span className="text-xs font-semibold text-muted-foreground">Proxy address *</span>
            <input required value={server} onChange={(e) => setServer(e.target.value)} className={inputCls} placeholder="123.45.67.89:8000 or socks5://host:1080" autoComplete="off" spellCheck={false} /></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1"><span className="text-xs font-semibold text-muted-foreground">Username</span>
              <input value={username} onChange={(e) => setUsername(e.target.value)} className={inputCls} autoComplete="off" /></label>
            <label className="block space-y-1"><span className="text-xs font-semibold text-muted-foreground">Password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} autoComplete="new-password" placeholder={own && info?.hasPassword ? 'Leave empty to keep' : ''} /></label>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">Use a residential or mobile proxy in the same country as the LinkedIn account. The password is stored encrypted and never shown again.</p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => { setOpen(false); if (info) apply(info); }}>Cancel</Button>
            <Button type="submit" size="sm" loading={busy === 'save'}>Save proxy</Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" className="rounded-xl" onClick={() => setOpen(true)}><Pencil className="h-3.5 w-3.5" /> {own ? 'Change' : 'Add your proxy'}</Button>
          {own && <Button size="sm" variant="ghost" className="rounded-xl text-rose-700 hover:bg-rose-50" onClick={() => setConfirmRemove(true)}><Trash2 className="h-3.5 w-3.5" /> Remove</Button>}
        </div>
      )}

      <ConfirmDialog open={confirmRemove} title="Remove your proxy?" danger confirmLabel="Remove proxy" busy={busy === 'remove'}
        message={info?.source === 'account' ? 'The browser will go back to the server’s connection (or the server proxy, if one is set). Restart the browser afterwards.' : ''}
        onConfirm={() => void remove()} onClose={() => setConfirmRemove(false)} />
    </OptionCard>
  );
}
