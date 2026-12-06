import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import type { Account } from './types';

/** Account-level operations shared by Health, Accounts and Setup. */
export function useAccountActions() {
  const admin = useAdmin();
  const { confirm, reloadAccounts, reloadOperations, reloadCampaigns, reloadAttention } = admin;
  const { run, isBusy } = useInFlight();

  const browserAction = (account: Account, action: 'launch' | 'close') => run(`${account.id}:${action}`, async () => {
    try {
      const result = await apiRequest<{ message: string }>(`/api/admin/accounts/${account.id}/browser/${action}`, { method: 'POST' });
      showToast(result.message, 'success');
      window.setTimeout(() => { void reloadAccounts(true); void reloadOperations(true); }, 1500);
    } catch (error: any) { showToast(error.message || `Could not ${action} the browser.`, 'error'); }
  });

  const toggleChat = (account: Account) => run(`${account.id}:chat`, async () => {
    try {
      await apiRequest(`/api/admin/accounts/${account.id}/chat-automation`, { method: 'POST', body: { enabled: !account.chatAutomation.enabled } });
      showToast(account.chatAutomation.enabled ? `Chat automation paused for ${account.name}.` : `Chat automation enabled for ${account.name}.`, 'success');
      await reloadAccounts(true);
    } catch (error: any) { showToast(error.message || 'Could not update chat automation.', 'error'); }
  });

  const saveCompanyPage = (account: Account, form: { companyName: string; companyLinkedinUrl: string }) => run(`${account.id}:company-save`, async () => {
    try {
      await apiRequest(`/api/admin/accounts/${account.id}`, { method: 'PATCH', body: form });
      showToast(`Company Page saved for ${account.name}.`, 'success');
      await reloadAccounts(true);
      return true;
    } catch (error: any) { showToast(error.message || 'Could not save the Company Page.', 'error'); return false; }
  });

  const companyMode = (account: Account, mode: 'open' | 'close') => run(`${account.id}:company-${mode}`, async () => {
    try {
      const result = await apiRequest<{ message: string }>(`/api/admin/accounts/${account.id}/company/${mode}`, { method: 'POST' });
      showToast(result.message, 'success');
      if (mode === 'open') window.setTimeout(() => void reloadAccounts(true), 1800);
      else await reloadAccounts(true);
    } catch (error: any) { showToast(error.message || (mode === 'open' ? 'Could not open the Company Page.' : 'Could not end the company workspace.'), 'error'); }
  });

  const archiveAccount = async (account: Account, onArchived?: () => void) => {
    const ok = await confirm({
      title: `Archive ${account.name}?`,
      message: 'Its browser profile and history stay available, but it cannot run new work.',
      confirmLabel: 'Archive account',
      tone: 'danger'
    });
    if (!ok) return;
    await run(`${account.id}:archive`, async () => {
      try {
        await apiRequest(`/api/admin/accounts/${account.id}`, { method: 'PATCH', body: { status: 'ARCHIVED' } });
        onArchived?.();
        showToast(`${account.name} was archived.`, 'success');
        await reloadAccounts(true);
      } catch (error: any) { showToast(error.message || 'Could not archive the account.', 'error'); }
    });
  };

  const pauseAccountCampaigns = async (account: Account) => {
    const running = account.campaigns.filter((campaign) => campaign.status === 'RUNNING').length;
    if (!running) return;
    const ok = await confirm({
      title: 'Pause account campaigns?',
      message: `Pause ${running} running campaign${running === 1 ? '' : 's'} for ${account.name}? No LinkedIn invitations are deleted.`,
      confirmLabel: `Pause ${running} campaign${running === 1 ? '' : 's'}`,
      tone: 'danger'
    });
    if (!ok) return;
    await run(`${account.id}:pause-campaigns`, async () => {
      try {
        const result = await apiRequest<{ message: string }>(`/api/admin/accounts/${account.id}/campaigns/pause`, { method: 'POST' });
        showToast(result.message, 'success');
        await Promise.all([reloadAccounts(true), reloadOperations(true), reloadCampaigns(true), reloadAttention(true)]);
      } catch (error: any) { showToast(error.message || 'Could not pause the account campaigns.', 'error'); }
    });
  };

  return { browserAction, toggleChat, saveCompanyPage, companyMode, archiveAccount, pauseAccountCampaigns, isBusy };
}
