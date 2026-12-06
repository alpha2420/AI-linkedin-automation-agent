import { useEffect, useId, useState } from 'react';
import { OctagonX } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { EMERGENCY_CONFIRM_WORD, validateEmergencyStop } from './emergency';
import { dateTime, inputClass } from './format';
import type { EmergencyStopResult } from './types';

export function EmergencyStopModal({ open, onClose, onStopped }: { open: boolean; onClose: () => void; onStopped: () => void }) {
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<EmergencyStopResult | null>(null);
  const reasonId = useId();
  const confirmId = useId();

  useEffect(() => {
    if (!open) return;
    setReason(''); setTyped(''); setTouched(false); setError(''); setResult(null);
  }, [open]);

  const validation = validateEmergencyStop(reason, typed);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!validation.ready || submitting) return;
    setSubmitting(true); setError('');
    try {
      const response = await apiRequest<EmergencyStopResult>('/api/admin/emergency-stop', { method: 'POST', body: { reason: reason.trim(), confirm: EMERGENCY_CONFIRM_WORD } });
      setResult(response);
      showToast(`Emergency stop applied: ${response.pausedCampaigns} campaigns paused, chat automation off on ${response.disabledChatAutomation} accounts.`, 'success');
      onStopped();
    } catch (cause: any) { setError(cause.message || 'The emergency stop did not complete. Nothing was confirmed as paused.'); }
    finally { setSubmitting(false); }
  };

  return (
    <Modal open={open} onClose={onClose} size="sm" title={<span className="flex items-center gap-2 text-danger"><OctagonX aria-hidden className="h-4 w-4" /> Emergency stop</span>}>
      {result ? (
        <div className="space-y-4" role="status">
          <p className="text-sm text-foreground">Outreach is stopped. Campaigns stay paused until you resume them.</p>
          <dl className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-border p-3"><dt className="text-xs text-muted-foreground">Campaigns paused</dt><dd className="mt-1 text-2xl font-bold tabular-nums text-foreground">{result.pausedCampaigns}</dd></div>
            <div className="rounded-xl border border-border p-3"><dt className="text-xs text-muted-foreground">Chat automation turned off</dt><dd className="mt-1 text-2xl font-bold tabular-nums text-foreground">{result.disabledChatAutomation}</dd></div>
          </dl>
          <p className="text-xs text-muted-foreground">Stopped at {dateTime(result.stoppedAt)}. The reason is recorded in Activity.</p>
          <div className="flex justify-end"><Button size="sm" onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-4">
          <p className="text-sm leading-6 text-muted-foreground">
            Pauses every running campaign and turns off chat automation on every account. Nothing already sent is withdrawn, and no LinkedIn invitations or messages are deleted. Campaigns stay paused until someone resumes them.
          </p>
          <div>
            <label htmlFor={reasonId} className="text-sm font-medium text-foreground">Reason</label>
            <textarea
              id={reasonId}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. LinkedIn flagged an account; pausing all outreach while we investigate"
              aria-invalid={touched && Boolean(validation.reasonError)}
              aria-describedby={`${reasonId}-error`}
              className={cn(inputClass, 'mt-1 h-20 w-full py-2')}
            />
            {touched && validation.reasonError && <p id={`${reasonId}-error`} className="mt-1 text-xs text-danger">{validation.reasonError}</p>}
          </div>
          <div>
            <label htmlFor={confirmId} className="text-sm font-medium text-foreground">Type <b>{EMERGENCY_CONFIRM_WORD}</b> to confirm</label>
            <input
              id={confirmId}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={touched && Boolean(validation.confirmError)}
              aria-describedby={`${confirmId}-error`}
              className={cn(inputClass, 'mt-1 w-full font-semibold tracking-widest')}
            />
            {touched && validation.confirmError && <p id={`${confirmId}-error`} className="mt-1 text-xs text-danger">{validation.confirmError}</p>}
          </div>
          {error && <p role="alert" className="rounded-lg bg-danger/10 p-3 text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" variant="destructive" disabled={!validation.ready} loading={submitting}>Stop all outreach</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
