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
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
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

  // The tool-shell dock (system.heyrav.in/tool-shell): the one floating surface.
  const dock = doc ? (
    <div className="dock absolute bottom-4 left-1/2 z-10 -translate-x-1/2" role="toolbar" aria-label="Editor">
      <button type="button" className="icon-btn" onClick={() => void state.undo()} disabled={!state.canUndo || state.saving} title="Undo (Ctrl+Z)" aria-label="Undo">
        <Icon name="arrow-counter-clockwise" />
      </button>
      <button type="button" className="icon-btn" onClick={() => void state.redo()} disabled={!state.canRedo || state.saving} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
        <Icon name="arrow-clockwise" />
      </button>
      <div className="seg" role="group" aria-label="View">
        <button type="button" aria-pressed={mode !== 'flat'} onClick={() => setMode('layers')}>
          <Icon name="stack" /> Stack
        </button>
        <button type="button" aria-pressed={mode === 'flat'} onClick={() => setMode('flat')}>
          <Icon name="square" /> Flat
        </button>
      </div>
      <Button type="button" size="sm" pending={exporting} onClick={() => void saveImage(doc)} disabled={exporting}>
        <Icon name="download-simple" /> Export PNG
      </Button>
    </div>
  ) : null;

  return (
    <div className="fade-in px-gutter pb-10 pt-5">
      <Breadcrumb
        crumbs={[{ label: back.label, href: back.href }, { label: name }]}
        actions={doc && <span className="val">{state.saving ? 'Saving…' : 'All changes saved'}</span>}
      />
      <div className="mb-6 mt-2">
        <h1 className="h4">Edit layers</h1>
        <p className="small mt-1">
          The ad split into its background and its copy. Change the words or the type without generating the picture again.
        </p>
      </div>

      {phase !== 'ready' || !doc ? (
        <div className="grid gap-10 md:grid-cols-2 md:items-center lg:grid-cols-3">
          <Media src={imageUrl} alt="The ad being scanned" aspect={aspect.replace(':', '/')} />
          <div className="grid max-w-md gap-4 lg:col-span-2">
            {phase === 'failed' ? (
              <>
                <span className="badge badge-danger justify-self-start">
                  <span className="dot" />
                  Scan failed
                </span>
                <p className="text-body text-ink">The scan did not finish.</p>
                <p className="small">{state.error ?? 'Something stopped it.'}</p>
                <Button type="button" size="sm" className="justify-self-start" onClick={() => void state.rescan()}>
                  <Icon name="arrows-clockwise" /> Scan again
                </Button>
              </>
            ) : (
              <>
                <p className="label">Scanning</p>
                <p className="flex items-center gap-3 text-body text-ink">
                  <span className="spinner spinner-sm" aria-hidden />
                  {PHASES[state.progress?.phase ?? ''] ?? 'Starting the scan'}
                </p>
                <JobProgressBar percent={Math.min(95, (Object.keys(PHASES).indexOf(state.progress?.phase ?? 'preparing') + 1) * 14)} />
                <p className="small">
                  Reading the copy, lifting each line off the picture and rebuilding the background behind it. This takes
                  about twenty seconds, once per image.
                </p>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="editor-grid">
          <div className="editor-layers">
            <LayersPanel doc={doc} env={env} tick={tick} selected={selected} onSelect={onSelect} edit={edit} />
          </div>
          <div className="editor-stage relative">
            <Stage
              className="stage-h"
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
            {dock}
          </div>
          <aside className="editor-props panel" aria-label="Properties">
            <Properties doc={doc} layerId={selected} env={env} edit={edit} />
          </aside>
        </div>
      )}
    </div>
  );
}
