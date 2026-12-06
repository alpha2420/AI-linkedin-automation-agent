import { useState } from 'react';
import { ArrowRight, BarChart3, CheckCircle2, ChevronDown, ChevronUp, RefreshCw, ShieldAlert } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { AdminDashboardPanel } from '../AdminDashboardPanel';
import { useAdmin } from './adminContext';
import { groupBySeverity, mapAttentionAction } from './attention';
import type { AttentionItem, AttentionResponse, Severity } from './types';
import { Chip, InlineError, Panel, RelativeTime, SectionHeader, SkeletonRows } from './ui';

const SEVERITY: Record<Severity, { label: string; rail: string; text: string }> = {
  critical: { label: 'Critical', rail: 'bg-danger', text: 'text-danger' },
  warning: { label: 'Needs a decision', rail: 'bg-warning', text: 'text-warning' },
  info: { label: 'For your information', rail: 'bg-info', text: 'text-info' }
};

function AttentionRow({ item, onAct, busy }: { item: AttentionItem; onAct: () => void; busy: boolean }) {
  const meta = SEVERITY[item.severity];
  return (
    <li className="relative flex flex-wrap items-start gap-4 overflow-hidden rounded-xl border border-border bg-card py-4 pl-5 pr-4">
      <span aria-hidden className={cn('absolute inset-y-0 left-0 w-1', meta.rail)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="font-semibold text-foreground">{item.title}</p>
          {typeof item.count === 'number' && item.count > 1 && <span className={cn('text-sm font-bold tabular-nums', meta.text)}>{item.count.toLocaleString()}</span>}
          <span className="sr-only">Severity: {meta.label}.</span>
        </div>
        {item.detail && <p className="mt-1 text-sm leading-6 text-muted-foreground">{item.detail}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {item.accountName && <Chip title="Account">{item.accountName}</Chip>}
          {item.campaignName && <Chip title="Campaign">{item.campaignName}</Chip>}
          <RelativeTime value={item.createdAt} className="text-xs text-muted-foreground" />
        </div>
      </div>
      <Button size="sm" variant={item.severity === 'critical' ? 'primary' : 'secondary'} loading={busy} onClick={onAct} className="shrink-0">
        {item.action.label} <ArrowRight aria-hidden className="h-3.5 w-3.5" />
      </Button>
    </li>
  );
}

export function CommandCenterPanel({ active, attention, attentionError, attentionLoading, onReloadAttention }: {
  active: boolean;
  attention: AttentionResponse | null;
  attentionError: string;
  attentionLoading: boolean;
  onReloadAttention: () => Promise<void>;
}) {
  const { accountScope, operations, navigate, openWorkspace } = useAdmin();
  const [showReport, setShowReport] = useState(false);
  const { run, isBusy } = useInFlight();

  const act = (item: AttentionItem) => {
    const intent = mapAttentionAction(item);
    if (intent.type === 'navigate') { navigate(intent.section, intent.focus); return; }
    void run(`attention:${item.id}`, async () => {
      try {
        const result = await apiRequest<{ message?: string }>(`/api/admin/accounts/${intent.accountId}/workspace/publishing/${intent.postId}/retry`, { method: 'POST' });
        showToast(result?.message || 'Post retry queued.', 'success');
        await onReloadAttention();
      } catch (error: any) {
        showToast(error.message || 'Could not retry this post. Opening the account instead.', 'error');
        navigate('accounts', { accountId: intent.accountId });
      }
    });
  };

  const items = attention?.items || [];
  const groups = groupBySeverity(items);
  const counts = attention?.counts || { critical: 0, warning: 0, info: 0 };
  const countedTotal = (counts.critical || 0) + (counts.warning || 0) + (counts.info || 0);

  return (
    <div className="space-y-5">
      {active && (
        <AdminDashboardPanel
          compact={!showReport}
          accountScope={accountScope}
          health={operations}
          onNavigate={(destination) => navigate(destination)}
          onOpenAccount={openWorkspace}
        />
      )}
      <div className="flex justify-end">
        <Button size="sm" variant="ghost" aria-expanded={showReport} onClick={() => setShowReport((value) => !value)}>
          <BarChart3 className="h-3.5 w-3.5" /> {showReport ? 'Hide full report' : 'Show full report'} {showReport ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </Button>
      </div>

      <Panel>
        <SectionHeader
          icon={<ShieldAlert className="h-5 w-5" />}
          title="Needs attention"
          description={attention
            ? countedTotal
              ? `${counts.critical} critical, ${counts.warning} to decide, ${counts.info} for information. Start with critical items.`
              : 'Nothing is waiting on you.'
            : 'Reviews, disconnected accounts, worker problems and failed jobs, in one queue.'}
          actions={<>
            {attention && <span className="text-xs text-muted-foreground">Updated <RelativeTime value={attention.generatedAt} /></span>}
            <Button size="sm" variant="secondary" loading={attentionLoading} onClick={() => void onReloadAttention()}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
          </>}
        />

        <div className="mt-5">
          {attentionError && <InlineError title="Attention queue unavailable" message={`${attentionError} The rest of the console still works; Health and Campaigns show the same signals.`} onRetry={() => void onReloadAttention()} retrying={attentionLoading} />}
          {!attention && !attentionError && <SkeletonRows rows={3} label="Loading the attention queue" />}

          {attention && groups.length === 0 && (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-success/10 text-success"><CheckCircle2 aria-hidden className="h-6 w-6" /></span>
              <p className="text-base font-semibold text-foreground">All clear</p>
              <p className="max-w-sm text-sm text-muted-foreground">No reviews, account problems or failed jobs right now. Import leads or check campaign progress while things are quiet.</p>
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="secondary" onClick={() => navigate('campaigns')}>Open campaigns</Button>
                <Button size="sm" variant="secondary" onClick={() => navigate('leads', { openImport: true })}>Import leads</Button>
              </div>
            </div>
          )}

          {groups.map((group) => (
            <section key={group.severity} aria-labelledby={`attention-${group.severity}`} className="mt-5 first:mt-0">
              <h3 id={`attention-${group.severity}`} className={cn('mb-2 text-sm font-semibold', SEVERITY[group.severity].text)}>
                {SEVERITY[group.severity].label} <span className="font-normal text-muted-foreground">({(counts[group.severity] ?? group.items.length).toLocaleString()})</span>
              </h3>
              <ul className="space-y-2">
                {group.items.map((item) => <AttentionRow key={item.id} item={item} busy={isBusy(`attention:${item.id}`)} onAct={() => act(item)} />)}
              </ul>
            </section>
          ))}
          {attention && countedTotal > items.length && (
            <p className="mt-4 text-xs text-muted-foreground">Showing the {items.length.toLocaleString()} most recent of {countedTotal.toLocaleString()} items. Resolve these to see the rest.</p>
          )}
        </div>
      </Panel>
    </div>
  );
}
