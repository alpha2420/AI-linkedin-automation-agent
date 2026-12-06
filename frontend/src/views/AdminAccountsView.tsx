import { AdminShell } from './admin/AdminShell';

// The Admin Console opens the sectioned operations console directly: command center, health,
// accounts, campaigns, leads, inbox, users, setup, settings and activity in one place, with the
// active section kept in the URL hash (#admin/<section>).
export default function AdminAccountsView({ token }: { token: string }) {
  return <AdminShell token={token} />;
}
