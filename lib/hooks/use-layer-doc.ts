'use client';

/**
 * The layer editor's document state: opening (and scanning) an image, edits
 * applied at once and saved behind, undo and redo, and export.
 *
 * Edits are applied locally with the same pure applyOps the server uses, so
 * the canvas never waits on the network. Saves are serialised: one request in
 * flight, later ops queued and sent together, each naming the version it
 * builds on. Typing is debounced into one save per pause. If the server says
 * the document moved on (another tab), the editor reloads it and says so
 * rather than overwrite.
 *
 * Undo and redo restore earlier versions on the server, so history stays
 * append-only and undo survives a reload of the history panel. Export renders
 * in the browser and downloads the PNG.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError, describeApiError } from '@/lib/client/api-fetch';
import { applyOps, isCalibrationOnly, type Op } from '@/lib/ad-doc/ops';
import type { AdDoc } from '@/lib/ad-doc/types';

/** Where a scan has got to. */
export interface JobProgress {
  phase?: string;
}

export type LayerDocPhase = 'starting' | 'scanning' | 'ready' | 'failed';

interface DocResponse {
  id: string;
  status: 'scanning' | 'ready' | 'failed';
  error: string | null;
  progress: JobProgress | null;
  version: { id: string; seq: number; doc: AdDoc } | null;
  assetBase: string;
}

interface VersionResponse {
  version: { id: string; seq: number; doc: AdDoc };
}

export const POLL_MS = 1500;
export const TYPE_DEBOUNCE_MS = 600;

/** Ops that set a whole value: a later one for the same layer replaces an earlier one in a row. */
const REPLACING = new Set<Op['op']>(['text.set', 'layer.move', 'pill.set']);

/** A run of the same replacing op on the same layer keeps only its last; everything else is kept in order. */
export function compactOps(ops: Op[]): Op[] {
  const out: Op[] = [];
  for (const op of ops) {
    const prev = out[out.length - 1];
    if (prev && REPLACING.has(op.op) && prev.op === op.op && prev.layer === op.layer) {
      out[out.length - 1] = op;
    } else {
      out.push(op);
    }
  }
  return out;
}

export interface LayerDocState {
  phase: LayerDocPhase;
  docId: string | null;
  doc: AdDoc | null;
  versionId: string | null;
  progress: JobProgress | null;
  error: string | null;
  assetBase: string;
  saving: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** A save was refused because the document changed elsewhere; the editor has reloaded it. */
  conflict: boolean;
  edit: (ops: Op[], opts?: { debounce?: boolean }) => void;
  /** Show an offset while dragging, without saving it. */
  preview: (ops: Op[]) => void;
  flush: () => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  rescan: () => Promise<void>;
  /** Save pending edits, then hand the rendered PNG to the browser as a download. */
  exportPng: (png: Blob, fileName: string) => Promise<boolean>;
}

export function useLayerDoc(docId: string): LayerDocState {
  const [phase, setPhase] = useState<LayerDocPhase>('starting');
  const [doc, setDoc] = useState<AdDoc | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assetBase, setAssetBase] = useState('');
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  // Undo and redo read their targets AFTER pending typing has been saved, so the stacks live in a
  // ref (current at once) mirrored into state (for rendering canUndo / canRedo).
  const [history, setHistory] = useState<{ past: string[]; future: string[] }>({ past: [], future: [] });
  const historyRef = useRef(history);
  const updateHistory = useCallback((fn: (h: { past: string[]; future: string[] }) => { past: string[]; future: string[] }) => {
    historyRef.current = fn(historyRef.current);
    setHistory(historyRef.current);
  }, []);

  const docRef = useRef<AdDoc | null>(null);
  const baseRef = useRef<string | null>(null);
  const pending = useRef<Op[]>([]);
  const inFlight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const adopt = useCallback((res: DocResponse) => {
    setAssetBase(res.assetBase);
    setProgress(res.progress);
    // A ready document carries no error of its own: keep the message of a save that just failed.
    if (res.error !== null || res.status !== 'ready') setError(res.error);
    if (res.status === 'ready' && res.version) {
      docRef.current = res.version.doc;
      baseRef.current = res.version.id;
      setDoc(res.version.doc);
      setVersionId(res.version.id);
    }
    setPhase(res.status);
  }, []);

  const load = useCallback(async (id: string) => adopt(await apiFetch<DocResponse>(`/api/docs/${id}`)), [adopt]);

  const start = useCallback(
    async (rescan: boolean) => {
      setError(null);
      try {
        if (rescan) await apiFetch(`/api/docs/${docId}/scan`, { method: 'POST' });
        await load(docId);
      } catch (err) {
        setError(describeApiError(err, 'Could not open this image in layers.'));
        setPhase('failed');
      }
    },
    [docId, load],
  );

  // Once per mount of the editor, even when React runs the effect twice in dev.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start(false);
  }, [start]);

  // Poll while the scan runs.
  useEffect(() => {
    if (phase !== 'scanning' || !docId) return;
    const t = setInterval(() => {
      load(docId).catch((err) => setError(describeApiError(err, 'Lost contact with the scan.')));
    }, POLL_MS);
    return () => clearInterval(t);
  }, [phase, docId, load]);

  const send = useCallback(async () => {
    if (!docId) return;
    while (pending.current.length) {
      const ops = compactOps(pending.current.splice(0));
      const base = baseRef.current as string;
      setSaving(true);
      try {
        const res = await apiFetch<VersionResponse>(`/api/docs/${docId}/versions`, {
          method: 'POST',
          json: { baseVersionId: base, ops },
        });
        baseRef.current = res.version.id;
        setVersionId(res.version.id);
        if (!isCalibrationOnly(ops)) updateHistory((h) => ({ past: [...h.past, base], future: [] }));
        // The server's document is the truth; keep any ops typed meanwhile on top of it.
        const next = pending.current.length ? applyOps(res.version.doc, pending.current) : res.version.doc;
        docRef.current = next;
        setDoc(next);
      } catch (err) {
        pending.current = [];
        if (err instanceof ApiError && err.status === 409) {
          setConflict(true);
          await load(docId).catch((e) => setError(describeApiError(e, 'Could not reload this document.')));
        } else {
          setError(describeApiError(err, 'That change could not be saved.'));
          await load(docId).catch(() => undefined);
        }
      } finally {
        setSaving(false);
      }
    }
  }, [docId, load, updateHistory]);

  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    while (inFlight.current) await inFlight.current;
    if (!pending.current.length) return;
    inFlight.current = send().finally(() => {
      inFlight.current = null;
    });
    await inFlight.current;
  }, [send]);

  const edit = useCallback(
    (ops: Op[], opts: { debounce?: boolean } = {}) => {
      const current = docRef.current;
      if (!current || !ops.length) return;
      let next: AdDoc;
      try {
        next = applyOps(current, ops);
      } catch (err) {
        setError((err as Error).message);
        return;
      }
      docRef.current = next;
      setDoc(next);
      setConflict(false);
      setError(null);
      pending.current.push(...ops);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), opts.debounce ? TYPE_DEBOUNCE_MS : 0);
    },
    [flush],
  );

  const preview = useCallback((ops: Op[]) => {
    const current = docRef.current;
    if (!current) return;
    setDoc(applyOps(current, ops));
  }, []);

  /** Make `target` current again. The caller has already saved any pending typing. */
  const restore = useCallback(
    async (target: string, from: 'undo' | 'redo') => {
      if (!docId) return;
      const base = baseRef.current as string;
      setSaving(true);
      try {
        const res = await apiFetch<VersionResponse>(`/api/docs/${docId}/versions`, {
          method: 'POST',
          json: { baseVersionId: base, restoreVersionId: target },
        });
        baseRef.current = res.version.id;
        docRef.current = res.version.doc;
        setDoc(res.version.doc);
        setVersionId(res.version.id);
        if (from === 'undo') updateHistory((h) => ({ past: h.past.slice(0, -1), future: [...h.future, base] }));
        else updateHistory((h) => ({ past: [...h.past, base], future: h.future.slice(0, -1) }));
      } catch (err) {
        setError(describeApiError(err, 'Could not go back to that version.'));
        await load(docId).catch(() => undefined);
      } finally {
        setSaving(false);
      }
    },
    [docId, load, updateHistory],
  );

  // Save pending typing first: it is an edit of its own, it moves the stacks (a new edit clears
  // redo), and only then is it clear which version undo or redo should go to.
  const undo = useCallback(async () => {
    await flush();
    const { past } = historyRef.current;
    if (past.length) await restore(past[past.length - 1], 'undo');
  }, [flush, restore]);

  const redo = useCallback(async () => {
    await flush();
    const { future } = historyRef.current;
    if (future.length) await restore(future[future.length - 1], 'redo');
  }, [flush, restore]);

  const rescan = useCallback(async () => {
    setPhase('starting');
    setDoc(null);
    updateHistory(() => ({ past: [], future: [] }));
    await start(true);
  }, [start, updateHistory]);

  const exportPng = useCallback(
    async (png: Blob, fileName: string) => {
      await flush();
      const url = URL.createObjectURL(png);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return true;
    },
    [flush],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return {
    phase,
    docId,
    doc,
    versionId,
    progress,
    error,
    assetBase,
    saving,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    conflict,
    edit,
    preview,
    flush,
    undo,
    redo,
    rescan,
    exportPng,
  };
}
