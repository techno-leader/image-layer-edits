'use client';

/**
 * The stage: the ad as a stack of planes, one canvas each.
 *
 *   layers  the planes pulled apart in an isometric stack (the default after a
 *           scan). Hovering a layer raises it out of the stack; clicking opens it.
 *   flat    the ad as it will export, edited like Photoshop: click a layer to
 *           select it, drag to move it, drag a corner handle to scale its type,
 *           double-click text to type on the canvas, arrow keys to nudge.
 *   focus   one layer laid flat on a checkerboard, on its own, with a rail of
 *           thumbnails; the same editing as flat. Esc goes back.
 *
 * Only the inner visual (.strata-pv) rises on hover; the plane itself stays put
 * as the hit target, or a raised layer would slide out from under the pointer.
 *
 * The projection is orthographic: rotateX(-14deg) rotateY(-46deg). A plane PW
 * wide and PH tall then spans 0.695·PW across, and 0.970·PH + 0.174·PW down,
 * plus 0.719 and 0.168 of the depth spread.
 *
 * Overlays (selection box, handles, the text being typed) live inside the
 * stack in plane coordinates, so in the flat views they ride the same 2-D
 * transform as the canvases and line up with them exactly.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/ui/icon';
import type { Op } from '@/lib/ad-doc/ops';
import { directed, fontString, hitLayer, layerBounds, paragraph, type RenderEnv } from '@/lib/ad-doc/render';
import { isTextLayer, type AdDoc, type Box, type TextLayer } from '@/lib/ad-doc/types';
import { cn } from '@/lib/utils';
import { LayerCanvas } from './LayerCanvas';

export type StageMode = 'flat' | 'layers' | 'focus';

const PW = 432;
const LIFT = 0.26;
const SPREAD_GAP = 145;
const HANDLE = 9;
/** Room kept clear at the bottom of the stage for the editor's floating dock. */
export const DOCK_H = 68;

/*
 * The stage is the one dark surface in the studio, like the system's .fig.dark:
 * --ink-inv underneath, paper planes on top. The accent is --sel, the system's
 * selection colour, so "selected" reads the same here as a text highlight does.
 */
const STAGE_STYLES = `
.strata-stage{position:relative;overflow:hidden;border-radius:var(--r-lg);background:var(--ink-inv);touch-action:none;user-select:none;-webkit-user-select:none;outline:none}
.strata-stage::before{content:"";position:absolute;inset:0;background-image:radial-gradient(color-mix(in srgb,var(--paper) 9%,transparent) 1px,transparent 1.2px);background-size:24px 24px;pointer-events:none}
.strata-stack{position:absolute;left:0;top:0;transform-style:preserve-3d;transform-origin:50% 50%;transition:transform var(--d-reveal) var(--ease-out);will-change:transform}
.strata-plane{position:absolute;inset:0;transform-style:flat;transition:transform var(--d-reveal) var(--ease-out),opacity var(--d-slow) var(--ease-io);will-change:transform}
.strata-pv{position:absolute;inset:0;pointer-events:none;outline:1px solid transparent;transition:transform var(--d-slow) var(--ease-out),box-shadow var(--d-slow) var(--ease-io),outline-color var(--d-base) var(--ease-io),border-radius var(--d-slow) var(--ease-io),background-color var(--d-slow) var(--ease-io)}
.strata-pv canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.strata-stage.iso .strata-plane{cursor:pointer}
.strata-stage.iso .strata-pv{border-radius:var(--r-sm);outline-color:color-mix(in srgb,var(--paper) 50%,transparent);background-color:color-mix(in srgb,var(--surface-2) 55%,transparent);box-shadow:0 26px 50px -20px rgba(0,0,0,.6)}
.strata-stage.iso .strata-plane[data-kind="plate"] .strata-pv{background-color:transparent;outline-color:color-mix(in srgb,var(--paper) 35%,transparent);overflow:hidden}
.strata-stage.iso .strata-plane.hov .strata-pv{outline:2px solid var(--sel);background-color:color-mix(in srgb,var(--paper) 92%,transparent);box-shadow:0 34px 64px -18px rgba(0,0,0,.75),0 0 0 6px color-mix(in srgb,var(--sel) 16%,transparent)}
.strata-stage.iso .strata-plane.hov[data-kind="plate"] .strata-pv{background-color:transparent}
.strata-stage.iso .strata-plane[data-ink="light"] .strata-pv{background-color:color-mix(in srgb,var(--ink-inv) 62%,transparent)}
.strata-stage.iso .strata-plane.hov[data-ink="light"] .strata-pv{background-color:color-mix(in srgb,var(--ink-inv) 90%,transparent)}
.strata-stage.iso.has-hov .strata-plane:not(.hov):not([data-kind="plate"]){opacity:.8}
.strata-stage.focus .strata-plane:not(.focused){opacity:0;visibility:hidden}
.strata-stage .strata-plane.off{opacity:.16}
.strata-stage.focus .strata-plane.focused.off{opacity:.45}
.strata-stage:not(.iso):not(.focus) .strata-plane.off{opacity:0}
.strata-checker{position:absolute;opacity:0;pointer-events:none;transition:opacity var(--d-slow) var(--ease-io);background-color:var(--surface-2);background-image:conic-gradient(var(--line-2) 25%,transparent 0 50%,var(--line-2) 0 75%,transparent 0);background-size:20px 20px}
.strata-stage.focus .strata-checker{opacity:1}
.strata-checker.dark,.strata-thumb .tv.dark{background-color:var(--ink);background-image:conic-gradient(color-mix(in srgb,var(--paper) 10%,var(--ink)) 25%,transparent 0 50%,color-mix(in srgb,var(--paper) 10%,var(--ink)) 0 75%,transparent 0)}
.strata-sel{position:absolute;pointer-events:none;outline:1.5px solid var(--sel);transform:translateZ(1px)}
.strata-handle{position:absolute;background:var(--paper);border:1.5px solid var(--ink);border-radius:2px;box-sizing:border-box;transform:translate(-50%,-50%) translateZ(1px);pointer-events:auto}
.strata-text-edit{position:absolute;margin:0;padding:0;border:0;background:transparent;resize:none;overflow:hidden;white-space:pre;outline:1px dashed var(--sel);outline-offset:2px;transform:translateZ(2px);font-optical-sizing:none}
.strata-label{position:absolute;pointer-events:none;font-family:var(--mono);font-size:10px;line-height:14px;letter-spacing:.12em;text-transform:uppercase;color:var(--paper);background:color-mix(in srgb,var(--ink-inv) 86%,transparent);border:1px solid color-mix(in srgb,var(--paper) 18%,transparent);border-radius:var(--r-xs);padding:3px 7px;white-space:nowrap;max-width:200px;overflow:hidden;text-overflow:ellipsis;transform:translate(-50%,-100%);opacity:0;transition:opacity var(--d-base) var(--ease-io),top var(--d-slow) var(--ease-out)}
.strata-stage.iso .strata-label{opacity:1}
.strata-stage.iso .strata-label.hov{border-color:var(--sel);color:var(--sel)}
.strata-rail{position:absolute;left:12px;right:12px;bottom:${DOCK_H + 8}px;display:flex;gap:8px;justify-content:center;align-items:flex-end;overflow-x:auto;padding:4px 2px 2px;z-index:5}
.strata-thumb{flex:none;border:1px solid color-mix(in srgb,var(--paper) 20%,transparent);background:color-mix(in srgb,var(--ink-inv) 88%,transparent);border-radius:var(--r-sm);padding:4px 4px 3px;display:flex;flex-direction:column;align-items:center;gap:3px;cursor:pointer;color:var(--paper);transition:border-color var(--d-fast)}
.strata-thumb .tv{width:46px;border-radius:var(--r-xs);overflow:hidden;position:relative;display:block;background-color:var(--surface-2);background-image:conic-gradient(var(--line-2) 25%,transparent 0 50%,var(--line-2) 0 75%,transparent 0);background-size:8px 8px}
.strata-thumb .tv canvas{position:absolute;inset:0;width:100%;height:100%}
.strata-thumb .tl{font-family:var(--mono);font-size:9px;letter-spacing:.1em;text-transform:uppercase;max-width:74px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.75}
.strata-thumb:hover{border-color:color-mix(in srgb,var(--sel) 70%,transparent)}
.strata-thumb[aria-current="true"]{border-color:var(--sel);box-shadow:0 0 0 2px color-mix(in srgb,var(--sel) 35%,transparent)}
.strata-thumb[aria-current="true"] .tl{color:var(--sel);opacity:1}
.strata-thumb.is-hidden .tv{opacity:.4}
.strata-back{position:absolute;left:12px;top:12px;z-index:10;display:flex;align-items:center;gap:4px;max-width:calc(100% - 24px);padding:0 16px 0 0;border-radius:var(--r-pill);background:var(--ink);color:var(--paper);font-size:var(--t-ui)}
.strata-back button{display:inline-flex;align-items:center;gap:6px;min-height:var(--target);padding:0 16px;border:0;border-radius:var(--r-pill);background:none;color:inherit;cursor:pointer;transition:background var(--d-base)}
.strata-back button:hover{background:var(--ink-hover)}
.strata-back span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mut-inv)}
@media (prefers-reduced-motion: reduce){.strata-stack,.strata-plane,.strata-pv,.strata-label,.strata-checker,.strata-thumb,.strata-back button{transition:none}}
`;

interface StageProps {
  doc: AdDoc;
  env: RenderEnv;
  tick: number;
  mode: StageMode;
  onMode: (mode: StageMode) => void;
  selected: string | null;
  onSelect: (layerId: string | null) => void;
  /** A finished gesture: saved as an edit. */
  onCommit: (ops: Op[]) => void;
  /** A gesture under way: drawn, not saved. */
  onPreview: (ops: Op[]) => void;
  /** The text layer being typed into on the canvas, if any. */
  editing: string | null;
  onEditStart: (layerId: string) => void;
  onEditEnd: () => void;
  onText: (layerId: string, text: string) => void;
  className?: string;
}

type Gesture =
  | { kind: 'move'; layer: string; x: number; y: number; dx: number; dy: number; moved: boolean }
  | { kind: 'scale'; layer: string; ox: number; oy: number; ax: number; ay: number; d0: number; dx: number; dy: number };

/** One shared canvas context for measuring text; never drawn on screen. */
let measureCtx: CanvasRenderingContext2D | null | undefined;
export function measurer(): CanvasRenderingContext2D | null {
  if (measureCtx === undefined) measureCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  return measureCtx;
}

/**
 * Whether a layer's ink is light, so it is shown on dark glass and a dark
 * checkerboard rather than vanishing into the light ones. Buttons carry their
 * own fill and keep the light backing.
 */
export function lightInk(layer: AdDoc['layers'][number]): boolean {
  if (!isTextLayer(layer) || layer.pill) return false;
  const n = parseInt(layer.style.fill.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.55;
}

/** Name tags this far apart at least, so a stack of planes never piles its tags up. */
const LABEL_GAP = 22;

export function layerTitle(doc: AdDoc, id: string): string {
  const layer = doc.layers.find((l) => l.id === id);
  return layer ? layer.name : id;
}

/**
 * The textarea that stands in for a text layer while it is typed into: same
 * face, size, leading, tracking, colour and alignment as the canvas draws, its
 * first baseline on the layer's baseline. Sizes are in plane pixels (K per
 * document pixel); the stack's transform scales it with the canvases.
 */
export function editorBox(layer: TextLayer, env: RenderEnv, K: number, ctx: CanvasRenderingContext2D | null) {
  const { style } = layer;
  let ascent = style.size * 0.8;
  let descent = style.size * 0.2;
  let width = 0;
  if (ctx) {
    ctx.font = fontString(style, style.size, env);
    ctx.letterSpacing = `${(style.tracking * style.size).toFixed(2)}px`;
    const m = ctx.measureText('Hg');
    if (m.fontBoundingBoxAscent) ascent = m.fontBoundingBoxAscent;
    if (m.fontBoundingBoxDescent) descent = m.fontBoundingBoxDescent;
    width = Math.max(...paragraph(layer).map((l) => ctx.measureText(directed(ctx, l)).width));
  }
  const lines = paragraph(layer).length;
  const L = style.leading;
  const top = layer.y + layer.dy - ((L - (ascent + descent)) / 2 + ascent);
  const w = Math.max(width, style.size) + style.size * 2;
  const x = layer.x + layer.dx;
  const left = style.align === 'left' ? x : style.align === 'right' ? x - w : x - w / 2;
  return {
    left: left * K,
    top: top * K,
    width: w * K,
    height: (lines + 1) * L * K,
    fontSize: style.size * K,
    lineHeight: `${L * K}px`,
    letterSpacing: `${style.tracking * style.size * K}px`,
  };
}

export function Stage(props: Readonly<StageProps>) {
  const { doc, env, tick, mode, onMode, selected, onSelect, onCommit, onPreview, editing, onEditStart, onEditEnd, onText, className } = props;
  const stageRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 900, h: 640 });
  const [hov, setHov] = useState<string | null>(null);
  const gesture = useRef<Gesture | null>(null);

  useLayoutEffect(() => {
    const r = (stageRef.current as HTMLDivElement).getBoundingClientRect();
    if (r.width && r.height) setSize({ w: r.width, h: r.height });
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const PH = (PW * doc.h) / doc.w;
  const K = PW / doc.w;
  const order = doc.layers.map((l) => l.id);
  const z = useMemo(() => {
    const out: Record<string, number> = {};
    order.forEach((id, i) => (out[id] = i - (order.length - 1) / 2));
    return out;
  }, [order.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const span = order.length - 1;

  const railH = mode === 'focus' ? 96 : 0;
  const topH = mode === 'focus' ? 44 : 0;
  const iso = mode === 'layers';
  const flatS = Math.max(0.1, Math.min((size.w * 0.9) / PW, ((size.h - railH - topH - DOCK_H - 32) / PH) * 0.97));
  const fcy = topH + (size.h - railH - topH - DOCK_H) / 2;
  const spanW = 0.695 * PW + 0.719 * span * SPREAD_GAP;
  const spanH = (0.97 + LIFT) * PH + 0.174 * PW + 0.168 * span * SPREAD_GAP;
  const layS = Math.max(0.12, Math.min(0.95, (size.w - 60) / spanW, (size.h - 40 - DOCK_H) / spanH));
  const s = iso ? layS : flatS;
  const cx = size.w / 2;
  const cy = iso ? (size.h - DOCK_H) / 2 + layS * LIFT * PH * 0.5 : fcy;
  const stackTransform =
    `translate(${(cx - PW / 2).toFixed(1)}px,${(cy - PH / 2).toFixed(1)}px) ` +
    `scale3d(${s.toFixed(4)},${s.toFixed(4)},${s.toFixed(4)}) rotateX(${iso ? -14 : 0}deg) rotateY(${iso ? -46 : 0}deg)`;
  const ox = cx - (PW * s) / 2;
  const oy = cy - (PH * s) / 2;

  const toDoc = useCallback(
    (clientX: number, clientY: number) => {
      const r = (stageRef.current as HTMLDivElement).getBoundingClientRect();
      return { x: (clientX - r.left - ox) / (s * K), y: (clientY - r.top - oy) / (s * K) };
    },
    [ox, oy, s, K],
  );

  const editable = mode !== 'layers';
  const selLayer = selected ? doc.layers.find((l) => l.id === selected) : undefined;
  const ctx = measurer();
  const selBox: Box | null = editable && selLayer && selLayer.kind !== 'plate' && !selLayer.hidden && ctx ? layerBounds(ctx, doc, selLayer, env) : null;

  // Keyboard: nudge, hide, start typing, step back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if (e.key === 'Escape') {
        if (mode === 'focus') onMode('layers');
        else onSelect(null);
        return;
      }
      if (!editable || !selLayer || selLayer.kind === 'plate') return;
      const step = e.shiftKey ? 10 : 1;
      const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) {
        e.preventDefault();
        const [mx, my] = moves[e.key];
        onCommit([{ op: 'layer.move', layer: selLayer.id, dx: selLayer.dx + mx, dy: selLayer.dy + my }]);
      } else if (e.key === 'Enter' && isTextLayer(selLayer)) {
        e.preventDefault();
        onEditStart(selLayer.id);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onCommit([{ op: 'layer.hide', layer: selLayer.id }]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, editable, mode, onMode, onSelect, onCommit, onEditStart, selLayer]);

  // In the focus view only the layer on show can be picked; the others are not drawn.
  const hitAt = (c: CanvasRenderingContext2D, p: { x: number; y: number }) =>
    mode === 'focus'
      ? selected
        ? hitLayer(c, { ...doc, layers: [doc.layers[0], ...doc.layers.filter((l) => l.id === selected && l.kind !== 'plate')] } as AdDoc, p.x, p.y, env)
        : null
      : hitLayer(c, doc, p.x, p.y, env);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!editable || editing || !ctx) return;
    const p = toDoc(e.clientX, e.clientY);
    const handle = (e.target as HTMLElement).dataset ? (e.target as HTMLElement).dataset.handle : undefined;
    if (handle && selLayer && isTextLayer(selLayer) && selBox) {
      // Scale from a corner: the opposite corner stays put.
      const [x0, y0, x1, y1] = selBox;
      const corner = { nw: [x0, y0, x1, y1], ne: [x1, y0, x0, y1], sw: [x0, y1, x1, y0], se: [x1, y1, x0, y0] }[handle] as number[];
      gesture.current = {
        kind: 'scale',
        layer: selLayer.id,
        ox: corner[2],
        oy: corner[3],
        ax: selLayer.x + selLayer.dx,
        ay: selLayer.y + selLayer.dy,
        d0: Math.hypot(corner[0] - corner[2], corner[1] - corner[3]),
        dx: selLayer.dx,
        dy: selLayer.dy,
      };
    } else {
      const hit = hitAt(ctx, p);
      if (!hit) {
        if (mode !== 'focus') onSelect(null);
        return;
      }
      onSelect(hit);
      const layer = doc.layers.find((l) => l.id === hit) as Exclude<AdDoc['layers'][number], { kind: 'plate' }>;
      gesture.current = { kind: 'move', layer: hit, x: p.x, y: p.y, dx: layer.dx, dy: layer.dy, moved: false };
    }
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const gestureOps = (g: Gesture, p: { x: number; y: number }): Op[] => {
    if (g.kind === 'move') {
      return [{ op: 'layer.move', layer: g.layer, dx: Math.round(g.dx + p.x - g.x), dy: Math.round(g.dy + p.y - g.y) }];
    }
    const f = Math.max(0.1, Math.hypot(p.x - g.ox, p.y - g.oy) / Math.max(1, g.d0));
    // The text scales about its own origin; shift it so the opposite corner stays where it was.
    const nx = g.ox - f * (g.ox - g.ax);
    const ny = g.oy - f * (g.oy - g.ay);
    return [
      { op: 'layer.scale', layer: g.layer, factor: Math.round(f * 1000) / 1000 },
      { op: 'layer.move', layer: g.layer, dx: Math.round(g.dx + nx - g.ax), dy: Math.round(g.dy + ny - g.ay) },
    ];
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const p = toDoc(e.clientX, e.clientY);
    if (g.kind === 'move' && !g.moved && Math.abs(p.x - g.x) + Math.abs(p.y - g.y) < 3) return;
    if (g.kind === 'move') g.moved = true;
    onPreview(gestureOps(g, p));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || (g.kind === 'move' && !g.moved)) return;
    onCommit(gestureOps(g, toDoc(e.clientX, e.clientY)));
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (!editable || !ctx) return;
    const hit = hitAt(ctx, toDoc(e.clientX, e.clientY));
    const layer = hit ? doc.layers.find((l) => l.id === hit) : undefined;
    if (layer && isTextLayer(layer)) onEditStart(layer.id);
  };

  // Each plane's name above its top edge, in screen space. The planes step only a
  // little apart vertically, so the tags are spread from the front plane back:
  // each one sits at least LABEL_GAP above the tag in front of it.
  const labels: { id: string; name: string; x: number; y: number }[] = [];
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const layer = doc.layers[i];
    const zz = z[layer.id] * SPREAD_GAP;
    const x = cx - (PW / 2) * s + s * (0.695 * PW - 0.719 * zz) + (PW / 2) * s * (1 - 0.695);
    const natural = cy - (PH / 2) * s + s * (0.174 * PW + 0.168 * zz) + (PH / 2) * s * 0.03 - 10;
    const prev = labels[labels.length - 1];
    labels.push({ id: layer.id, name: layer.name, x, y: prev ? Math.min(natural, prev.y - LABEL_GAP) : natural });
  }

  const editingLayer = editing ? (doc.layers.find((l) => l.id === editing) as TextLayer | undefined) : undefined;
  const box = editingLayer ? editorBox(editingLayer, env, K, ctx) : null;
  const frontFirst = [...order].reverse();
  const handleSize = HANDLE / Math.max(0.1, s);

  return (
    <div
      ref={stageRef}
      tabIndex={-1}
      data-testid="strata-stage"
      className={cn('strata-stage', iso && 'iso', mode === 'focus' && 'focus', iso && hov && 'has-hov', className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={onDoubleClick}
    >
      <style>{STAGE_STYLES}</style>
      <div className={cn('strata-checker', selLayer && lightInk(selLayer) && 'dark')} style={{ left: ox, top: oy, width: PW * s, height: PH * s }} />
      <div className="strata-stack" style={{ width: PW, height: PH, transform: stackTransform }}>
        {doc.layers.map((layer) => {
          const raised = iso && hov === layer.id;
          return (
            <div
              key={layer.id}
              data-id={layer.id}
              data-kind={layer.kind}
              data-ink={lightInk(layer) ? 'light' : undefined}
              className={cn('strata-plane', raised && 'hov', layer.hidden && 'off', mode === 'focus' && selected === layer.id && 'focused')}
              style={{ transform: `translateZ(${iso ? (z[layer.id] * SPREAD_GAP).toFixed(1) : 0}px)` }}
              onMouseEnter={iso ? () => setHov(layer.id) : undefined}
              onMouseLeave={iso ? () => setHov((h) => (h === layer.id ? null : h)) : undefined}
              onClick={
                iso
                  ? () => {
                      setHov(null);
                      onSelect(layer.id);
                      onMode('focus');
                    }
                  : undefined
              }
            >
              <div className="strata-pv" style={{ transform: `translateY(${raised ? (-LIFT * PH).toFixed(1) : 0}px)` }}>
                <LayerCanvas doc={doc} layerId={layer.id} env={env} tick={tick} editing={editing} />
              </div>
            </div>
          );
        })}
        {selBox && !editing && (
          <>
            <div
              className="strata-sel"
              style={{ left: selBox[0] * K, top: selBox[1] * K, width: (selBox[2] - selBox[0]) * K, height: (selBox[3] - selBox[1]) * K }}
            />
            {selLayer && isTextLayer(selLayer) &&
              (['nw', 'ne', 'sw', 'se'] as const).map((h) => (
                <span
                  key={h}
                  data-handle={h}
                  className="strata-handle"
                  style={{
                    left: (h.endsWith('w') ? selBox[0] : selBox[2]) * K,
                    top: (h.startsWith('n') ? selBox[1] : selBox[3]) * K,
                    width: handleSize,
                    height: handleSize,
                    cursor: h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize',
                  }}
                />
              ))}
          </>
        )}
        {editingLayer && box && (
          <textarea
            className="strata-text-edit"
            dir="auto"
            aria-label={`Text of ${editingLayer.name}`}
            autoFocus
            spellCheck={false}
            value={editingLayer.text}
            style={{
              left: box.left,
              top: box.top,
              width: box.width,
              height: box.height,
              fontFamily: env.family(editingLayer.style.family),
              fontWeight: editingLayer.style.weight,
              fontStyle: editingLayer.style.italic ? 'italic' : 'normal',
              fontSize: box.fontSize,
              lineHeight: box.lineHeight,
              letterSpacing: box.letterSpacing,
              color: editingLayer.style.fill,
              caretColor: editingLayer.style.fill,
              textAlign: editingLayer.style.align,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => onText(editingLayer.id, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onEditEnd();
              }
            }}
            onBlur={onEditEnd}
          />
        )}
      </div>

      {iso && labels.map(({ id, name, x, y }) => (
        <span key={id} className={cn('strata-label', hov === id && 'hov')} style={{ left: x, top: y - (hov === id ? LIFT * PH * s * 0.97 : 0) }}>
          {name}
        </span>
      ))}

      {mode === 'focus' && (
        <>
          <div className="strata-back">
            <button type="button" onClick={() => onMode('layers')} title="Back to the stack (Esc)">
              <Icon name="arrow-left" /> Stack
            </button>
            <span>{selected ? layerTitle(doc, selected) : ''}</span>
          </div>
          <div className="strata-rail" role="toolbar" aria-label="Layers">
            <button type="button" className="strata-thumb" aria-current={false} title="All layers, flat" onClick={() => onMode('flat')}>
              <span className="tv" style={{ height: (46 * doc.h) / doc.w }}>
                <LayerCanvas doc={doc} layerId={null} env={env} tick={tick} scale={0.12} />
              </span>
              <span className="tl">All</span>
            </button>
            {frontFirst.map((id) => {
              const layer = doc.layers.find((l) => l.id === id) as AdDoc['layers'][number];
              return (
                <button
                  key={id}
                  type="button"
                  className={cn('strata-thumb', layer.hidden && 'is-hidden')}
                  aria-current={selected === id}
                  title={layer.name + (layer.hidden ? ' (hidden)' : '')}
                  onClick={() => onSelect(id)}
                >
                  <span className={cn('tv', lightInk(layer) && 'dark')} style={{ height: (46 * doc.h) / doc.w }}>
                    <LayerCanvas doc={doc} layerId={id} env={env} tick={tick} scale={0.12} />
                  </span>
                  <span className="tl">{layer.name}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
