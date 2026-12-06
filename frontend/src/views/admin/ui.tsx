import type { ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { dateTime, relativeTime } from './format';

/** Consistent heading row for every admin card. */
export function SectionHeader({ title, description, icon, actions, as = 'h2' }: {
  title: ReactNode; description?: ReactNode; icon?: ReactNode; actions?: ReactNode; as?: 'h2' | 'h3';
}) {
  const Heading = as;
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {icon && <span aria-hidden className="text-accent">{icon}</span>}
          <Heading className={cn('font-bold text-foreground', as === 'h2' ? 'text-lg' : 'text-base')}>{title}</Heading>
        </div>
        {description && <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({ children, className, tone, id, labelledBy }: {
  children: ReactNode; className?: string; tone?: 'accent' | 'warning' | 'danger'; id?: string; labelledBy?: string;
}) {
  const border = tone === 'accent' ? 'border-accent/30' : tone === 'warning' ? 'border-warning/30' : tone === 'danger' ? 'border-danger/30' : 'border-border';
  return (
    <section id={id} aria-labelledby={labelledBy} className={cn('rounded-2xl border bg-card p-5 shadow-sm sm:p-6', border, className)}>
      {children}
    </section>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded-md bg-muted', className)} />;
}

export function SkeletonRows({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 rounded-xl border border-border p-4">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-3/4" />
          </div>
          <Skeleton className="h-8 w-20" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonCards({ count = 2, label = 'Loading' }: { count?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="grid gap-4 xl:grid-cols-2">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="space-y-3 rounded-2xl border border-border bg-card p-5">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-16 w-full" />
          <div className="flex gap-2"><Skeleton className="h-8 w-24" /><Skeleton className="h-8 w-24" /></div>
        </div>
      ))}
    </div>
  );
}

/** Inline failure with a retry, so one unavailable endpoint never blanks the console. */
export function InlineError({ title = 'Could not load this section', message, onRetry, retrying }: {
  title?: string; message: string; onRetry?: () => void; retrying?: boolean;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-danger/30 bg-danger/5 p-4">
      <div className="flex gap-2.5">
        <AlertCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
        <div>
          <p className="text-sm font-semibold text-foreground">{title}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{message}</p>
        </div>
      </div>
      {onRetry && <Button size="sm" variant="secondary" loading={retrying} onClick={onRetry}><RefreshCw className="h-3.5 w-3.5" /> Retry</Button>}
    </div>
  );
}

/** Relative time with the full timestamp on hover and in the machine-readable attribute. */
export function RelativeTime({ value, className }: { value?: string | null; className?: string }) {
  if (!value) return <span className={className}>—</span>;
  return <time dateTime={value} title={dateTime(value)} className={cn('whitespace-nowrap', className)}>{relativeTime(value)}</time>;
}

export function StatCard({ label, value, detail, onClick }: { label: string; value: number; detail: string; onClick?: () => void }) {
  const body = <>
    <p className="text-xs font-medium text-muted-foreground">{label}</p>
    <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">{value.toLocaleString()}</p>
    <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
  </>;
  if (!onClick) return <div className="rounded-xl border border-border bg-card p-4">{body}</div>;
  return (
    <button type="button" onClick={onClick} className="rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-accent/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
      {body}
    </button>
  );
}

export function FieldLabel({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn('flex flex-col gap-1 text-xs font-medium text-muted-foreground', className)}>
      {label}
      {children}
    </label>
  );
}

export function Chip({ children, title }: { children: ReactNode; title?: string }) {
  return <span title={title} className="inline-flex max-w-[16rem] items-center gap-1 truncate rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">{children}</span>;
}
