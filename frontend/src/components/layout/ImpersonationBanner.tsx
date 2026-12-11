import { useState } from 'react';
import { Eye, LogOut } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';

/** Ends "log in as user" and reloads into the Users page the session was started from. */
export async function returnToAdmin(toHelperPage = false): Promise<boolean> {
  try {
    await apiRequest('/api/auth/stop-impersonation', { method: 'POST', auth: false });
    window.location.hash = toHelperPage ? '#team' : '#admin/users';
    window.location.reload();
    return true;
  } catch (error: any) {
    showToast(error?.message || 'Your admin session has ended. Please sign in again.', 'error');
    return false;
  }
}

export function ImpersonationBanner({ user, admin }: {
  user: { name?: string; email?: string } | null;
  admin: { name?: string; email?: string; isAdmin?: boolean };
}) {
  const helper = admin.isAdmin === false;
  const [busy, setBusy] = useState(false);
  return (
    <div role="status" className="z-50 flex shrink-0 flex-wrap items-center justify-between gap-2 bg-primary px-4 py-2 text-sm text-primary-foreground shadow-sm">
      <p className="flex min-w-0 items-center gap-2">
        <Eye aria-hidden className="h-4 w-4 shrink-0" />
        <span className="truncate">
          You’re viewing as <strong>{user?.name || user?.email}</strong>
          {user?.email && user?.name ? <span className="opacity-80"> ({user.email})</span> : null}
          <span className="hidden opacity-80 sm:inline"> · changes are real · signed in by {admin.email || admin.name}</span>
        </span>
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={async () => { setBusy(true); if (!await returnToAdmin(helper)) setBusy(false); }}
        className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1 text-xs font-semibold text-primary transition hover:bg-white/90 disabled:opacity-60"
      >
        <LogOut aria-hidden className="h-3.5 w-3.5" /> {busy ? 'Returning…' : helper ? 'Back to my account' : 'Return to admin'}
      </button>
    </div>
  );
}
