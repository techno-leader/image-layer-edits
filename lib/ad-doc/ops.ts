/**
 * The edit language. Every change to a layer document is a list of these ops,
 * whoever makes it: the editor, the in-app agent (as a proposal), an MCP
 * client. A version stores the ops that produced it from its parent, so the
 * history says what changed in the same words the change was made in.
 *
 * Applying ops is pure: a document and ops in, a new document out, or an
 * OpError naming the op that could not apply. Nothing is half-applied.
 */
import { z } from 'zod';
import {
  FONT_FAMILIES,
  adDocSchema,
  isTextLayer,
  nameFromText,
  textStyleSchema,
  type AdDoc,
  type ContentLayer,
  type TextLayer,
} from './types';

const ref = { layer: z.string().min(1).max(40) };

export const opSchema = z.discriminatedUnion('op', [
  /** Replace a text layer's words (lines separated by "\n"). The layer goes live. */
  z.object({ op: z.literal('text.set'), ...ref, text: z.string().max(2000) }),
  /** Change the type of a text layer. Goes live. */
  z.object({ op: z.literal('style.set'), ...ref, style: textStyleSchema.partial() }),
  z.object({ op: z.literal('layer.hide'), ...ref }),
  z.object({ op: z.literal('layer.show'), ...ref }),
  /** Move a layer to an offset from where the scan found it. */
  z.object({ op: z.literal('layer.move'), ...ref, dx: z.number().min(-8000).max(8000), dy: z.number().min(-8000).max(8000) }),
  /** Scale a text layer's type (size and leading) by a factor. Goes live. */
  z.object({ op: z.literal('layer.scale'), ...ref, factor: z.number().min(0.05).max(20) }),
  z.object({ op: z.literal('layer.rename'), ...ref, name: z.string().min(1).max(80) }),
  /** Back to the scanned rasters: source words, source style, no offset. */
  z.object({ op: z.literal('layer.reset'), ...ref }),
  /** A button's fill. Goes live. */
  z.object({ op: z.literal('pill.set'), ...ref, fill: z.string().regex(/^#[0-9a-f]{6}$/i) }),
  /**
   * A browser's measurement of how the editor's faces must be set to cover the
   * scanned ink. Updates the source as well, since it describes the original;
   * does not make the layer live.
   */
  z.object({
    op: z.literal('layer.calibrate'),
    ...ref,
    size: z.number().positive().max(2000),
    tracking: z.number().min(-0.3).max(1),
    leading: z.number().positive().max(4000),
    x: z.number(),
    y: z.number(),
    family: z.enum(FONT_FAMILIES).optional(),
    weight: z.number().int().min(100).max(900).optional(),
  }),
]);
export type Op = z.infer<typeof opSchema>;
export const opsSchema = z.array(opSchema).min(1).max(200);

export class OpError extends Error {
  readonly index: number;
  constructor(message: string, index: number) {
    super(message);
    this.name = 'OpError';
    this.index = index;
  }
}

function findLayer(doc: AdDoc, id: string, i: number): ContentLayer {
  const layer = doc.layers.find((l) => l.id === id);
  if (!layer) throw new OpError(`there is no layer "${id}"`, i);
  if (layer.kind === 'plate') throw new OpError('the background cannot be edited this way', i);
  return layer;
}

function findText(doc: AdDoc, id: string, i: number): TextLayer {
  const layer = findLayer(doc, id, i);
  if (!isTextLayer(layer)) throw new OpError(`layer "${id}" is not text`, i);
  return layer;
}

/**
 * Apply ops in order to a copy of `doc`. Throws OpError naming the op that
 * failed (or that first left the document invalid); the input is never
 * modified.
 */
export function applyOps(doc: AdDoc, ops: Op[]): AdDoc {
  const next: AdDoc = structuredClone(doc);
  let result: AdDoc = next;
  ops.forEach((op, i) => {
    applyOne(next, op, i);
    const checked = adDocSchema.safeParse(next);
    if (!checked.success) throw new OpError(`the result is not a valid document: ${checked.error.issues[0].message}`, i);
    result = checked.data;
  });
  return result;
}

function applyOne(next: AdDoc, op: Op, i: number): void {
  if (op.op === 'layer.hide' || op.op === 'layer.show') {
    const layer = next.layers.find((l) => l.id === op.layer);
    if (!layer) throw new OpError(`there is no layer "${op.layer}"`, i);
    layer.hidden = op.op === 'layer.hide';
    return;
  }
  switch (op.op) {
    case 'text.set': {
      const layer = findText(next, op.layer, i);
      // Like Photoshop: a text layer nobody renamed is named by its words.
      if (layer.name === nameFromText(layer.text)) layer.name = nameFromText(op.text);
      layer.text = op.text;
      layer.live = true;
      break;
    }
    case 'style.set': {
      const layer = findText(next, op.layer, i);
      layer.style = { ...layer.style, ...op.style };
      layer.live = true;
      break;
    }
    case 'layer.move': {
      const layer = findLayer(next, op.layer, i);
      layer.dx = op.dx;
      layer.dy = op.dy;
      break;
    }
    case 'layer.scale': {
      const layer = findText(next, op.layer, i);
      layer.style = { ...layer.style, size: layer.style.size * op.factor, leading: layer.style.leading * op.factor };
      layer.live = true;
      break;
    }
    case 'layer.rename': {
      findLayer(next, op.layer, i).name = op.name;
      break;
    }
    case 'layer.reset': {
      const layer = findLayer(next, op.layer, i);
      layer.dx = 0;
      layer.dy = 0;
      if (isTextLayer(layer)) {
        layer.live = false;
        if (layer.name === nameFromText(layer.text)) layer.name = nameFromText(layer.source.text);
        layer.text = layer.source.text;
        layer.style = { ...layer.source.style };
        layer.x = layer.source.x;
        layer.y = layer.source.y;
        if (layer.pill) layer.pill.fill = layer.pill.sourceFill;
      }
      break;
    }
    case 'pill.set': {
      const layer = findText(next, op.layer, i);
      if (!layer.pill) throw new OpError(`layer "${layer.id}" is not a button`, i);
      layer.pill.fill = op.fill.toLowerCase();
      layer.live = true;
      break;
    }
    case 'layer.calibrate': {
      const layer = findText(next, op.layer, i);
      const face = {
        size: op.size,
        tracking: op.tracking,
        leading: op.leading,
        ...(op.family ? { family: op.family } : {}),
        ...(op.weight ? { weight: op.weight } : {}),
      };
      layer.style = { ...layer.style, ...face };
      layer.source = { ...layer.source, style: { ...layer.source.style, ...face }, x: op.x, y: op.y };
      layer.x = op.x;
      layer.y = op.y;
      layer.calibrated = true;
      break;
    }
  }
}

/** Ops that only record a measurement: saving them should not count as an edit in the history. */
export function isCalibrationOnly(ops: Op[]): boolean {
  return ops.every((op) => op.op === 'layer.calibrate');
}
