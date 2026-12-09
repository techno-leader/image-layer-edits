'use client';

/* eslint-disable @next/next/no-img-element */
/**
 * Home: drop an ad image in to scan it into layers, or open one scanned before.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/icon';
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

const STATUS: Record<DocRow['status'], { label: string; badge: string }> = {
  scanning: { label: 'Scanning', badge: 'badge' },
  ready: { label: 'Ready', badge: 'badge badge-ok' },
  failed: { label: 'Scan failed', badge: 'badge badge-danger' },
};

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
    <div className="wrap fade-in pb-16 pt-10">
      <h1 className="h3">
        Edit an ad in <em>layers.</em>
      </h1>
      <p className="small mt-3 max-w-prose">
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
        className={cn('drop drop-lg mt-8 w-full', over && 'over')}
      >
        {uploading ? <span className="spinner" aria-hidden /> : <Icon name="upload-simple" />}
        <b>{uploading ? 'Uploading…' : 'Drop an image here, or click to choose'}</b>
        <small className="mono">PNG, JPEG or WebP, up to 25MB</small>
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => void upload(e.target.files ? e.target.files[0] : undefined)}
      />

      <h2 className="sec-label mb-5 mt-14">Scanned images</h2>
      {docs === null ? (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4" aria-busy>
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="skel skel-block" />
          ))}
        </ul>
      ) : docs.length === 0 ? (
        <p className="small">Nothing yet.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {docs.map((d) => (
            <li key={d.id} className="doc-card">
              <Link href={`/edit/${d.id}`} className="block">
                <div className="thumb" style={{ aspectRatio: `${d.w} / ${d.h}` }}>
                  <img src={d.thumbUrl} alt={d.name} className="h-full w-full object-cover" loading="lazy" />
                </div>
                <div className="grid gap-2 p-3">
                  <p className="truncate text-ui text-ink">{d.name}</p>
                  <div className="flex items-center justify-between gap-2">
                    <span className={STATUS[d.status].badge}>
                      <span className="dot" />
                      {STATUS[d.status].label}
                    </span>
                    <span className="val">
                      {d.w}×{d.h}
                    </span>
                  </div>
                </div>
              </Link>
              <button type="button" aria-label={`Delete ${d.name}`} className="icon-btn doc-del" onClick={() => void remove(d)}>
                <Icon name="trash" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
