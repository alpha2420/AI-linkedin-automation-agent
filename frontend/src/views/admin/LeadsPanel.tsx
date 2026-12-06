import { useCallback, useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, Link2, Search, Send, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import { inputClass, isLinkedin, tone } from './format';
import { LeadImportCard } from './LeadImport';
import type { AdminFocus, CrmLead, LeadResponse } from './types';
import { useAdminPolling } from './useAdminPolling';
import { FieldLabel, InlineError, Panel, SectionHeader, SkeletonRows } from './ui';

const LEAD_STATUSES = ['NEW', 'NEEDS_LINKEDIN', 'QUEUED', 'INVITED', 'ACCEPTED', 'FAILED', 'SKIPPED'];
const emptyCampaign = { accountId: '', name: '', dailyLimit: '15', workingHours: '09:00-18:00' };
const leadName = (lead: CrmLead) => lead.fullName || [lead.firstName, lead.lastName].filter(Boolean).join(' ') || 'Unnamed lead';

function CreateCampaignForm({ leadIds, onCreated }: { leadIds: string[]; onCreated: () => Promise<void> }) {
  const { activeAccounts } = useAdmin();
  const [form, setForm] = useState(emptyCampaign);
  const { run, isBusy } = useInFlight();
  const accountId = form.accountId || activeAccounts[0]?.id || '';

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!leadIds.length) return;
    void run('create-campaign', async () => {
      try {
        const result = await apiRequest<{ includedCount: number; skippedCount: number }>('/api/admin/campaigns', {
          method: 'POST',
          body: { accountId, name: form.name, dailyLimit: Number(form.dailyLimit), workingHours: form.workingHours, leadIds }
        });
        showToast(`Paused campaign created with ${result.includedCount} leads${result.skippedCount ? `; ${result.skippedCount} were unavailable` : ''}.`, 'success');
        setForm({ ...emptyCampaign, accountId: form.accountId });
        await onCreated();
      } catch (error: any) { showToast(error.message || 'Could not create the campaign.', 'error'); }
    });
  };

  return (
    <form onSubmit={submit} className="mt-5 rounded-xl border border-accent/30 bg-accent/5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-foreground">Create a safe campaign from {leadIds.length} selected leads</h3>
          <p className="text-xs text-muted-foreground">The campaign is paused after creation. It cannot send until you explicitly start it.</p>
        </div>
        <Button type="submit" loading={isBusy('create-campaign')}><Send className="h-4 w-4" /> Create paused campaign</Button>
      </div>
      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <FieldLabel label="Sending account">
          <select required value={accountId} onChange={(event) => setForm({ ...form, accountId: event.target.value })} className={inputClass}>
            <option value="">Choose account</option>
            {activeAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} — {account.owner.email}</option>)}
          </select>
        </FieldLabel>
        <FieldLabel label="Campaign name"><input required placeholder="Campaign name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className={inputClass} /></FieldLabel>
        <FieldLabel label="Daily limit (1–25)"><input type="number" min="1" max="25" value={form.dailyLimit} onChange={(event) => setForm({ ...form, dailyLimit: event.target.value })} className={inputClass} /></FieldLabel>
        <FieldLabel label="Working hours"><input value={form.workingHours} onChange={(event) => setForm({ ...form, workingHours: event.target.value })} className={inputClass} /></FieldLabel>
      </div>
    </form>
  );
}

export function LeadsPanel({ focus, active }: { focus: AdminFocus | null; active: boolean }) {
  const { accountScope, confirm, navigate, reloadCampaigns } = useAdmin();
  const [data, setData] = useState<LeadResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  // What the list is filtered by (set on Apply) — distinct from the inputs, so a background
  // refresh never picks up half-typed, unapplied filters.
  const [applied, setApplied] = useState({ search: '', status: 'ALL' });
  const [selected, setSelected] = useState<string[]>([]);
  const { run, isBusy } = useInFlight();
  const requestId = useRef(0);

  const load = useCallback(async (quiet = false, filters = applied) => {
    const current = ++requestId.current;
    if (!quiet) setLoading(true);
    try {
      const result = await apiRequest<LeadResponse>(`/api/admin/leads?accountId=${encodeURIComponent(accountScope)}&status=${encodeURIComponent(filters.status)}&q=${encodeURIComponent(filters.search)}`);
      if (current !== requestId.current) return;
      setData(result);
      setError('');
      setSelected((ids) => ids.filter((id) => result.leads.some((lead) => lead.id === id)));
    } catch (cause: any) {
      if (current === requestId.current && !quiet) setError(cause.message || 'Could not load leads.');
    } finally { if (current === requestId.current && !quiet) setLoading(false); }
  }, [accountScope, applied]);

  useEffect(() => { setSelected([]); void load(); }, [accountScope]); // eslint-disable-line react-hooks/exhaustive-deps
  useAdminPolling(() => load(true), active);

  useEffect(() => {
    if (!focus) return;
    if (focus.leadQuery !== undefined) {
      const next = { search: focus.leadQuery, status: 'ALL' };
      setSearch(next.search); setStatus('ALL'); setApplied(next);
      void load(false, next);
    }
    if (focus.openImport) {
      window.setTimeout(() => {
        document.getElementById('admin-lead-import')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        document.getElementById('admin-lead-file')?.focus();
      }, 50);
    }
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyFilters = (event?: React.FormEvent) => {
    event?.preventDefault();
    const next = { search, status };
    setApplied(next);
    void load(false, next);
  };

  const deleteLead = async (lead: CrmLead) => {
    const name = lead.fullName || lead.email || 'this CRM lead';
    const ok = await confirm({
      title: 'Delete lead?',
      message: `Delete ${name} from the CRM? Active campaign work is protected and cannot be deleted.`,
      confirmLabel: 'Delete lead',
      tone: 'danger'
    });
    if (!ok) return;
    await run(`lead:${lead.id}`, async () => {
      try {
        await apiRequest(`/api/admin/leads/${lead.id}`, { method: 'DELETE' });
        showToast('CRM lead deleted.', 'success');
        await load(true);
      } catch (cause: any) { showToast(cause.message || 'Could not delete this lead.', 'error'); }
    });
  };

  const leads = data?.leads || [];
  const selectable = leads.filter((lead) => isLinkedin(lead.linkedinUrl));
  const allSelected = selectable.length > 0 && selectable.every((lead) => selected.includes(lead.id));
  const toggle = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const filtered = applied.search || applied.status !== 'ALL';

  return (
    <div className="space-y-5">
      <LeadImportCard fileInputId="admin-lead-file" onImported={() => load(true)} />

      <Panel>
        <SectionHeader
          title="Leads"
          description={data ? `${data.total.toLocaleString()} leads in this account context. Select valid profiles to create a campaign.` : 'Leads in this account context.'}
          actions={
            <form onSubmit={applyFilters} className="flex flex-wrap gap-2" role="search" aria-label="Filter leads">
              <label className="relative">
                <span className="sr-only">Search leads</span>
                <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, company, or email" className={`${inputClass} w-56 pl-8`} />
              </label>
              <select aria-label="Lead status" value={status} onChange={(event) => setStatus(event.target.value)} className={inputClass}>
                <option value="ALL">All statuses</option>
                {LEAD_STATUSES.map((value) => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}
              </select>
              <Button size="sm" type="submit" variant="secondary" loading={loading}>Apply</Button>
            </form>
          }
        />

        {selected.length > 0 && <CreateCampaignForm leadIds={selected} onCreated={async () => { setSelected([]); await Promise.all([load(true), reloadCampaigns(true)]); navigate('campaigns'); }} />}

        {error && <div className="mt-5"><InlineError title="Could not load leads" message={error} onRetry={() => void load()} retrying={loading} /></div>}
        {!data && !error && <div className="mt-5"><SkeletonRows rows={5} label="Loading leads" /></div>}

        {data && (leads.length ? (
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <caption className="sr-only">Leads</caption>
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-10 p-2"><input type="checkbox" aria-label="Select all leads with a LinkedIn profile" checked={allSelected} onChange={(event) => setSelected(event.target.checked ? selectable.map((lead) => lead.id) : [])} /></th>
                  <th scope="col" className="p-2 font-semibold">Lead</th>
                  <th scope="col" className="p-2 font-semibold">Company</th>
                  <th scope="col" className="p-2 font-semibold">Profile</th>
                  <th scope="col" className="p-2 font-semibold">Status</th>
                  <th scope="col" className="p-2 font-semibold">Campaign</th>
                  <th scope="col" className="p-2 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((lead) => {
                  const prospect = lead.campaignProspects[0];
                  const protectedLead = !!prospect && ['PENDING', 'PROCESSING', 'INVITED'].includes(prospect.status);
                  return (
                    <tr className="border-b border-border/70" key={lead.id}>
                      <td className="p-2"><input type="checkbox" aria-label={`Select ${leadName(lead)}`} disabled={!isLinkedin(lead.linkedinUrl)} checked={selected.includes(lead.id)} onChange={() => toggle(lead.id)} /></td>
                      <td className="p-2"><p className="font-semibold text-foreground">{leadName(lead)}</p><p className="text-xs text-muted-foreground">{lead.jobTitle || lead.email || '—'}</p></td>
                      <td className="p-2">{lead.company || '—'}</td>
                      <td className="p-2">{lead.linkedinUrl
                        ? <a href={lead.linkedinUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline"><Link2 className="h-3 w-3" /> Profile</a>
                        : <span className="text-xs text-warning">Needs LinkedIn</span>}</td>
                      <td className="p-2"><Badge status={tone(prospect?.status || lead.status)} size="xs">{prospect?.status || lead.status}</Badge></td>
                      <td className="p-2 text-xs" title={prospect?.errorMessage || ''}>{prospect?.campaign.name || '—'}</td>
                      <td className="p-2">
                        <Button size="sm" variant="destructive" disabled={protectedLead} title={protectedLead ? 'Active campaign work is protected and cannot be deleted.' : undefined} loading={isBusy(`lead:${lead.id}`)} onClick={() => void deleteLead(lead)}>
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : filtered ? (
          <EmptyState title="No leads match these filters" description="Clear the search or choose another status." action={<Button size="sm" variant="secondary" onClick={() => { setSearch(''); setStatus('ALL'); const next = { search: '', status: 'ALL' }; setApplied(next); void load(false, next); }}>Clear filters</Button>} />
        ) : (
          <EmptyState icon={<FileSpreadsheet className="h-5 w-5" />} title="No leads yet" description="Import a CSV or Excel file above, or paste LinkedIn profile URLs in Setup & launch." action={<Button size="sm" variant="secondary" onClick={() => navigate('setup')}>Paste profile URLs</Button>} />
        ))}
      </Panel>
    </div>
  );
}
