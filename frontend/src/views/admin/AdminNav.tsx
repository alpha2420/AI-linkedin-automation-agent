import { cn } from '../../lib/cn';
import { focusRing } from './format';
import { NAV_GROUPS, SECTION_META } from './routing';
import { SECTION_ICONS } from './sectionIcons';
import type { AdminSection } from './types';

export interface NavBadge { count: number; tone: 'danger' | 'warning' | 'neutral'; label: string }

function CountBadge({ badge }: { badge?: NavBadge }) {
  if (!badge || badge.count <= 0) return null;
  const toneClass = badge.tone === 'danger' ? 'bg-danger text-danger-foreground' : badge.tone === 'warning' ? 'bg-warning/15 text-warning' : 'bg-muted text-muted-foreground';
  return (
    <span className={cn('ml-auto min-w-5 rounded-full px-1.5 py-0.5 text-center text-[11px] font-bold tabular-nums', toneClass)}>
      {badge.count > 99 ? '99+' : badge.count}
      <span className="sr-only"> {badge.label}</span>
    </span>
  );
}

/** Grouped vertical navigation on large screens; a labelled select on small screens. */
export function AdminNav({ section, onChange, badges }: { section: AdminSection; onChange: (section: AdminSection) => void; badges: Partial<Record<AdminSection, NavBadge>> }) {
  return <>
    <label className="block lg:hidden">
      <span className="sr-only">Admin section</span>
      <select
        value={section}
        onChange={(event) => onChange(event.target.value as AdminSection)}
        className="h-10 w-full rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        {NAV_GROUPS.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.sections.map((id) => {
              const badge = badges[id];
              return <option key={id} value={id}>{SECTION_META[id].label}{badge && badge.count > 0 ? ` (${badge.count})` : ''}</option>;
            })}
          </optgroup>
        ))}
      </select>
    </label>

    <nav aria-label="Admin sections" className="hidden lg:block">
      <div className="sticky top-36 xl:top-24 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <p className="px-3 pb-1.5 text-xs font-semibold text-muted-foreground">{group.label}</p>
            <ul className="space-y-0.5">
              {group.sections.map((id) => {
                const Icon = SECTION_ICONS[id];
                const active = id === section;
                return (
                  <li key={id}>
                    <a
                      href={`#admin/${id}`}
                      aria-current={active ? 'page' : undefined}
                      onClick={(event) => { event.preventDefault(); onChange(id); }}
                      className={cn(
                        'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors', focusRing,
                        active ? 'bg-primary/10 font-semibold text-primary shadow-[inset_3px_0_0_hsl(var(--primary))]' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                      )}
                    >
                      <Icon aria-hidden className="h-4 w-4 shrink-0" />
                      <span className="truncate">{SECTION_META[id].label}</span>
                      <CountBadge badge={badges[id]} />
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  </>;
}
