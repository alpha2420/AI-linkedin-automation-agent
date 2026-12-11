import { useEffect, useState } from 'react';
import { ExternalLink, LogIn, Pencil, ShieldCheck, Trash2, X } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { cn } from '../../lib/cn';
import { humanize, tone } from './format';
import { InlineError, RelativeTime, SkeletonRows } from './ui';
import { type DirectoryUser, statusOf, userInitials } from './userDirectoryModel';

type Action = 'deactivate' | 'reactivate' | 'reset-password' | 'delete';

export interface UserDetail {
  user: DirectoryUser;
  accounts: { id: string; name: string; username: string; status: string; createdAt: string }[];
  campaigns: { id: string; name: string; status: string; createdAt: string; prospects: number }[];
  posts: Record<string, number>;
  connections: Record<string, number>;
  prospects: Record<string, number>;
  recentActions: { id: string; action: string; timestamp: string }[];
}

const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);

function Breakdown({ title, counts }: { title: string; counts: Record<string, number> }) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex items-baseline justify-between">
        <p className="text-xs font-semibold text-muted-foreground">{title}</p>
        <p className="text-lg font-bold tabular-nums text-foreground">{sum(counts).toLocaleString()}</p>
      </div>
      {entries.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {entries.map(([status, count]) => <Badge key={status} status={tone(status)} size="xs">{humanize(status)} · {count}</Badge>)}
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

export function UserDetailDrawer({ user, onClose, onOpenAccount, onImpersonate, onEdit, onAction, onManageAccess }: {
  user: DirectoryUser | null;
  onClose: () => void;
  onOpenAccount: (accountId: string) => void;
  onImpersonate: (user: DirectoryUser) => void;
  onEdit: (user: DirectoryUser) => void;
  onAction: (user: DirectoryUser, action: Action) => void;
  onManageAccess?: (user: DirectoryUser) => void;
}) {
  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);
  const userId = user?.id;

  useEffect(() => {
    if (!userId) { setDetail(null); return; }
    let cancelled = false;
    setDetail(null); setError('');
    apiRequest<UserDetail>(`/api/admin/users/${userId}`)
      .then((data) => { if (!cancelled) setDetail(data); })
      .catch((cause: any) => { if (!cancelled) setError(cause.message || 'Could not load this user.'); });
    return () => { cancelled = true; };
  }, [userId, nonce]);

  useEffect(() => {
    if (!user) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [user, onClose]);

  if (!user) return null;
  const st = statusOf(user);

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button type="button" aria-label="Close user details" onClick={onClose} className="absolute inset-0 bg-black/20 backdrop-blur-[1px]" />
      <aside role="dialog" aria-modal="true" aria-label={`${user.name} details`} className="relative flex h-full w-full max-w-xl flex-col overflow-hidden border-l border-border bg-card shadow-2xl animate-fadeIn">
        <header className="flex items-start gap-3 border-b border-border p-5">
          <span aria-hidden className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-base font-bold text-primary">{userInitials(user.name)}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-bold text-foreground">{user.name}</h2>
              <Badge status={st.tone}>{st.label}</Badge>
            </div>
            <p className="truncate text-sm text-muted-foreground">{user.email}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Joined <RelativeTime value={user.createdAt} /> · Last sign-in {user.lastLoginAt ? <RelativeTime value={user.lastLoginAt} /> : 'never'} · {user.timezone ? user.timezone.replaceAll('_', ' ') : 'No timezone'}
            </p>
          </div>
          <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
        </header>

        {!user.isAdmin && (
          <div className="flex flex-wrap gap-2 border-b border-border bg-muted/30 px-5 py-3">
            <Button size="sm" disabled={Boolean(user.disabledAt)} onClick={() => onImpersonate(user)}><LogIn className="h-3.5 w-3.5" /> Log in as {user.name.split(' ')[0]}</Button>
            <Button size="sm" variant="secondary" onClick={() => onEdit(user)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
            <Button size="sm" variant="secondary" onClick={() => onAction(user, 'reset-password')}>Reset password</Button>
            <Button size="sm" variant="secondary" onClick={() => onAction(user, user.disabledAt ? 'reactivate' : 'deactivate')}>{user.disabledAt ? 'Reactivate' : 'Deactivate'}</Button>
            {onManageAccess && <Button size="sm" variant="secondary" onClick={() => onManageAccess(user)}><ShieldCheck className="h-3.5 w-3.5" /> Access</Button>}
            <Button size="sm" variant="destructive" onClick={() => onAction(user, 'delete')}><Trash2 className="h-3.5 w-3.5" /> Delete</Button>
          </div>
        )}

        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {error && <InlineError title="Could not load this user" message={error} onRetry={() => setNonce((n) => n + 1)} />}
          {!detail && !error && <SkeletonRows rows={3} label="Loading user details" />}
          {detail && <>
            <Section title="What they’ve created">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {[
                  ['LinkedIn accounts', detail.accounts.length],
                  ['Campaigns', detail.user.campaigns],
                  ['Leads', detail.user.leads ?? 0]
                ].map(([label, value]) => (
                  <div key={label as string} className="rounded-xl border border-border p-3">
                    <p className="text-xs font-semibold text-muted-foreground">{label}</p>
                    <p className="text-lg font-bold tabular-nums text-foreground">{(value as number).toLocaleString()}</p>
                  </div>
                ))}
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <Breakdown title="Prospects" counts={detail.prospects} />
                <Breakdown title="Connection requests" counts={detail.connections} />
                <Breakdown title="Posts" counts={detail.posts} />
              </div>
            </Section>

            <Section title={`LinkedIn accounts (${detail.accounts.length})`}>
              {detail.accounts.length === 0 ? <p className="text-sm text-muted-foreground">No LinkedIn account added yet.</p> : (
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {detail.accounts.map((account) => (
                    <li key={account.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{account.name || account.username}</p>
                        <p className="truncate text-xs text-muted-foreground">{account.username}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge status={tone(account.status)} size="xs">{humanize(account.status)}</Badge>
                        <Button size="sm" variant="ghost" onClick={() => { onClose(); onOpenAccount(account.id); }} aria-label={`Open workspace for ${account.username}`}><ExternalLink className="h-3.5 w-3.5" /> Open</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title={`Campaigns (${detail.user.campaigns})`}>
              {detail.campaigns.length === 0 ? <p className="text-sm text-muted-foreground">No campaigns yet.</p> : (
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {detail.campaigns.map((campaign) => (
                    <li key={campaign.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{campaign.name}</p>
                        <p className="text-xs text-muted-foreground">{campaign.prospects.toLocaleString()} prospects · created <RelativeTime value={campaign.createdAt} /></p>
                      </div>
                      <Badge status={tone(campaign.status)} size="xs">{humanize(campaign.status)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
              {detail.user.campaigns > detail.campaigns.length && <p className="text-xs text-muted-foreground">Showing the latest {detail.campaigns.length}.</p>}
            </Section>

            <Section title="Recent automation actions">
              {detail.recentActions.length === 0 ? <p className="text-sm text-muted-foreground">Nothing recorded yet.</p> : (
                <ul className="space-y-1.5">
                  {detail.recentActions.map((entry) => (
                    <li key={entry.id} className={cn('flex items-center justify-between gap-3 text-sm')}>
                      <span className="truncate text-foreground">{humanize(entry.action)}</span>
                      <RelativeTime value={entry.timestamp} className="text-xs text-muted-foreground" />
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>}
        </div>
      </aside>
    </div>
  );
}
