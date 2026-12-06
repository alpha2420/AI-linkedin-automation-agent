import type { ReactNode } from 'react';
import { motion, type HTMLMotionProps } from 'framer-motion';
import { cn } from '../../lib/cn';

export interface CardProps extends HTMLMotionProps<'div'> {
  padding?: 'none' | 'sm' | 'md' | 'lg';
  interactive?: boolean;
  header?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}

const paddingClasses = {
  none: '',
  sm: 'p-3',
  md: 'p-5',
  lg: 'p-7',
} as const;

/** Flat, solid, bordered surface — the default card treatment everywhere except the
 * sidebar and modals (which use .glass-panel instead). */
export function Card({ padding = 'md', interactive, header, footer, children, className, ...props }: CardProps) {
  return (
    <motion.div
      whileHover={interactive ? { scale: 1.01 } : undefined}
      whileTap={interactive ? { scale: 0.99 } : undefined}
      transition={{ duration: 0.12 }}
      className={cn(
        'bg-card text-card-foreground border border-border rounded-xl shadow-[0_1px_2px_rgba(16,64,40,0.04)]',
        interactive && 'cursor-pointer hover:shadow-md hover:border-primary/30 transition-all',
        className
      )}
      {...props}
    >
      {header && <div className="border-b border-border px-5 py-3.5">{header}</div>}
      {children && <div className={paddingClasses[padding]}>{children}</div>}
      {footer && <div className="border-t border-border px-5 py-3.5">{footer}</div>}
    </motion.div>
  );
}
