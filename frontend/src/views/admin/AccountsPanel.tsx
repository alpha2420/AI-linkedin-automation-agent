import { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, BotMessageSquare, Building2, CirclePlus, Inbox, Monitor, Square, UsersRound, X } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import { dateTime, groupInboxThreads, inputClass, tone } from './format';
import { ConversationHistory, ReplyActions, ReplyLinks, ReplyStatusBadges, ThreadListItem } from './InboxThreads';
import type { Account, AdminFocus, Reply } from './types';
import { useAccountActions } from './useAccountActions';
import { useInboxActions } from './useInboxActions';
import { FieldLabel, InlineError, Panel, RelativeTime, SectionHeader, SkeletonCards, SkeletonRows, StatCard } from './ui';

const emptyAccount = { userId: '', name: '', username: '', companyName: '', companyLinkedinUrl: '', dailyLimit: '15', workingDays: 'Mon,Tue,Wed,Thu,Fri', workingHours: '09:00-18:00', timezone: 'Asia/Kolkata' };
const emptyCompany = { companyName: '', companyLinkedinUrl: '' };

function AddAccountForm({ onDone }: { onDone: () => void }) {
  const { accountsData, reloadAccounts } = useAdmin();
  const [form, setForm] = useState(emptyAccount);
  const { run, isBusy } = useInFlight();
  const set = (key: keyof typeof emptyAccount) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [key]: event.target.value });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run('create-account', async () => {
      try {
        await apiRequest('/api/admin/accounts', { method: 'POST', body: { ...form, dailyLimit: Number(form.dailyLimit) } });
        showToast('LinkedIn account added. Launch its browser and sign in manually.', 'success');
        setForm(emptyAccount);
        onDone();
        await reloadAccounts(true);
      } catch (error: any) { showToast(error.message || 'Could not add the account.', 'error'); }
    });
  };

  return (
    <form id="admin-add-account" onSubmit={submit} className="rounded-2xl border border-accent/30 bg-card p-5 shadow-sm">
      <SectionHeader as="h3" title="Add managed account" description="Sign-in happens later, by hand, in the account’s isolated browser. No LinkedIn password is entered here." />
      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <FieldLabel label="Platform owner">
          <select required value={form.userId} onChange={set('userId')} className={inputClass}>
            <option value="">Choose platform owner</option>
            {accountsData.users.map((user) => <option key={user.id} value={user.id}>{user.name} — {user.email}</option>)}
          </select>
        </FieldLabel>
        <FieldLabel label="Display name"><input required placeholder="Account display name" value={form.name} onChange={set('name')} className={inputClass} /></FieldLabel>
        <FieldLabel label="LinkedIn login email"><input required type="email" placeholder="name@company.com" value={form.username} onChange={set('username')} className={inputClass} /></FieldLabel>
        <FieldLabel label="Daily invitation limit (1–25)"><input required type="number" min="1" max="25" value={form.dailyLimit} onChange={set('dailyLimit')} className={inputClass} /></FieldLabel>
        <FieldLabel label="Working days"><input required value={form.workingDays} onChange={set('workingDays')} className={inputClass} /></FieldLabel>
        <FieldLabel label="Working hours"><input required value={form.workingHours} onChange={set('workingHours')} className={inputClass} /></FieldLabel>
        <FieldLabel label="Timezone"><input required value={form.timezone} onChange={set('timezone')} className={inputClass} /></FieldLabel>
        <div className="flex items-end gap-2">
          <Button type="submit" loading={isBusy('create-account')}>Save account</Button>
          <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        </div>
      </div>
    </form>
  );
}

function CompanyPageBlock({ account }: { account: Account }) {
  const { saveCompanyPage, companyMode, isBusy } = useAccountActions();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(emptyCompany);
  const companyReady = Boolean(account.companyLinkedinUrl);
  const campaignRunning = account.campaigns.some((campaign) => campaign.status === 'RUNNING');
  const companyBlocked = campaignRunning || account.chatAutomation.enabled;

  const begin = () => { setForm({ companyName: account.companyName || '', companyLinkedinUrl: account.companyLinkedinUrl || '' }); setEditing(true); };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await saveCompanyPage(account, form)) { setEditing(false); setForm(emptyCompany); }
  };

  return (
    <div className="mt-4 rounded-xl border border-border bg-muted/20 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2"><Building2 aria-hidden className="h-4 w-4 text-accent" /><p className="font-semibold text-foreground">Company Page</p></div>
          <p className="mt-1 break-all text-xs text-muted-foreground">{companyReady ? `${account.companyName || 'Company Page'} · ${account.companyLinkedinUrl}` : 'No Company Page saved for this account.'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={begin}><Building2 className="h-3.5 w-3.5" /> {companyReady ? 'Edit company' : 'Set company'}</Button>
          {account.companyWorkspaceActive
            ? <Button size="sm" variant="secondary" loading={isBusy(`${account.id}:company-close`)} onClick={() => void companyMode(account, 'close')}><Square className="h-3.5 w-3.5" /> End company mode</Button>
            : <Button size="sm" disabled={!companyReady || account.status === 'ARCHIVED' || companyBlocked} title={companyBlocked ? 'Pause this account’s campaign and chat automation first.' : undefined} loading={isBusy(`${account.id}:company-open`)} onClick={() => void companyMode(account, 'open')}><Building2 className="h-3.5 w-3.5" /> Open as company</Button>}
        </div>
      </div>
      {companyBlocked && !account.companyWorkspaceActive && <p className="mt-3 text-xs text-warning">Pause this account’s running campaign and chat automation before opening the Company Page.</p>}
      {account.companyWorkspaceActive && <p className="mt-3 text-xs text-accent">Company mode is active. Use the live browser for manual LinkedIn Page work. End company mode before restarting a campaign or chat automation.</p>}
      {editing && (
        <form onSubmit={save} className="mt-4 grid gap-3 border-t border-border pt-4 md:grid-cols-[1fr_1.5fr_auto_auto]">
          <input aria-label="Company Page name" value={form.companyName} onChange={(event) => setForm({ ...form, companyName: event.target.value })} placeholder="Company Page name" className={inputClass} />
          <input aria-label="Company Page URL" value={form.companyLinkedinUrl} onChange={(event) => setForm({ ...form, companyLinkedinUrl: event.target.value })} placeholder="https://www.linkedin.com/company/your-company/" className={inputClass} />
          <Button size="sm" type="submit" loading={isBusy(`${account.id}:company-save`)}>Save Page</Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => { setEditing(false); setForm(emptyCompany); }}>Cancel</Button>
          <p className="text-xs text-muted-foreground md:col-span-4">This opens the Company Page only. LinkedIn decides whether the logged-in profile has Page-admin access.</p>
        </form>
      )}
    </div>
  );
}

function AccountCard({ account, highlighted, onFocus, onArchived }: { account: Account; highlighted: boolean; onFocus: () => void; onArchived: () => void }) {
  const { openLiveBrowser, openWorkspace } = useAdmin();
  const { browserAction, toggleChat, archiveAccount, isBusy } = useAccountActions();
  const running = account.browser.status === 'RUNNING';
  const companyReady = Boolean(account.companyLinkedinUrl);
  const sent = account.campaigns.reduce((sum, campaign) => sum + (campaign.invited || 0), 0);

  return (
    <article id={`admin-account-${account.id}`} className={cn('scroll-mt-36 xl:scroll-mt-24 rounded-2xl border bg-card p-5 shadow-sm transition-colors', highlighted ? 'border-accent ring-2 ring-accent/30' : 'border-border')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-foreground">{account.name}</h3>
            <Badge status={tone(account.status)}>{account.status}</Badge>
            <Badge status={running ? 'success' : 'neutral'}>{running ? 'Browser live' : 'Browser closed'}</Badge>
            {account.companyWorkspaceActive && <Badge status="info">Company mode</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{account.username}</p>
          <p className="mt-2 text-xs text-muted-foreground">{account.owner.name} · {account.dailyLimit}/day · {account.workingDays} · {account.workingHours} · {account.timezone}</p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" disabled={running || account.status === 'ARCHIVED'} loading={isBusy(`${account.id}:launch`)} onClick={() => void browserAction(account, 'launch')}><Monitor className="h-3.5 w-3.5" /> Launch</Button>
        <Button size="sm" variant="secondary" title={`Open ${account.name}'s profile and working tools`} onClick={() => openWorkspace(account.id)}><Building2 className="h-3.5 w-3.5" /> Login to workspace</Button>
        <Button size="sm" variant="secondary" disabled={!running} onClick={() => openLiveBrowser(account)}><Monitor className="h-3.5 w-3.5" /> View browser</Button>
        <Button size="sm" variant={account.chatAutomation.enabled ? 'secondary' : 'primary'} disabled={account.status === 'ARCHIVED' || account.companyWorkspaceActive} loading={isBusy(`${account.id}:chat`)} onClick={() => void toggleChat(account)}>
          <BotMessageSquare className="h-3.5 w-3.5" /> {account.chatAutomation.enabled ? 'Pause chat' : 'Automate chat'}
        </Button>
        <Button size="sm" variant="secondary" disabled={!running} loading={isBusy(`${account.id}:close`)} onClick={() => void browserAction(account, 'close')}><Square className="h-3.5 w-3.5" /> Close</Button>
        <Button size="sm" variant="ghost" onClick={onFocus}><Inbox className="h-3.5 w-3.5" /> Chats</Button>
        <Button size="sm" variant="destructive" disabled={account.status === 'ARCHIVED'} loading={isBusy(`${account.id}:archive`)} onClick={() => void archiveAccount(account, onArchived)}><Archive className="h-3.5 w-3.5" /> Archive</Button>
      </div>

      <CompanyPageBlock account={account} />

      <dl className="mt-4 grid gap-3 rounded-lg bg-muted/40 p-3 text-xs sm:grid-cols-3">
        <div><dt className="font-semibold text-muted-foreground">Campaigns</dt><dd className="mt-1 text-foreground">{account.campaigns.length} assigned · {sent} sent</dd></div>
        <div>
          <dt className="font-semibold text-muted-foreground">Chat automation</dt>
          <dd className="mt-1 text-foreground">{account.chatAutomation.enabled ? (account.chatAutomation.lastRunAt ? <>Last check <RelativeTime value={account.chatAutomation.lastRunAt} /></> : 'Waiting for first check') : 'Off'}</dd>
        </div>
        <div><dt className="font-semibold text-muted-foreground">Company workspace</dt><dd className="mt-1 text-foreground">{account.companyWorkspaceActive ? 'Manual Page mode active' : companyReady ? 'Ready when automation is paused' : 'Set a Company Page URL'}</dd></div>
      </dl>
    </article>
  );
}

function FocusedAccountChats({ account, onClose }: { account: Account; onClose: () => void }) {
  const { openLiveBrowser, navigate } = useAdmin();
  const [replies, setReplies] = useState<Reply[] | null>(null);
  const [error, setError] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      setReplies(await apiRequest<Reply[]>(`/api/admin/inbox?accountId=${encodeURIComponent(account.id)}&reviewStatus=ALL&q=&offset=0`));
    } catch (cause: any) { setError(cause.message || 'Could not load this account’s chats.'); }
  }, [account.id]);
  useEffect(() => { setReplies(null); setSelectedKey(null); void load(); }, [load]);

  const { updateReview, deleteRecord, isBusy } = useInboxActions({
    onReviewed: (reply, status) => setReplies((current) => current?.map((item) => item.id === reply.id ? { ...item, crmReviewStatus: status } : item) || null),
    onDeleted: (reply) => setReplies((current) => current?.filter((item) => item.id !== reply.id) || null)
  });
  const threads = useMemo(() => groupInboxThreads((replies || []).filter((reply) => reply.account?.id === account.id)), [replies, account.id]);
  const selected = threads.find((thread) => thread.key === selectedKey) || null;
  const browserLive = account.browser.status === 'RUNNING';

  return (
    <Panel tone="accent" labelledBy="focused-account-title">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Inbox aria-hidden className="h-5 w-5 text-accent" />
            <h3 id="focused-account-title" className="text-lg font-bold text-foreground">{account.name} workspace</h3>
            <Badge status={tone(account.status)}>{account.status}</Badge>
            <Badge status={browserLive ? 'success' : 'neutral'}>{browserLive ? 'Browser live' : 'Browser closed'}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Open a contact to see its full saved chat history and reply records for this account.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => navigate('inbox')}><Inbox className="h-3.5 w-3.5" /> Full Inbox CRM</Button>
          {browserLive && <Button size="sm" variant="secondary" onClick={() => openLiveBrowser(account)}><Monitor className="h-3.5 w-3.5" /> View browser</Button>}
          <Button size="sm" variant="ghost" onClick={onClose}><X className="h-3.5 w-3.5" /> Close workspace</Button>
        </div>
      </div>

      {error && <div className="mt-5"><InlineError message={error} onRetry={() => void load()} /></div>}
      {!replies && !error && <div className="mt-5"><SkeletonRows rows={3} label="Loading chats" /></div>}
      {replies && <>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <StatCard label="Contact chats" value={threads.length} detail="Distinct LinkedIn profiles" />
          <StatCard label="Chat records" value={threads.reduce((sum, thread) => sum + thread.records.length, 0)} detail="Saved conversations and replies" />
          <StatCard label="Needs review" value={threads.filter((thread) => thread.latest.crmReviewStatus === 'PENDING').length} detail="Latest contact records" />
        </div>
        <div className="mt-5 grid gap-5 xl:grid-cols-[.9fr_1.1fr]">
          <div className="rounded-xl border border-border p-4">
            <div className="border-b border-border pb-3">
              <h4 className="font-bold text-foreground">Contacts and chats</h4>
              <p className="mt-1 text-xs text-muted-foreground">Each person appears once. Multiple saved chat records stay together under that profile.</p>
            </div>
            <div className="mt-3 max-h-[56rem] space-y-2 overflow-auto pr-1">
              {threads.map((thread) => <ThreadListItem key={thread.key} thread={thread} selected={selected?.key === thread.key} onSelect={() => setSelectedKey(thread.key)} showAccount={false} />)}
              {!threads.length && <EmptyState title="No chat records yet" description="Turn on chat automation for this account to start saving conversations." />}
            </div>
          </div>
          <div className="rounded-xl border border-border p-5">
            {selected ? <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2"><h4 className="text-lg font-bold text-foreground">{selected.latest.senderName}</h4><ReplyStatusBadges reply={selected.latest} /></div>
                  <p className="mt-1 text-sm text-muted-foreground">{account.username} · latest record <span title={dateTime(selected.latest.createdAt)}><RelativeTime value={selected.latest.createdAt} /></span></p>
                </div>
                <ReplyActions reply={selected.latest} isBusy={isBusy} onReview={(reply, status) => void updateReview(reply, status)} onDelete={(reply) => void deleteRecord(reply)} />
              </div>
              <div className="mt-5 space-y-4">
                <ConversationHistory thread={selected} />
                {(selected.latest.summary || selected.latest.followUpAction) && (
                  <div className="grid gap-3 rounded-lg border border-border p-4 text-sm">
                    <p><b>Latest summary:</b> {selected.latest.summary || '—'}</p>
                    <p><b>Latest follow-up:</b> {selected.latest.followUpAction || '—'}</p>
                  </div>
                )}
                <ReplyLinks reply={selected.latest} linkLabel="Open LinkedIn profile" onOpenBrowser={browserLive ? () => openLiveBrowser(account) : undefined} />
              </div>
            </> : <div className="flex min-h-80 items-center justify-center text-center text-sm text-muted-foreground">Choose a contact to open every saved chat record for that profile.</div>}
          </div>
        </div>
      </>}
    </Panel>
  );
}

export function AccountsPanel({ focus }: { focus: AdminFocus | null }) {
  const { accountsData, accountsLoaded, accountScope, setAccountScope, navigate } = useAdmin();
  const [showForm, setShowForm] = useState(false);
  const [focusedAccountId, setFocusedAccountId] = useState<string | null>(accountScope === 'ALL' ? null : accountScope);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // Choosing an account context opens that account's chat workspace, as the old console did.
  useEffect(() => { setFocusedAccountId(accountScope === 'ALL' ? null : accountScope); }, [accountScope]);

  useEffect(() => {
    if (!focus) return;
    if (focus.openAddAccount) {
      setShowForm(true);
      window.setTimeout(() => document.getElementById('admin-add-account')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 50);
    }
    if (focus.accountId) {
      setFocusedAccountId(focus.accountId);
      setHighlightId(focus.accountId);
      window.setTimeout(() => document.getElementById(`admin-account-${focus.accountId}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 50);
    }
  }, [focus]);

  const focusedAccount = focusedAccountId ? accountsData.accounts.find((account) => account.id === focusedAccountId) || null : null;

  return (
    <div className="space-y-5">
      <Panel>
        <SectionHeader
          icon={<UsersRound className="h-5 w-5" />}
          title="Managed LinkedIn accounts"
          description="Add each LinkedIn profile once, then log in to its workspace to manage its profile, campaigns, inbox, content, automation, and analytics."
          actions={<Button onClick={() => setShowForm((value) => !value)} aria-expanded={showForm}><CirclePlus className="h-4 w-4" /> {showForm ? 'Close form' : 'Add account'}</Button>}
        />
      </Panel>

      {showForm && <AddAccountForm onDone={() => setShowForm(false)} />}

      {!accountsLoaded ? <SkeletonCards label="Loading accounts" /> : accountsData.accounts.length ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {accountsData.accounts.map((account) => (
            <AccountCard
              key={account.id}
              account={account}
              highlighted={highlightId === account.id}
              onFocus={() => { setFocusedAccountId(account.id); window.setTimeout(() => document.getElementById('focused-account-title')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 50); }}
              onArchived={() => {
                if (accountScope === account.id) setAccountScope('ALL');
                if (focusedAccountId === account.id) setFocusedAccountId(null);
              }}
            />
          ))}
        </div>
      ) : (
        <Panel>
          <EmptyState
            icon={<UsersRound className="h-5 w-5" />}
            title="No LinkedIn accounts yet"
            description="Add the first managed account, then follow Setup & launch to sign in and import leads."
            action={<div className="flex flex-wrap justify-center gap-2"><Button size="sm" onClick={() => setShowForm(true)}>Add account</Button><Button size="sm" variant="secondary" onClick={() => navigate('setup')}>Open setup guide</Button></div>}
          />
        </Panel>
      )}

      {focusedAccount && <FocusedAccountChats account={focusedAccount} onClose={() => setFocusedAccountId(null)} />}
    </div>
  );
}
