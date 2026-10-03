'use client';

/**
 * The right-hand panel, laid out like Photoshop's: the selected layer's words,
 * its Character settings (face, weight, size, leading, tracking, colour), its
 * Paragraph alignment, its position, and the way back to the original. Every
 * control emits ops (lib/ad-doc/ops.ts), the same ones an agent would send;
 * typing and dragging a value are debounced into one save.
 */
import { AlignCenter, AlignLeft, AlignRight, Eye, EyeOff, Italic, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fieldClass } from '@/components/ui/input';
import type { Op } from '@/lib/ad-doc/ops';
import { layerBounds, type RenderEnv } from '@/lib/ad-doc/render';
import { FONT_FAMILIES, isTextLayer, type AdDoc, type TextLayer, type TextStyle } from '@/lib/ad-doc/types';
import { cn } from '@/lib/utils';
import { EDITOR_FACES } from './fonts';
import { measurer } from './Stage';

interface PropertiesProps {
  doc: AdDoc;
  layerId: string | null;
  env: RenderEnv;
  edit: (ops: Op[], opts?: { debounce?: boolean }) => void;
}

const label = 'block text-xxs font-semibold uppercase tracking-wide text-brand-slate/70';
const field = cn(fieldClass, 'mt-1 h-8 px-2 text-xs tabular-nums');

function Num({
  name,
  value,
  min,
  max,
  step = 1,
  onChange,
}: Readonly<{ name: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }>) {
  return (
    <label>
      <span className={label}>{name}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        className={field}
        value={Math.round(value * 10) / 10}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (e.target.value !== '' && v >= min && v <= max) onChange(v);
        }}
      />
    </label>
  );
}

function Character({ layer, edit }: Readonly<{ layer: TextLayer; edit: PropertiesProps['edit'] }>) {
  const set = (style: Partial<TextStyle>, debounce = false) => edit([{ op: 'style.set', layer: layer.id, style }], { debounce });
  const face = EDITOR_FACES[layer.style.family];
  return (
    <section className="space-y-2">
      <p className={label}>Character</p>
      <select
        aria-label="Typeface"
        className={field}
        value={layer.style.family}
        onChange={(e) => {
          const family = e.target.value as TextStyle['family'];
          const weights = EDITOR_FACES[family].weights;
          const weight = weights.includes(layer.style.weight)
            ? layer.style.weight
            : weights.reduce((a, b) => (Math.abs(b - layer.style.weight) < Math.abs(a - layer.style.weight) ? b : a));
          set({ family, weight, italic: layer.style.italic && EDITOR_FACES[family].italic });
        }}
      >
        {FONT_FAMILIES.map((f) => (
          <option key={f} value={f}>
            {EDITOR_FACES[f].label}
          </option>
        ))}
      </select>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className={label}>Weight</span>
          <select className={field} value={layer.style.weight} onChange={(e) => set({ weight: Number(e.target.value) })}>
            {face.weights.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
        </label>
        <Num name="Size (px)" value={layer.style.size} min={4} max={1200} onChange={(size) => set({ size }, true)} />
        <Num name="Leading (px)" value={layer.style.leading} min={4} max={2400} onChange={(leading) => set({ leading }, true)} />
        <Num
          name="Tracking"
          value={layer.style.tracking * 1000}
          min={-300}
          max={1000}
          step={5}
          onChange={(t) => set({ tracking: t / 1000 }, true)}
        />
        <label>
          <span className={label}>Colour</span>
          <span className="mt-1 flex items-center gap-1.5">
            <input
              type="color"
              aria-label="Colour"
              className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-brand-sage/30 bg-white"
              value={layer.style.fill}
              onChange={(e) => set({ fill: e.target.value }, true)}
            />
            <input
              aria-label="Colour hex"
              className={cn(fieldClass, 'h-8 px-2 font-mono text-xs')}
              value={layer.style.fill}
              onChange={(e) => {
                if (/^#[0-9a-f]{6}$/i.test(e.target.value)) set({ fill: e.target.value.toLowerCase() }, true);
              }}
            />
          </span>
        </label>
        {face.italic && (
          <div>
            <span className={label}>Style</span>
            <button
              type="button"
              aria-pressed={layer.style.italic}
              title="Italic"
              className={cn('mt-1 flex h-8 w-9 items-center justify-center rounded-md border border-brand-sage/30', layer.style.italic && 'bg-brand-cream')}
              onClick={() => set({ italic: !layer.style.italic })}
            >
              <Italic className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function Paragraph({ doc, layer, env, edit }: Readonly<{ doc: AdDoc; layer: TextLayer; env: RenderEnv; edit: PropertiesProps['edit'] }>) {
  // Changing alignment keeps the block where it is: the anchor moves to the matching edge.
  const align = (to: TextStyle['align']) => {
    const ctx = measurer();
    if (to === layer.style.align || !ctx) return;
    const [x0, , x1] = layerBounds(ctx, doc, { ...layer, live: true }, env);
    const anchor = to === 'left' ? x0 : to === 'right' ? x1 : (x0 + x1) / 2;
    edit([
      { op: 'style.set', layer: layer.id, style: { align: to } },
      { op: 'layer.move', layer: layer.id, dx: Math.round(anchor - layer.x), dy: layer.dy },
    ]);
  };
  const icons = { left: AlignLeft, center: AlignCenter, right: AlignRight };
  return (
    <section className="space-y-2">
      <p className={label}>Paragraph</p>
      <div className="flex gap-1" role="group" aria-label="Alignment">
        {(['left', 'center', 'right'] as const).map((a) => {
          const Icon = icons[a];
          return (
            <button
              key={a}
              type="button"
              aria-pressed={layer.style.align === a}
              title={`Align ${a}`}
              className={cn('flex h-8 w-9 items-center justify-center rounded-md border border-brand-sage/30', layer.style.align === a && 'bg-brand-cream')}
              onClick={() => align(a)}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          );
        })}
      </div>
    </section>
  );
}

function PlatePanel({ doc }: Readonly<{ doc: AdDoc }>) {
  const s = doc.scan;
  return (
    <div className="space-y-3 text-xs text-brand-slate">
      <p>
        The picture with the copy lifted off and the space behind it rebuilt. Everything outside the rebuilt area is
        the original image, untouched.
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
        <dt>Rebuilt</dt>
        <dd className="text-right text-brand-navy">{s.lifted}% of the ad</dd>
        <dt>Stack vs original</dt>
        <dd className="text-right text-brand-navy">{s.within2}% within 2 levels</dd>
        <dt>Scan time</dt>
        <dd className="text-right text-brand-navy">{s.seconds} s</dd>
      </dl>
      {s.skipped.length > 0 && (
        <div>
          <p className={label}>Left in the background</p>
          <ul className="mt-1 space-y-0.5">
            {s.skipped.map((k, i) => (
              <li key={i}>
                <span className="text-brand-navy">{k.text}</span> <span className="text-brand-slate/70">({k.reason})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.warnings.length > 0 && (
        <ul className="space-y-1 rounded-md bg-brand-cream/70 p-2">
          {s.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Properties({ doc, layerId, env, edit }: Readonly<PropertiesProps>) {
  const layer = layerId ? doc.layers.find((l) => l.id === layerId) : undefined;
  if (!layer) {
    return (
      <p className="text-xs text-brand-slate">
        Select a layer. In the flat view, click text to select it, drag to move it, drag a corner to resize it and
        double-click to type on the canvas.
      </p>
    );
  }
  const head = (
    <div className="mb-3 flex items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="truncate text-sm font-bold text-brand-forest">{layer.name}</h2>
        <p className="text-xxs text-brand-slate/70">
          {layer.kind === 'plate' ? 'Background' : layer.kind === 'image' ? 'Image' : layer.live ? 'Text, retypeset' : 'Text, original pixels'}
        </p>
      </div>
      <button
        type="button"
        className="hit-24 rounded-md p-1 text-brand-slate hover:bg-brand-cream hover:text-brand-forest"
        title={layer.hidden ? 'Show layer' : 'Hide layer'}
        aria-label={layer.hidden ? 'Show layer' : 'Hide layer'}
        onClick={() => edit([{ op: layer.hidden ? 'layer.show' : 'layer.hide', layer: layer.id }])}
      >
        {layer.hidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
  if (layer.kind === 'plate') {
    return (
      <div>
        {head}
        <PlatePanel doc={doc} />
      </div>
    );
  }
  const touched = layer.dx !== 0 || layer.dy !== 0 || (isTextLayer(layer) && layer.live);
  return (
    <div className="space-y-4">
      {head}
      {isTextLayer(layer) && (
        <>
          <label className="block">
            <span className={label}>Text</span>
            <textarea
              aria-label="Text"
              dir="auto"
              rows={Math.min(8, layer.text.split('\n').length + 1)}
              className={cn(fieldClass, 'mt-1 resize-y px-2 py-1.5 text-sm')}
              value={layer.text}
              onChange={(e) => edit([{ op: 'text.set', layer: layer.id, text: e.target.value }], { debounce: true })}
            />
          </label>
          <Character layer={layer} edit={edit} />
          <Paragraph doc={doc} layer={layer} env={env} edit={edit} />
          {layer.pill && (
            <label className="block">
              <span className={label}>Button colour</span>
              <input
                type="color"
                className="mt-1 h-8 w-full cursor-pointer rounded-md border border-brand-sage/30 bg-white"
                value={layer.pill.fill}
                onChange={(e) => edit([{ op: 'pill.set', layer: layer.id, fill: e.target.value }], { debounce: true })}
              />
            </label>
          )}
        </>
      )}
      <section className="space-y-2">
        <p className={label}>Position</p>
        <div className="grid grid-cols-2 gap-2">
          <Num name="Move X (px)" value={layer.dx} min={-8000} max={8000} onChange={(dx) => edit([{ op: 'layer.move', layer: layer.id, dx, dy: layer.dy }], { debounce: true })} />
          <Num name="Move Y (px)" value={layer.dy} min={-8000} max={8000} onChange={(dy) => edit([{ op: 'layer.move', layer: layer.id, dx: layer.dx, dy }], { debounce: true })} />
        </div>
      </section>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 w-full gap-1.5 text-xs"
        disabled={!touched}
        onClick={() => edit([{ op: 'layer.reset', layer: layer.id }])}
      >
        <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Back to original
      </Button>
      <p className="text-xxs text-brand-slate/70">
        Editing the words or the type sets this block again in the face shown above. Back to original restores the
        scanned pixels exactly.
      </p>
    </div>
  );
}
