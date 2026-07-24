import { useRef, type MouseEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface SpotlightCardProps {
  children?: ReactNode;
  className?: string;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /** Tint for the glow — defaults to the accent token, pass e.g. "success"/"warning" to match a stat's semantic color. */
  glowColor?: string;
}

const paddingClasses = {
  none: '',
  sm: 'p-3',
  md: 'p-5',
  lg: 'p-7',
} as const;

/** A bordered card with a radial glow that follows the cursor on hover — the "Spotlight Card"
 * pattern (cursor-tracked highlight + border glow) used throughout 21st.dev's component
 * gallery. Built on the same flat bg-card/border-border baseline as Card, just with an added
 * interactive glow layer, so it stays visually consistent with the rest of the app. */
export function SpotlightCard({ children, className, padding = 'md', glowColor = 'var(--color-accent)' }: SpotlightCardProps) {
  const ref = useRef<HTMLDivElement>(null);

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
    el.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
  };

  return (
    <div
      ref={ref}
      onMouseMove={handleMouseMove}
      style={{ '--spot-color': glowColor } as React.CSSProperties}
      className={cn(
        'group relative overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-sm',
        'transition-[border-color,box-shadow] duration-300 hover:border-[color-mix(in_oklab,var(--spot-color)_45%,var(--color-border))]',
        'hover:shadow-[0_0_24px_-8px_color-mix(in_oklab,var(--spot-color)_35%,transparent)]',
        className
      )}
    >
      {/* Cursor-tracked glow — a radial gradient positioned at the last known pointer coords,
          hidden until hover via opacity so it costs nothing when idle. */}
      <div
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        style={{
          background: 'radial-gradient(320px circle at var(--spot-x, 50%) var(--spot-y, 50%), color-mix(in oklab, var(--spot-color) 15%, transparent), transparent 70%)'
        }}
      />
      <div className={cn('relative', paddingClasses[padding])}>{children}</div>
    </div>
  );
}
