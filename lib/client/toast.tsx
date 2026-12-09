'use client';

/**
 * Toasts: `notify()` from anywhere on the client, `<Toaster />` once in the
 * layout. A toast with an id replaces the one already showing with that id.
 */
import { useEffect, useState } from 'react';
import { Icon } from '@/components/ui/icon';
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
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.key} className={cn('toast', t.tone === 'error' && 'toast-danger', t.tone === 'success' && 'toast-ok')}>
          {t.tone === 'error' && <Icon name="warning-circle" className="lead" />}
          {t.tone === 'success' && <Icon name="check-circle" className="lead" />}
          <div className="toast-body">
            <p>{t.message}</p>
            {t.description && <p className="toast-desc">{t.description}</p>}
            {t.action && (
              <button
                type="button"
                className="toast-act"
                onClick={() => {
                  t.action?.onClick();
                  dismiss(t.key);
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
          <button type="button" aria-label="Close" className="toast-x" onClick={() => dismiss(t.key)}>
            <Icon name="x" />
          </button>
        </div>
      ))}
    </div>
  );
}
