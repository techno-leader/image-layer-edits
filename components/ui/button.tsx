import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'ghost' | 'quiet' | 'danger';
  size?: 'sm' | 'md';
  /** Swaps the label for the system's spinner while the action runs. */
  pending?: boolean;
}

/** The heyrav button: one form, the ink pill (system.heyrav.in/button). */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', pending = false, className, ...rest },
  ref,
) {
  return <button ref={ref} className={cn('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', pending && 'is-pending', className)} {...rest} />;
});
