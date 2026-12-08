import { Check, Plus } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { PlatformLogo } from './PlatformLogo';
import { PLATFORM_META, PLATFORM_ORDER, type PlatformId, type PlatformInfo, type ValidationIssue } from './platformModel';

/**
 * Row of platform tiles. A connected platform toggles (role="switch"); a disconnected one shows
 * "Connect" and asks the parent to open the connect drawer. A blocked one (e.g. video on
 * LinkedIn) is disabled with the reason as visible text.
 */
export function PlatformPicker({ platforms, selected, issues, blocked, onToggle, onConnect, loading }: {
  platforms: PlatformInfo[];
  selected: PlatformId[];
  issues: Partial<Record<PlatformId, ValidationIssue[]>>;
  blocked: Partial<Record<PlatformId, string | null>>;
  onToggle: (id: PlatformId) => void;
  onConnect: (id: PlatformId) => void;
  loading?: boolean;
}) {
  if (loading) {
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-busy="true" aria-label="Loading platforms">
        {PLATFORM_ORDER.map((id) => <div key={id} className="h-[88px] animate-pulse rounded-2xl bg-muted" />)}
      </div>
    );
  }

  const byId = new Map(platforms.map((p) => [p.id, p]));
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" role="group" aria-label="Where to post">
      {PLATFORM_ORDER.filter((id) => byId.has(id)).map((id) => {
        const p = byId.get(id)!;
        const on = selected.includes(id);
        const reason = blocked[id];
        const list = issues[id] || [];
        const errors = list.filter((i) => i.level === 'error').length;
        const warnings = list.length - errors;
        const name = PLATFORM_META[id].name;

        if (!p.connected) {
          return (
            <button key={id} type="button" onClick={() => onConnect(id)} aria-label={`Connect ${name}`}
              className="group flex flex-col items-center gap-1.5 rounded-2xl border border-dashed border-border bg-card/60 px-2 py-3 text-center transition hover:border-primary/40 hover:bg-card">
              <PlatformLogo platform={id} size={30} mono className="text-muted-foreground/40 transition group-hover:text-muted-foreground/70" title="" />
              <span className="text-xs font-semibold text-muted-foreground">{name}</span>
              <span className="inline-flex items-center gap-0.5 rounded-full bg-highlight-soft px-2 py-0.5 text-[10px] font-semibold text-highlight-foreground"><Plus className="h-3 w-3" /> Connect</span>
            </button>
          );
        }

        return (
          <button key={id} type="button" role="switch" aria-checked={on} disabled={!!reason} onClick={() => onToggle(id)}
            aria-label={`${name}${reason ? ` (${reason})` : ''}`}
            title={reason || undefined}
            style={on ? { boxShadow: `0 0 0 2px ${PLATFORM_META[id].color}` } : undefined}
            className={cn('relative flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-3 text-center transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20',
              on ? 'border-transparent bg-card shadow-sm' : 'border-border bg-card/60 hover:bg-card',
              reason && 'cursor-not-allowed opacity-50')}>
            <PlatformLogo platform={id} size={30} title="" mono={!!reason} className={cn(!on && 'opacity-60', reason && 'text-muted-foreground/40')} />
            <span className={cn('text-xs font-semibold', on ? 'text-foreground' : 'text-muted-foreground')}>{name}</span>
            {reason
              ? <span className="text-[10px] leading-tight text-muted-foreground">Not for this media</span>
              : p.connections.some((c) => c.status === 'ERROR')
                ? <span className="text-[10px] font-semibold text-rose-700">Needs a fix</span>
                : <span className="max-w-full truncate text-[10px] text-muted-foreground">{p.connections[0]?.label || 'Connected'}</span>}
            {on && (
              <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full text-white" style={{ background: PLATFORM_META[id].color }} aria-hidden>
                <Check className="h-2.5 w-2.5" strokeWidth={3} />
              </span>
            )}
            {on && (errors > 0 || warnings > 0) && (
              <span className={cn('absolute left-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white', errors ? 'bg-rose-500' : 'bg-amber-500')}
                aria-label={errors ? `${errors} problem${errors === 1 ? '' : 's'}` : `${warnings} warning${warnings === 1 ? '' : 's'}`}>
                {errors || warnings}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
