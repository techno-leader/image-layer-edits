'use client';

/**
 * The layer editor (/edit/[id]).
 *
 * Opening an image scans it on demand (a layer_scan job) and shows the source
 * while the scan runs. Once the document is ready it opens in the stack view,
 * the layers pulled apart, so what the scan separated is the first thing seen.
 * Its files come through the same-origin asset route, its faces are loaded,
 * and each text layer that has never been measured is matched and placed: the
 * face that covers its scanned glyphs best, at the size, leading, tracking and
 * position that sit on its ink. That calibration is saved as ops like any
 * other change, so every later render starts from it.
 *
 * Editing works like Photoshop: the layers list on the left, the canvas in the
 * middle (click to select, drag to move, corner handles to resize,
 * double-click to type), Character and Paragraph on the right. "Export PNG"
 * renders through the same renderer and downloads the result.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Loader2, Redo2, RefreshCw, Save, Square, Undo2 } from 'lucide-react';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Media } from '@/components/ui/media';
import { JobProgressBar } from '@/components/jobs/JobProgressBar';
import { notify } from '@/lib/client/toast';
import { useLayerDoc } from '@/lib/hooks/use-layer-doc';
import type { Op } from '@/lib/ad-doc/ops';
import {
  agreeFaces,
  assetPaths,
  calibrateLayer,
  drawDoc,
  fontString,
  nearWeights,
  scoreLayerFaces,
  type FaceOption,
  type RenderEnv,
} from '@/lib/ad-doc/render';
import { FONT_FAMILIES, isTextLayer, type AdDoc, type FontFamily } from '@/lib/ad-doc/types';
import { cn } from '@/lib/utils';
import { EDITOR_FACES } from './fonts';
import { LayersPanel } from './LayersPanel';
import { Properties } from './Properties';
import { Stage, type StageMode } from './Stage';

interface LayerEditorProps {
  docId: string;
  /** The uploaded image, shown while the scan runs. */
  imageUrl: string | null;
  aspect: string;
  /** The upload's file name: the export is named after it. */
  name: string;
  back: { href: string; label: string };
}

const PHASES: Record<string, string> = {
  preparing: 'Getting the image',
  reading: 'Reading the copy',
  separating: 'Finding every line',
  rebuilding: 'Rebuilding the background',
  verifying: 'Checking the stack against the original',
  storing: 'Saving the layers',
  stored: 'Opening the editor',
};

const FACE_OPTIONS: FaceOption[] = FONT_FAMILIES.map((family) => ({
  family,
  weights: EDITOR_FACES[family].weights,
  italic: EDITOR_FACES[family].italic,
  scripts: EDITOR_FACES[family].scripts,
}));

/**
 * What document.fonts.load is asked to draw: a face's files are split by
 * script, and only the files whose letters appear here are fetched, so the
 * sample carries Hebrew and Arabic as well as Latin.
 */
const FONT_SAMPLE = 'Hg\u05d0\u05d1\u0627\u0628';

const makeCanvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d', { willReadFrequently: true });
};

/**
 * The first open of a scan: for every text layer, find the face that covers
 * its scanned glyphs best (render-and-compare), agreed across the layers the
 * reader described alike so body copy stays one face, then the size, leading,
 * tracking and position that sit on its ink. Buttons keep the reader's face.
 */
async function calibrateDoc(doc: AdDoc, env: RenderEnv): Promise<Op[]> {
  const todo = doc.layers.filter(isTextLayer).filter((l) => !l.calibrated);
  const wanted = new Set<string>();
  for (const layer of todo) {
    for (const face of FACE_OPTIONS) {
      for (const weight of nearWeights(face, layer.source.style.weight)) wanted.add(`${weight} 40px ${env.family(face.family)}`);
    }
    wanted.add(fontString(layer.source.style, 40, env));
  }
  await Promise.all([...wanted].map((f) => document.fonts.load(f, FONT_SAMPLE).catch(() => [])));
  const measure = makeCanvas(8, 8);
  if (!measure) return [];
  const scored = todo.flatMap((layer) => {
    const faces = layer.pill ? null : scoreLayerFaces(doc, layer, FACE_OPTIONS, env, makeCanvas, measure);
    const { family, weight, italic } = layer.source.style;
    return faces ? [{ id: layer.id, group: `${family}:${weight}:${italic}`, faces }] : [];
  });
  const picks = agreeFaces(scored);
  return todo.map((layer): Op => {
    const match = picks[layer.id] ?? null;
    const style = match ? { ...layer.source.style, family: match.family, weight: match.weight } : layer.source.style;
    const cal = calibrateLayer(measure, layer, style, env);
    return { op: 'layer.calibrate', layer: layer.id, ...cal, ...(match ? { family: match.family, weight: match.weight } : {}) };
  });
}

/** Every style the document draws with, as font strings to load. */
function fontsNeeded(doc: AdDoc, env: RenderEnv): string[] {
  const out = new Set<string>();
  for (const layer of doc.layers.filter(isTextLayer)) {
    out.add(fontString(layer.style, 40, env));
    out.add(fontString(layer.source.style, 40, env));
  }
  return [...out];
}

export function LayerEditor({ docId, imageUrl, aspect, name, back }: Readonly<LayerEditorProps>) {
  const state = useLayerDoc(docId);
  const { doc, phase, assetBase, edit, preview, flush } = state;
  // The stack first: after a scan, show what was separated before anything else.
  const [mode, setMode] = useState<StageMode>('layers');
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [exporting, setExporting] = useState(false);
  const images = useRef(new Map<string, HTMLImageElement>());
  const calibrated = useRef<string | null>(null);

  const env = useMemo<RenderEnv>(
    () => ({
      image: (path) => {
        const img = images.current.get(path);
        return img && img.complete && img.naturalWidth ? img : undefined;
      },
      family: (f: FontFamily) => EDITOR_FACES[f].css,
    }),
    [],
  );

  // Fetch every file the document draws (once per path; scans write fresh paths).
  useEffect(() => {
    if (!doc || !assetBase) return;
    for (const path of assetPaths(doc)) {
      if (images.current.has(path)) continue;
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => setTick((t) => t + 1);
      img.src = assetBase + path;
      images.current.set(path, img);
    }
  }, [doc, assetBase]);

  // Load the faces the document uses; redraw when they arrive.
  const fontKey = doc ? fontsNeeded(doc, env).join('|') : '';
  useEffect(() => {
    if (!fontKey || typeof document === 'undefined' || !document.fonts) return;
    let live = true;
    Promise.all(fontKey.split('|').map((f) => document.fonts.load(f, FONT_SAMPLE)))
      .catch(() => undefined)
      .then(() => {
        if (live) setTick((t) => t + 1);
      });
    return () => {
      live = false;
    };
  }, [fontKey]);

  // First open of a scan: match faces and place each layer, once the plate's pixels are in.
  useEffect(() => {
    if (!doc || !state.versionId || calibrated.current === state.versionId) return;
    if (typeof document === 'undefined' || !document.fonts) return;
    if (!doc.layers.some((l) => isTextLayer(l) && !l.calibrated)) return;
    const plate = doc.layers[0];
    if (!env.image(plate.asset) || plate.patches.some((p) => !env.image(p.asset))) return;
    calibrated.current = state.versionId;
    void calibrateDoc(doc, env).then((ops) => {
      if (ops.length) edit(ops);
    });
  }, [doc, state.versionId, tick, env, edit]);

  const onSelect = useCallback((layerId: string | null) => {
    setSelected(layerId);
  }, []);

  const onEditStart = useCallback((layerId: string) => {
    setSelected(layerId);
    setEditing(layerId);
  }, []);
  const onEditEnd = useCallback(() => {
    setEditing(null);
    void flush();
  }, [flush]);
  const onText = useCallback((layerId: string, text: string) => edit([{ op: 'text.set', layer: layerId, text }], { debounce: true }), [edit]);

  // Undo and redo from the keyboard, unless a field has the focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      e.preventDefault();
      if (e.shiftKey) void state.redo();
      else void state.undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state]);

  const saveImage = async (current: AdDoc) => {
    setExporting(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = current.w;
      canvas.height = current.h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('This browser cannot draw the image.');
      drawDoc(ctx, current, env);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('This browser cannot export the image.');
      const fileName = `${name.replace(/\.[a-z0-9]+$/i, '') || 'image'}-edited.png`;
      if (await state.exportPng(blob, fileName)) notify({ tone: 'success', message: 'Exported', description: fileName });
    } catch (err) {
      notify({ tone: 'error', message: (err as Error).message });
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    if (state.error) notify({ id: 'layer-editor-error', tone: 'error', message: state.error });
  }, [state.error]);
  useEffect(() => {
    if (state.conflict) {
      notify({ id: 'layer-editor-conflict', message: 'This document changed in another tab. You are now looking at the latest version.' });
    }
  }, [state.conflict]);

  const toolbar = doc ? (
    <div className="flex items-center gap-1.5">
      <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => void state.undo()} disabled={!state.canUndo || state.saving} title="Undo (Ctrl+Z)" aria-label="Undo">
        <Undo2 className="h-4 w-4" />
      </Button>
      <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => void state.redo()} disabled={!state.canRedo || state.saving} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
        <Redo2 className="h-4 w-4" />
      </Button>
      <div className="mx-1 flex rounded-md bg-brand-cream p-0.5" role="group" aria-label="View">
        <button
          type="button"
          aria-pressed={mode !== 'flat'}
          className={cn('flex h-7 items-center gap-1 rounded px-2 text-xs font-semibold text-brand-forest', mode !== 'flat' && 'bg-white shadow-border')}
          onClick={() => setMode('layers')}
        >
          <Layers className="h-3.5 w-3.5" aria-hidden /> Stack
        </button>
        <button
          type="button"
          aria-pressed={mode === 'flat'}
          className={cn('flex h-7 items-center gap-1 rounded px-2 text-xs font-semibold text-brand-forest', mode === 'flat' && 'bg-white shadow-border')}
          onClick={() => setMode('flat')}
        >
          <Square className="h-3.5 w-3.5" aria-hidden /> Flat
        </button>
      </div>
      <Button type="button" size="sm" className="h-8 gap-1.5 bg-brand-forest text-xs hover:bg-brand-forest/90" onClick={() => void saveImage(doc)} disabled={exporting}>
        {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Save className="h-3.5 w-3.5" aria-hidden />}
        Export PNG
      </Button>
    </div>
  ) : null;

  return (
    <div data-fullbleed className="animate-fade-in px-6 py-5 lg:px-8">
      <Breadcrumb crumbs={[{ label: back.label, href: back.href }, { label: 'Edit layers' }]} actions={toolbar} />
      <div className="mb-4 flex items-baseline justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-brand-forest text-balance">Edit layers</h1>
          <p className="text-sm text-brand-slate">
            The ad split into its background and its copy. Change the words or the type without generating the picture again.
          </p>
        </div>
        {doc && <span className="text-xs text-brand-slate tabular-nums">{state.saving ? 'Saving…' : 'All changes saved'}</span>}
      </div>

      {phase !== 'ready' || !doc ? (
        <div className="grid gap-6 md:grid-cols-[minmax(0,420px)_1fr] md:items-center">
          <Media src={imageUrl} alt="The ad being scanned" variant="result" aspect={aspect.replace(':', '/')} />
          <div className="space-y-3">
            {phase === 'failed' ? (
              <>
                <p className="text-sm font-semibold text-brand-wine">The scan did not finish.</p>
                <p className="text-sm text-brand-slate">{state.error ?? 'Something stopped it.'}</p>
                <Button type="button" size="sm" className="gap-1.5" onClick={() => void state.rescan()}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Scan again
                </Button>
              </>
            ) : (
              <>
                <p className="flex items-center gap-2 text-sm font-semibold text-brand-forest">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {PHASES[state.progress?.phase ?? ''] ?? 'Starting the scan'}
                </p>
                <JobProgressBar
                  percent={Math.min(95, (Object.keys(PHASES).indexOf(state.progress?.phase ?? 'preparing') + 1) * 14)}
                  className="max-w-sm"
                />
                <p className="text-sm text-brand-slate">
                  Reading the copy, lifting each line off the picture and rebuilding the background behind it. This takes
                  about twenty seconds, once per image.
                </p>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[240px_minmax(0,1fr)_300px]">
          <div className="order-2 xl:order-1">
            <LayersPanel doc={doc} env={env} tick={tick} selected={selected} onSelect={onSelect} edit={edit} />
          </div>
          <Stage
            className="order-1 h-[min(78vh,760px)] min-h-[420px] xl:order-2"
            doc={doc}
            env={env}
            tick={tick}
            mode={mode}
            onMode={setMode}
            selected={selected}
            onSelect={onSelect}
            onCommit={edit}
            onPreview={preview}
            editing={editing}
            onEditStart={onEditStart}
            onEditEnd={onEditEnd}
            onText={onText}
          />
          <aside className="order-3 rounded-xl bg-white p-4 shadow-border">
            <Properties doc={doc} layerId={selected} env={env} edit={edit} />
          </aside>
        </div>
      )}
    </div>
  );
}
