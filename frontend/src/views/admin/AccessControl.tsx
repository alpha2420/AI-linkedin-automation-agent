import { useMemo, useState } from 'react';
import { Lock, LogIn, RotateCcw, Search, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { cn } from '../../lib/cn';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { Toggle } from '../../components/ui/Toggle';
import type { BlockablePage } from '../../components/layout/navConfig';
import { PAGE_ACCESS, accessSummary, toggleBlocked } from './userAccess';
import { userInitials, type DirectoryUser } from './userDirectoryModel';

type AccessPatch = { blockedPages?: string[]; canImpersonate?: boolean };

/** Saves a user's access; the server applies it to their very next request. */
export async function saveAccess(user: DirectoryUser, patch: AccessPatch): Promise<DirectoryUser> {
  const updated = await apiRequest<DirectoryUser>(`/api/admin/users/${user.id}`, { method: 'PATCH', body: patch });
  return { ...user, ...(updated || {}), ...patch };
}

/** Admin gave this user "Log in as others". */
export const isHelper = (user: DirectoryUser) => user.canImpersonate === true;

/** One shared hook: optimistic toggle, revert and toast on failure. */
function useAccessSaver(onSaved: (user: DirectoryUser) => void) {
  const [saving, setSaving] = useState<string | null>(null);
  const save = async (user: DirectoryUser, patch: AccessPatch | string[], message: string) => {
    const change: AccessPatch = Array.isArray(patch) ? { blockedPages: patch } : patch;
    onSaved({ ...user, ...change });
    setSaving(user.id);
    try {
      onSaved(await saveAccess(user, change));
      showToast(message, 'success');
    } catch (error: any) {
      onSaved(user);
      showToast(error?.message || 'Could not save access.', 'error');
    } finally {
      setSaving(null);
    }
  };
  return { saving, save };
}

/** Access control tab: every customer × every page, switch each on or off. */
export function AccessMatrix({ users, onSaved }: { users: DirectoryUser[]; onSaved: (user: DirectoryUser) => void }) {
  const [query, setQuery] = useState('');
  const { saving, save } = useAccessSaver(onSaved);
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return users.filter((u) => !u.isAdmin && (!needle || `${u.name} ${u.email}`.toLowerCase().includes(needle)));
  }, [users, query]);
  const admins = users.filter((u) => u.isAdmin).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-2xl border border-primary/15 bg-primary/[0.04] p-4 sm:flex-row sm:items-center">
        <ShieldCheck className="h-5 w-5 shrink-0 text-primary" aria-hidden />
        <p className="flex-1 text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">Choose what each user can open.</span> A page you switch off disappears from their menu and the server refuses it, even by direct link. Turn on <span className="font-semibold text-foreground">Log in as others</span> to give someone a Users page where they can sign in as customers to help them (never as an admin). Changes apply right away.
          {admins > 0 && <> Admins always have full access.</>}
        </p>
      </div>

      <label className="relative block max-w-md">
        <span className="sr-only">Search users</span>
        <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or email"
          className="h-11 w-full rounded-2xl border border-border bg-card pl-10 pr-4 text-sm text-foreground outline-none transition focus:border-primary/50 focus:ring-4 focus:ring-primary/10" />
      </label>

      <div className="overflow-x-auto rounded-2xl border border-border">
        <table className="w-full min-w-[900px] border-collapse text-sm">
          <thead className="bg-muted/40">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">User</th>
              {PAGE_ACCESS.map((p) => (
                <th key={p.id} className="px-2 py-3 text-center text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <span className="inline-flex flex-col items-center gap-1"><p.icon className="h-4 w-4" aria-hidden />{p.label}</span>
                </th>
              ))}
              <th className="border-l border-border px-3 py-3 text-center text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <span className="inline-flex flex-col items-center gap-1" title="Let this user sign in as other customers to help them"><LogIn className="h-4 w-4" aria-hidden />Log in as others</span>
              </th>
              <th className="px-4 py-3"><span className="sr-only">Reset</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((user) => {
              const summary = accessSummary(user.blockedPages);
              return (
                <tr key={user.id} className="border-t border-border transition-colors hover:bg-muted/30">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">{userInitials(user.name)}</span>
                      <div className="min-w-0">
                        <p className="max-w-[13rem] truncate font-semibold text-foreground">{user.name}{user.disabledAt && <span className="ml-1.5 text-xs font-normal text-warning">(inactive)</span>}</p>
                        <p className={cn('text-xs', summary.full ? 'text-muted-foreground' : 'font-semibold text-primary')}>{summary.label}</p>
                      </div>
                    </div>
                  </td>
                  {PAGE_ACCESS.map((p) => (
                    <td key={p.id} className="px-2 py-3 text-center">
                      {p.locked
                        ? <span title="Home is always on" className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-muted text-muted-foreground"><Lock className="h-3 w-3" aria-label="Always on" /></span>
                        : <Toggle size="sm" checked={!(user.blockedPages || []).includes(p.id)} disabled={saving === user.id}
                            label={`${p.label} for ${user.name}`}
                            onChange={(on) => void save(user, toggleBlocked(user.blockedPages, p.id as BlockablePage, on), `${p.label} ${on ? 'turned on' : 'turned off'} for ${user.name}.`)} />}
                    </td>
                  ))}
                  <td className="border-l border-border px-3 py-3 text-center">
                    <Toggle size="sm" checked={isHelper(user)} disabled={saving === user.id} label={`Let ${user.name} log in as other users`}
                      onChange={(on) => void save(user, { canImpersonate: on }, on ? `${user.name} can now log in as other users.` : `${user.name} can no longer log in as other users.`)} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!summary.full && (
                      <button type="button" disabled={saving === user.id} onClick={() => void save(user, [], `${user.name} can open every page again.`)}
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-primary transition hover:bg-primary/10 disabled:opacity-50">
                        <RotateCcw className="h-3 w-3" /> Allow all
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && <p className="p-8 text-center text-sm text-muted-foreground">{query ? 'No users match this search.' : 'No customer accounts yet.'}</p>}
      </div>
    </div>
  );
}

/** "Manage access" for one user, opened from the row menu. */
export function AccessModal({ user, onClose, onSaved }: { user: DirectoryUser | null; onClose: () => void; onSaved: (user: DirectoryUser) => void }) {
  const [current, setCurrent] = useState<DirectoryUser | null>(user);
  if (user && current?.id !== user.id) setCurrent(user);
  const { saving, save } = useAccessSaver((u) => { setCurrent(u); onSaved(u); });
  const shown = current && user ? current : null;

  return (
    <Modal open={Boolean(user)} onClose={onClose} title={shown ? `Access for ${shown.name}` : ''} size="sm">
      {shown && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">Switch off a page to hide it from {shown.name.split(' ')[0]}’s menu. The server refuses it too. Changes save right away.</p>
          <ul className="space-y-2">
            {PAGE_ACCESS.map((p) => {
              const on = p.locked || !(shown.blockedPages || []).includes(p.id);
              return (
                <li key={p.id} className={cn('flex items-center gap-3 rounded-2xl border p-3 transition-colors', on ? 'border-border' : 'border-dashed border-border bg-muted/30')}>
                  <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', on ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}><p.icon className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className={cn('text-sm font-semibold', on ? 'text-foreground' : 'text-muted-foreground')}>{p.label}</p>
                    <p className="text-xs text-muted-foreground">{p.description}</p>
                  </div>
                  {p.locked
                    ? <Lock className="h-4 w-4 text-muted-foreground" aria-label="Always on" />
                    : <Toggle checked={on} disabled={saving === shown.id} label={`${p.label} for ${shown.name}`}
                        onChange={(next) => void save(shown, toggleBlocked(shown.blockedPages, p.id as BlockablePage, next), `${p.label} ${next ? 'turned on' : 'turned off'}.`)} />}
                </li>
              );
            })}
          </ul>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Extra permission</p>
            <div className={cn('flex items-center gap-3 rounded-2xl border p-3 transition-colors', isHelper(shown) ? 'border-info/30 bg-info/5' : 'border-border')}>
              <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', isHelper(shown) ? 'bg-info/15 text-info' : 'bg-muted text-muted-foreground')}><LogIn className="h-4 w-4" /></span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground">Log in as other users</p>
                <p className="text-xs text-muted-foreground">{shown.name.split(' ')[0]} gets a Users page and can sign in as customers to help them. Never admins or other helpers. Every sign-in is logged.</p>
              </div>
              <Toggle checked={isHelper(shown)} disabled={saving === shown.id} label={`Let ${shown.name} log in as other users`}
                onChange={(on) => void save(shown, { canImpersonate: on }, on ? 'Log in as others turned on.' : 'Log in as others turned off.')} />
            </div>
          </div>
          <div className="flex justify-between gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={!(shown.blockedPages || []).length || saving === shown.id}
              onClick={() => void save(shown, [], 'Every page is on again.')}><RotateCcw className="h-3.5 w-3.5" /> Allow all pages</Button>
            <Button type="button" size="sm" onClick={onClose}>Done</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
