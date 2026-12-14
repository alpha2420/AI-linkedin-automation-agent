import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { BrowserLiveView } from '../../components/BrowserLiveView';
import { apiRequest } from '../../lib/apiClient';
import { CompanyWorkspaceView } from '../CompanyWorkspaceView';
import { AccountsPanel } from './AccountsPanel';
import { ActivityPanel } from './ActivityPanel';
import { AdminContext, type AdminContextValue } from './adminContext';
import { AdminHeader } from './AdminHeader';
import { AdminNav, type NavBadge } from './AdminNav';
import { attentionBadgeCount } from './attention';
import { CampaignsPanel } from './CampaignsPanel';
import { CommandCenterPanel } from './CommandCenterPanel';
import { CommandPalette } from './CommandPalette';
import { EmergencyStopModal } from './EmergencyStopModal';
import { groupInboxThreads } from './format';
import { HealthPanel } from './HealthPanel';
import { InboxPanel } from './InboxPanel';
import { LeadsPanel } from './LeadsPanel';
import type { PaletteTarget } from './palette';
import { SECTION_META, buildAdminHash, parseAdminHash } from './routing';
import { SettingsPanel } from './SettingsPanel';
import { PlatformAppsPanel } from './PlatformAppsPanel';
import { SetupPanel } from './SetupPanel';
import type {
  Account, AccountResponse, AdminFocus, AdminSection, AttentionResponse, Campaign, FocusRequest, OperationsHealth, Reply
} from './types';
import { useAdminPolling } from './useAdminPolling';
import { useConfirm } from './useConfirm';
import { UsersPanel } from './UsersPanel';

const EMPTY_ACCOUNTS: AccountResponse = { users: [], accounts: [], unassignedCampaigns: [] };

function focusFromParams(section: AdminSection, params: Record<string, string>, nonce: number): AdminFocus | null {
  const focus: AdminFocus = { section, nonce };
  if (params.review) focus.reviewCampaignId = params.review;
  if (params.campaign) focus.campaignId = params.campaign;
  if (params.account) focus.accountId = params.account;
  if (params.user) focus.userId = params.user;
  return Object.keys(focus).length > 2 ? focus : null;
}

function hashParamsFor(focus?: FocusRequest): Record<string, string | undefined> {
  return { review: focus?.reviewCampaignId, campaign: focus?.reviewCampaignId ? undefined : focus?.campaignId, account: focus?.accountId, user: focus?.userId };
}

function LiveBrowserDock({ account, token, onClose }: { account: Account; token: string; onClose: () => void }) {
  return (
    <section id="admin-live-browser" aria-label={`Live browser for ${account.name}`} className="scroll-mt-36 rounded-2xl border border-border bg-card p-5 shadow-sm xl:scroll-mt-24">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-bold text-foreground">Live browser — {account.name}</h3>
          <p className="text-xs text-muted-foreground">This controls only the selected account’s isolated browser. It stays open while you move between sections.</p>
        </div>
        <Button size="sm" variant="secondary" onClick={onClose}><X className="h-3.5 w-3.5" /> Close view</Button>
      </div>
      <BrowserLiveView token={token} active accountId={account.id} size="lg" />
    </section>
  );
}

export function AdminShell({ token }: { token: string }) {
  const initial = useMemo(() => parseAdminHash(typeof window === 'undefined' ? '' : window.location.hash), []);
  const nonceRef = useRef(1);
  const [section, setSection] = useState<AdminSection>(initial.section);
  const [focus, setFocus] = useState<AdminFocus | null>(() => focusFromParams(initial.section, initial.params, 1));
  const [visited, setVisited] = useState<Set<AdminSection>>(() => new Set([initial.section]));
  const [accountScope, setAccountScopeState] = useState('ALL');
  const [accountsData, setAccountsData] = useState<AccountResponse>(EMPTY_ACCOUNTS);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accountsError, setAccountsError] = useState('');
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignsLoaded, setCampaignsLoaded] = useState(false);
  const [campaignsError, setCampaignsError] = useState('');
  const [operations, setOperations] = useState<OperationsHealth | null>(null);
  const [operationsLoading, setOperationsLoading] = useState(false);
  const [operationsError, setOperationsError] = useState('');
  const [attention, setAttention] = useState<AttentionResponse | null>(null);
  const [attentionLoading, setAttentionLoading] = useState(false);
  const [attentionError, setAttentionError] = useState('');
  const [inboxPending, setInboxPending] = useState(0);
  const [liveAccount, setLiveAccount] = useState<Account | null>(null);
  const [workspaceAccountId, setWorkspaceAccountId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [emergencyOpen, setEmergencyOpen] = useState(false);
  const { confirm, confirmDialog } = useConfirm();

  // ---------- data loaders (never throw; each keeps its own error for inline retry) ----------
  const reloadAccounts = useCallback(async (quiet = false) => {
    try { setAccountsData(await apiRequest<AccountResponse>('/api/admin/accounts')); setAccountsError(''); }
    catch (error: any) { if (!quiet || !accountsLoaded) setAccountsError(error.message || 'Could not load accounts.'); }
    finally { setAccountsLoaded(true); }
  }, [accountsLoaded]);

  const reloadCampaigns = useCallback(async (quiet = false) => {
    try { setCampaigns(await apiRequest<Campaign[]>('/api/admin/campaigns')); setCampaignsError(''); setCampaignsLoaded(true); }
    catch (error: any) { if (!quiet) setCampaignsError(error.message || 'Could not load campaigns.'); }
  }, []);

  const reloadOperations = useCallback(async (quiet = false) => {
    if (!quiet) setOperationsLoading(true);
    try { setOperations(await apiRequest<OperationsHealth>('/api/admin/operations/health')); setOperationsError(''); }
    catch (error: any) { if (!quiet) setOperationsError(error.message || 'Could not load operations health.'); }
    finally { if (!quiet) setOperationsLoading(false); }
  }, []);

  const reloadAttention = useCallback(async (quiet = false) => {
    if (!quiet) setAttentionLoading(true);
    try { setAttention(await apiRequest<AttentionResponse>('/api/admin/attention')); setAttentionError(''); }
    catch (error: any) { if (!quiet) setAttentionError(error.message || 'Could not load the attention queue.'); }
    finally { if (!quiet) setAttentionLoading(false); }
  }, []);

  const reloadInboxBadge = useCallback(async () => {
    try {
      const rows = await apiRequest<Reply[]>(`/api/admin/inbox?accountId=${encodeURIComponent(accountScope)}&reviewStatus=PENDING&q=&offset=0`);
      setInboxPending(groupInboxThreads(rows).filter((thread) => thread.latest.crmReviewStatus === 'PENDING').length);
    } catch { /* badge is advisory */ }
  }, [accountScope]);

  useEffect(() => {
    void reloadAccounts();
    void reloadCampaigns();
    void reloadOperations();
    void reloadAttention();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void reloadInboxBadge(); }, [reloadInboxBadge]);

  // Light console-wide refresh (bell, worker pill, badges) plus what the active section shows.
  useAdminPolling(() => {
    void reloadAttention(true);
    void reloadOperations(true);
    void reloadInboxBadge();
    if (['accounts', 'health', 'setup', 'campaigns', 'command'].includes(section)) void reloadAccounts(true);
    if (['campaigns', 'setup', 'command'].includes(section)) void reloadCampaigns(true);
  }, !workspaceAccountId);

  // ---------- navigation + hash routing ----------
  const navigate = useCallback((next: AdminSection, request?: FocusRequest) => {
    nonceRef.current += 1;
    setSection(next);
    setVisited((current) => current.has(next) ? current : new Set([...current, next]));
    setFocus(request ? { ...request, section: next, nonce: nonceRef.current } : null);
    const hash = buildAdminHash(next, hashParamsFor(request));
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    document.getElementById('admin-shell-top')?.scrollIntoView?.({ block: 'start' });
  }, []);

  useEffect(() => {
    if (!initial.matched) window.history.replaceState(null, '', buildAdminHash(initial.section));
    const onHash = () => {
      const parsed = parseAdminHash(window.location.hash);
      if (!parsed.matched) return; // another view owns the hash now
      nonceRef.current += 1;
      setSection(parsed.section);
      setVisited((current) => current.has(parsed.section) ? current : new Set([...current, parsed.section]));
      setFocus(focusFromParams(parsed.section, parsed.params, nonceRef.current));
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('popstate', onHash); };
  }, [initial]);

  // Cmd/Ctrl+K opens the command palette from anywhere in the console.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const runPaletteTarget = (target: PaletteTarget) => {
    if (target.type === 'emergency') setEmergencyOpen(true);
    else navigate(target.section, target.focus);
  };

  // ---------- context ----------
  const activeAccounts = useMemo(() => accountsData.accounts.filter((account) => account.status !== 'ARCHIVED'), [accountsData.accounts]);
  const accountForCampaign = useCallback((campaign: Campaign) =>
    accountsData.accounts.find((account) => account.id === campaign.linkedInAccount?.id) ||
    accountsData.accounts.find((account) => account.owner.id === campaign.user?.id), [accountsData.accounts]);

  const setAccountScope = useCallback((next: string) => { setAccountScopeState(next); }, []);
  const openLiveBrowser = useCallback((account: Account) => {
    setLiveAccount(account);
    window.setTimeout(() => document.getElementById('admin-live-browser')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 80);
  }, []);
  // The account workspace has its own account-bound data and never changes the console's scope;
  // the console stays mounted (hidden) so returning keeps every filter and in-progress import.
  const openWorkspace = useCallback((accountId: string) => setWorkspaceAccountId(accountId), []);

  const contextValue: AdminContextValue = {
    token, accountScope, accountsData, activeAccounts, accountsLoaded, accountsError,
    campaigns, campaignsLoaded, campaignsError, operations, operationsLoading, operationsError,
    navigate, openLiveBrowser, openWorkspace, confirm,
    reloadAccounts, reloadCampaigns, reloadOperations, reloadAttention, reloadInboxBadge,
    setAccountScope, accountForCampaign
  };

  const attentionCount = attentionBadgeCount(attention);
  const reviewCount = useMemo(() => campaigns.reduce((sum, campaign) => sum + (campaign.counts?.REVIEW_REQUIRED || 0), 0), [campaigns]);
  const connectRequests = attention?.items?.filter((item) => item.kind === 'CONNECT_REQUEST').length || 0;
  const badges: Partial<Record<AdminSection, NavBadge>> = {
    command: { count: attentionCount, tone: attention?.counts?.critical ? 'danger' : 'warning', label: 'items need attention' },
    inbox: { count: inboxPending, tone: 'warning', label: 'conversations need review' },
    campaigns: { count: reviewCount, tone: 'warning', label: 'invitations to review' },
    platforms: { count: connectRequests, tone: 'warning', label: 'people waiting to connect' },
    health: { count: operations && operations.worker.status !== 'HEALTHY' ? 1 : 0, tone: 'danger', label: 'worker problem' }
  };
  const meta = SECTION_META[section];
  const scopedFocus = (id: AdminSection) => focus && focus.section === id ? focus : null;

  const panels: Record<AdminSection, ReactNode> = {
    command: <CommandCenterPanel active={section === 'command'} attention={attention} attentionError={attentionError} attentionLoading={attentionLoading} onReloadAttention={() => reloadAttention()} />,
    health: <HealthPanel />,
    accounts: <AccountsPanel focus={scopedFocus('accounts')} />,
    campaigns: <CampaignsPanel focus={scopedFocus('campaigns')} />,
    leads: <LeadsPanel focus={scopedFocus('leads')} active={section === 'leads'} />,
    inbox: <InboxPanel />,
    users: <UsersPanel focus={scopedFocus('users')} />,
    setup: <SetupPanel active={section === 'setup'} />,
    platforms: <PlatformAppsPanel waiting={connectRequests} onRequestsChanged={() => void reloadAttention(true)} />,
    settings: <SettingsPanel />,
    activity: <ActivityPanel active={section === 'activity'} />
  };

  return (
    <AdminContext.Provider value={contextValue}>
      {workspaceAccountId && <CompanyWorkspaceView accountId={workspaceAccountId} token={token} onBack={() => setWorkspaceAccountId(null)} />}

      <div id="admin-shell-top" hidden={Boolean(workspaceAccountId)} className="space-y-5">
        <AdminHeader
          section={section}
          accounts={activeAccounts}
          accountScope={accountScope}
          onScopeChange={setAccountScope}
          onSearch={() => setPaletteOpen(true)}
          workerStatus={operations?.worker.status || null}
          onOpenHealth={() => navigate('health')}
          attentionCount={attentionCount}
          criticalCount={attention?.counts?.critical || 0}
          onOpenAttention={() => navigate('command')}
          onEmergencyStop={() => setEmergencyOpen(true)}
        />

        <div className="grid gap-5 lg:grid-cols-[12.5rem_minmax(0,1fr)] lg:gap-6">
          <AdminNav section={section} onChange={(next) => navigate(next)} badges={badges} />
          <section aria-label={meta.label} className="min-w-0 space-y-5">
            {liveAccount && <LiveBrowserDock account={liveAccount} token={token} onClose={() => setLiveAccount(null)} />}
            {(Object.keys(panels) as AdminSection[]).map((id) => visited.has(id) || id === section ? (
              <div key={id} hidden={id !== section}>{panels[id]}</div>
            ) : null)}
          </section>
        </div>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onSelect={runPaletteTarget} />
      <EmergencyStopModal
        open={emergencyOpen}
        onClose={() => setEmergencyOpen(false)}
        onStopped={() => { void reloadCampaigns(true); void reloadAccounts(true); void reloadOperations(true); void reloadAttention(true); }}
      />
      {confirmDialog}
    </AdminContext.Provider>
  );
}

