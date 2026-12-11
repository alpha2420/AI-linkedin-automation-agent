import { Bot, ChevronRight, Menu, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface HeaderProps {
  title: string;
  description?: string;
  /** The page's sidebar icon, shown in a brand-gradient tile next to the title. */
  icon?: LucideIcon;
  autopilotEnabled: boolean;
  onOpenMenu?: () => void;
  onOpenCopilot?: () => void;
}

/** Page header: a floating rounded card that matches the sidebar, with the page icon, title,
 * one-line purpose, and the Co-Pilot switch-off/on shortcut. */
export function Header({ title, description, icon: Icon, autopilotEnabled, onOpenMenu, onOpenCopilot }: HeaderProps) {
  return (
    <div className="shrink-0 z-20 px-3 pt-3 sm:px-4 md:pl-3 md:pr-4">
      <header className="relative flex items-center justify-between gap-4 overflow-hidden rounded-3xl border border-primary/10 bg-gradient-to-r from-highlight-soft/90 via-card/90 to-primary/[0.06] px-4 py-3.5 shadow-[0_12px_32px_-20px_hsl(var(--primary)/0.45)] backdrop-blur sm:px-6">
        {/* soft brand glows */}
        <span className="pointer-events-none absolute -left-10 -top-12 h-32 w-32 rounded-full bg-highlight/25 blur-3xl" aria-hidden />
        <span className="pointer-events-none absolute -right-8 -bottom-16 h-36 w-36 rounded-full bg-primary/15 blur-3xl" aria-hidden />

        <div className="relative flex min-w-0 items-center gap-3.5">
          {onOpenMenu && (
            <button
              type="button"
              onClick={onOpenMenu}
              className="-ml-1 rounded-xl p-2 text-muted-foreground hover:bg-muted md:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}
          {Icon && (
            <span className="relative hidden h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[hsl(173_80%_38%)] to-[hsl(178_80%_20%)] text-white shadow-[0_8px_20px_-8px_hsl(var(--primary)/0.7)] ring-1 ring-white/20 sm:flex">
              <Icon className="h-5 w-5" aria-hidden />
              <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[hsl(48_100%_62%)] shadow-[0_0_6px_hsl(48_100%_62%)]" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <h1 className="truncate font-outfit text-xl font-bold leading-tight tracking-tight text-foreground">{title}</h1>
            {description && <p className="truncate text-xs text-muted-foreground sm:text-sm">{description}</p>}
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenCopilot}
          disabled={!onOpenCopilot}
          title={onOpenCopilot ? 'Co-Pilot settings' : 'Co-Pilot status'}
          className={cn(
            'group relative flex shrink-0 items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3 text-sm font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-default',
            autopilotEnabled
              ? 'border-success/30 bg-success/10 text-success hover:bg-success/15'
              : 'border-border bg-card/80 text-muted-foreground hover:border-primary/30 hover:text-primary'
          )}
        >
          <span className={cn('flex h-7 w-7 items-center justify-center rounded-full', autopilotEnabled ? 'bg-success text-white' : 'bg-muted text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary')}>
            <Bot className="h-4 w-4" aria-hidden />
          </span>
          <span className="hidden sm:inline">Co-Pilot</span>
          <span className={cn('flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide', autopilotEnabled ? 'bg-success/15' : 'bg-muted')}>
            <span className={cn('h-1.5 w-1.5 rounded-full', autopilotEnabled ? 'animate-pulse bg-success' : 'bg-muted-foreground/50')} aria-hidden />
            {autopilotEnabled ? 'On' : 'Off'}
          </span>
          {onOpenCopilot && <ChevronRight className="h-3.5 w-3.5 opacity-50 transition-transform group-hover:translate-x-0.5" aria-hidden />}
        </button>
      </header>
    </div>
  );
}
