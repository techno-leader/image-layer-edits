/**
 * Lines into layers, the way a designer would have built the ad in Photoshop:
 * one text layer per block of copy.
 *
 * A block is a run of lines the reader put together that also look alike
 * (same face class, colour and size within reason): a small kicker over a big
 * hook becomes two layers, a three-line headline stays one. The first button
 * (pill and label) is a layer of its own. With more blocks than the document
 * keeps, the most alike neighbours are merged until it fits.
 *
 * Each layer carries its words as one paragraph, one style, and where it sits:
 * x of its left edge, centre or right edge, and its first baseline. The
 * scanned lines (their ink and rasters) stay with it, so it draws pixel-perfect
 * until someone edits it.
 */
import { leadingOf, MAX_LAYERS, nameFromText, PARAGRAPH_BREAK, scriptOf, type Box, type FontFamily, type Script, type TextLayer, type TextStyle } from '../types';
import { hexOf, median, rectH, type Rect } from './image';
import type { FontClass } from './read';
import type { FoundLine } from './separate';

export const FAMILY_FOR: Record<FontClass, FontFamily> = {
  sans: 'inter',
  geometric_sans: 'montserrat',
  condensed_sans: 'oswald',
  serif_display: 'playfair',
  serif_text: 'lora',
  script: 'lora',
};

/** The same classes for copy set in Hebrew or Arabic, onto the faces that have its letters. */
export const SCRIPT_FAMILY_FOR: Record<Script, Record<FontClass, FontFamily>> = {
  latin: FAMILY_FOR,
  hebrew: {
    sans: 'heebo',
    geometric_sans: 'heebo',
    condensed_sans: 'heebo',
    serif_display: 'frank-ruhl',
    serif_text: 'frank-ruhl',
    script: 'frank-ruhl',
  },
  arabic: {
    sans: 'cairo',
    geometric_sans: 'cairo',
    condensed_sans: 'cairo',
    serif_display: 'noto-naskh',
    serif_text: 'noto-naskh',
    script: 'noto-naskh',
  },
};

/** The face a line's class maps to, in the script its words are written in. */
export function familyFor(found: FoundLine): FontFamily {
  return SCRIPT_FAMILY_FOR[scriptOf(found.read.text)][found.read.font];
}

/**
 * Cap height and x-height per em, roughly. Only the first estimate rests on
 * these: the editor measures the real face in the browser and calibrates each
 * layer against its ink before anything is typeset (op `layer.calibrate`).
 */
export const FACE_RATIOS: Record<FontFamily, { cap: number; x: number }> = {
  inter: { cap: 0.727, x: 0.546 },
  montserrat: { cap: 0.7, x: 0.52 },
  oswald: { cap: 0.81, x: 0.58 },
  playfair: { cap: 0.708, x: 0.514 },
  lora: { cap: 0.7, x: 0.5 },
  'dm-serif': { cap: 0.71, x: 0.46 },
  // Hebrew has no capitals: its letters stand about as tall as the Latin x-height band reads.
  heebo: { cap: 0.71, x: 0.53 },
  assistant: { cap: 0.66, x: 0.49 },
  'frank-ruhl': { cap: 0.66, x: 0.45 },
  // Arabic letters vary in height; the densest band is roughly the Latin x-height of the face.
  cairo: { cap: 0.7, x: 0.5 },
  'noto-naskh': { cap: 0.7, x: 0.5 },
};

const box = (r: Rect): Box => [r.x0, r.y0, r.x1, r.y1];

/** Roughly how many ems the reader's box round a line of Arabic stands. */
const ARABIC_LINE_EM = 1.3;

/**
 * The first estimate of one line's size, from its x-height or cap band. Arabic
 * has no such band, and how tall its ink stands depends on which letters the
 * line happens to hold, so there the reader's line height stands in for it.
 */
export function estimateSize(found: FoundLine, family: FontFamily): number {
  if (scriptOf(found.read.text) === 'arabic') return found.lineH / ARABIC_LINE_EM;
  const coreH = Math.max(1, found.core[1] - found.core[0]);
  // Any lower-case letter means the densest band is the x-height, not the cap height.
  const lower = found.read.text !== found.read.text.toUpperCase();
  return coreH / (lower ? FACE_RATIOS[family].x : FACE_RATIOS[family].cap);
}

/** Two lines that belong in one layer: the reader's block, and alike to the eye. */
export function alike(a: FoundLine, b: FoundLine): boolean {
  if (a.read.block !== b.read.block || a.read.font !== b.read.font || a.read.italic !== b.read.italic) return false;
  const [ca, cb] = [a.color, b.color];
  const colour = Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]);
  const fam = familyFor(a);
  const ratio = estimateSize(a, fam) / estimateSize(b, fam);
  return colour < 45 && ratio > 0.75 && ratio < 1.33;
}

/**
 * How unlike two lines look: face class, slant, colour and size, each scaled
 * so 1 is where alike() gives up. 0 for twins.
 */
export function unlikeness(a: FoundLine, b: FoundLine): number {
  const [ca, cb] = [a.color, b.color];
  const colour = Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]) / 45;
  const ratio = estimateSize(a, familyFor(a)) / estimateSize(b, familyFor(b));
  const size = Math.abs(Math.log(ratio)) / Math.log(1.33);
  return (a.read.font !== b.read.font ? 1 : 0) + (a.read.italic !== b.read.italic ? 1 : 0) + colour + size;
}

export interface Block {
  found: FoundLine[];
  /** The one line of a button layer that carries a pill. */
  button: FoundLine | null;
}

/** Lines in reading order into blocks; the first button on its own; at most MAX_LAYERS - 1 blocks. */
export function groupLines(found: FoundLine[]): Block[] {
  const buttonLine = found.find((f) => f.button) ?? null;
  const blocks: Block[] = [];
  for (const f of found) {
    if (f === buttonLine) {
      blocks.push({ found: [f], button: f });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last && !last.button && alike(last.found[last.found.length - 1], f)) last.found.push(f);
    else blocks.push({ found: [f], button: null });
  }
  // Too many: merge the neighbouring text blocks that look most alike, then the
  // nearest. A merged layer takes one style when it is retypeset, so a headline
  // and the body under it are the last pair to share a layer.
  while (blocks.length > MAX_LAYERS - 1) {
    let best = -1;
    let bestCost = Infinity;
    for (let i = 0; i + 1 < blocks.length; i++) {
      const [a, b] = [blocks[i], blocks[i + 1]];
      if (a.button || b.button) continue;
      const la = a.found[a.found.length - 1];
      const lb = b.found[0];
      const gap = Math.abs(lb.inkBox.y0 - la.inkBox.y1) / Math.max(1, rectH(la.inkBox));
      const cost = (la.read.block === lb.read.block ? 0 : 2) + Math.min(gap, 12) + 5 * unlikeness(la, lb);
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
      }
    }
    if (best < 0) break;
    blocks[best].found.push(...blocks[best + 1].found);
    blocks.splice(best + 1, 1);
  }
  return blocks;
}

/** x of a block's left edge, centre or right edge, from its lines' ink. */
export function anchorFor(align: TextStyle['align'], inks: Rect[]): number {
  if (align === 'left') return Math.min(...inks.map((r) => r.x0));
  if (align === 'right') return Math.max(...inks.map((r) => r.x1));
  return median(inks.map((r) => (r.x0 + r.x1) / 2));
}

export function estimateStyle(block: Block): TextStyle {
  const first = block.found[0];
  const family = familyFor(first);
  const size = median(block.found.map((f) => estimateSize(f, family)));
  const gaps = block.found.slice(1).map((f, i) => f.baseline - block.found[i].baseline);
  const leading = leadingOf(gaps, size) ?? size * 1.2;
  return {
    family,
    weight: first.read.weight,
    italic: first.read.italic || first.read.font === 'script',
    size: Math.round(size * 10) / 10,
    leading: Math.round(leading * 10) / 10,
    tracking: 0,
    fill: hexOf(first.color),
    align: block.button ? 'center' : first.read.align,
  };
}

/** The blocks as text layers, named t1, t2... in reading order, with the rasters the scan wrote for them. */
export function buildLayers(blocks: Block[], rasters: Map<FoundLine, { asset: string; rect: Rect }>): TextLayer[] {
  return blocks.map((b, k): TextLayer => {
    const style = estimateStyle(b);
    // One line per scanned line; a paragraph gap becomes a blank line, as a designer would type it.
    const text = b.found
      .map((f, i) => (i > 0 && f.baseline - b.found[i - 1].baseline >= style.leading * PARAGRAPH_BREAK ? '\n' : '') + f.read.text)
      .join('\n');
    const pill = b.button ? (b.button.button as NonNullable<FoundLine['button']>) : null;
    const x = pill ? (pill.box.x0 + pill.box.x1) / 2 : anchorFor(style.align, b.found.map((f) => f.inkBox));
    const y = b.found[0].baseline;
    const raster = b.button ? rasters.get(b.button) : undefined;
    return {
      id: `t${k + 1}`,
      kind: 'text',
      name: nameFromText(text),
      role: b.button ? 'cta' : b.found[0].read.role,
      hidden: false,
      live: false,
      text,
      style,
      x,
      y,
      dx: 0,
      dy: 0,
      source: { text, style: { ...style }, x, y },
      calibrated: false,
      lines: b.found.map((f) => {
        const r = b.button ? undefined : rasters.get(f);
        return {
          text: f.read.text,
          ink: box(f.inkBox),
          baseline: f.baseline,
          asset: r ? r.asset : null,
          assetBox: r ? box(r.rect) : null,
        };
      }),
      pill: pill
        ? { box: box(pill.box), radius: Math.round(pill.radius * 10) / 10, fill: hexOf(pill.color), sourceFill: hexOf(pill.color) }
        : null,
      asset: raster ? raster.asset : null,
      assetBox: raster ? box(raster.rect) : null,
    };
  });
}
