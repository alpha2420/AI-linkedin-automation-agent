import { AdminShell } from './admin/AdminShell';

/** Kept for existing imports: the Admin CRM is now the sectioned console in ./admin. */
export function AdminCrmView({ token }: { token: string }) {
  return <AdminShell token={token} />;
}
