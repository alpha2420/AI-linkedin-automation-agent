import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface StatTileProps {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  trend?: { value: string; positive?: boolean };
  loading?: boolean;
  className?: string;
}

export function StatTile({ label, value, icon, trend, loading, className }: StatTileProps) {
  return (
    <div className={cn('rounded-xl border border-border bg-card p-4 shadow-[0_1px_2px_rgba(16,64,40,0.04)]', className)}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs uppercase tracking-wider text-muted-foreground font-medium">{label}</span>
        {icon && <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">{icon}</span>}
      </div>
      {loading ? (
        <div className="h-7 w-16 rounded bg-muted animate-pulse" />
      ) : (
        <div className="flex items-baseline gap-2">
          <span className="font-outfit font-bold text-2xl text-foreground">{value}</span>
          {trend && (
            <span className={cn('text-xs font-semibold', trend.positive ? 'text-success' : 'text-danger')}>
              {trend.value}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
