'use client';

/* eslint-disable @next/next/no-img-element */
/**
 * Home: drop an ad image in to scan it into layers, or open one scanned before.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ImageUp, Loader2, Trash2 } from 'lucide-react';
import { apiFetch, describeApiError } from '@/lib/client/api-fetch';
import { notify } from '@/lib/client/toast';
import { cn } from '@/lib/utils';

interface DocRow {
  id: string;
  name: string;
  status: 'scanning' | 'ready' | 'failed';
  w: number;
  h: number;
  createdAt: string;
  thumbUrl: string;
}

const STATUS: Record<DocRow['status'], string> = { scanning: 'Scanning', ready: 'Ready', failed: 'Scan failed' };

export default function Home() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [docs, setDocs] = useState<DocRow[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [over, setOver] = useState(false);

  const refresh = useCallback(() => {
    apiFetch<{ docs: DocRow[] }>('/api/docs')
      .then((r) => setDocs(r.docs))
      .catch((err) => notify({ tone: 'error', message: describeApiError(err, 'Could not list the images.') }));
  }, []);
  useEffect(refresh, [refresh]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await apiFetch<{ docId: string }>('/api/docs', { method: 'POST', body: form });
      router.push(`/edit/${res.docId}`);
    } catch (err) {
      notify({ tone: 'error', message: describeApiError(err, 'The upload failed.') });
      setUploading(false);
    }
  };

  const remove = async (doc: DocRow) => {
    if (!window.confirm(`Delete "${doc.name}" and its layers?`)) return;
    try {
      await fetch(`/api/docs/${doc.id}`, { method: 'DELETE' });
      refresh();
    } catch {
      notify({ tone: 'error', message: 'Could not delete it.' });
    }
  };

  return (
    <div className="animate-fade-in px-6 py-8">
      <h1 className="text-2xl font-bold text-brand-forest">Edit an ad in layers</h1>
      <p className="mt-1 max-w-2xl text-sm text-brand-slate">
        Drop in a flat ad image. Its copy is read, lifted off line by line and the background rebuilt behind it, so the
        words, type, size and position can be changed without generating the picture again.
      </p>

      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void upload(e.dataTransfer.files[0]);
        }}
        disabled={uploading}
        className={cn(
          'mt-6 flex w-full max-w-2xl flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed bg-white px-6 py-12 text-brand-slate transition-colors',
          over ? 'border-brand-forest bg-brand-cream/60' : 'border-brand-sage/50 hover:border-brand-forest/60',
        )}
      >
        {uploading ? <Loader2 className="h-6 w-6 animate-spin text-brand-forest" /> : <ImageUp className="h-6 w-6 text-brand-forest" />}
        <span className="text-sm font-semibold text-brand-forest">{uploading ? 'Uploading…' : 'Drop an image here, or click to choose'}</span>
        <span className="text-xs">PNG, JPEG or WebP, up to 25MB</span>
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => void upload(e.target.files ? e.target.files[0] : undefined)}
      />

      <h2 className="mt-10 text-sm font-semibold uppercase tracking-wide text-brand-slate/80">Scanned images</h2>
      {docs === null ? (
        <p className="mt-3 text-sm text-brand-slate">Loading…</p>
      ) : docs.length === 0 ? (
        <p className="mt-3 text-sm text-brand-slate">Nothing yet.</p>
      ) : (
        <ul className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
          {docs.map((d) => (
            <li key={d.id} className="group relative overflow-hidden rounded-xl bg-white shadow-border">
              <Link href={`/edit/${d.id}`} className="block">
                <div className="bg-brand-cream" style={{ aspectRatio: `${d.w} / ${d.h}` }}>
                  <img src={d.thumbUrl} alt={d.name} className="h-full w-full object-cover" loading="lazy" />
                </div>
                <div className="p-2">
                  <p className="truncate text-xs font-medium text-brand-navy">{d.name}</p>
                  <p className={cn('text-xxs', d.status === 'failed' ? 'text-brand-wine' : 'text-brand-slate/80')}>{STATUS[d.status]}</p>
                </div>
              </Link>
              <button
                type="button"
                aria-label={`Delete ${d.name}`}
                className="absolute right-2 top-2 rounded-md bg-white/90 p-1 text-brand-slate opacity-0 shadow-border transition-opacity hover:text-brand-wine group-hover:opacity-100"
                onClick={() => void remove(d)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
