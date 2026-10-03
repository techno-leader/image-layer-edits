'use client';

/**
 * Toasts: `notify()` from anywhere on the client, `<Toaster />` once in the
 * layout. A toast with an id replaces the one already showing with that id.
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface Toast {
  id?: string;
  tone?: 'success' | 'error' | 'info';
  message: string;
  description?: string;
  action?: { label: string; onClick: () => void };
}

type Shown = Toast & { key: number };

let shown: Shown[] = [];
let seq = 0;
const listeners = new Set<(t: Shown[]) => void>();

function publish(next: Shown[]): void {
  shown = next;
  listeners.forEach((l) => l(shown));
}

export function dismiss(key: number): void {
  publish(shown.filter((t) => t.key !== key));
}

export function notify(t: Toast): void {
  const key = ++seq;
  publish([...shown.filter((s) => !t.id || s.id !== t.id), { ...t, key }]);
  setTimeout(() => dismiss(key), t.tone === 'error' ? 8000 : 5000);
}

export function Toaster() {
  const [list, setList] = useState<Shown[]>(shown);
  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2" role="status" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.key}
          className={cn(
            'pointer-events-auto animate-fade-in rounded-lg bg-white p-3 text-sm shadow-float',
            t.tone === 'error' && 'border-l-4 border-brand-wine',
            t.tone === 'success' && 'border-l-4 border-brand-forest',
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold text-brand-navy">{t.message}</p>
            <button type="button" aria-label="Close toast" className="text-brand-slate hover:text-brand-forest" onClick={() => dismiss(t.key)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {t.description && <p className="mt-1 text-xs text-brand-slate">{t.description}</p>}
          {t.action && (
            <button
              type="button"
              className="mt-2 text-xs font-semibold text-brand-forest underline"
              onClick={() => {
                t.action?.onClick();
                dismiss(t.key);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
