import { Bell, BellRing, ChevronDown, CircleCheck, Command, LoaderCircle, OctagonX, Search, ServerOff, TriangleAlert, UsersRound, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';
import { SECTION_META } from './routing';
import { SECTION_ICONS } from './sectionIcons';
import type { Account, AdminSection, WorkerStatus } from './types';

// Full-strength ring: the shared focusRing (accent/60) is too faint on a white card.
const ring = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-card';
const control = cn('inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl text-sm transition-colors motion-reduce:transition-none', ring);

/** Healthy stays quiet; a fill appears only when something is wrong. Each state has its own icon shape. */
const WORKER: Record<WorkerStatus | 'CHECKING', { Icon: LucideIcon; text: string; box: string; icon?: string }> = {
  HEALTHY: { Icon: CircleCheck, text: 'healthy', box: 'text-foreground hover:bg-muted', icon: 'text-success' },
  STALE: { Icon: TriangleAlert, text: 'stale', box: 'border border-highlight bg-highlight-soft font-semibold text-highlight-foreground' },
  OFFLINE: { Icon: ServerOff, text: 'offline', box: 'bg-danger font-semibold text-danger-foreground hover:bg-danger/90' },
  CHECKING: { Icon: LoaderCircle, text: 'checking', box: 'text-muted-foreground hover:bg-muted', icon: 'motion-safe:animate-spin' }
};

function WorkerButton({ status, onClick }: { status: WorkerStatus | null; onClick: () => void }) {
  const { Icon, text, box, icon } = WORKER[status || 'CHECKING'];
  const label = `Worker ${text}. Open Health.`;
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={cn(control, 'w-10 @xl:w-auto @xl:px-3', box)}>
      <Icon aria-hidden className={cn('h-4 w-4 shrink-0', icon)} />
      <span className="hidden capitalize @xl:inline @min-[66rem]:hidden">{text}</span>
      <span className="hidden @min-[66rem]:inline">Worker {text}</span>
    </button>
  );
}

export interface AdminHeaderProps {
  section: AdminSection;
  accounts: Account[];
  accountScope: string;
  onScopeChange: (scope: string) => void;
  onSearch: () => void;
  workerStatus: WorkerStatus | null;
  onOpenHealth: () => void;
  attentionCount: number;
  criticalCount: number;
  onOpenAttention: () => void;
  onEmergencyStop: () => void;
}

/**
 * Sticky admin toolbar: where am I (title), what am I looking at (account, search), is it safe
 * (worker, alerts, stop). It sits under the app's own header, so it stays white and flat. Sizes
 * follow the card's own width (container queries), because the app sidebar narrows the page.
 */
export function AdminHeader({
  section, accounts, accountScope, onScopeChange, onSearch, workerStatus, onOpenHealth, attentionCount, criticalCount, onOpenAttention, onEmergencyStop
}: AdminHeaderProps) {
  const meta = SECTION_META[section];
  const SectionIcon = SECTION_ICONS[section];
  const BellIcon = criticalCount ? BellRing : Bell;
  const attentionLabel = attentionCount
    ? `${attentionCount} ${attentionCount === 1 ? 'item needs' : 'items need'} attention${criticalCount ? `, ${criticalCount} critical` : ''}. Open Command center.`
    : 'Nothing needs attention. Open Command center.';

  return (
    <header className="@container sticky top-2 z-20 rounded-2xl border border-primary/10 bg-card/95 shadow-[0_12px_32px_-20px_hsl(var(--primary)/0.45)] backdrop-blur before:pointer-events-none before:absolute before:inset-x-0 before:-top-2.5 before:h-2 before:bg-background before:content-[''] [@media(max-height:500px)]:static [@media(max-height:500px)]:before:hidden">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 @xl:px-4 @3xl:flex-nowrap @3xl:py-3">
        <div className="order-1 flex min-w-0 flex-1 items-center gap-3">
          <span aria-hidden className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-highlight-soft to-primary/15 text-primary ring-1 ring-primary/15 @md:flex">
            <SectionIcon className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h1 className="truncate font-outfit text-lg font-bold leading-6 tracking-tight text-foreground">{meta.label}</h1>
            <p className="hidden truncate text-xs leading-4 text-muted-foreground @min-[66rem]:block">{meta.summary}</p>
          </div>
        </div>

        <div className="order-3 flex basis-full items-center gap-2 @3xl:order-2 @3xl:basis-auto">
          <div className="relative min-w-0 flex-1 @3xl:w-40 @3xl:flex-none @min-[66rem]:w-44">
            <UsersRound aria-hidden className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <select
              aria-label="Account context"
              value={accountScope}
              onChange={(event) => onScopeChange(event.target.value)}
              className={cn(
                'h-10 w-full cursor-pointer appearance-none truncate rounded-xl border pl-9 pr-9 text-base text-foreground transition-colors motion-reduce:transition-none @xl:text-sm', ring,
                accountScope === 'ALL' ? 'border-border bg-card font-medium hover:border-primary/30 hover:bg-muted' : 'border-primary/50 bg-primary/5 font-semibold'
              )}
            >
              <option value="ALL">All accounts</option>
              {accounts.map((account) => <option key={account.id} value={account.id}>{account.name} — {account.username}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          </div>
          <button
            type="button"
            onClick={onSearch}
            aria-label="Search and commands (Ctrl or Command + K)"
            title="Search and commands"
            className={cn(control, 'w-10 border border-border bg-card text-muted-foreground hover:border-primary/30 hover:bg-muted hover:text-foreground @min-[66rem]:w-auto @min-[66rem]:px-3')}
          >
            <Search aria-hidden className="h-4 w-4" />
            <span className="hidden @min-[66rem]:inline">Search</span>
            <kbd className="hidden items-center gap-0.5 rounded-md bg-muted px-1.5 py-0.5 font-inter text-[11px] font-medium @min-[66rem]:inline-flex"><Command aria-hidden className="h-2.5 w-2.5" />K</kbd>
          </button>
        </div>

        <div className="order-2 flex shrink-0 items-center gap-1 @3xl:order-3 @3xl:gap-2">
          <WorkerButton status={workerStatus} onClick={onOpenHealth} />
          <button
            type="button"
            onClick={onOpenAttention}
            aria-label={attentionLabel}
            title={attentionLabel}
            className={cn(control, 'relative w-10 hover:bg-muted hover:text-foreground', attentionCount > 0 ? 'text-foreground' : 'text-muted-foreground')}
          >
            <BellIcon aria-hidden className="h-[18px] w-[18px]" />
            {attentionCount > 0 && (
              <span aria-hidden className={cn(
                'absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-bold leading-none tabular-nums',
                criticalCount ? 'bg-danger text-danger-foreground ring-2 ring-card' : 'bg-highlight-soft text-highlight-foreground ring-1 ring-highlight'
              )}>
                {attentionCount > 99 ? '99+' : attentionCount}
              </span>
            )}
          </button>
          <span aria-hidden className="mx-1 hidden h-6 w-px bg-border @xl:block" />
          {/* Same look in every state, always last: a safety control should not move or change. */}
          <button
            type="button"
            onClick={onEmergencyStop}
            aria-label="Emergency stop"
            title="Emergency stop"
            className={cn(control, 'w-10 border border-danger/30 bg-card font-semibold text-danger hover:border-danger hover:bg-danger hover:text-danger-foreground focus-visible:ring-danger @xl:w-auto @xl:px-3')}
          >
            <OctagonX aria-hidden className="h-4 w-4" />
            <span className="hidden whitespace-nowrap @xl:inline">Emergency stop</span>
          </button>
        </div>
      </div>
    </header>
  );
}
