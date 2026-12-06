import { useMemo } from 'react';
import { Activity, Building2, Monitor, Pause, RefreshCw } from 'lucide-react';
import { Badge, type BadgeStatus } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { useAdmin } from './adminContext';
import { tone } from './format';
import type { OperationsAccount, OperationsHealth } from './types';
import { useAccountActions } from './useAccountActions';
import { InlineError, Panel, RelativeTime, SectionHeader, Skeleton, SkeletonCards } from './ui';

function StatusTile({ title, badge, badgeTone, headline, detail }: { title: string; badge: string; badgeTone: BadgeStatus; headline: React.ReactNode; detail: string }) {
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-muted-foreground">{title}</p>
        <Badge status={badgeTone} size="xs">{badge}</Badge>
      </div>
      <p className="mt-3 text-sm font-semibold text-foreground">{headline}</p>
      <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}

function SystemStatus({ operations }: { operations: OperationsHealth }) {
  const { worker, queue, proxy } = operations;
  const proxyReady = proxy.configured && proxy.authenticationConfigured;
  return <>
    <div className="mt-5 grid gap-3 md:grid-cols-3">
      <StatusTile
        title="Queue worker"
        badge={worker.status}
        badgeTone={tone(worker.status)}
        headline={worker.lastHeartbeatAt ? <>Last heartbeat <RelativeTime value={worker.lastHeartbeatAt} /></> : 'No worker heartbeat recorded'}
        detail="A healthy idle worker remains ready even when no campaigns are running."
      />
      <StatusTile
        title="Job queue"
        badge={queue.processing ? 'WORKING' : queue.pending ? 'QUEUED' : 'CLEAR'}
        badgeTone={queue.processing ? 'warning' : queue.pending ? 'info' : 'success'}
        headline={`${queue.pending} pending · ${queue.processing} processing`}
        detail={`${queue.failedLast24Hours} failed job${queue.failedLast24Hours === 1 ? '' : 's'} in the past 24 hours.`}
      />
      <StatusTile
        title="Automation proxy"
        badge={proxy.configured ? (proxy.authenticationConfigured ? 'READY' : 'AUTH MISSING') : 'NOT CONFIGURED'}
        badgeTone={proxyReady ? 'success' : 'warning'}
        headline={proxy.configured ? 'Proxy browser routing is configured' : 'Browsers would use the server network'}
        detail="Proxy endpoint and credentials remain server-only."
      />
    </div>
    {operations.warnings.length > 0 && (
      <div className="mt-5 rounded-xl border border-warning/30 bg-warning/10 p-4">
        <p className="text-sm font-semibold text-foreground">Needs attention</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {operations.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      </div>
    )}
  </>;
}

function AccountHealthCard({ account }: { account: OperationsAccount }) {
  const { openLiveBrowser, openWorkspace } = useAdmin();
  const { browserAction, pauseAccountCampaigns, isBusy } = useAccountActions();
  const runningCampaigns = account.campaigns.filter((campaign) => campaign.status === 'RUNNING').length;
  const sent = account.campaigns.reduce((sum, campaign) => sum + (campaign.invited || 0), 0);
  const queued = account.campaigns.reduce((sum, campaign) => sum + (campaign.pending || 0) + (campaign.processing || 0), 0);
  const browserLive = account.browser.status === 'RUNNING';
  const browserLabel = browserLive
    ? (account.browser.loginCheckAvailable ? (account.browser.loggedIn ? 'Browser signed in' : 'Browser sign-in needed') : 'Browser live')
    : 'Browser closed';

  return (
    <article className="rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-foreground">{account.name}</h3>
            <Badge status={tone(account.readiness.status)}>{account.readiness.status}</Badge>
            <Badge status={browserLive ? 'success' : 'neutral'}>{browserLabel}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{account.username} · {account.dailyLimit}/day · {account.timezone}</p>
        </div>
        <Badge status={tone(account.status)} size="xs">{account.status}</Badge>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-3 text-center">
        {[['Running', runningCampaigns], ['Sent', sent], ['Queued', queued]].map(([label, value]) => (
          <div key={label}><dd className="text-lg font-bold tabular-nums text-foreground">{value}</dd><dt className="text-xs text-muted-foreground">{label}</dt></div>
        ))}
      </dl>

      {account.readiness.issues.length > 0
        ? <ul className="mt-4 list-disc space-y-1.5 rounded-lg border border-warning/25 bg-warning/5 p-3 pl-7 text-xs text-muted-foreground">{account.readiness.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
        : <p className="mt-4 rounded-lg border border-success/25 bg-success/5 p-3 text-xs text-muted-foreground">Ready for account work. Keep the daily limit and working hours within the account’s plan.</p>}

      {account.failures.length > 0 && (
        <div className="mt-3 rounded-lg border border-danger/20 bg-danger/5 p-3">
          <p className="text-xs font-semibold text-danger">Recent outreach errors</p>
          {account.failures.map((failure) => <p key={failure} className="mt-1 line-clamp-2 text-xs text-muted-foreground">{failure}</p>)}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" disabled={account.status === 'ARCHIVED' || browserLive} loading={isBusy(`${account.id}:launch`)} onClick={() => void browserAction(account, 'launch')}>
          <Monitor className="h-3.5 w-3.5" /> {browserLive ? 'Browser live' : 'Launch browser'}
        </Button>
        {browserLive && <Button size="sm" variant="secondary" onClick={() => openLiveBrowser(account)}><Monitor className="h-3.5 w-3.5" /> View browser</Button>}
        {runningCampaigns > 0 && (
          <Button size="sm" variant="destructive" loading={isBusy(`${account.id}:pause-campaigns`)} onClick={() => void pauseAccountCampaigns(account)}>
            <Pause className="h-3.5 w-3.5" /> Pause {runningCampaigns} campaign{runningCampaigns === 1 ? '' : 's'}
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={() => openWorkspace(account.id)}><Building2 className="h-3.5 w-3.5" /> Open workspace</Button>
      </div>
    </article>
  );
}

export function HealthPanel() {
  const { operations, operationsLoading, operationsError, reloadOperations, accountScope, navigate } = useAdmin();
  const scopedAccounts = useMemo(
    () => operations?.accounts.filter((account) => accountScope === 'ALL' || account.id === accountScope) || [],
    [operations, accountScope]
  );

  return (
    <div className="space-y-5">
      <Panel>
        <SectionHeader
          icon={<Activity className="h-5 w-5" />}
          title="Account health & campaign control"
          description="Check readiness before starting outreach. This page never exposes credentials, cookies, or passwords."
          actions={<Button size="sm" variant="secondary" onClick={() => void reloadOperations()} loading={operationsLoading}><RefreshCw className="h-3.5 w-3.5" /> Refresh health</Button>}
        />
        {operationsError && !operations && <div className="mt-5"><InlineError title="Health check unavailable" message={operationsError} onRetry={() => void reloadOperations()} retrying={operationsLoading} /></div>}
        {operationsError && operations && <p role="alert" className="mt-3 text-xs text-danger">Showing the last successful check. Refresh failed: {operationsError}</p>}
        {!operations && !operationsError && (
          <div role="status" className="mt-5 grid gap-3 md:grid-cols-3">
            <span className="sr-only">Checking worker, queue, proxy, and account readiness…</span>
            {[0, 1, 2].map((key) => <Skeleton key={key} className="h-28 rounded-xl" />)}
          </div>
        )}
        {operations && <SystemStatus operations={operations} />}
      </Panel>

      {!operations && !operationsError && <SkeletonCards label="Loading account readiness" />}

      {operations && (scopedAccounts.length ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {scopedAccounts.map((account) => <AccountHealthCard key={account.id} account={account} />)}
        </div>
      ) : (
        <Panel>
          <EmptyState title="No managed accounts in this context" description="Add a LinkedIn account to start tracking its readiness." action={<Button size="sm" onClick={() => navigate('accounts', { openAddAccount: true })}>Add account</Button>} />
        </Panel>
      ))}

      {operations && operations.failures.length > 0 && (
        <Panel>
          <SectionHeader as="h3" title="Recent worker failures" description="These are local queue records. Inspect the affected account before any manual retry." />
          <ul className="mt-4 space-y-3">
            {operations.failures.map((failure) => (
              <li key={failure.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge status="danger" size="xs">{failure.type.replaceAll('_', ' ')}</Badge>
                  <RelativeTime value={failure.updatedAt} className="text-xs text-muted-foreground" />
                </div>
                <p className="mt-2 text-sm text-foreground">{failure.error || 'The worker reported a failure without additional details.'}</p>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
