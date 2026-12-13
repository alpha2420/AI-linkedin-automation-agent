import { AlertTriangle, Ban, Check, Clock, ExternalLink, Loader2, PencilLine, RotateCcw, X } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { PlatformLogo } from './PlatformLogo';
import { PLATFORM_META, TARGET_STATUS_META, canCancel, canRetry, shortWhen, type RetryChoices, type Target, type TargetStatus } from './platformModel';

const STATUS_ICON: Record<TargetStatus, typeof Check> = {
  DRAFT: PencilLine, SCHEDULED: Clock, PROCESSING: Loader2, PUBLISHED: Check, FAILED: AlertTriangle, MISSED: AlertTriangle, CANCELLED: Ban,
};

/**
 * One chip per destination: logo + status icon + status text (never colour alone).
 * `compact` (calendar, library rows) keeps the text for screen readers and the tooltip only.
 */
export function TargetStatusChips({ targets, compact = false, max, onRetry, onCancel, busyId, retryChoices }: {
  targets: Target[];
  compact?: boolean;
  /** Show at most this many chips, then "+n". */
  max?: number;
  onRetry?: (t: Target, connectionId?: string) => void;
  onCancel?: (t: Target) => void;
  busyId?: string | null;
  /** Shown under that destination: which connection to retry with. */
  retryChoices?: RetryChoices | null;
}) {
  const shown = max ? targets.slice(0, max) : targets;
  const extra = targets.length - shown.length;

  if (compact) {
    return (
      <span className="inline-flex items-center gap-1">
        {shown.map((t) => {
          const meta = TARGET_STATUS_META[t.status];
          const text = `${PLATFORM_META[t.platform].name}: ${meta.label}${t.lastError && t.status === 'FAILED' ? ` (${t.lastError})` : ''}`;
          return (
            <span key={t.id} title={text} className="relative inline-flex">
              <PlatformLogo platform={t.platform} size={14} title="" />
              <span className={cn('absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-card', meta.dot, t.status === 'PROCESSING' && 'animate-pulse')} />
              <span className="sr-only">{text}</span>
            </span>
          );
        })}
        {extra > 0 && <span className="text-[10px] font-semibold text-muted-foreground">+{extra}</span>}
      </span>
    );
  }

  return (
    <ul className="space-y-1.5" aria-label="Destinations">
      {shown.map((t) => {
        const meta = TARGET_STATUS_META[t.status];
        const Icon = STATUS_ICON[t.status];
        const busy = busyId === t.id;
        return (
          <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
            <PlatformLogo platform={t.platform} size={20} title="" />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-foreground">
                {PLATFORM_META[t.platform].name}
                {t.connectionLabel && <span className="truncate text-xs font-normal text-muted-foreground">{t.connectionLabel}</span>}
              </span>
              <span className={cn('flex items-center gap-1 text-xs font-semibold', meta.text)}>
                <Icon className={cn('h-3.5 w-3.5', t.status === 'PROCESSING' && 'animate-spin')} aria-hidden />
                {meta.label}
                <span className="font-normal text-muted-foreground">
                  {t.status === 'PUBLISHED' && t.publishedAt ? ` · ${shortWhen(t.publishedAt)}` : t.status === 'SCHEDULED' ? ` · ${shortWhen(t.scheduledTime)}` : ''}
                </span>
              </span>
              {(t.status === 'FAILED' || t.status === 'MISSED') && t.lastError && <span className="mt-0.5 block text-xs text-rose-700">{t.lastError}</span>}
            </span>
            {t.status === 'PUBLISHED' && t.externalUrl && (
              <a href={t.externalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-primary hover:bg-primary/10">
                Open <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {onRetry && canRetry(t) && (
              <button type="button" disabled={busy} onClick={() => onRetry(t)} aria-label={`Retry ${PLATFORM_META[t.platform].name}`}
                className="inline-flex items-center gap-1 rounded-lg bg-primary/10 px-2 py-1 text-xs font-semibold text-primary hover:bg-primary/15 disabled:opacity-50">
                <RotateCcw className={cn('h-3 w-3', busy && 'animate-spin')} /> Retry
              </button>
            )}
            {onCancel && canCancel(t) && (
              <button type="button" disabled={busy} onClick={() => onCancel(t)} aria-label={`Cancel ${PLATFORM_META[t.platform].name}`}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50">
                <X className="h-3 w-3" /> Cancel
              </button>
            )}
            {onRetry && canRetry(t) && retryChoices?.targetId === t.id && (
              <div role="group" aria-label={retryChoices.message} className="flex w-full flex-wrap items-center gap-2 border-t border-border pt-2">
                <span className="text-xs text-muted-foreground">{retryChoices.message}</span>
                {retryChoices.options.map((c) => (
                  <button key={c.id} type="button" disabled={busy} onClick={() => onRetry(t, c.id)}
                    className="max-w-full truncate rounded-lg border border-border px-2 py-1 text-xs font-semibold text-foreground hover:bg-primary/10 disabled:opacity-50">
                    {c.label}
                  </button>
                ))}
              </div>
            )}
          </li>
        );
      })}
      {extra > 0 && <li className="text-xs text-muted-foreground">+{extra} more</li>}
    </ul>
  );
}
