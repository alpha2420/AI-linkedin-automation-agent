import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Lock, RefreshCw, Settings, XCircle } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { apiRequest } from '../../lib/apiClient';
import { SEVERITY_ORDER } from './attention';
import type { Severity, SettingsCheck, SettingsStatus } from './types';
import { InlineError, Panel, SectionHeader, SkeletonRows } from './ui';

const SEVERITY_LABEL: Record<Severity, string> = { critical: 'Required', warning: 'Recommended', info: 'Optional' };

function CheckRow({ check }: { check: SettingsCheck }) {
  return (
    <li className="flex gap-3 rounded-xl border border-border p-4">
      {check.ok
        ? <CheckCircle2 aria-label="Passing" className="mt-0.5 h-5 w-5 shrink-0 text-success" />
        : <XCircle aria-label="Failing" className={`mt-0.5 h-5 w-5 shrink-0 ${check.severity === 'critical' ? 'text-danger' : check.severity === 'warning' ? 'text-warning' : 'text-muted-foreground'}`} />}
      <div className="min-w-0">
        <p className="font-semibold text-foreground">{check.label}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{check.detail}</p>
        {!check.ok && check.fix && <p className="mt-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-foreground"><span className="font-semibold">How to fix:</span> {check.fix}</p>}
      </div>
    </li>
  );
}

export function SettingsPanel() {
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setStatus(await apiRequest<SettingsStatus>('/api/admin/settings/status')); setError(''); }
    catch (cause: any) { setError(cause.message || 'Could not load the settings status.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const failing = status?.checks.filter((check) => !check.ok) || [];

  return (
    <div className="space-y-5">
      <Panel>
        <SectionHeader
          icon={<Settings className="h-5 w-5" />}
          title="Configuration checks"
          description="Whether the server has what it needs to run outreach safely."
          actions={<Button size="sm" variant="secondary" loading={loading} onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5" /> Re-check</Button>}
        />
        <p className="mt-4 flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
          <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Secret values are never shown here or sent to the browser — only whether each one is set. Change them in the server environment and restart.
        </p>
        {status && (
          <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <div><dt className="text-xs text-muted-foreground">Environment</dt><dd className="font-semibold text-foreground">{status.nodeEnv}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Admin emails configured</dt><dd className="font-semibold tabular-nums text-foreground">{status.adminEmailCount}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Checks passing</dt><dd className="font-semibold tabular-nums text-foreground">{status.checks.length - failing.length} of {status.checks.length}</dd></div>
          </dl>
        )}
      </Panel>

      {error && <InlineError title="Settings status unavailable" message={error} onRetry={() => void load()} retrying={loading} />}
      {!status && !error && <SkeletonRows rows={4} label="Checking configuration" />}

      {status && SEVERITY_ORDER.map((severity) => {
        const checks = status.checks.filter((check) => check.severity === severity);
        if (!checks.length) return null;
        const failed = checks.filter((check) => !check.ok).length;
        return (
          <Panel key={severity}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-foreground">{SEVERITY_LABEL[severity]}</h3>
              <Badge status={failed ? (severity === 'critical' ? 'danger' : severity === 'warning' ? 'warning' : 'neutral') : 'success'}>{failed ? `${failed} to fix` : 'All passing'}</Badge>
            </div>
            <ul className="mt-4 space-y-3">
              {[...checks].sort((a, b) => Number(a.ok) - Number(b.ok)).map((check) => <CheckRow key={check.key} check={check} />)}
            </ul>
          </Panel>
        );
      })}
    </div>
  );
}
