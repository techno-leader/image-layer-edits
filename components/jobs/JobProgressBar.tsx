import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

/** The system's solid bar (system.heyrav.in/progress); --p is the filled fraction. */
export function JobProgressBar({ percent, className }: Readonly<{ percent: number; className?: string }>) {
  return (
    <div
      className={cn('bar bar-solid', className)}
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ '--p': percent / 100 } as CSSProperties}
    >
      <i />
    </div>
  );
}
