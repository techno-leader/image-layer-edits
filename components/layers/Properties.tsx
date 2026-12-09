'use client';

/**
 * The right-hand panel, laid out like Photoshop's: the selected layer's words,
 * its Character settings (face, weight, size, leading, tracking, colour), its
 * Paragraph alignment, its position, and the way back to the original. Every
 * control emits ops (lib/ad-doc/ops.ts), the same ones an agent would send;
 * typing and dragging a value are debounced into one save.
 */
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { areaClass, fieldClass, selectClass } from '@/components/ui/input';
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

/** Section heads read as the system's mono label; each control is a .field with its label above. */
const head = 'label';
const field = cn(fieldClass, 'num');

function Num({
  name,
  value,
  min,
  max,
  step = 1,
  onChange,
}: Readonly<{ name: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }>) {
  return (
    <label className="field">
      <span className="field-label">{name}</span>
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
    <section className="grid gap-3">
      <p className={head}>Character</p>
      <select
        aria-label="Typeface"
        className={selectClass}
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
      <div className="grid grid-cols-2 gap-3">
        <label className="field">
          <span className="field-label">Weight</span>
          <select className={cn(selectClass, 'num')} value={layer.style.weight} onChange={(e) => set({ weight: Number(e.target.value) })}>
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
        <label className="field col-span-2">
          <span className="field-label">Colour</span>
          <span className="flex items-center gap-2">
            <input
              type="color"
              aria-label="Colour"
              className="swatch"
              value={layer.style.fill}
              onChange={(e) => set({ fill: e.target.value }, true)}
            />
            <input
              aria-label="Colour hex"
              className={cn(fieldClass, 'num')}
              value={layer.style.fill}
              onChange={(e) => {
                if (/^#[0-9a-f]{6}$/i.test(e.target.value)) set({ fill: e.target.value.toLowerCase() }, true);
              }}
            />
          </span>
        </label>
        {face.italic && (
          <div className="field">
            <span className="field-label">Style</span>
            <button type="button" aria-pressed={layer.style.italic} className="chip justify-self-start" onClick={() => set({ italic: !layer.style.italic })}>
              <Icon name="text-italic" /> Italic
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
  const icons = { left: 'text-align-left', center: 'text-align-center', right: 'text-align-right' } as const;
  return (
    <section className="grid gap-3">
      <p className={head}>Paragraph</p>
      <div className="seg" role="group" aria-label="Alignment">
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} type="button" aria-pressed={layer.style.align === a} aria-label={`Align ${a}`} title={`Align ${a}`} onClick={() => align(a)}>
            <Icon name={icons[a]} />
          </button>
        ))}
      </div>
    </section>
  );
}

function PlatePanel({ doc }: Readonly<{ doc: AdDoc }>) {
  const s = doc.scan;
  return (
    <div className="small grid gap-4">
      <p>
        The picture with the copy lifted off and the space behind it rebuilt. Everything outside the rebuilt area is
        the original image, untouched.
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-line pt-3">
        <dt>Rebuilt</dt>
        <dd className="num text-right text-ink">{s.lifted}% of the ad</dd>
        <dt>Stack vs original</dt>
        <dd className="num text-right text-ink">{s.within2}% within 2 levels</dd>
        <dt>Scan time</dt>
        <dd className="num text-right text-ink">{s.seconds} s</dd>
      </dl>
      {s.skipped.length > 0 && (
        <div>
          <p className={head}>Left in the background</p>
          <ul className="mt-2 grid gap-1">
            {s.skipped.map((k, i) => (
              <li key={i}>
                <span className="text-ink">{k.text}</span> <span className="text-mut">({k.reason})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.warnings.length > 0 && (
        <ul className="grid gap-1 rounded-sm bg-warn-bg p-3 text-warn">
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
      <p className="small">
        Select a layer. In the flat view, click text to select it, drag to move it, drag a corner to resize it and
        double-click to type on the canvas.
      </p>
    );
  }
  const title = (
    <div className="flex items-start justify-between gap-2 border-b border-line pb-3">
      <div className="min-w-0 pt-2">
        <h2 dir="auto" className="truncate text-body text-ink">{layer.name}</h2>
        <p className="val mt-1">
          {layer.kind === 'plate' ? 'Background' : layer.kind === 'image' ? 'Image' : layer.live ? 'Text, retypeset' : 'Text, original pixels'}
        </p>
      </div>
      <button
        type="button"
        className="icon-btn"
        title={layer.hidden ? 'Show layer' : 'Hide layer'}
        aria-label={layer.hidden ? 'Show layer' : 'Hide layer'}
        onClick={() => edit([{ op: layer.hidden ? 'layer.show' : 'layer.hide', layer: layer.id }])}
      >
        <Icon name={layer.hidden ? 'eye-slash' : 'eye'} />
      </button>
    </div>
  );
  if (layer.kind === 'plate') {
    return (
      <div className="grid gap-4">
        {title}
        <PlatePanel doc={doc} />
      </div>
    );
  }
  const touched = layer.dx !== 0 || layer.dy !== 0 || (isTextLayer(layer) && layer.live);
  return (
    <div className="grid gap-6">
      {title}
      {isTextLayer(layer) && (
        <>
          <label className="field">
            <span className={head}>Text</span>
            <textarea
              aria-label="Text"
              dir="auto"
              rows={Math.min(8, layer.text.split('\n').length + 1)}
              className={areaClass}
              value={layer.text}
              onChange={(e) => edit([{ op: 'text.set', layer: layer.id, text: e.target.value }], { debounce: true })}
            />
          </label>
          <Character layer={layer} edit={edit} />
          <Paragraph doc={doc} layer={layer} env={env} edit={edit} />
          {layer.pill && (
            <label className="field">
              <span className={head}>Button colour</span>
              <input
                type="color"
                className="swatch w-full"
                value={layer.pill.fill}
                onChange={(e) => edit([{ op: 'pill.set', layer: layer.id, fill: e.target.value }], { debounce: true })}
              />
            </label>
          )}
        </>
      )}
      <section className="grid gap-3">
        <p className={head}>Position</p>
        <div className="grid grid-cols-2 gap-3">
          <Num name="Move X (px)" value={layer.dx} min={-8000} max={8000} onChange={(dx) => edit([{ op: 'layer.move', layer: layer.id, dx, dy: layer.dy }], { debounce: true })} />
          <Num name="Move Y (px)" value={layer.dy} min={-8000} max={8000} onChange={(dy) => edit([{ op: 'layer.move', layer: layer.id, dx: layer.dx, dy }], { debounce: true })} />
        </div>
      </section>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="btn-block"
        disabled={!touched}
        onClick={() => edit([{ op: 'layer.reset', layer: layer.id }])}
      >
        <Icon name="arrow-u-up-left" /> Back to original
      </Button>
      <p className="text-label leading-normal text-mut">
        Editing the words or the type sets this block again in the face shown above. Back to original restores the
        scanned pixels exactly.
      </p>
    </div>
  );
}
