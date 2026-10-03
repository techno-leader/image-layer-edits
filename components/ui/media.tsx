/* eslint-disable @next/next/no-img-element */
import { cn } from '@/lib/utils';

interface MediaProps {
  src: string | null;
  alt: string;
  /** CSS aspect-ratio, e.g. "2/3". */
  aspect?: string;
  variant?: string;
  className?: string;
}

/** An image in a rounded frame that holds its aspect ratio while it loads. */
export function Media({ src, alt, aspect, className }: Readonly<MediaProps>) {
  return (
    <div className={cn('overflow-hidden rounded-xl bg-brand-cream shadow-border', className)} style={{ aspectRatio: aspect }}>
      {src && <img src={src} alt={alt} className="h-full w-full object-contain" />}
    </div>
  );
}
