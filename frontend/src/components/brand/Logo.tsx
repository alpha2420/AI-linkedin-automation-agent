import { useId } from 'react';
import { cn } from '../../lib/cn';

export const BRAND_NAME = 'Go4 Reach';
export const BRAND_TAGLINE = 'Grow on autopilot';

/**
 * The app mark: a green tile with a rising path that ends in a yellow spark.
 * Pure SVG, so it stays sharp at any size; gradient ids are unique per instance.
 */
export function LogoMark({ size = 40, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" className={cn('shrink-0', className)} role="img" aria-label={`${BRAND_NAME} logo`}>
      <defs>
        <linearGradient id={`${id}-bg`} x1="4" y1="2" x2="36" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="hsl(173 80% 38%)" />
          <stop offset="1" stopColor="hsl(178 80% 18%)" />
        </linearGradient>
        <linearGradient id={`${id}-shine`} x1="20" y1="0" x2="20" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" stopOpacity="0.28" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="38" height="38" rx="11" fill={`url(#${id}-bg)`} />
      <rect x="1" y="1" width="38" height="20" rx="11" fill={`url(#${id}-shine)`} />
      {/* rising path */}
      <path d="M9.5 28.5 C14 28 15.5 20.5 20 20.5 C23.5 20.5 23.8 24.5 27.5 16" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M22.6 15.6 L28 14.9 L28.9 20.3" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      {/* spark */}
      <path d="M31 6.2 L32.1 9 L34.9 10.1 L32.1 11.2 L31 14 L29.9 11.2 L27.1 10.1 L29.9 9 Z" fill="hsl(48 100% 62%)" />
    </svg>
  );
}

/** Logo + name + tagline, used in the sidebar and on the sign-in page. */
export function BrandMark({ className, size = 40, inverted = false }: { className?: string; size?: number; inverted?: boolean }) {
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <LogoMark size={size} className="drop-shadow-sm" />
      <div className="min-w-0 leading-none">
        <p className={cn('font-outfit text-[17px] font-extrabold tracking-tight', inverted ? 'text-white' : 'text-foreground')}>
          Go4 <span className={inverted ? 'text-highlight' : 'text-brand'}>Reach</span>
        </p>
        <p className={cn('mt-1.5 text-[11.5px] font-medium', inverted ? 'text-white/70' : 'text-muted-foreground')}>{BRAND_TAGLINE}</p>
      </div>
    </div>
  );
}
