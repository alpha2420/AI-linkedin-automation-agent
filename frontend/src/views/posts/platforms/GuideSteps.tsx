import { useState } from 'react';
import { Check, Copy, ExternalLink, Eye } from 'lucide-react';
import { cn } from '../../../lib/cn';
import type { GuideStep } from './connectGuides';

/** Copies a value and confirms it in place (falls back to selecting the text when the clipboard is blocked). */
export function CopyValue({ label, value, className }: { label: string; value: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className={cn('flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5', className)}>
      <span className="shrink-0 text-[11px] font-semibold text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 select-all truncate text-xs text-foreground" title={value}>{value}</code>
      <button type="button" onClick={() => void copy()} aria-label={copied ? `${label} copied` : `Copy ${label}`}
        className={cn('inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition',
          copied ? 'bg-success/10 text-success' : 'bg-muted text-foreground hover:bg-primary/10 hover:text-primary')}>
        {copied ? <><Check className="h-3 w-3" /> Copied</> : <><Copy className="h-3 w-3" /> Copy</>}
      </button>
    </div>
  );
}

/** Numbered how-to steps: what to click, an "Open ↗" link, a value to copy, and what success looks like. */
export function GuideSteps({ steps, start = 1, compact = false, className }: { steps: GuideStep[]; start?: number; compact?: boolean; className?: string }) {
  if (!steps.length) return null;
  return (
    <ol className={cn('space-y-3', className)}>
      {steps.map((s, i) => (
        <li key={`${s.title}-${i}`} className="flex gap-3">
          <span aria-hidden className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-highlight-soft text-xs font-bold text-highlight-foreground ring-1 ring-highlight/40">
            {start + i}
          </span>
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-sm font-semibold text-foreground"><span className="sr-only">Step {start + i}: </span>{s.title}</p>
            {s.body && <p className={cn('text-muted-foreground', compact ? 'text-xs' : 'text-[13px] leading-relaxed')}>{s.body}</p>}
            {(s.link || s.copy) && (
              <div className="flex flex-wrap items-center gap-2">
                {s.link && (
                  <a href={s.link.href} target="_blank" rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/15">
                    {s.link.label} <ExternalLink className="h-3 w-3" aria-hidden /><span className="sr-only"> (opens in a new tab)</span>
                  </a>
                )}
                {s.copy && <CopyValue label={s.copy.label} value={s.copy.value} className="w-full sm:w-auto sm:max-w-full" />}
              </div>
            )}
            {s.hint && (
              <p className="flex items-start gap-1.5 text-[11px] text-success">
                <Eye className="mt-px h-3 w-3 shrink-0" aria-hidden /> <span><span className="font-semibold">You should see:</span> {s.hint}</span>
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
