/* eslint-disable @next/next/no-img-element */
import { cn } from '@/lib/utils';

interface MediaProps {
  src: string | null;
  alt: string;
  /** CSS aspect-ratio, e.g. "2/3". */
  aspect?: string;
  className?: string;
}

/** An image in the system's 20px shell that holds its aspect ratio while it loads. */
export function Media({ src, alt, aspect, className }: Readonly<MediaProps>) {
  return (
    <div className={cn('overflow-hidden rounded-lg border border-line bg-surface', className)} style={{ aspectRatio: aspect }}>
      {src && <img src={src} alt={alt} className="h-full w-full object-contain" />}
    </div>
  );
}
