import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type BadgeStatus = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const statusClasses: Record<BadgeStatus, string> = {
  neutral: 'bg-muted text-muted-foreground ring-1 ring-inset ring-border',
  info: 'bg-info/10 text-info ring-1 ring-inset ring-info/20',
  success: 'bg-success/12 text-success ring-1 ring-inset ring-success/20',
  warning: 'bg-warning/12 text-warning ring-1 ring-inset ring-warning/25',
  danger: 'bg-danger/10 text-danger ring-1 ring-inset ring-danger/20',
};

const sizeClasses = {
  xs: 'text-[11px] px-1.5 py-0.5 gap-1',
  sm: 'text-xs px-2 py-0.5 gap-1',
  md: 'text-xs px-2.5 py-1 gap-1.5',
} as const;

export interface BadgeProps {
  status?: BadgeStatus;
  size?: keyof typeof sizeClasses;
  icon?: ReactNode;
  pulse?: boolean;
  children: ReactNode;
  className?: string;
}

/** Status-colored pill badge — the single implementation for status/category labels
 * across the app (pending/active/accepted/processing/failed etc). */
export function Badge({ status = 'neutral', size = 'sm', icon, pulse, children, className }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full font-semibold tracking-wide whitespace-nowrap',
        statusClasses[status],
        sizeClasses[size],
        className
      )}
    >
      {pulse && (
        <span className="relative flex w-1.5 h-1.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-60" />
          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-current" />
        </span>
      )}
      {icon}
      {children}
    </span>
  );
}
