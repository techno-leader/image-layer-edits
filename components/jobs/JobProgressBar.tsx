import { cn } from '@/lib/utils';

export function JobProgressBar({ percent, className }: Readonly<{ percent: number; className?: string }>) {
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-brand-cream', className)} role="progressbar" aria-valuenow={percent}>
      <div className="h-full rounded-full bg-brand-forest transition-[width] duration-500" style={{ width: `${percent}%` }} />
    </div>
  );
}
