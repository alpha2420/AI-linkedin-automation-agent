import { useId, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../lib/cn';

export interface TabItem {
  value: string;
  label: string;
  icon?: ReactNode;
  badge?: ReactNode;
}

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /** 'pill' (default) everywhere; 'underline' for dark or dense panels such as the campaign live log. */
  variant?: 'pill' | 'underline';
}

/** The one tab bar for the whole app: a rounded pill track; the active tab is a filled pill that
 * slides between tabs. Scrolls sideways on narrow screens instead of wrapping. */
export function Tabs({ items, value, onChange, className, variant = 'pill' }: TabsProps) {
  const layoutId = useId();
  if (variant === 'underline') {
    return (
      <div className={cn('flex items-center gap-1 border-b border-border', className)}>
        {items.map((item) => {
          const active = item.value === value;
          return (
            <button
              key={item.value}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onChange(item.value)}
              className={cn('relative flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium transition-colors', active ? 'text-accent' : 'text-muted-foreground hover:text-foreground')}
            >
              {item.icon}
              {item.label}
              {item.badge}
              {active && (
                <motion.span layoutId={`tabs-underline-${layoutId}`} className="absolute left-0 right-0 -bottom-px h-0.5 rounded-full bg-accent" transition={{ type: 'tween', duration: 0.15 }} />
              )}
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <div className={cn('-mx-2 -mb-4 flex overflow-x-auto px-2 pb-6 pt-1', className)}>
      <div className="relative mx-auto inline-flex min-w-max items-center gap-1 rounded-2xl border border-primary/15 bg-gradient-to-r from-primary/[0.07] via-card to-highlight/20 p-1.5 shadow-[0_10px_30px_-14px_hsl(var(--primary)/0.45)] backdrop-blur">
        {items.map((item) => {
          const active = item.value === value;
          return (
            <button
              key={item.value}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onChange(item.value)}
              className={cn(
                'relative flex items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium outline-none transition-colors',
                'focus-visible:ring-2 focus-visible:ring-primary/40',
                active ? 'text-white' : 'text-muted-foreground hover:bg-primary/10 hover:text-primary [&_svg]:text-primary/60 hover:[&_svg]:text-primary'
              )}
            >
              {active && (
                <motion.span
                  layoutId={`tabs-pill-${layoutId}`}
                  className="absolute inset-0 rounded-xl bg-gradient-to-br from-[hsl(173_80%_38%)] to-[hsl(178_80%_20%)] shadow-[0_6px_18px_-6px_hsl(var(--primary)/0.7)] ring-1 ring-white/20"
                  transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                  aria-hidden
                />
              )}
              {active && <span className="absolute right-1.5 top-1.5 z-10 h-1.5 w-1.5 rounded-full bg-[hsl(48_100%_62%)] shadow-[0_0_6px_hsl(48_100%_62%)]" aria-hidden />}
              <span className="relative z-10 flex items-center gap-2 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:transition-colors">
                {item.icon}
                {item.label}
                {item.badge}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
