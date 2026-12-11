import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowDownUp, CheckCircle2, Copy, FileText, KeyRound, Link2, LogIn, Megaphone, MoreHorizontal, Pencil,
  RefreshCw, Search, ShieldCheck, Trash2, UserCheck, UserPlus, UserX, Users, UsersRound
} from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { EmptyState } from '../../components/ui/EmptyState';
import { cn } from '../../lib/cn';
import { inputClass } from './format';
import { allTimeZones, filterTimeZones } from './userTimezones';
import { InlineError, RelativeTime, SkeletonRows } from './ui';
import { Tabs } from '../../components/ui/Tabs';
import { AccessMatrix, AccessModal, isHelper } from './AccessControl';
import { accessSummary } from './userAccess';
import { UserDetailDrawer } from './UserDetailDrawer';
import {
  type DirectoryUser, type StatusFilter, type SortKey,
  filterUsers, sortUsers, statusOf, userInitials, directoryTotals
} from './userDirectoryModel';

type Action = 'deactivate' | 'reactivate' | 'reset-password' | 'delete';
const SEARCH_DEBOUNCE_MS = 300;

const actionTitle = (action: Action) => action === 'delete' ? 'Permanently delete' : action === 'reset-password' ? 'Reset password for' : action === 'deactivate' ? 'Deactivate' : 'Reactivate';
const actionCopy: Record<Action, string> = {
  delete: 'This removes the active database records and customer files. Existing backups and diagnostic snapshots follow the server retention policy.',
  deactivate: 'Close this user’s live browsers first. Campaigns and chat automation will pause, and all sessions will be revoked.',
  'reset-password': 'Existing sessions will be revoked. The new generated password is displayed once.',
  reactivate: 'The user can sign in again. Automation remains paused.'
};

const STATUS_TABS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'active', label: 'Active' }, { id: 'inactive', label: 'Inactive' }, { id: 'admin', label: 'Admins' }
];
const SORTS: { id: SortKey; label: string }[] = [
  { id: 'newest', label: 'Newest first' }, { id: 'name', label: 'Name A–Z' },
  { id: 'lastLogin', label: 'Last sign-in' }, { id: 'activity', label: 'Most created' }
];

function EditUserModal({ user, onClose, onSaved }: { user: DirectoryUser | null; onClose: () => void; onSaved: (user: DirectoryUser) => void }) {
  const zones = useMemo(() => allTimeZones(), []);
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('');
  const [zoneQuery, setZoneQuery] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!user) return;
    setName(user.name); setTimezone(user.timezone || ''); setZoneQuery(''); setError('');
  }, [user]);

  const visibleZones = useMemo(() => filterTimeZones(zones, zoneQuery, timezone || undefined), [zones, zoneQuery, timezone]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user) return;
    setSaving(true); setError('');
    try {
      const body: { name?: string; timezone?: string } = {};
      if (name.trim() !== user.name) body.name = name.trim();
      if (timezone && timezone !== (user.timezone || '')) body.timezone = timezone;
      if (!Object.keys(body).length) { onClose(); return; }
      const updated = await apiRequest<DirectoryUser>(`/api/admin/users/${user.id}`, { method: 'PATCH', body });
      showToast(`Saved ${updated?.name || name.trim()}.`, 'success');
      onSaved({ ...user, ...body, ...(updated || {}) });
    } catch (cause: any) { setError(cause.message || 'Could not save this user.'); }
    finally { setSaving(false); }
  };

  return (
    <Modal open={Boolean(user)} onClose={onClose} title={user ? `Edit ${user.email}` : ''} size="sm">
      <form onSubmit={submit} className="space-y-4">
        <label className="block text-sm font-medium text-foreground">Name
          <input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} className={cn(inputClass, 'mt-1 w-full')} />
        </label>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-foreground">Timezone</legend>
          <label className="relative block">
            <span className="sr-only">Search timezones</span>
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input value={zoneQuery} onChange={(event) => setZoneQuery(event.target.value)} placeholder="Search, e.g. Kolkata or New York" className={cn(inputClass, 'w-full pl-8')} />
          </label>
          <select aria-label="Timezone" size={6} value={timezone} onChange={(event) => setTimezone(event.target.value)} className="w-full rounded-lg border border-border bg-background p-1 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
            {visibleZones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}
          </select>
          <p className="text-xs text-muted-foreground">{timezone ? `Selected: ${timezone.replaceAll('_', ' ')}` : 'No timezone set yet.'}</p>
        </fieldset>
        {error && <p role="alert" className="rounded-lg bg-danger/10 p-3 text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" size="sm" loading={saving}>Save changes</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Opens the chosen customer's account in this browser ("log in as user"). */
export function ImpersonateModal({ user, onClose, asHelper = false }: {
  user: { id: string; name: string; email: string } | null;
  onClose: () => void;
  /** Started from the helper Users page (/api/team) instead of the Admin Console. */
  asHelper?: boolean;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (user) setReason(''); }, [user]);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user) return;
    setBusy(true);
    try {
      await apiRequest(asHelper ? `/api/team/users/${user.id}/impersonate` : `/api/admin/users/${user.id}/impersonate`, { method: 'POST', body: { reason } });
      // A full reload makes every view, poller and socket start fresh as the customer.
      window.location.hash = '';
      window.location.reload();
    } catch (error: any) {
      showToast(error.message || 'Could not sign in as this user.', 'error');
      setBusy(false);
    }
  };

  return (
    <Modal open={Boolean(user)} onClose={onClose} title={user ? `Log in as ${user.name}` : ''} size="sm">
      {user && (
        <form onSubmit={start} className="space-y-4">
          <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm leading-6 text-foreground">
            <p>You’ll see the app exactly as <strong>{user.email}</strong> does: their campaigns, inbox, content and settings.</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
              <li>Anything you change happens on their account for real.</li>
              <li>A green bar stays at the top with a <strong>{asHelper ? 'Back to my account' : 'Return to admin'}</strong> button.</li>
              <li>The session ends by itself after 1 hour, and it’s recorded in Activity.</li>
            </ul>
          </div>
          <label className="block text-sm font-medium text-foreground">Reason <span className="font-normal text-muted-foreground">(optional, saved in the activity log)</span>
            <input maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Helping set up their first campaign" className={cn(inputClass, 'mt-1 w-full')} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" loading={busy}><LogIn className="h-3.5 w-3.5" /> Log in as {user.name.split(' ')[0]}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

type MenuEntry = { label: string; icon: React.ReactNode; onClick: () => void; danger?: boolean };

function RowMenu({ user, entries }: { user: DirectoryUser; entries: MenuEntry[] }) {
  const [pos, setPos] = useState<{ top: number; right: number; up: boolean } | null>(null);
  const open = Boolean(pos);
  const setOpen = (next: boolean) => {
    if (!next) { setPos(null); return; }
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const up = window.innerHeight - rect.bottom < 280;
    setPos({ top: up ? rect.top - 8 : rect.bottom + 8, right: window.innerWidth - rect.right, up });
  };
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setPos(null); };
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape') setPos(null); };
    const away = () => setPos(null);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => {
      document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc);
      window.removeEventListener('scroll', away, true); window.removeEventListener('resize', away);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={`More actions for ${user.email}`} aria-expanded={open} onClick={(event) => { event.stopPropagation(); setOpen(!open); }}
        className={cn('flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted-foreground transition hover:border-primary/40 hover:text-primary', open && 'border-primary/40 bg-primary/5 text-primary')}>
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && (
        <div role="menu" onClick={(event) => event.stopPropagation()} style={{ top: pos!.top, right: pos!.right }}
          className={cn('fixed z-50 w-56 overflow-hidden rounded-2xl border border-border bg-card p-1.5 shadow-xl', pos!.up && '-translate-y-full')}>
          {entries.map((entry, index) => (
            <div key={entry.label}>
              {entry.danger && index > 0 && <div className="my-1 h-px bg-border" />}
              <button role="menuitem" type="button" onClick={() => { setOpen(false); entry.onClick(); }}
                className={cn('flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors',
                  entry.danger ? 'text-danger hover:bg-danger/10' : 'text-foreground hover:bg-muted')}>
                <span className={cn('[&>svg]:h-4 [&>svg]:w-4', entry.danger ? 'text-danger' : 'text-muted-foreground')}>{entry.icon}</span>{entry.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const STAT_TILES = [
  { key: 'users', label: 'Total users', icon: UsersRound, tone: 'bg-primary/10 text-primary' },
  { key: 'active', label: 'Active', icon: UserCheck, tone: 'bg-success/10 text-success' },
  { key: 'accounts', label: 'LinkedIn accounts', icon: Link2, tone: 'bg-info/10 text-info' },
  { key: 'campaigns', label: 'Campaigns', icon: Megaphone, tone: 'bg-warning/10 text-warning' },
] as const;

function UsageChip({ icon: Icon, value, label }: { icon: typeof Link2; value: number; label: string }) {
  return (
    <span title={`${value.toLocaleString()} ${label}`} className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs tabular-nums', value ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground/70')}>
      <Icon className="h-3 w-3" aria-hidden />{value.toLocaleString()}<span className="sr-only"> {label}</span>
    </span>
  );
}

function TabCount({ value, title }: { value: number; title?: string }) {
  return <span title={title} className="ml-1 rounded-full bg-current/15 px-1.5 py-px text-[11px] font-bold tabular-nums leading-4"><span className="opacity-90">{value}</span></span>;
}

const inputRound = 'h-11 w-full rounded-2xl border border-border bg-card px-4 text-sm text-foreground outline-none transition focus:border-primary/50 focus:ring-4 focus:ring-primary/10';

export function UserDirectory({ onChanged, onOpenAccount, initialQuery, focusUserId }: {
  onChanged: () => void;
  onOpenAccount: (accountId: string) => void;
  /** Prefills the search box (e.g. from the command palette). Changing it re-applies. */
  initialQuery?: { value: string; nonce: number };
  focusUserId?: string;
}) {
  const [tab, setTab] = useState<'directory' | 'access'>('directory');
  const [users, setUsers] = useState<DirectoryUser[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortKey>('newest');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [impersonating, setImpersonating] = useState<DirectoryUser | null>(null);
  const [accessFor, setAccessFor] = useState<DirectoryUser | null>(null);
  const [pending, setPending] = useState<{ user: DirectoryUser; action: Action } | null>(null);
  const [editing, setEditing] = useState<DirectoryUser | null>(null);
  const [adminPassword, setAdminPassword] = useState('');
  const [confirmEmail, setConfirmEmail] = useState('');
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createEmail, setCreateEmail] = useState('');
  const [createAdminPassword, setCreateAdminPassword] = useState('');
  const [createdPassword, setCreatedPassword] = useState('');
  const requestId = useRef(0);

  const load = useCallback(async (q: string = query) => {
    const current = ++requestId.current;
    setLoading(true);
    try {
      const rows = await apiRequest<DirectoryUser[]>(`/api/admin/users${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
      if (current !== requestId.current) return;
      setUsers(rows); setLoadError('');
    } catch (error: any) {
      if (current === requestId.current) setLoadError(error.message || 'Could not load users.');
    } finally { if (current === requestId.current) setLoading(false); }
  }, [query]);

  useEffect(() => { void load(''); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    const timer = window.setTimeout(() => void load(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (initialQuery) { setQuery(initialQuery.value); setTab('directory'); } }, [initialQuery]);
  useEffect(() => { if (focusUserId) setSelectedId(focusUserId); }, [focusUserId]);

  const visible = useMemo(() => sortUsers(filterUsers(users || [], query, status), sort), [users, query, status, sort]);
  const totals = useMemo(() => directoryTotals(users || []), [users]);
  const selected = useMemo(() => users?.find((u) => u.id === selectedId) || null, [users, selectedId]);
  const restricted = useMemo(() => (users || []).filter((u) => !u.isAdmin && (u.blockedPages || []).length).length, [users]);

  const patchRow = (updated: DirectoryUser) => setUsers((rows) => rows?.map((row) => row.id === updated.id ? { ...row, ...updated } : row) || null);

  const begin = (user: DirectoryUser, action: Action) => {
    setPending({ user, action }); setAdminPassword(''); setConfirmEmail('');
    setBackupConfirmed(false); setTemporaryPassword('');
  };
  const closePending = () => { setPending(null); setAdminPassword(''); setTemporaryPassword(''); };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pending) return;
    const { user, action } = pending;
    setBusy(true);
    try {
      // The server only deletes an inactive account, so an active one is deactivated first:
      // that stops its automation and signs it out before the data goes.
      if (action === 'delete' && !user.disabledAt) {
        await apiRequest(`/api/admin/users/${user.id}/deactivate`, { method: 'POST', body: { adminPassword } });
      }
      const result = await apiRequest<{ success?: boolean; temporaryPassword?: string; cleanupPending?: boolean }>(
        `/api/admin/users/${user.id}${action === 'delete' ? '' : `/${action}`}`,
        { method: action === 'delete' ? 'DELETE' : 'POST', body: { adminPassword, confirmEmail, backupConfirmed } }
      );
      setAdminPassword('');
      if (result.temporaryPassword) {
        setTemporaryPassword(result.temporaryPassword);
        showToast('New password created. Copy it now; it will not be shown again.', 'success');
      } else {
        setPending(null);
        if (action === 'delete') setSelectedId(null);
        showToast(action === 'delete'
          ? (result.cleanupPending ? `${user.name} deleted. Some files need manual cleanup; check the server logs.` : `${user.name} was deleted permanently.`)
          : `${user.name} ${action === 'deactivate' ? 'deactivated' : 'reactivated'}.`, 'success');
      }
      await load(); onChanged();
    } catch (error: any) {
      showToast(error.message || 'User action failed.', 'error');
      if (action === 'delete' && !user.disabledAt) await load();
    }
    finally { setBusy(false); }
  };

  const createUser = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try {
      const result = await apiRequest<{ user: { id: string }; temporaryPassword: string }>('/api/admin/users', {
        method: 'POST', body: { name: createName, email: createEmail, adminPassword: createAdminPassword }
      });
      setCreatedPassword(result.temporaryPassword); setCreateAdminPassword('');
      await load(); onChanged();
      showToast('User created. Copy the password now.', 'success');
    } catch (error: any) { showToast(error.message || 'Could not create the user.', 'error'); }
    finally { setBusy(false); }
  };
  const closeCreate = () => { setCreating(false); setCreatedPassword(''); setCreateName(''); setCreateEmail(''); setCreateAdminPassword(''); };
  const copy = (text: string) => { void navigator.clipboard?.writeText(text).then(() => showToast('Copied.', 'success')); };

  const menuFor = (user: DirectoryUser): MenuEntry[] => [
    { label: 'Edit profile', icon: <Pencil />, onClick: () => setEditing(user) },
    { label: 'Manage access', icon: <ShieldCheck />, onClick: () => setAccessFor(user) },
    { label: 'Reset password', icon: <KeyRound />, onClick: () => begin(user, 'reset-password') },
    user.disabledAt
      ? { label: 'Reactivate', icon: <UserCheck />, onClick: () => begin(user, 'reactivate') }
      : { label: 'Deactivate', icon: <UserX />, onClick: () => begin(user, 'deactivate') },
    { label: 'Delete permanently', icon: <Trash2 />, onClick: () => begin(user, 'delete'), danger: true },
  ];

  const th = 'px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground';
  const td = 'px-4 py-3.5 align-middle text-sm';
  const deleting = pending?.action === 'delete';

  return <section className="space-y-5">
    <div className="relative overflow-hidden rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-primary/10 blur-3xl" />
      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[hsl(173_80%_38%)] to-[hsl(178_80%_20%)] text-white shadow-lg shadow-primary/20">
          <UsersRound className="h-6 w-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-bold tracking-tight text-foreground">Users</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Add people, see what they use, sign in as them to help, and choose which pages each one can open.</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void load()} aria-label="Refresh users" title="Refresh"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-border text-muted-foreground transition hover:border-primary/40 hover:text-primary">
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </button>
          <Button onClick={() => { setCreating(true); setCreatedPassword(''); }} className="rounded-full"><UserPlus className="h-4 w-4" /> Add user</Button>
        </div>
      </div>

      <div className="relative mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {STAT_TILES.map((tile) => (
          <div key={tile.key} className="flex items-center gap-3 rounded-2xl border border-border bg-background/60 p-3.5">
            <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', tile.tone)}><tile.icon className="h-5 w-5" /></span>
            <div className="min-w-0">
              <p className="text-2xl font-bold leading-none tabular-nums text-foreground">{totals[tile.key].toLocaleString()}</p>
              <p className="mt-1 truncate text-xs text-muted-foreground">{tile.label}</p>
            </div>
          </div>
        ))}
      </div>
    </div>

    <Tabs value={tab} onChange={(v) => setTab(v as 'directory' | 'access')} items={[
      { value: 'directory', label: 'All users', icon: <UsersRound className="h-4 w-4" />, badge: users ? <TabCount value={users.length} /> : undefined },
      { value: 'access', label: 'Access control', icon: <ShieldCheck className="h-4 w-4" />, badge: restricted ? <TabCount value={restricted} title={`${restricted} with limited access`} /> : undefined },
    ]} />

    <div className="rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-5">
      {loadError && <InlineError title="Could not load users" message={loadError} onRetry={() => void load()} retrying={loading} />}
      {!users && !loadError && <SkeletonRows rows={4} label="Loading users" />}

      {users && tab === 'access' && <AccessMatrix users={users} onSaved={patchRow} />}

      {users && tab === 'directory' && <>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <label className="relative flex-1">
            <span className="sr-only">Search users</span>
            <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name or email" className={cn(inputRound, 'pl-10')} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Filter by status" className="inline-flex rounded-full border border-border bg-muted/40 p-1">
              {STATUS_TABS.map((s) => (
                <button key={s.id} role="tab" type="button" aria-selected={status === s.id} onClick={() => setStatus(s.id)}
                  className={cn('rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors', status === s.id ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                  {s.label}
                </button>
              ))}
            </div>
            <label className="relative inline-flex items-center">
              <ArrowDownUp aria-hidden className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-muted-foreground" />
              <select aria-label="Sort users" value={sort} onChange={(event) => setSort(event.target.value as SortKey)}
                className="h-9 rounded-full border border-border bg-card pl-8 pr-3 text-xs font-medium text-foreground outline-none focus-visible:ring-4 focus-visible:ring-primary/10">
                {SORTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </div>
        </div>

        {visible.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-2xl border border-border">
            <table className="w-full min-w-[760px] border-collapse">
              <thead className="bg-muted/40">
                <tr>
                  <th className={th}>User</th>
                  <th className={th}>Status</th>
                  <th className={th}>Access</th>
                  <th className={th}>Usage</th>
                  <th className={th}>Last sign-in</th>
                  <th className={cn(th, 'text-right')}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {visible.map((user) => {
                  const st = statusOf(user);
                  const access = accessSummary(user.blockedPages);
                  return (
                    <tr key={user.id} id={`admin-user-${user.id}`} onClick={() => setSelectedId(user.id)}
                      className={cn('cursor-pointer border-t border-border transition-colors hover:bg-primary/[0.04]', selectedId === user.id && 'bg-primary/[0.06]')}>
                      <td className={td}>
                        <div className="flex items-center gap-3">
                          <span aria-hidden className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                            user.isAdmin ? 'bg-info/10 text-info' : user.disabledAt ? 'bg-muted text-muted-foreground' : 'bg-gradient-to-br from-[hsl(173_80%_38%)] to-[hsl(178_80%_20%)] text-white')}>{userInitials(user.name)}</span>
                          <div className="min-w-0">
                            <button type="button" onClick={(event) => { event.stopPropagation(); setSelectedId(user.id); }} className="block max-w-[15rem] truncate text-left font-semibold text-foreground hover:text-primary">{user.name}</button>
                            <p className="max-w-[15rem] truncate text-xs text-muted-foreground">{user.email}</p>
                          </div>
                        </div>
                      </td>
                      <td className={td}>
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge status={st.tone}>{st.label}</Badge>
                          {user.passwordResetRequestedAt && !user.isAdmin && (
                            <button type="button" onClick={(event) => { event.stopPropagation(); begin(user, 'reset-password'); }}
                              title="This user asked for a new password. Click to reset it."
                              className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-semibold text-warning transition hover:bg-warning/25">
                              <KeyRound className="h-3 w-3" />Reset requested
                            </button>
                          )}
                          {isHelper(user) && <span title="Can log in as other users" className="inline-flex items-center gap-1 rounded-full bg-info/10 px-2 py-0.5 text-[11px] font-semibold text-info"><LogIn className="h-3 w-3" />Helper</span>}
                        </div>
                      </td>
                      <td className={td}>
                        {user.isAdmin
                          ? <span className="text-xs font-medium text-muted-foreground">Full access</span>
                          : <button type="button" onClick={(event) => { event.stopPropagation(); setAccessFor(user); }}
                              className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold transition',
                                access.full ? 'border-border text-muted-foreground hover:border-primary/40 hover:text-primary' : 'border-primary/30 bg-primary/5 text-primary hover:bg-primary/10')}>
                              <ShieldCheck className="h-3 w-3" />{access.label}
                            </button>}
                      </td>
                      <td className={td}>
                        <div className="flex flex-wrap gap-1">
                          <UsageChip icon={Link2} value={user.accounts} label="LinkedIn accounts" />
                          <UsageChip icon={Megaphone} value={user.campaigns} label="campaigns" />
                          <UsageChip icon={Users} value={user.prospects ?? 0} label="prospects" />
                          <UsageChip icon={FileText} value={user.posts ?? 0} label="posts" />
                        </div>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap')}>
                        <p className="text-foreground">{user.lastLoginAt ? <RelativeTime value={user.lastLoginAt} /> : <span className="text-muted-foreground">Never</span>}</p>
                        <p className="text-xs text-muted-foreground">Joined <RelativeTime value={user.createdAt} /></p>
                      </td>
                      <td className={cn(td, 'text-right')} onClick={(event) => event.stopPropagation()}>
                        {!user.isAdmin && (
                          <div className="flex items-center justify-end gap-2">
                            <Button size="sm" variant="secondary" className="rounded-full" disabled={Boolean(user.disabledAt)} title={user.disabledAt ? 'Reactivate this user first' : undefined}
                              onClick={() => setImpersonating(user)} aria-label={`Log in as ${user.email}`}>
                              <LogIn className="h-3.5 w-3.5" /> Log in as
                            </Button>
                            <RowMenu user={user} entries={menuFor(user)} />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!visible.length && (query || status !== 'all'
          ? <EmptyState title="No users match" description="Try another name or email, or clear the filters." action={<Button size="sm" variant="secondary" onClick={() => { setQuery(''); setStatus('all'); }}>Clear filters</Button>} />
          : <EmptyState title="No users yet" description="Add the first user to give them a workspace." action={<Button size="sm" onClick={() => setCreating(true)}>Add user</Button>} />)}
        <p className="mt-3 text-xs text-muted-foreground">Showing {visible.length.toLocaleString()} of {users.length.toLocaleString()} users. Click a user to see everything they created. Admin accounts can’t be changed here.</p>
      </>}
    </div>

    <UserDetailDrawer
      user={selected}
      onClose={() => setSelectedId(null)}
      onOpenAccount={onOpenAccount}
      onImpersonate={(user) => setImpersonating(user)}
      onEdit={(user) => setEditing(user)}
      onAction={(user, action) => begin(user, action)}
      onManageAccess={(user) => setAccessFor(user)}
    />

    <ImpersonateModal user={impersonating} onClose={() => setImpersonating(null)} />
    <AccessModal user={accessFor} onClose={() => setAccessFor(null)} onSaved={patchRow} />

    <EditUserModal user={editing} onClose={() => setEditing(null)} onSaved={(updated) => { setEditing(null); patchRow(updated); onChanged(); }} />

    <Modal open={creating} onClose={closeCreate} title={createdPassword ? 'User created' : 'Add a user'} size="sm">
      {createdPassword ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-2xl border border-success/30 bg-success/5 p-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" />
            <p className="text-sm text-foreground"><strong>{createName}</strong> can sign in now with <strong>{createEmail}</strong> and the password below. It’s shown only once, so copy it and share it privately.</p>
          </div>
          <div className="flex items-center gap-2 rounded-2xl bg-muted p-2 pl-4">
            <code className="flex-1 select-all break-all text-sm font-semibold">{createdPassword}</code>
            <Button type="button" size="sm" variant="secondary" className="rounded-full" onClick={() => copy(createdPassword)}><Copy className="h-3.5 w-3.5" /> Copy</Button>
          </div>
          <div className="flex justify-end"><Button type="button" className="rounded-full" onClick={closeCreate}>Done</Button></div>
        </div>
      ) : (
        <form onSubmit={createUser} className="space-y-4">
          <p className="text-sm text-muted-foreground">We create a strong password for them. They can change it after signing in. Every page is on by default; you can limit it later in Access control.</p>
          <label className="block text-sm font-medium text-foreground">Full name<input required maxLength={120} value={createName} onChange={e => setCreateName(e.target.value)} placeholder="e.g. Priya Sharma" className={cn(inputRound, 'mt-1.5')} /></label>
          <label className="block text-sm font-medium text-foreground">Email<input required type="email" value={createEmail} onChange={e => setCreateEmail(e.target.value)} placeholder="name@company.com" className={cn(inputRound, 'mt-1.5')} /></label>
          <label className="block text-sm font-medium text-foreground">Your admin password<input required type="password" autoComplete="current-password" value={createAdminPassword} onChange={e => setCreateAdminPassword(e.target.value)} className={cn(inputRound, 'mt-1.5')} />
            <span className="mt-1 block text-xs font-normal text-muted-foreground">Confirms it’s really you.</span></label>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" className="rounded-full" onClick={closeCreate}>Cancel</Button><Button type="submit" className="rounded-full" loading={busy}><UserPlus className="h-4 w-4" /> Create user</Button></div>
        </form>
      )}
    </Modal>

    <Modal open={Boolean(pending)} onClose={closePending} title={pending ? `${actionTitle(pending.action)} ${pending.user.name}` : ''} size="sm">
      {pending && <>
        {deleting ? (
          <div className="flex items-start gap-3 rounded-2xl border border-danger/30 bg-danger/5 p-4">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-danger" />
            <div className="space-y-1.5 text-sm text-foreground">
              <p><strong>This can’t be undone.</strong> {pending.user.email} and everything they created (LinkedIn accounts, campaigns, prospects, posts, messages and files) will be removed.</p>
              {!pending.user.disabledAt && <p className="text-muted-foreground">They’re active, so we deactivate them first: automation stops and they’re signed out. Close their live browsers before you continue.</p>}
            </div>
          </div>
        ) : <p className="text-sm text-muted-foreground">{actionCopy[pending.action]}</p>}
        {!temporaryPassword ? (
          <form onSubmit={submit} className="mt-4 space-y-4">
            {deleting && <>
              <label className="block text-sm font-medium text-foreground">Type <span className="font-mono text-danger">{pending.user.email}</span> to confirm
                <input required autoComplete="off" value={confirmEmail} onChange={e => setConfirmEmail(e.target.value)} className={cn(inputRound, 'mt-1.5')} /></label>
              <label className="flex items-center gap-2.5 rounded-2xl border border-border p-3 text-sm text-foreground"><input type="checkbox" required checked={backupConfirmed} onChange={e => setBackupConfirmed(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--danger))]" /> I have a recent backup of the database and files.</label>
            </>}
            <label className="block text-sm font-medium text-foreground">Your admin password<input type="password" autoComplete="current-password" required value={adminPassword} onChange={e => setAdminPassword(e.target.value)} className={cn(inputRound, 'mt-1.5')} /></label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" className="rounded-full" onClick={closePending}>Cancel</Button>
              <Button type="submit" className="rounded-full" variant={deleting || pending.action === 'deactivate' ? 'destructive' : 'primary'} loading={busy}
                disabled={deleting && (confirmEmail.trim().toLowerCase() !== pending.user.email.toLowerCase() || !backupConfirmed)}>
                {deleting ? <><Trash2 className="h-4 w-4" /> Delete forever</> : pending.action === 'reset-password' ? 'Reset password' : pending.action === 'deactivate' ? 'Deactivate' : 'Reactivate'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-4 space-y-3">
            <p className="text-sm font-semibold text-foreground">New password, shown once</p>
            <div className="flex items-center gap-2 rounded-2xl bg-muted p-2 pl-4">
              <code className="flex-1 select-all break-all text-sm font-semibold">{temporaryPassword}</code>
              <Button type="button" size="sm" variant="secondary" className="rounded-full" onClick={() => copy(temporaryPassword)}><Copy className="h-3.5 w-3.5" /> Copy</Button>
            </div>
            <div className="flex justify-end"><Button type="button" className="rounded-full" onClick={closePending}>Done</Button></div>
          </div>
        )}
      </>}
    </Modal>
  </section>;
}
