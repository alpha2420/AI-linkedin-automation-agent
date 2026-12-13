import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleDashed, Stethoscope, XCircle } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { Spinner } from '../../components/ui/Spinner';
import { OptionCard } from './OptionCard';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';

type CheckStatus = 'ok' | 'warn' | 'fail' | 'skipped';
interface HealthItem { id: string; label: string; status: CheckStatus; detail: string; usedFor: string }
interface HealthReport { checkedAt: string; overall: CheckStatus; items: HealthItem[] }

const ICON: Record<CheckStatus, { icon: typeof CheckCircle2; cls: string; word: string }> = {
  ok: { icon: CheckCircle2, cls: 'text-success', word: 'Working' },
  warn: { icon: AlertTriangle, cls: 'text-warning', word: 'Check' },
  fail: { icon: XCircle, cls: 'text-danger', word: 'Not working' },
  skipped: { icon: CircleDashed, cls: 'text-muted-foreground', word: 'Skipped' },
};

const SUMMARY: Record<CheckStatus, { text: string; cls: string }> = {
  ok: { text: 'Everything we need on LinkedIn was found.', cls: 'bg-success/10 text-emerald-800' },
  warn: { text: 'Mostly fine. See the items marked "Check".', cls: 'bg-highlight-soft text-highlight-foreground' },
  fail: { text: 'Something isn’t working. Please send this report to support.', cls: 'bg-danger/10 text-rose-800' },
  skipped: { text: 'Nothing could be checked yet.', cls: 'bg-muted text-muted-foreground' },
};

const inputCls = 'w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';

/** Settings → LinkedIn account: a read-only check of every LinkedIn page the app relies on. */
export function HealthCheckCard({ signedIn }: { signedIn: boolean }) {
  const [profileUrl, setProfileUrl] = useState('');
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<HealthReport | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ report: HealthReport | null; failed: string | null }>('/api/automation/health-check/latest')
      .then((d) => { setReport(d.report); setFailed(d.failed); })
      .catch(() => {});
  }, []);

  const run = async () => {
    setRunning(true);
    setFailed(null);
    try {
      const { jobId } = await apiRequest<{ jobId: string }>('/api/automation/health-check', { method: 'POST', body: { profileUrl: profileUrl.trim() } });
      // About a minute: it visits six LinkedIn pages at a human pace.
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        const job = (await apiRequest<any[]>('/api/automation/jobs').catch(() => [])).find((j) => j.id === jobId);
        if (!job || !['COMPLETED', 'FAILED'].includes(job.status)) continue;
        if (job.status === 'FAILED') {
          setFailed(job.error || 'The check could not finish.');
        } else {
          try { setReport(JSON.parse(job.result)); } catch { setFailed('The check finished but its report could not be read.'); }
        }
        return;
      }
      showToast('The check is still running. Come back to this page in a minute to see the report.', 'info');
    } catch (e: any) {
      showToast(e?.message || 'Could not start the health check.', 'error');
    } finally {
      setRunning(false);
    }
  };

  return (
    <OptionCard icon={<Stethoscope className="h-[18px] w-[18px]" />} title="LinkedIn health check"
      description="Looks at the LinkedIn pages we use. Nothing is clicked, typed or sent. Takes about a minute.">
      <label className="block space-y-1">
        <span className="text-xs font-semibold text-muted-foreground">Prospect profile to test (optional)</span>
        <input value={profileUrl} onChange={(e) => setProfileUrl(e.target.value)} className={inputCls}
          placeholder="https://www.linkedin.com/in/someone/" autoComplete="off" spellCheck={false} />
        <span className="block text-xs text-muted-foreground">Someone you are not connected to yet, so the Connect button can be checked.</span>
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" className="rounded-xl" disabled={running} onClick={() => void run()}>
          {running ? <><Spinner size="sm" className="text-current" /> Checking…</> : 'Run check'}
        </Button>
        {!signedIn && <span className="text-xs text-muted-foreground">For a full check, start the browser and sign in first.</span>}
      </div>

      {failed && <p role="alert" className="rounded-lg bg-danger/10 p-3 text-sm text-danger">{failed}</p>}

      {report && (
        <div className="space-y-2">
          <div className={cn('rounded-2xl px-4 py-3 text-xs font-semibold', SUMMARY[report.overall].cls)}>
            {SUMMARY[report.overall].text}
            <span className="ml-1 font-normal opacity-80">Checked {new Date(report.checkedAt).toLocaleString()}.</span>
          </div>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {report.items.map((item) => {
              const s = ICON[item.status];
              return (
                <li key={item.id} className="flex gap-3 px-4 py-3">
                  <s.icon className={cn('mt-0.5 h-4 w-4 shrink-0', s.cls)} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <p className="text-sm font-semibold text-foreground">{item.label}</p>
                      <span className={cn('text-xs font-semibold', s.cls)}>{s.word}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{item.detail}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground/80">Used for: {item.usedFor}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </OptionCard>
  );
}
