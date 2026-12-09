import Link from 'next/link';
import type { ReactNode } from 'react';

interface Crumb {
  label: string;
  href?: string;
}

/** The trail at the top of a page (system.heyrav.in/breadcrumb), with the page's actions on the right. */
export function Breadcrumb({ crumbs, actions }: Readonly<{ crumbs: Crumb[]; actions?: ReactNode }>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <nav aria-label="Breadcrumb">
        <ol className="crumbs">
          {crumbs.map((c, i) => (
            <li key={i} className="flex items-center gap-1.5">
              {i > 0 && (
                <span className="sep" aria-hidden>
                  /
                </span>
              )}
              {c.href ? <Link href={c.href}>{c.label}</Link> : <span aria-current="page">{c.label}</span>}
            </li>
          ))}
        </ol>
      </nav>
      {actions}
    </div>
  );
}
