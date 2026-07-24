import { useEffect, useRef, useState } from 'react';
import { animate } from 'framer-motion';

export interface AnimatedCounterProps {
  value: number;
  prefix?: string;
  suffix?: string;
  className?: string;
  /** Rounds the displayed value — set for percentages/whole counts (the default). */
  decimals?: number;
}

/** Animates a displayed number counting up (or down) from its previous value to a new one
 * whenever `value` changes — used for stat tiles so real backend numbers feel alive on
 * load/refresh instead of just popping in. */
export function AnimatedCounter({ value, prefix = '', suffix = '', className, decimals = 0 }: AnimatedCounterProps) {
  const [display, setDisplay] = useState(value);
  const prevValue = useRef(value);

  useEffect(() => {
    const controls = animate(prevValue.current, value, {
      duration: 0.6,
      ease: 'easeOut',
      onUpdate: (v) => setDisplay(v)
    });
    prevValue.current = value;
    return () => controls.stop();
  }, [value]);

  return (
    <span className={className}>
      {prefix}
      {display.toFixed(decimals)}
      {suffix}
    </span>
  );
}
