import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Pause, Play, RefreshCw, Send, Trash2, X, XCircle } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import { CampaignReviewPanel } from './CampaignReview';
import { total, tone } from './format';
import type { AdminFocus, BulkStatusResult, Campaign } from './types';
import { InlineError, Panel, SectionHeader, SkeletonRows } from './ui';

const STARTABLE = ['PAUSED', 'READY', 'DRAFT', 'WAITING'];

function AccountCell({ campaign }: { campaign: Campaign }) {
  const { accountForCampaign } = useAdmin();
  if (campaign.linkedInAccount) return <>{campaign.linkedInAccount.name}<br /><span className="text-xs text-muted-foreground">{campaign.linkedInAccount.username}</span></>;
  const fallback = accountForCampaign(campaign);
  if (fallback) return <><span className="text-foreground">{fallback.name}</span><br /><span className="text-xs text-muted-foreground">Legacy default account</span></>;
  return <Badge status="warning" size="xs">Unassigned</Badge>;
}

function BulkResultCell({ result }: { result?: BulkStatusResult }) {
  if (!result) return null;
  return result.ok
    ? <span className="mt-1 inline-flex items-center gap-1 text-xs text-success"><CheckCircle2 aria-hidden className="h-3.5 w-3.5" /> {result.status ? `Now ${result.status.toLowerCase()}` : 'Updated'}</span>
    : <span className="mt-1 inline-flex items-start gap-1 text-xs text-danger"><XCircle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {result.error || 'Not changed'}</span>;
}

export function CampaignsPanel({ focus }: { focus: AdminFocus | null }) {
  const { campaigns, campaignsLoaded, campaignsError, accountScope, accountsData, reloadCampaigns, reloadAccounts, reloadAttention, confirm, navigate } = useAdmin();
  const [reviewCampaignId, setReviewCampaignId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [results, setResults] = useState<Record<string, BulkStatusResult>>({});
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const { run, isBusy } = useInFlight();

  const scopedCampaigns = useMemo(() => accountScope === 'ALL' ? campaigns : campaigns.filter((campaign) => {
    if (campaign.linkedInAccount?.id === accountScope) return true;
    const scoped = accountsData.accounts.find((account) => account.id === accountScope);
    return !campaign.linkedInAccount && Boolean(scoped && campaign.user?.id === scoped.owner.id &&
      accountsData.accounts.find((account) => account.owner.id === scoped.owner.id)?.id === scoped.id);
  }), [campaigns, accountScope, accountsData.accounts]);

  useEffect(() => {
    setSelected((current) => current.filter((id) => scopedCampaigns.some((campaign) => campaign.id === id)));
  }, [scopedCampaigns]);
  useEffect(() => { setReviewCampaignId(null); }, [accountScope]);

  useEffect(() => {
    if (!focus) return;
    const target = focus.reviewCampaignId || focus.campaignId;
    if (!target) return;
    setHighlightId(target);
    if (focus.reviewCampaignId) setReviewCampaignId(focus.reviewCampaignId);
    window.setTimeout(() => {
      const anchor = focus.reviewCampaignId ? 'admin-campaign-review' : `admin-campaign-${target}`;
      document.getElementById(anchor)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }, 80);
  }, [focus]);

  const reviewCampaign = reviewCampaignId ? campaigns.find((campaign) => campaign.id === reviewCampaignId) || null : null;

  const refresh = () => reloadCampaigns();
  const afterChange = async () => { await Promise.all([reloadCampaigns(true), reloadAccounts(true), reloadAttention(true)]); };

  const changeCampaign = (campaign: Campaign, status: 'RUNNING' | 'PAUSED') => run(`${campaign.id}:${status}`, async () => {
    try {
      await apiRequest(`/api/admin/campaigns/${campaign.id}/status`, { method: 'PATCH', body: { status } });
      showToast(`${campaign.name} is now ${status.toLowerCase()}.`, 'success');
      await afterChange();
    } catch (error: any) { showToast(error.message || 'Could not update the campaign.', 'error'); }
  });

  const deleteCampaign = async (campaign: Campaign) => {
    const ok = await confirm({
      title: `Delete ${campaign.name}?`,
      message: 'Campaigns with sent invitations are protected and cannot be deleted.',
      confirmLabel: 'Delete campaign',
      tone: 'danger'
    });
    if (!ok) return;
    await run(`campaign:${campaign.id}`, async () => {
      try {
        await apiRequest(`/api/admin/campaigns/${campaign.id}`, { method: 'DELETE' });
        showToast('Campaign deleted.', 'success');
        await afterChange();
      } catch (error: any) { showToast(error.message || 'Could not delete this campaign.', 'error'); }
    });
  };

  const bulkChange = async (status: 'PAUSED' | 'RUNNING') => {
    const count = selected.length;
    if (!count) return;
    const ok = await confirm(status === 'PAUSED' ? {
      title: `Pause ${count} campaign${count === 1 ? '' : 's'}?`,
      message: 'Queued invitations stop being sent. No LinkedIn invitations are deleted, and you can resume later.',
      confirmLabel: `Pause ${count}`,
      tone: 'danger'
    } : {
      title: `Resume ${count} campaign${count === 1 ? '' : 's'}?`,
      message: 'Resumed campaigns start sending again within each account’s daily limit and working hours. Campaigns with unresolved invitation reviews or no assigned account are refused and reported per row.',
      confirmLabel: `Resume ${count}`
    });
    if (!ok) return;
    await run(`bulk:${status}`, async () => {
      try {
        const response = await apiRequest<{ results: BulkStatusResult[] }>('/api/admin/campaigns/bulk-status', { method: 'POST', body: { campaignIds: selected, status } });
        const map = Object.fromEntries((response.results || []).map((result) => [result.campaignId, result]));
        setResults(map);
        const okCount = (response.results || []).filter((result) => result.ok).length;
        const failed = (response.results || []).length - okCount;
        showToast(`${okCount} campaign${okCount === 1 ? '' : 's'} ${status === 'PAUSED' ? 'paused' : 'resumed'}${failed ? `; ${failed} not changed — see the table` : ''}.`, failed ? 'info' : 'success');
        setSelected([]);
        await afterChange();
      } catch (error: any) { showToast(error.message || 'Bulk update failed. No campaign status was confirmed.', 'error'); }
    });
  };

  const allSelected = scopedCampaigns.length > 0 && scopedCampaigns.every((campaign) => selected.includes(campaign.id));
  const toggle = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const hasResults = Object.keys(results).length > 0;

  return (
    <div className="space-y-5">
      <Panel>
        <SectionHeader
          icon={<Send className="h-5 w-5" />}
          title="Campaign control"
          description="Select an account, inspect invitation outcomes, then start or pause its campaigns. Limits and working hours remain enforced by the worker."
          actions={<Button size="sm" variant="secondary" onClick={() => void refresh()}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>}
        />

        {selected.length > 0 && (
          <div role="region" aria-label="Bulk actions" className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent/5 p-3">
            <p className="text-sm font-semibold text-foreground">{selected.length} selected</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" loading={isBusy('bulk:PAUSED')} onClick={() => void bulkChange('PAUSED')}><Pause className="h-3.5 w-3.5" /> Pause selected</Button>
              <Button size="sm" loading={isBusy('bulk:RUNNING')} onClick={() => void bulkChange('RUNNING')}><Play className="h-3.5 w-3.5" /> Resume selected</Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected([])}><X className="h-3.5 w-3.5" /> Clear</Button>
            </div>
          </div>
        )}
        {hasResults && (
          <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>Bulk results are shown under each campaign status.</span>
            <Button size="sm" variant="ghost" onClick={() => setResults({})}>Dismiss results</Button>
          </div>
        )}

        {campaignsError && <div className="mt-5"><InlineError title="Could not load campaigns" message={campaignsError} onRetry={() => void refresh()} /></div>}

        {!campaignsLoaded ? !campaignsError && <div className="mt-5"><SkeletonRows rows={4} label="Loading campaigns" /></div> : scopedCampaigns.length ? (
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <caption className="sr-only">Campaigns in this account context</caption>
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-10 p-2"><input type="checkbox" aria-label="Select all campaigns" checked={allSelected} onChange={(event) => setSelected(event.target.checked ? scopedCampaigns.map((campaign) => campaign.id) : [])} /></th>
                  <th scope="col" className="p-2 font-semibold">Campaign</th>
                  <th scope="col" className="p-2 font-semibold">Account</th>
                  <th scope="col" className="p-2 font-semibold">Status</th>
                  <th scope="col" className="p-2 font-semibold">Prospects</th>
                  <th scope="col" className="p-2 font-semibold">Sent / queued / failed</th>
                  <th scope="col" className="p-2 font-semibold">Needs review</th>
                  <th scope="col" className="p-2 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {scopedCampaigns.map((campaign) => {
                  const counts = campaign.counts || {};
                  const reviewCount = counts.REVIEW_REQUIRED || 0;
                  const canStart = STARTABLE.includes(campaign.status);
                  return (
                    <tr id={`admin-campaign-${campaign.id}`} key={campaign.id} className={cn('scroll-mt-36 xl:scroll-mt-24 border-b border-border/70 align-top', highlightId === campaign.id && 'bg-accent/5')}>
                      <td className="p-2"><input type="checkbox" aria-label={`Select ${campaign.name}`} checked={selected.includes(campaign.id)} onChange={() => toggle(campaign.id)} /></td>
                      <td className="p-2"><p className="font-semibold text-foreground">{campaign.name}</p><p className="text-xs text-muted-foreground">{campaign.user?.email || 'Legacy campaign'} · {campaign.dailyLimit}/day</p></td>
                      <td className="p-2"><AccountCell campaign={campaign} /></td>
                      <td className="p-2"><Badge status={tone(campaign.status)}>{campaign.status}</Badge><div><BulkResultCell result={results[campaign.id]} /></div></td>
                      <td className="p-2 tabular-nums">{total(counts)}</td>
                      <td className="p-2 tabular-nums">{counts.INVITED || 0} / {(counts.PENDING || 0) + (counts.PROCESSING || 0)} / {counts.FAILED || 0}</td>
                      <td className="p-2">{reviewCount ? <Button size="sm" variant="secondary" onClick={() => { setReviewCampaignId(campaign.id); window.setTimeout(() => document.getElementById('admin-campaign-review')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 50); }}>{reviewCount} to review</Button> : '—'}</td>
                      <td className="p-2">
                        <div className="flex flex-wrap gap-2">
                          {campaign.status === 'RUNNING'
                            ? <Button size="sm" variant="secondary" loading={isBusy(campaign.id + ':PAUSED')} onClick={() => void changeCampaign(campaign, 'PAUSED')}><Pause className="h-3.5 w-3.5" /> Pause</Button>
                            : canStart
                              ? <Button size="sm" disabled={!campaign.linkedInAccount || reviewCount > 0} title={reviewCount ? 'Resolve invitation reviews first.' : !campaign.linkedInAccount ? 'Assign an account first.' : undefined} loading={isBusy(campaign.id + ':RUNNING')} onClick={() => void changeCampaign(campaign, 'RUNNING')}><Play className="h-3.5 w-3.5" /> Start</Button>
                              : <span className="text-xs text-muted-foreground">No action</span>}
                          <Button size="sm" variant="destructive" disabled={campaign.status === 'RUNNING'} title={campaign.status === 'RUNNING' ? 'Pause the campaign before deleting it.' : undefined} loading={isBusy('campaign:' + campaign.id)} onClick={() => void deleteCampaign(campaign)}><Trash2 className="h-3.5 w-3.5" /> Delete</Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={<Send className="h-5 w-5" />}
            title="No campaigns in this account context"
            description="Select leads with LinkedIn profiles, then create a paused campaign from them."
            action={<Button size="sm" onClick={() => navigate('leads')}>Select leads</Button>}
          />
        )}
      </Panel>

      {reviewCampaign && <CampaignReviewPanel key={reviewCampaign.id} campaign={reviewCampaign} onClose={() => setReviewCampaignId(null)} onSaved={afterChange} />}
      {reviewCampaignId && !reviewCampaign && campaignsLoaded && (
        <InlineError title="Campaign not found" message="This campaign is no longer in the list. It may have been deleted." onRetry={() => setReviewCampaignId(null)} />
      )}
    </div>
  );
}
