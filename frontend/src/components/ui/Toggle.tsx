import { cn } from '../../lib/cn';

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  label?: string;
  className?: string;
}

const trackSizes = { sm: 'w-8 h-4.5', md: 'w-10 h-5.5' } as const;
const thumbSizes = { sm: 'w-3.5 h-3.5', md: 'w-4.5 h-4.5' } as const;
const thumbTranslate = { sm: 'translate-x-3.5', md: 'translate-x-4.5' } as const;

export function Toggle({ checked, onChange, disabled, size = 'md', label, className }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-full transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed',
        trackSizes[size],
        checked ? 'bg-primary' : 'bg-muted-foreground/25',
        className
      )}
    >
      <span
        className={cn(
          'inline-block transform rounded-full bg-white shadow transition-transform duration-200 translate-x-0.5',
          thumbSizes[size],
          checked && thumbTranslate[size]
        )}
      />
    </button>
  );
}
