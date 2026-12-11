import { useEffect, useState } from 'react';
import { Check, KeyRound, LogOut, Mail, Pencil, ShieldCheck, UserRound, X } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';

export interface AccountUser { name?: string; email?: string; isAdmin?: boolean; canImpersonate?: boolean; impersonatedBy?: unknown }

export const roleOf = (user: AccountUser | null | undefined) =>
  user?.isAdmin ? 'Admin' : user?.canImpersonate ? 'Helper' : 'Member';

const field = 'h-11 w-full rounded-2xl border border-border bg-card px-4 text-sm text-foreground outline-none transition focus:border-primary/50 focus:ring-4 focus:ring-primary/10';

/** "Your account": full name and email, rename yourself, change your password. */
export function AccountPanel({ open, user, onClose, onNameChanged, onSignedOut }: {
  open: boolean;
  user: AccountUser | null;
  onClose: () => void;
  onNameChanged: (name: string) => void;
  /** A password change signs every session out, this one included. */
  onSignedOut: () => void;
}) {
  const viewing = Boolean(user?.impersonatedBy);
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setEditingName(false); setName(user?.name || ''); setShowPassword(false);
    setCurrent(''); setNext(''); setConfirm(''); setError('');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveName = async (event: React.FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean || clean === user?.name) { setEditingName(false); return; }
    setSavingName(true);
    try {
      const saved = await apiRequest<{ name: string }>('/api/auth/profile', { method: 'PATCH', body: { name: clean } });
      onNameChanged(saved?.name || clean);
      setEditingName(false);
      showToast('Name saved.', 'success');
    } catch (cause: any) { showToast(cause?.message || 'Could not save your name.', 'error'); }
    finally { setSavingName(false); }
  };

  const mismatch = confirm.length > 0 && next !== confirm;
  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (next.length < 12) { setError('Use at least 12 characters for the new password.'); return; }
    if (next !== confirm) { setError('The new passwords don’t match.'); return; }
    setSavingPassword(true);
    try {
      await apiRequest('/api/auth/password-reset', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      showToast('Password changed. Sign in again with your new password.', 'success');
      onClose();
      onSignedOut();
    } catch (cause: any) { setError(cause?.message || 'Could not change your password.'); }
    finally { setSavingPassword(false); }
  };

  const initial = (user?.name || user?.email || 'U').charAt(0).toUpperCase();

  return (
    <Modal open={open} onClose={onClose} title="Your account" size="sm">
      <div className="space-y-5">
        <div className="flex items-center gap-4 rounded-2xl border border-border bg-gradient-to-br from-primary/[0.06] to-transparent p-4">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[hsl(173_80%_38%)] to-[hsl(178_80%_20%)] font-outfit text-xl font-bold text-white shadow-lg shadow-primary/20">{initial}</span>
          <div className="min-w-0">
            <p className="break-words text-base font-bold text-foreground">{user?.name || 'User'}</p>
            <p className="break-all text-sm text-muted-foreground">{user?.email}</p>
            <span className={cn('mt-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold',
              user?.isAdmin ? 'bg-info/10 text-info' : user?.canImpersonate ? 'bg-highlight-soft text-primary' : 'bg-muted text-muted-foreground')}>
              <ShieldCheck className="h-3 w-3" />{roleOf(user)}
            </span>
          </div>
        </div>

        <section className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Profile</p>
          <div className="divide-y divide-border rounded-2xl border border-border">
            <div className="flex items-center gap-3 p-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><UserRound className="h-4 w-4" /></span>
              {editingName ? (
                <form onSubmit={saveName} className="flex flex-1 items-center gap-2">
                  <input autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} aria-label="Full name" className={cn(field, 'h-9 rounded-xl')} />
                  <button type="submit" disabled={savingName} aria-label="Save name" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition hover:opacity-90 disabled:opacity-50"><Check className="h-4 w-4" /></button>
                  <button type="button" onClick={() => { setEditingName(false); setName(user?.name || ''); }} aria-label="Cancel" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
                </form>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-muted-foreground">Full name</p>
                    <p className="truncate text-sm font-semibold text-foreground">{user?.name || 'Not set'}</p>
                  </div>
                  <button type="button" onClick={() => setEditingName(true)} className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-foreground transition hover:border-primary/40 hover:text-primary"><Pencil className="h-3 w-3" /> Change</button>
                </>
              )}
            </div>
            <div className="flex items-center gap-3 p-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Mail className="h-4 w-4" /></span>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">Email (sign-in ID)</p>
                <p className="select-all break-all text-sm font-semibold text-foreground">{user?.email}</p>
              </div>
            </div>
          </div>
        </section>

        <section className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Password</p>
          {viewing ? (
            <p className="rounded-2xl border border-dashed border-border p-3 text-sm text-muted-foreground">You’re viewing someone else’s account, so the password can’t be changed here.</p>
          ) : !showPassword ? (
            <button type="button" onClick={() => setShowPassword(true)}
              className="flex w-full items-center gap-3 rounded-2xl border border-border p-3 text-left transition hover:border-primary/40">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><KeyRound className="h-4 w-4" /></span>
              <span className="flex-1">
                <span className="block text-sm font-semibold text-foreground">Change password</span>
                <span className="block text-xs text-muted-foreground">You’ll be signed out everywhere and sign in again with the new one.</span>
              </span>
            </button>
          ) : (
            <form onSubmit={savePassword} className="space-y-3 rounded-2xl border border-border p-4">
              <label className="block text-sm font-medium text-foreground">Current password
                <input required type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={cn(field, 'mt-1.5')} /></label>
              <label className="block text-sm font-medium text-foreground">New password
                <input required type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} className={cn(field, 'mt-1.5')} />
                <span className="mt-1 block text-xs font-normal text-muted-foreground">At least 12 characters.</span></label>
              <label className="block text-sm font-medium text-foreground">Confirm new password
                <input required type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={cn(field, 'mt-1.5', mismatch && 'border-danger/60')} />
                {mismatch && <span className="mt-1 block text-xs font-normal text-danger">Doesn’t match yet.</span>}</label>
              <p className="text-xs text-muted-foreground">Forgot your current password? Sign out and use <strong>Forgot password?</strong> on the sign-in page, or ask your admin.</p>
              {error && <p role="alert" className="rounded-xl bg-danger/10 p-3 text-sm text-danger">{error}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" className="rounded-full" onClick={() => setShowPassword(false)}>Cancel</Button>
                <Button type="submit" className="rounded-full" loading={savingPassword}><KeyRound className="h-4 w-4" /> Change password</Button>
              </div>
            </form>
          )}
        </section>

        <div className="flex justify-between border-t border-border pt-4">
          <Button type="button" variant="ghost" className="rounded-full text-danger hover:bg-danger/10" onClick={() => { onClose(); onSignedOut(); }}><LogOut className="h-4 w-4" /> Sign out</Button>
          <Button type="button" className="rounded-full" onClick={onClose}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}
