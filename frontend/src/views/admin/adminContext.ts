import { createContext, useContext } from 'react';
import type { Account, AccountResponse, AdminSection, Campaign, FocusRequest, OperationsHealth } from './types';
import type { ConfirmOptions } from './ConfirmDialog';

export interface AdminContextValue {
  token: string;
  accountScope: string;
  accountsData: AccountResponse;
  activeAccounts: Account[];
  accountsLoaded: boolean;
  accountsError: string;
  campaigns: Campaign[];
  campaignsLoaded: boolean;
  campaignsError: string;
  operations: OperationsHealth | null;
  operationsLoading: boolean;
  operationsError: string;
  navigate: (section: AdminSection, focus?: FocusRequest) => void;
  openLiveBrowser: (account: Account) => void;
  openWorkspace: (accountId: string) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  reloadAccounts: (quiet?: boolean) => Promise<void>;
  reloadCampaigns: (quiet?: boolean) => Promise<void>;
  reloadOperations: (quiet?: boolean) => Promise<void>;
  reloadAttention: (quiet?: boolean) => Promise<void>;
  reloadInboxBadge: () => Promise<void>;
  setAccountScope: (accountId: string) => void;
  accountForCampaign: (campaign: Campaign) => Account | undefined;
}

export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue {
  const value = useContext(AdminContext);
  if (!value) throw new Error('useAdmin must be used inside the admin shell.');
  return value;
}
