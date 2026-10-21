import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Cookie, FileSpreadsheet, KeyRound, Link2, Monitor, Plus, RefreshCw, Rocket, UsersRound } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { parseProfiles } from '../lib/adminProfiles';
import { Button } from '../components/ui/Button';
import { showToast } from '../toast';

interface Account {
  id: string; name: string; username: string; status: string; owner: { id: string; email: string };
  browser: { status?: string; loggedIn?: boolean; loginCheckAvailable?: boolean };
  campaigns: Array<{ id: string; status: string }>;
}
type Destination = 'accounts' | 'leads' | 'campaigns';
interface Props {
  accounts: Account[];
  leadCount: number;
  campaignCount: number;
  onNavigate: (destination: Destination) => void;
  onAddAccount: () => void;
  onOpenBrowser: (accountId: string) => void;
  onRefresh: () => Promise<void>;
}
interface SetupJob { id: string; type: string; status: string; error?: string | null }

const sources = [
  { id: 'csv', name: 'CSV / Excel', detail: 'Upload, map columns, preview duplicates, and import.', supported: true },
  { id: 'profiles', name: 'LinkedIn profile URLs', detail: 'Paste profile links with optional names.', supported: true }
] as const;

export function AdminSetupPanel({ accounts, leadCount, campaignCount, onNavigate, onAddAccount, onOpenBrowser, onRefresh }: Props) {
  const [accountId, setAccountId] = useState('');
  const [method, setMethod] = useState<'browser' | 'cookies'>('browser');
  const [source, setSource] = useState<(typeof sources)[number]['id']>('csv');
  const [cookieJson, setCookieJson] = useState('');
  const [profileConfirmed, setProfileConfirmed] = useState(false);
  const [profileText, setProfileText] = useState('');
  const [jobId, setJobId] = useState('');
  const [job, setJob] = useState<SetupJob | null>(null);
  const [busy, setBusy] = useState('');
  const [cookieAvailable, setCookieAvailable] = useState(false);
  const refreshRef = useRef(onRefresh);
  useEffect(() => { refreshRef.current = onRefresh; }, [onRefresh]);
  const account = useMemo(() => accounts.find(item => item.id === accountId) || accounts[0], [accounts, accountId]);
  const chosenSource = sources.find(item => item.id === source)!;
  const completed = [accounts.some(item => item.status === 'CONNECTED'), leadCount > 0, campaignCount > 0].filter(Boolean).length;

  useEffect(() => {
    void apiRequest<{ cookieImport: boolean }>('/api/admin/setup/capabilities').then(result => setCookieAvailable(result.cookieImport)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!jobId) return;
    let active = true;
    const check = async () => {
      try {
        const result = await apiRequest<SetupJob>(`/api/admin/setup/jobs/${jobId}`);
        if (!active) return;
        setJob(result);
        if (result.status === 'COMPLETED') { setJobId(''); void refreshRef.current(); showToast(result.type === 'LAUNCH_BROWSER' ? 'Browser is ready. Sign in there, then check the session.' : result.type === 'IMPORT_LINKEDIN_COOKIES' ? 'Session imported. Inspect the live profile, then confirm sign-in.' : 'LinkedIn sign-in confirmed for this account.', 'success'); }
        if (result.status === 'FAILED') { setJobId(''); showToast(result.error || 'LinkedIn did not confirm the session.', 'error'); }
      } catch (error: any) { if (active) { setJobId(''); showToast(error.message || 'Could not check setup status.', 'error'); } }
    };
    void check();
    const timer = window.setInterval(() => void check(), 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [jobId]);

  const startJob = async (path: string, body?: unknown) => {
    setBusy(path); setJob(null);
    try {
      const response = await apiRequest<{ jobId: string }>(path, { method: 'POST', ...(body ? { body } : {}) });
      setJobId(response.jobId);
      if (body) setCookieJson('');
    } catch (error: any) { showToast(error.message || 'Could not start account setup.', 'error'); }
    finally { setBusy(''); }
  };
  const importProfiles = async () => {
    if (!account) return;
    setBusy('profiles');
    try {
      const leads = parseProfiles(profileText);
      if (!leads.length) throw new Error('Paste at least one LinkedIn profile URL.');
      const result = await apiRequest<{ importedCount: number; duplicateCount: number }>('/api/admin/imports', { method: 'POST', body: { fileName: 'Admin setup profile URLs', ownerUserId: account.owner.id, accountId: account.id, leads } });
      setProfileText('');
      showToast(`${result.importedCount} profiles imported; ${result.duplicateCount} duplicates skipped.`, 'success');
      await onRefresh();
      onNavigate('leads');
    } catch (error: any) { showToast(error.message || 'Could not import profiles.', 'error'); }
    finally { setBusy(''); }
  };

  return <section className="space-y-5">
    <div className="rounded-2xl border border-border bg-card p-6 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wider text-accent">Admin setup</p><h2 className="mt-1 text-2xl font-bold text-foreground">Set up an account and launch a campaign</h2><p className="mt-2 text-sm text-muted-foreground">Connect an account, import people, then create a paused campaign for review.</p></div><span className="rounded-full bg-accent/10 px-4 py-2 text-sm font-semibold text-accent">{completed} of 3 completed</span></div><div className="mt-5 h-2 rounded-full bg-muted"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${completed / 3 * 100}%` }} /></div></div>
    <article className="rounded-2xl border border-border bg-card p-6 shadow-sm"><div className="flex items-start gap-3"><span className="rounded-xl bg-accent/10 p-2 text-accent"><Monitor className="h-5 w-5" /></span><div><h3 className="font-bold text-foreground">1. Connect a LinkedIn account</h3><p className="mt-1 text-sm text-muted-foreground">Each account keeps its own isolated browser. The admin can manage the owner’s account from here.</p></div></div>
      <div className="mt-5 flex flex-wrap items-end gap-3"><label className="text-xs font-semibold text-muted-foreground">Managed account<select aria-label="Setup LinkedIn account" value={account?.id || ''} onChange={event => { setAccountId(event.target.value); setJob(null); setProfileConfirmed(false); setCookieJson(''); }} className="mt-1 block h-10 min-w-64 rounded-lg border border-border bg-background px-3 text-sm text-foreground"><option value="">Choose account</option>{accounts.map(item => <option key={item.id} value={item.id}>{item.name} — {item.owner.email}</option>)}</select></label><Button variant="secondary" onClick={onAddAccount}><Plus className="h-4 w-4" /> Add managed account</Button><Button variant="secondary" onClick={() => void onRefresh()}><RefreshCw className="h-4 w-4" /> Refresh status</Button></div>
      {account && <><div className="mt-4 grid gap-3 md:grid-cols-2"><button type="button" onClick={() => setMethod('browser')} className={`rounded-xl border p-4 text-left ${method === 'browser' ? 'border-accent bg-accent/5' : 'border-border'}`}><KeyRound className="h-5 w-5 text-accent" /><b className="mt-2 block text-foreground">Credential login in live browser</b><span className="mt-1 block text-xs text-muted-foreground">Enter your LinkedIn email, password, and any 2FA prompt directly on LinkedIn. The platform never stores them.</span></button><button type="button" onClick={() => setMethod('cookies')} className={`rounded-xl border p-4 text-left ${method === 'cookies' ? 'border-accent bg-accent/5' : 'border-border'}`}><Cookie className="h-5 w-5 text-accent" /><b className="mt-2 block text-foreground">Connect with session cookies</b><span className="mt-1 block text-xs text-muted-foreground">Paste a JSON export from your own LinkedIn session. It is encrypted for a one-time worker import.</span></button></div>
        {method === 'browser' ? <div className="mt-4 rounded-xl border border-border bg-muted/20 p-4"><p className="text-sm text-foreground">{account.browser.status === 'RUNNING' ? 'Browser is open.' : 'Launch the isolated browser, then open its live view.'} Sign in on LinkedIn and finish any two-factor challenge there.</p><Button className="mt-3" onClick={() => void startJob(`/api/admin/accounts/${account.id}/browser/launch`)} disabled={account.browser.status === 'RUNNING' || Boolean(jobId)} loading={busy.endsWith('/launch')}>Launch browser</Button></div> : <div className="mt-4 rounded-xl border border-border bg-muted/20 p-4"><p className="text-sm text-foreground">Export cookies while signed in to LinkedIn, then paste the JSON. Only linkedin.com cookies are accepted. Treat the export like a password and pause campaigns and chat automation first.</p><textarea aria-label="LinkedIn cookie JSON" autoComplete="off" spellCheck={false} value={cookieJson} onChange={event => setCookieJson(event.target.value)} placeholder="Paste Cookie-Editor JSON export here" className="mt-3 h-28 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs text-foreground" /><div className="mt-3 flex flex-wrap items-center gap-3"><Button disabled={!cookieAvailable || !cookieJson.trim() || Boolean(jobId)} loading={busy.endsWith('/cookies')} onClick={() => void startJob(`/api/admin/accounts/${account.id}/session/cookies`, { cookies: cookieJson })}>Import session once</Button><span className="text-xs text-muted-foreground">{cookieAvailable ? 'The JSON is not saved in the campaign database.' : 'Server key is not configured; use live browser login.'}</span></div></div>}
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-accent/20 p-4"><Button variant="secondary" disabled={account.browser.status !== 'RUNNING'} onClick={() => onOpenBrowser(account.id)}><Monitor className="h-4 w-4" /> Open live browser</Button><label className="flex items-center gap-2 text-xs text-foreground"><input type="checkbox" checked={profileConfirmed} onChange={event => setProfileConfirmed(event.target.checked)} /> I inspected the live browser and this is the correct LinkedIn profile</label><Button disabled={!profileConfirmed || Boolean(jobId)} loading={busy.endsWith('/check')} onClick={() => void startJob(`/api/admin/accounts/${account.id}/session/check`, { confirmedProfile: true })}>Confirm sign-in</Button></div>
        <p className="mt-3 text-xs text-muted-foreground">Status: <b>{account.status}</b> · Browser: {account.browser.status || 'CLOSED'}. Check the profile in the live browser before starting outreach; session cookies can expire.</p>{job && <p role="status" className={`mt-3 rounded-lg p-3 text-sm ${job.status === 'FAILED' ? 'bg-danger/10 text-danger' : 'bg-accent/10 text-foreground'}`}>Setup job: {job.status.toLowerCase()}{job.error ? ` · ${job.error}` : ''}</p>}
      </>}
    </article>
    <article className="rounded-2xl border border-border bg-card p-6 shadow-sm"><div className="flex items-start gap-3"><span className="rounded-xl bg-accent/10 p-2 text-accent"><UsersRound className="h-5 w-5" /></span><div><h3 className="font-bold text-foreground">2. Add leads</h3><p className="mt-1 text-sm text-muted-foreground">Choose how you have the data. Direct collection from LinkedIn search, Sales Navigator, Recruiter, events, and posts is not connected to this platform.</p></div></div><div className="mt-5 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{sources.map(item => <button type="button" key={item.id} onClick={() => setSource(item.id)} className={`rounded-xl border p-3 text-left ${source === item.id ? 'border-accent bg-accent/5' : 'border-border hover:bg-muted/30'}`}><b className="block text-sm text-foreground">{item.name}</b><span className="mt-1 block text-xs text-muted-foreground">{item.detail}</span><span className={`mt-2 block text-[11px] font-semibold ${item.supported ? 'text-accent' : 'text-warning'}`}>{item.supported ? 'Available now' : 'Import a prepared CSV/profile list'}</span></button>)}</div>
      <div className="mt-4 rounded-xl border border-border bg-muted/20 p-4"><h4 className="font-semibold text-foreground">{chosenSource.name}</h4>{source === 'csv' ? <div className="mt-2 flex flex-wrap items-center gap-3"><p className="text-sm text-muted-foreground">Upload CSV or Excel, review column mapping and duplicates, then import to the selected owner.</p><Button onClick={() => onNavigate('leads')}><FileSpreadsheet className="h-4 w-4" /> Open file importer</Button></div> : source === 'profiles' ? <div className="mt-2"><p className="text-sm text-muted-foreground">One profile per line: https://www.linkedin.com/in/person/,First,Last. Names are optional. Duplicate profile URLs are skipped by the server.</p><textarea aria-label="LinkedIn profile URLs" value={profileText} onChange={event => setProfileText(event.target.value)} placeholder="https://www.linkedin.com/in/example/,Jane,Doe" className="mt-3 h-28 w-full rounded-lg border border-border bg-background p-3 text-sm text-foreground" /><Button className="mt-3" disabled={!account || !profileText.trim()} loading={busy === 'profiles'} onClick={() => void importProfiles()}><Link2 className="h-4 w-4" /> Import profiles to selected account</Button></div> : <div className="mt-2 flex flex-wrap items-center gap-3"><p className="text-sm text-muted-foreground">Open this source in your own LinkedIn account, prepare a people list, then export or copy actual person profile URLs. Company URLs alone cannot receive connection invitations.</p>{account && <Button variant="secondary" disabled={account.browser.status !== 'RUNNING'} onClick={() => onOpenBrowser(account.id)}><Monitor className="h-4 w-4" /> Open account browser</Button>}<Button variant="secondary" onClick={() => { setSource('csv'); onNavigate('leads'); }}>Import a prepared CSV</Button><Button variant="secondary" onClick={() => setSource('profiles')}>Paste profile URLs</Button></div>}</div>
      <p className="mt-3 text-xs text-muted-foreground">{leadCount.toLocaleString()} leads currently visible in the CRM. Each campaign needs valid person profile URLs.</p>
    </article>
    <article className="rounded-2xl border border-border bg-card p-6 shadow-sm"><div className="flex items-start gap-3"><span className="rounded-xl bg-accent/10 p-2 text-accent"><Rocket className="h-5 w-5" /></span><div><h3 className="font-bold text-foreground">3. Launch your first campaign</h3><p className="mt-1 text-sm text-muted-foreground">Select leads in Leads & import, name the campaign, choose an account, and set its daily limit and working hours. Creation leaves it paused; Start is a separate deliberate action.</p></div></div><div className="mt-4 flex flex-wrap gap-2"><Button onClick={() => onNavigate('leads')}>Select leads and build</Button><Button variant="secondary" onClick={() => onNavigate('campaigns')}>Manage campaigns</Button></div><p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5" /> {campaignCount} campaign{campaignCount === 1 ? '' : 's'} in this admin workspace.</p></article>
  </section>;
}
