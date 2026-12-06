import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center py-12 px-6', className)}>
      {icon && (
        <div className="w-12 h-12 rounded-full bg-highlight-soft ring-1 ring-highlight/40 flex items-center justify-center mb-4 text-primary">
          {icon}
        </div>
      )}
      <p className="font-outfit font-semibold text-foreground text-sm">{title}</p>
      {description && <p className="text-muted-foreground text-sm mt-1.5 max-w-sm">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
