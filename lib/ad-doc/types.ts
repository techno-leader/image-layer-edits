/**
 * The layer document (working name Strata): an ad split into a rebuilt
 * background and layers a person or an agent can edit the way they would in
 * Photoshop, without generating the picture again.
 *
 *   plate  the background: the untouched source, with the patches that rebuilt
 *          what used to be under each lifted layer laid over it
 *   text   one block of copy (a headline, a body paragraph, a button label):
 *          its words as one paragraph with line breaks, one style for the
 *          block, a position and a transform
 *   image  an object cut out of the picture (Isolate), on its own layer
 *
 * Rules the shape enforces:
 *   - Seven layers at most: the background and up to six more.
 *   - Pixel-perfect until touched: a text layer draws the rasters the scan
 *     lifted off the original until someone edits it (`live`); only then is it
 *     typeset, the whole block at once, so a block never mixes the model's
 *     lettering with ours.
 *   - Every edit is an op (./ops.ts). The editor, an agent and an MCP client all
 *     speak the same language, and a version stores the ops that made it.
 *
 * Geometry is in source pixels, origin top-left. Boxes are [x0, y0, x1, y1]
 * with exclusive ends.
 */
import { z } from 'zod';

/** The rollout flag (drizzle/0016_ad_docs.sql). */
export const LAYER_EDITOR_FLAG = 'layer_editor';

export const DOC_VERSION = 2;
export const MAX_LAYERS = 7;

/**
 * The faces the editor can typeset with. The reader's font classes map onto
 * these. Every face has Latin; Heebo, Assistant and Frank Ruhl Libre also
 * carry Hebrew, Cairo and Noto Naskh Arabic carry Arabic.
 */
export const FONT_FAMILIES = [
  'inter',
  'montserrat',
  'oswald',
  'playfair',
  'lora',
  'dm-serif',
  'heebo',
  'assistant',
  'frank-ruhl',
  'cairo',
  'noto-naskh',
] as const;
export type FontFamily = (typeof FONT_FAMILIES)[number];

export type Script = 'latin' | 'hebrew' | 'arabic';

/** The faces that carry each right-to-left script's letters. */
export const SCRIPT_FAMILIES: Record<Exclude<Script, 'latin'>, readonly FontFamily[]> = {
  hebrew: ['heebo', 'assistant', 'frank-ruhl'],
  arabic: ['cairo', 'noto-naskh'],
};

const HEBREW_LETTER = /[\u0590-\u05ff\ufb1d-\ufb4f]/;
const ARABIC_LETTER = /[\u0600-\u08ff\ufb50-\ufdff\ufe70-\ufefc]/;
const LATIN_LETTER = /[A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff]/;

/**
 * The script a line is written in, decided the way a browser decides
 * dir="auto": by its first strong letter. Digits and punctuation decide nothing.
 */
export function scriptOf(text: string): Script {
  for (const ch of text) {
    if (HEBREW_LETTER.test(ch)) return 'hebrew';
    if (ARABIC_LETTER.test(ch)) return 'arabic';
    if (LATIN_LETTER.test(ch)) return 'latin';
  }
  return 'latin';
}

/** Whether a line reads right to left (Hebrew or Arabic). */
export function isRtl(text: string): boolean {
  return scriptOf(text) !== 'latin';
}

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export type Box = z.infer<typeof box>;
const path = z.string().max(200);

export const textStyleSchema = z.object({
  family: z.enum(FONT_FAMILIES),
  weight: z.number().int().min(100).max(900),
  italic: z.boolean(),
  /** Font size, source pixels. */
  size: z.number().positive().max(2000),
  /** Distance from one baseline to the next, source pixels. */
  leading: z.number().positive().max(4000),
  /** Letter spacing in em. */
  tracking: z.number().min(-0.3).max(1),
  fill: hexColor,
  align: z.enum(['left', 'center', 'right']),
});
export type TextStyle = z.infer<typeof textStyleSchema>;

/** Where a text block sits: x of its left edge, centre or right edge (per align), and its first baseline. */
const placement = { x: z.number(), y: z.number() };

/** One line as the scan found it: its words, its ink, and the raster lifted off the original. */
export const scanLineSchema = z.object({
  text: z.string().max(400),
  ink: box,
  baseline: z.number(),
  asset: path.nullable(),
  assetBox: box.nullable(),
});
export type ScanLine = z.infer<typeof scanLineSchema>;

export const pillSchema = z.object({
  box: box,
  radius: z.number().min(0),
  fill: hexColor,
  sourceFill: hexColor,
});
export type Pill = z.infer<typeof pillSchema>;

export const plateLayerSchema = z.object({
  id: z.literal('plate'),
  kind: z.literal('plate'),
  name: z.string().max(80),
  hidden: z.boolean(),
  /** The untouched source image. */
  asset: path,
  /**
   * Rebuilt background under everything lifted, as RGBA patches laid over the
   * source in order: every pixel outside them stays exactly the source's.
   */
  patches: z.array(z.object({ asset: path, box: box })).max(64),
});
export type PlateLayer = z.infer<typeof plateLayerSchema>;

export const textLayerSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.literal('text'),
  name: z.string().max(80),
  role: z.string().max(40),
  hidden: z.boolean(),
  /** Touched: typeset from text and style instead of drawing the scanned rasters. */
  live: z.boolean(),
  /** The block's words; lines are separated by "\n". */
  text: z.string().max(2000),
  style: textStyleSchema,
  ...placement,
  /** Offset from where the scan found the block (moves rasters and live text alike). */
  dx: z.number(),
  dy: z.number(),
  /** The block as scanned and measured: what "back to original" restores. */
  source: z.object({ text: z.string().max(2000), style: textStyleSchema, ...placement }),
  /** Style, size and position were measured against the scanned ink in a browser (`layer.calibrate`). */
  calibrated: z.boolean(),
  lines: z.array(scanLineSchema).min(1).max(40),
  /** A button: the filled shape behind the label. */
  pill: pillSchema.nullable(),
  /** The button's lifted raster (pill and label together). */
  asset: path.nullable(),
  assetBox: box.nullable(),
});
export type TextLayer = z.infer<typeof textLayerSchema>;

export const imageLayerSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.literal('image'),
  name: z.string().max(80),
  hidden: z.boolean(),
  asset: path,
  box: box,
  dx: z.number(),
  dy: z.number(),
});
export type ImageLayer = z.infer<typeof imageLayerSchema>;

export type ContentLayer = TextLayer | ImageLayer;
export type Layer = PlateLayer | ContentLayer;

export const scanReportSchema = z.object({
  reader: z.string(),
  model: z.string().nullable(),
  seconds: z.number(),
  /** Re-composite of the written files against the source, max channel error in levels. */
  meanError: z.number(),
  within2: z.number(),
  /** Share of the canvas that was lifted and rebuilt, 0..100. */
  lifted: z.number(),
  /** Lines the reader found but the scan left in the plate, and why. */
  skipped: z.array(z.object({ text: z.string(), reason: z.string() })),
  warnings: z.array(z.string()),
});
export type ScanReport = z.infer<typeof scanReportSchema>;

export const adDocSchema = z
  .object({
    v: z.literal(DOC_VERSION),
    w: z.number().int().positive(),
    h: z.number().int().positive(),
    sourceImageId: z.string(),
    /** Back to front: the plate, then everything on it. */
    layers: z.tuple([plateLayerSchema]).rest(z.discriminatedUnion('kind', [textLayerSchema, imageLayerSchema])),
    scan: scanReportSchema,
  })
  .superRefine((doc, ctx) => {
    if (doc.layers.length > MAX_LAYERS) {
      ctx.addIssue({ code: 'custom', message: `at most ${MAX_LAYERS} layers` });
    }
    const ids = new Set<string>();
    for (const layer of doc.layers) {
      if (ids.has(layer.id)) ctx.addIssue({ code: 'custom', message: `duplicate layer ${layer.id}` });
      ids.add(layer.id);
    }
  });
export type AdDoc = z.infer<typeof adDocSchema>;

export function isTextLayer(layer: Layer): layer is TextLayer {
  return layer.kind === 'text';
}

export function isContentLayer(layer: Layer): layer is ContentLayer {
  return layer.kind !== 'plate';
}

export function textLayers(doc: AdDoc): TextLayer[] {
  return doc.layers.filter(isTextLayer);
}

/** A gap this many times the leading or more starts a new paragraph (a blank line in the text). */
export const PARAGRAPH_BREAK = 1.45;

/**
 * A block's line spacing from the gaps between its baselines: the regular
 * gaps, those within 1.45x the tightest. A wider gap is a paragraph break, and
 * a gap under 0.6 of the size is two lines side by side, not spacing at all.
 * Null when no gap says anything.
 */
export function leadingOf(gaps: number[], size: number): number | null {
  const real = gaps.filter((g) => g > size * 0.6);
  if (!real.length) return null;
  const tight = Math.min(...real);
  const regular = real.filter((g) => g <= tight * PARAGRAPH_BREAK).sort((x, y) => x - y);
  const mid = regular.length >> 1;
  return regular.length % 2 ? regular[mid] : (regular[mid - 1] + regular[mid]) / 2;
}

/** A layer's name the way Photoshop names a text layer: its first words. */
export function nameFromText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 32 ? `${flat.slice(0, 31)}…` : flat || 'Text';
}
