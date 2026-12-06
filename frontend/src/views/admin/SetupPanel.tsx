import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../lib/apiClient';
import { AdminSetupPanel } from '../AdminSetupPanel';
import { useAdmin } from './adminContext';
import type { LeadResponse } from './types';
import { SkeletonCards } from './ui';

export function SetupPanel({ active }: { active: boolean }) {
  const { activeAccounts, accountsLoaded, campaigns, accountScope, navigate, openLiveBrowser, reloadAccounts, reloadCampaigns } = useAdmin();
  const [leadCount, setLeadCount] = useState(0);

  const loadLeadCount = useCallback(async () => {
    try {
      const result = await apiRequest<LeadResponse>(`/api/admin/leads?accountId=${encodeURIComponent(accountScope)}&status=ALL&q=`);
      setLeadCount(result.total);
    } catch { /* the count is advisory; the checklist still works without it */ }
  }, [accountScope]);
  useEffect(() => { if (active) void loadLeadCount(); }, [active, loadLeadCount]);

  if (!accountsLoaded) return <SkeletonCards count={3} label="Loading setup" />;

  return (
    <AdminSetupPanel
      accounts={activeAccounts}
      leadCount={leadCount}
      campaignCount={campaigns.length}
      onNavigate={(destination) => navigate(destination)}
      onAddAccount={() => navigate('accounts', { openAddAccount: true })}
      onOpenBrowser={(accountId) => {
        const account = activeAccounts.find((item) => item.id === accountId);
        if (account) openLiveBrowser(account);
      }}
      onRefresh={async () => { await Promise.all([reloadAccounts(true), reloadCampaigns(true), loadLeadCount()]); }}
    />
  );
}
