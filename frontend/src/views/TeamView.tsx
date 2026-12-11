import { useEffect, useMemo, useState } from 'react';
import { Eye, Info, Link2, LogIn, Megaphone, RefreshCw, Search, UsersRound } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { cn } from '../lib/cn';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { ImpersonateModal } from './admin/UserDirectory';
import { RelativeTime, SkeletonRows, InlineError } from './admin/ui';
import { userInitials } from './admin/userDirectoryModel';

interface TeamUser { id: string; name: string; email: string; lastLoginAt: string | null; createdAt: string; accounts: number; campaigns: number }

/** Users page for helpers: people an admin gave "Log in as others". List customers, sign in as one. */
export function TeamView({ viewingAs = false }: {
  /** Opened inside a "Log in as" session: show the page as this user sees it, but buttons are off. */
  viewingAs?: boolean;
}) {
  const [users, setUsers] = useState<TeamUser[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState<TeamUser | null>(null);

  const load = async () => {
    setLoading(true);
    try { setUsers(await apiRequest<TeamUser[]>('/api/team/users')); setError(''); }
    catch (cause: any) { setError(cause?.message || 'Could not load users.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (users || []).filter((u) => !needle || `${u.name} ${u.email}`.toLowerCase().includes(needle));
  }, [users, query]);

  return (
    <div className="space-y-5">
      {viewingAs && (
        <div className="flex flex-col gap-3 rounded-3xl border border-warning/30 bg-warning/5 p-4 sm:flex-row sm:items-center">
          <Eye className="h-5 w-5 shrink-0 text-warning" aria-hidden />
          <p className="flex-1 text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">This is the Users page as this person sees it.</span> Log in as is turned off while you’re viewing someone else’s account, so nobody can jump from one account to another. They can use it when they sign in themselves.
          </p>
        </div>
      )}
      <div className="flex flex-col gap-3 rounded-3xl border border-info/20 bg-info/5 p-4 sm:flex-row sm:items-center">
        <Info className="h-5 w-5 shrink-0 text-info" aria-hidden />
        <p className="flex-1 text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">Your admin lets you sign in as these users to help them.</span> You see their account exactly as they do and changes are real. Each session lasts up to an hour and is recorded.
        </p>
      </div>

      <div className="rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-5">
        <div className="flex items-center gap-2">
          <label className="relative flex-1">
            <span className="sr-only">Search users</span>
            <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or email"
              className="h-11 w-full rounded-2xl border border-border bg-card pl-10 pr-4 text-sm text-foreground outline-none transition focus:border-primary/50 focus:ring-4 focus:ring-primary/10" />
          </label>
          <button type="button" onClick={() => void load()} aria-label="Refresh users" title="Refresh"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-border text-muted-foreground transition hover:border-primary/40 hover:text-primary">
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </button>
        </div>

        <div className="mt-4">
          {error && <InlineError title="Could not load users" message={error} onRetry={() => void load()} retrying={loading} />}
          {!users && !error && <SkeletonRows rows={4} label="Loading users" />}
          {users && visible.length > 0 && (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {visible.map((u) => (
                <li key={u.id} className="flex flex-col gap-3 rounded-2xl border border-border p-4 transition hover:border-primary/30 hover:shadow-sm">
                  <div className="flex items-center gap-3">
                    <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[hsl(173_80%_38%)] to-[hsl(178_80%_20%)] text-sm font-bold text-white">{userInitials(u.name)}</span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">{u.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{u.email}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1"><Link2 className="h-3 w-3" />{u.accounts} LinkedIn</span>
                    <span className="inline-flex items-center gap-1"><Megaphone className="h-3 w-3" />{u.campaigns} {u.campaigns === 1 ? 'campaign' : 'campaigns'}</span>
                    <span>Last sign-in {u.lastLoginAt ? <RelativeTime value={u.lastLoginAt} /> : 'never'}</span>
                  </div>
                  <Button size="sm" className="mt-auto w-full rounded-full" disabled={viewingAs} title={viewingAs ? 'Not available while viewing someone else’s account' : undefined} onClick={() => setOpening(u)}><LogIn className="h-3.5 w-3.5" /> Log in as {u.name.split(' ')[0]}</Button>
                </li>
              ))}
            </ul>
          )}
          {users && !visible.length && (
            <EmptyState icon={<UsersRound className="h-6 w-6" />} title={query ? 'No users match' : 'No users to show'}
              description={query ? 'Try another name or email.' : 'There are no customer accounts you can open right now.'} />
          )}
        </div>
      </div>

      <ImpersonateModal user={opening} onClose={() => setOpening(null)} asHelper />
    </div>
  );
}
