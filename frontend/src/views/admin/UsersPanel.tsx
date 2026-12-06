import { useMemo } from 'react';
import { UserDirectory } from './UserDirectory';
import { useAdmin } from './adminContext';
import type { AdminFocus } from './types';

export function UsersPanel({ focus }: { focus: AdminFocus | null }) {
  const { reloadAccounts, openWorkspace } = useAdmin();
  const initialQuery = useMemo(
    () => focus?.userQuery !== undefined ? { value: focus.userQuery, nonce: focus.nonce } : undefined,
    [focus]
  );

  return (
    <UserDirectory
      onChanged={() => { void reloadAccounts(true); }}
      onOpenAccount={openWorkspace}
      initialQuery={initialQuery}
      focusUserId={focus?.userId}
    />
  );
}
