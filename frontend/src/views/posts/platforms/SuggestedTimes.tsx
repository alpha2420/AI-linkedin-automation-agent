import { Sparkles } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { shortWhen, toLocalValue, type SuggestedTime } from './platformModel';

/**
 * Suggested-time chips for one platform. Each chip shows its reason as a tooltip, and the
 * reason of the chosen (or first) suggestion is visible underneath. Always labelled "Suggested".
 */
export function SuggestedTimes({ times, value, onPick, loading, error }: {
  times: SuggestedTime[] | undefined;
  /** Current datetime-local value, to mark the chip in use. */
  value: string;
  onPick: (local: string) => void;
  loading?: boolean;
  error?: string | null;
}) {
  if (loading) {
    return (
      <div className="flex gap-2" aria-busy="true" aria-label="Loading suggested times">
        {[0, 1, 2].map((i) => <span key={i} className="h-7 w-28 animate-pulse rounded-full bg-muted" />)}
      </div>
    );
  }
  if (error) return <p className="text-xs text-muted-foreground">Suggestions unavailable right now. Pick any time.</p>;
  if (!times?.length) return null;

  const active = times.find((t) => toLocalValue(new Date(t.at)) === value);
  const explained = active || times[0];
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Suggested times">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-highlight-foreground">
          <Sparkles className="h-3 w-3" /> Suggested
        </span>
        {times.map((t) => {
          const local = toLocalValue(new Date(t.at));
          const on = local === value;
          return (
            <button key={t.at} type="button" onClick={() => onPick(local)} title={t.reason} aria-pressed={on}
              className={cn('rounded-full px-3 py-1 text-xs font-semibold ring-1 transition',
                on ? 'bg-highlight-soft text-highlight-foreground ring-highlight/50' : 'bg-card text-muted-foreground ring-border hover:text-foreground hover:ring-primary/30')}>
              {shortWhen(t.at)}
            </button>
          );
        })}
      </div>
      <p className="text-[11px] text-muted-foreground">{explained.reason}</p>
    </div>
  );
}
