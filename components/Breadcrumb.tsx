import Link from 'next/link';
import type { ReactNode } from 'react';

interface Crumb {
  label: string;
  href?: string;
}

/** The trail at the top of a page, with the page's actions on the right. */
export function Breadcrumb({ crumbs, actions }: Readonly<{ crumbs: Crumb[]; actions?: ReactNode }>) {
  return (
    <div className="mb-4 flex items-center justify-between gap-4">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-brand-slate">
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden>/</span>}
            {c.href ? (
              <Link href={c.href} className="hover:text-brand-forest">
                {c.label}
              </Link>
            ) : (
              <span className="font-medium text-brand-forest">{c.label}</span>
            )}
          </span>
        ))}
      </nav>
      {actions}
    </div>
  );
}
