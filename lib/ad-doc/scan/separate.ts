/**
 * Find the exact glyphs of each line the reader reported, by colour.
 *
 * Ad copy is set in flat colours, while what sits behind it can be anything:
 * a studio gradient, a face, a collage of photographs. So glyphs are found by
 * how close each pixel is to the line's own ink colour, never by how far it is
 * from a model of the background. A photograph that happens to share the
 * text's colour is kept out by shape: a glyph lies inside the reader's box and
 * is no taller than a line; a region of the photograph runs out of the box.
 *
 * The ink colour starts from the reader's guess and settles on the median of
 * the pixels nearest it. Thin structures that cross the text (a divider rule,
 * a hairline frame) are opened away from bold strokes before the pieces are
 * judged, so a glyph is never thrown out for touching one.
 *
 * The reader's box is a guide, not a fence. A line's window reaches well past
 * it, and a piece outside the box joins the line when it continues the line
 * (the reader's box often falls short of a long right-to-left line) or sits
 * just above or below the letters as a mark (Arabic hamza and harakat, Hebrew
 * niqqud, accents), which a tight box leaves out. Either way it must sit on
 * what the line sits on: a photograph or an illustration next to the copy is
 * not more copy, whatever its colour.
 *
 * Tight leading puts the next line's ascenders inside every window, so every
 * piece goes to the ONE line whose box holds most of it, across all lines at
 * once, and a piece outside every box (a mark, a tail) to the nearest box;
 * pieces centred on text that stays in the plate (a logo, the product's label)
 * go to nobody.
 *
 * The glyphs are then grown into the line's hole: anti-aliased edges and the
 * light halo image models leave around type go with the text, and the plate
 * is rebuilt under the hole (plate.ts). Whether that hole sits on something
 * smooth or on texture decides how it is rebuilt.
 *
 * A button label is found with its button: the pill is the connected region of
 * the button's colour that holds the label.
 */
import { fitBackground, type BackgroundFit } from './fit';
import {
  clampRect,
  components,
  dilate,
  distanceTo,
  emptyMask,
  fillHoles,
  intersects,
  maskBounds,
  maskCount,
  median,
  padRect,
  rectH,
  rectW,
  rgbOf,
  type Mask,
  type Rect,
  type Rgb,
} from './image';
import { embed } from './plate';
import { scriptOf } from '../types';
import { KEPT_IN_PLATE, type ReadLine } from './read';

/** Background noise (levels) above which a hole is refilled from nearby texture rather than smoothly. */
export const BUSY_NOISE = 4.5;

/** How far past the reader's box a line's window reaches sideways, in line heights. */
export const REACH = 2.5;
/** How far above and below the reader's box marks are looked for, in line heights. */
export const MARK_BAND = 0.6;
/** The widest gap a line can continue across, past its box, in line heights: more than a word space. */
const CONTINUE_GAP = 0.8;
/** Pieces smaller than this are specks, not marks: the smallest dot of type this size still covers a few pixels. */
function speck(lineH: number): number {
  return Math.max(4, 0.004 * lineH * lineH);
}

/** How far (RGB distance) a pixel round a piece outside the box may be from the line's background. */
const SAME_GROUND = 26;
/** The share of the pixels round a piece outside the box that must be the line's background. */
const GROUND_SHARE = 0.85;

/**
 * The share of the pixels round a piece that are the line's background. The
 * line's candidate pixels and their anti-aliased rims (`taken`) are left out.
 * A letter on the line's background scores near 1; a fragment of a picture
 * that only touches the background scores well under.
 */
function groundShare(img: Rgb, taken: Mask, r: Rect, pad: number, ground: RGB): number {
  const ring = clampRect(padRect(r, pad, pad), img.w, img.h);
  const w = rectW(taken.rect);
  const near = SAME_GROUND * SAME_GROUND;
  let n = 0;
  let same = 0;
  for (let y = ring.y0; y < ring.y1; y++) {
    for (let x = ring.x0; x < ring.x1; x++) {
      const inside = x >= taken.rect.x0 && x < taken.rect.x1 && y >= taken.rect.y0 && y < taken.rect.y1;
      if (inside && taken.bits[(y - taken.rect.y0) * w + (x - taken.rect.x0)]) continue;
      n++;
      if (sq(px(img, x, y), ground) <= near) same++;
    }
  }
  return n >= 10 ? same / n : 0;
}

export interface FoundButton {
  /** The pill with its holes filled (the label sits inside it). */
  pill: Mask;
  box: Rect;
  color: [number, number, number];
  radius: number;
  /** Background model around the button, pill excluded. */
  bg: BackgroundFit;
  /** The pill sits on texture, not on something smooth. */
  busy: boolean;
}

export interface FoundLine {
  read: ReadLine;
  /** Height of the reader's box, pixels. */
  lineH: number;
  window: Rect;
  /** Smooth model of the background right around the hole: the base of a smooth refill. */
  bg: BackgroundFit;
  /** Glyph pixels. */
  ink: Mask;
  inkBox: Rect;
  /** The glyphs grown over their anti-aliased edges and halo: what is lifted and refilled. */
  hole: Mask;
  /**
   * Rows holding at least 35% of the peak row's ink: the x-height band, or the
   * cap band for all caps. For Arabic, the band of the connecting strokes.
   */
  core: [number, number];
  baseline: number;
  color: [number, number, number];
  /** Background noise right around the hole, levels. Above BUSY_NOISE the hole is refilled from texture. */
  noise: number;
  busy: boolean;
  button: FoundButton | null;
}

export interface Skipped {
  read: ReadLine;
  reason: string;
}

type RGB = [number, number, number];

/** The reader's box in pixels. */
export function readerRect(box: { x: number; y: number; w: number; h: number }, img: Rgb): Rect {
  return clampRect({ x0: box.x * img.w, y0: box.y * img.h, x1: (box.x + box.w) * img.w, y1: (box.y + box.h) * img.h }, img.w, img.h);
}

function sq(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function px(img: Rgb, x: number, y: number): RGB {
  const o = (y * img.w + x) * 3;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
}

/** Median colour of a rect's one-pixel border: roughly what the line sits on. */
export function borderColor(img: Rgb, r: Rect): RGB {
  const ch: number[][] = [[], [], []];
  const take = (x: number, y: number) => {
    const c = px(img, x, y);
    for (let i = 0; i < 3; i++) ch[i].push(c[i]);
  };
  for (let x = r.x0; x < r.x1; x++) {
    take(x, r.y0);
    take(x, r.y1 - 1);
  }
  for (let y = r.y0; y < r.y1; y++) {
    take(r.x0, y);
    take(r.x1 - 1, y);
  }
  return ch.map(median) as RGB;
}

/**
 * The line's ink colour: from the reader's guess, settle on the median of the
 * box's pixels nearest it. When nothing in the box is near the guess (the
 * reader named the wrong colour), take the pixels that differ most from what
 * the line sits on.
 */
export function estimateInk(img: Rgb, box: Rect, hint: RGB, around: RGB): RGB {
  const near = (c: RGB, radius: number) => {
    const ch: number[][] = [[], [], []];
    for (let y = box.y0; y < box.y1; y++) {
      for (let x = box.x0; x < box.x1; x++) {
        const p = px(img, x, y);
        if (sq(p, c) <= radius * radius) for (let i = 0; i < 3; i++) ch[i].push(p[i]);
      }
    }
    return ch;
  };
  // Tight on purpose: a large region of a similar colour (bokeh behind gold type) outnumbers the
  // glyphs' own pixels and would pull a looser median off the text.
  let ink = hint;
  let picked = near(ink, 40);
  if (picked[0].length < 8) {
    // The reader's colour is not in the box: the most distant pixels from the background are the ink.
    const all: Array<[number, RGB]> = [];
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) all.push([sq(px(img, x, y), around), px(img, x, y)]);
    all.sort((a, b) => b[0] - a[0]);
    const top = all.slice(0, Math.max(1, Math.ceil(all.length * 0.15)));
    return [0, 1, 2].map((i) => median(top.map(([, c]) => c[i]))) as RGB;
  }
  for (let it = 0; it < 3; it++) {
    ink = picked.map(median) as RGB;
    const next = near(ink, 30);
    if (next[0].length < 8) break;
    picked = next;
  }
  return picked.map(median) as RGB;
}

/** Pixels of `win` within `t` of `ink`. */
function inkCore(img: Rgb, win: Rect, ink: RGB, t: number): Mask {
  const m = emptyMask(win);
  const w = rectW(win);
  const t2 = t * t;
  for (let y = win.y0; y < win.y1; y++) {
    for (let x = win.x0; x < win.x1; x++) if (sq(px(img, x, y), ink) <= t2) m.bits[(y - win.y0) * w + (x - win.x0)] = 1;
  }
  return m;
}

/** Erosion by `r`: the set pixels farther than `r` from any unset one. */
export function erode(m: Mask, r: number): Mask {
  const inv = emptyMask(m.rect);
  for (let i = 0; i < inv.bits.length; i++) inv.bits[i] = m.bits[i] ? 0 : 1;
  const d = distanceTo(inv);
  const out = emptyMask(m.rect);
  for (let i = 0; i < out.bits.length; i++) out.bits[i] = m.bits[i] && d[i] > r ? 1 : 0;
  return out;
}

/** Typical stroke width of a mask: four times the mean distance from its pixels to its edge. */
export function strokeWidth(m: Mask): number {
  const inv = emptyMask(m.rect);
  for (let i = 0; i < inv.bits.length; i++) inv.bits[i] = m.bits[i] ? 0 : 1;
  const d = distanceTo(inv);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < m.bits.length; i++) {
    if (!m.bits[i]) continue;
    sum += d[i];
    n++;
  }
  return n ? (4 * sum) / n : 0;
}

/**
 * Cut rules away from bold strokes: open by a radius below the stroke width,
 * so thin structures drop out, then give back every thin piece that is short.
 * A divider rule crossing the text runs longer than a line is tall and stays
 * cut, so it no longer welds glyphs to a shape that runs out of the box; the
 * hairlines of the glyphs themselves (the bar of a %, the thin top of an o in
 * a display serif) are short and come back.
 */
export function openThin(core: Mask, lineH: number): Mask {
  const sw = strokeWidth(core);
  if (sw < 8) return core;
  const r = Math.min(2, Math.floor(sw / 6));
  const opened = dilate(erode(core, r), r);
  const near = dilate(opened, r + 1);
  const out = emptyMask(core.rect);
  const removed = emptyMask(core.rect);
  for (let i = 0; i < out.bits.length; i++) {
    out.bits[i] = core.bits[i] & near.bits[i];
    removed.bits[i] = core.bits[i] & (near.bits[i] ^ 1);
  }
  const { labels, parts } = components(removed);
  const giveBack = parts.map((p) => Math.max(rectW(p.rect), rectH(p.rect)) < 1.2 * lineH);
  for (let i = 0; i < labels.length; i++) if (labels[i] && giveBack[labels[i] - 1]) out.bits[i] = 1;
  return out;
}

export function coreRows(ink: Mask, box: Rect): [number, number] {
  const w = rectW(ink.rect);
  const rows: number[] = [];
  for (let y = box.y0; y < box.y1; y++) {
    let n = 0;
    const r = (y - ink.rect.y0) * w;
    for (let x = box.x0 - ink.rect.x0; x < box.x1 - ink.rect.x0; x++) n += ink.bits[r + x];
    rows.push(n);
  }
  const peak = Math.max(...rows);
  const first = rows.findIndex((n) => n >= 0.35 * peak);
  let last = first;
  rows.forEach((n, i) => {
    if (n >= 0.35 * peak) last = i;
  });
  return [box.y0 + first, box.y0 + last + 1];
}

/**
 * Arabic letters join along the baseline, so the densest rows are that stroke,
 * not an x-height: the band within 80% of the peak row, whose bottom is the
 * baseline.
 */
export function strokeRows(ink: Mask, box: Rect): [number, number] {
  const w = rectW(ink.rect);
  const rows: number[] = [];
  for (let y = box.y0; y < box.y1; y++) {
    let n = 0;
    const r = (y - ink.rect.y0) * w;
    for (let x = box.x0 - ink.rect.x0; x < box.x1 - ink.rect.x0; x++) n += ink.bits[r + x];
    rows.push(n);
  }
  const peak = Math.max(...rows);
  const at = rows.indexOf(peak);
  let first = at;
  let last = at;
  while (first > 0 && rows[first - 1] >= 0.8 * peak) first--;
  while (last + 1 < rows.length && rows[last + 1] >= 0.8 * peak) last++;
  return [box.y0 + first, box.y0 + last + 1];
}

export function findButton(img: Rgb, read: ReadLine): FoundButton | null {
  const b = read.button as NonNullable<ReadLine['button']>;
  const approx = readerRect(b, img);
  const label = readerRect(read.box, img);
  if (rectW(approx) < 4 || rectH(approx) < 4) return null;
  const pad = Math.max(6, rectH(approx) * 0.35);
  const win = clampRect(padRect(approx, pad, pad), img.w, img.h);
  const w = rectW(win);

  // The pill's own colour: the reader's guess, refined from the box's pixels outside the label.
  const hint = rgbOf(b.color);
  const samples: number[][] = [[], [], []];
  for (let y = approx.y0; y < approx.y1; y++) {
    for (let x = approx.x0; x < approx.x1; x++) {
      if (x >= label.x0 && x < label.x1 && y >= label.y0 && y < label.y1) continue;
      const p = px(img, x, y);
      if (sq(p, hint) < 60 * 60) for (let c = 0; c < 3; c++) samples[c].push(p[c]);
    }
  }
  if (samples[0].length < 50) return null;
  const color = samples.map(median) as RGB;

  const near = emptyMask(win);
  for (let y = win.y0; y < win.y1; y++) {
    for (let x = win.x0; x < win.x1; x++) if (sq(px(img, x, y), color) < 34 * 34) near.bits[(y - win.y0) * w + (x - win.x0)] = 1;
  }
  const { labels, parts } = components(near);
  let best = -1;
  parts.forEach((p, k) => {
    if (intersects(p.rect, approx) && (best < 0 || p.size > parts[best].size)) best = k;
  });
  if (best < 0 || parts[best].size < 0.3 * rectW(approx) * rectH(approx)) return null;
  const shape = emptyMask(win);
  for (let i = 0; i < labels.length; i++) shape.bits[i] = labels[i] === best + 1 ? 1 : 0;
  const pill = fillHoles(shape);
  const box = maskBounds(pill) as Rect;

  // Corner radius: how far in from the corner the pill starts on its top row.
  const top = box.y0 - win.y0;
  let inset = 0;
  while (inset < rectW(box) / 2 && !pill.bits[top * w + (box.x0 - win.x0) + inset]) inset++;
  const radius = Math.min(rectH(box) / 2, inset * 1.7);

  const bg = fitBackground(img, clampRect(padRect(box, rectH(box), rectH(box) * 0.8), img.w, img.h), {
    exclude: dilate(pill, 3),
  });
  return { pill, box, color, radius, bg, busy: bg.noise > BUSY_NOISE };
}

interface Work {
  read: ReadLine;
  approx: Rect;
  lineH: number;
  cy: number;
  win: Rect;
  ink: RGB;
  button: FoundButton | null;
  cand: Mask;
}

/**
 * A piece shaped like a glyph of this line: no taller than a line, inside the
 * line's zone, and made of strokes. `thick` is its largest inscribed radius; a
 * region of a photograph that shares the text's colour is solid, far thicker
 * than any stroke.
 */
function glyphLike(p: { size: number; rect: Rect }, inZone: number, lineH: number, thick: number): boolean {
  return rectH(p.rect) <= 1.8 * lineH && rectW(p.rect) <= 4.5 * lineH && inZone >= 0.75 * p.size && thick <= 0.2 * lineH + 1.5;
}

/** Each component's largest distance to its own edge: half its thickest stroke. */
function thickness(m: Mask, labels: Int32Array, count: number): Float32Array {
  const inv = emptyMask(m.rect);
  for (let i = 0; i < inv.bits.length; i++) inv.bits[i] = m.bits[i] ? 0 : 1;
  const d = distanceTo(inv);
  const out = new Float32Array(count + 1);
  for (let i = 0; i < labels.length; i++) if (labels[i] && d[i] > out[labels[i]]) out[labels[i]] = d[i];
  return out;
}

/**
 * Candidates for one line, split where colour alone welds glyphs to the
 * background: a piece that is not glyph-shaped (it runs out of the line's zone
 * because the photograph behind shares the text's colour) is thresholded again,
 * tighter, inside its own pixels, and the glyph-shaped pieces that come out are
 * kept. Twice, at 60% and 35% of the original tolerance.
 */
export function splitCandidates(img: Rgb, win: Rect, ink: RGB, t: number, approx: Rect, lineH: number): Mask {
  // Wide: whether a piece is this line's is settled by belongs(); here it only has to stay near the line.
  const zone = padRect(approx, (0.25 + REACH) * lineH + 2, (0.15 + MARK_BAND) * lineH + 2);
  const w = rectW(win);
  const out = emptyMask(win);
  let pending = openThin(inkCore(img, win, ink, t), lineH);
  for (const factor of [1, 0.6, 0.35]) {
    if (factor < 1) {
      const t2 = (t * factor) ** 2;
      for (let i = 0; i < pending.bits.length; i++) {
        if (!pending.bits[i]) continue;
        const c = px(img, win.x0 + (i % w), win.y0 + Math.floor(i / w));
        if (sq(c, ink) > t2) pending.bits[i] = 0;
      }
      pending = openThin(pending, lineH);
    }
    const { labels, parts } = components(pending);
    const thick = thickness(pending, labels, parts.length);
    const inZone = new Int32Array(parts.length + 1);
    for (let i = 0; i < labels.length; i++) {
      if (!labels[i]) continue;
      const x = win.x0 + (i % w);
      const y = win.y0 + Math.floor(i / w);
      if (x >= zone.x0 && x < zone.x1 && y >= zone.y0 && y < zone.y1) inZone[labels[i]]++;
    }
    const good = parts.map((p, j) => glyphLike(p, inZone[j + 1], lineH, thick[j + 1]));
    const rest = emptyMask(win);
    let left = 0;
    for (let i = 0; i < labels.length; i++) {
      if (!labels[i]) continue;
      if (good[labels[i] - 1]) {
        out.bits[i] = 1;
      } else {
        rest.bits[i] = 1;
        left++;
      }
    }
    if (!left) break;
    pending = rest;
  }
  return out;
}

/**
 * The candidate pieces that are this line's. Pieces lying in the reader's box
 * anchor it; a piece outside the box joins when it continues the line (centred
 * on the line's band, within CONTINUE_GAP of what has joined so far, so a long
 * line is followed to its end, but only past an edge of the box the anchors
 * already run up to) or when it is a mark: small, over the line's letters,
 * within MARK_BAND above or below the box. A piece from outside also has to
 * sit on the line's own background (`ground`).
 */
export function belongs(img: Rgb, cand: Mask, approx: Rect, lineH: number, ground: RGB): Mask {
  const zone = padRect(approx, 0.25 * lineH + 2, 0.15 * lineH + 2);
  const { labels, parts } = components(cand);
  const w = rectW(cand.rect);
  const inZone = new Int32Array(parts.length + 1);
  for (let i = 0; i < labels.length; i++) {
    if (!labels[i]) continue;
    const x = cand.rect.x0 + (i % w);
    const y = cand.rect.y0 + Math.floor(i / w);
    if (x >= zone.x0 && x < zone.x1 && y >= zone.y0 && y < zone.y1) inZone[labels[i]]++;
  }
  const keep = parts.map((p, j) => inZone[j + 1] >= 0.75 * p.size);
  let x0 = Infinity;
  let x1 = -Infinity;
  parts.forEach((p, j) => {
    if (!keep[j]) return;
    x0 = Math.min(x0, p.rect.x0);
    x1 = Math.max(x1, p.rect.x1);
  });
  const pad = Math.max(2, Math.round(0.15 * lineH));
  const minSize = speck(lineH);
  let taken: Mask | null = null;
  const onGround = (p: { rect: Rect }) => {
    taken = taken ?? dilate(cand, 2);
    return groundShare(img, taken, p.rect, pad, ground) >= GROUND_SHARE;
  };
  const gap = CONTINUE_GAP * lineH;
  // Only past an edge the anchors reach: a line that ends inside its box is complete.
  const left = x0 - zone.x0 < 0.5 * lineH;
  const right = zone.x1 - x1 < 0.5 * lineH;
  for (let grew = x0 <= x1 && (left || right); grew; ) {
    grew = false;
    parts.forEach((p, j) => {
      const cy = (p.rect.y0 + p.rect.y1) / 2;
      if (keep[j] || p.size < minSize || cy < zone.y0 || cy >= zone.y1) return;
      const leftOf = p.rect.x1 <= x0 && p.rect.x1 >= x0 - gap;
      const rightOf = p.rect.x0 >= x1 && p.rect.x0 <= x1 + gap;
      const within = p.rect.x0 < x1 && p.rect.x1 > x0;
      if (!((left && leftOf) || (right && rightOf) || within) || !onGround(p)) return;
      keep[j] = true;
      x0 = Math.min(x0, p.rect.x0);
      x1 = Math.max(x1, p.rect.x1);
      grew = true;
    });
  }
  const band = MARK_BAND * lineH;
  parts.forEach((p, j) => {
    if (keep[j] || p.size < minSize || rectH(p.rect) > 0.45 * lineH || rectW(p.rect) > 0.8 * lineH) return;
    const cx = (p.rect.x0 + p.rect.x1) / 2;
    const cy = (p.rect.y0 + p.rect.y1) / 2;
    keep[j] = cx >= x0 - 0.2 * lineH && cx <= x1 + 0.2 * lineH && cy >= zone.y0 - band && cy <= zone.y1 + band && onGround(p);
  });
  const out = emptyMask(cand.rect);
  for (let i = 0; i < labels.length; i++) if (labels[i] && keep[labels[i] - 1]) out.bits[i] = 1;
  return out;
}

/**
 * Hand every candidate piece to one line, or to nobody when it is centred on
 * text that stays in the plate. A piece goes to the line whose box (padded as
 * in belongs()) holds the largest share of it; past that, to the box it is
 * nearest, in line heights, sideways distance counting a tenth. Sharing first:
 * a letter whose tail hangs towards the next line is still mostly in its own
 * line's box, though its centre may be nearer the next line's.
 */
function claim(img: Rgb, works: Work[], protect: Rect[]): Mask[] {
  const owner = new Int16Array(img.w * img.h).fill(-1);
  const score = new Float32Array(img.w * img.h).fill(Infinity);
  works.forEach((wk, k) => {
    const cand = wk.cand;
    const { labels, parts } = components(cand);
    const w = rectW(cand.rect);
    const zone = padRect(wk.approx, 0.25 * wk.lineH + 2, 0.15 * wk.lineH + 2);
    const inZone = new Int32Array(parts.length + 1);
    for (let i = 0; i < labels.length; i++) {
      if (!labels[i]) continue;
      const x = cand.rect.x0 + (i % w);
      const y = cand.rect.y0 + Math.floor(i / w);
      if (x >= zone.x0 && x < zone.x1 && y >= zone.y0 && y < zone.y1) inZone[labels[i]]++;
    }
    const ok = parts.map((p, j) => {
      if (wk.button) return 0; // inside a pill everything label-coloured is label
      const cy = (p.rect.y0 + p.rect.y1) / 2;
      const cx = (p.rect.x0 + p.rect.x1) / 2;
      if (protect.some((r) => cx >= r.x0 && cx < r.x1 && cy >= r.y0 && cy < r.y1)) return Infinity;
      const dy = Math.max(0, zone.y0 - cy, cy - zone.y1) / wk.lineH;
      const dx = Math.max(0, zone.x0 - cx, cx - zone.x1) / wk.lineH;
      return dy <= 1 ? 2 * (1 - inZone[j + 1] / p.size) + dy + 0.1 * dx : Infinity;
    });
    for (let i = 0; i < labels.length; i++) {
      const lab = labels[i];
      if (!lab || ok[lab - 1] === Infinity) continue;
      const p = (cand.rect.y0 + Math.floor(i / w)) * img.w + cand.rect.x0 + (i % w);
      if (ok[lab - 1] < score[p]) {
        score[p] = ok[lab - 1];
        owner[p] = k;
      }
    }
  });
  return works.map((wk, k) => {
    const m = emptyMask(wk.win);
    const w = rectW(wk.win);
    for (let i = 0; i < m.bits.length; i++) {
      const p = (wk.win.y0 + Math.floor(i / w)) * img.w + wk.win.x0 + (i % w);
      m.bits[i] = owner[p] === k ? 1 : 0;
    }
    if (wk.button) return m;
    // A piece another line took most of can leave a few pixels behind: specks outside the box go.
    const zone = padRect(wk.approx, 0.25 * wk.lineH + 2, 0.15 * wk.lineH + 2);
    const { labels, parts } = components(m);
    const stray = parts.map((p) => {
      const cx = (p.rect.x0 + p.rect.x1) / 2;
      const cy = (p.rect.y0 + p.rect.y1) / 2;
      return p.size < speck(wk.lineH) && (cx < zone.x0 || cx >= zone.x1 || cy < zone.y0 || cy >= zone.y1);
    });
    for (let i = 0; i < labels.length; i++) if (labels[i] && stray[labels[i] - 1]) m.bits[i] = 0;
    return m;
  });
}

/** How far a line's glyphs are grown into its hole at least: over anti-aliased edges and halo, more for bigger type. */
export function holeRadius(lineH: number): number {
  return Math.min(6, Math.max(2, Math.round(0.06 * lineH) + 1));
}

function luminanceAt(img: Rgb, x: number, y: number): number {
  const o = (y * img.w + x) * 3;
  return 0.2126 * img.data[o] + 0.7152 * img.data[o + 1] + 0.0722 * img.data[o + 2];
}

/**
 * Grow the hole past a drop shadow, an outline or a glow. Image models often
 * set type with a soft dark shadow (or a light glow) a few pixels wide; left
 * outside the hole it stays in the plate as a text-shaped ghost, and the fill
 * copies it back in. So the ring just outside the hole is compared with the
 * background a little farther out, and the hole grows while the two still
 * differ. `others` are glyph pixels of other lines, kept out of the rings.
 */
export function shadowRadius(img: Rgb, glyphs: Mask, others: Mask, r0: number, rMax: number): number {
  const dist = distanceTo(glyphs);
  const w = rectW(glyphs.rect);
  const ringMedian = (lo: number, hi: number) => {
    const vals: number[] = [];
    for (let i = 0; i < dist.length; i++) {
      if (dist[i] <= lo || dist[i] > hi || others.bits[i]) continue;
      vals.push(luminanceAt(img, glyphs.rect.x0 + (i % w), glyphs.rect.y0 + Math.floor(i / w)));
    }
    return vals.length >= 20 ? median(vals) : null;
  };
  for (let r = r0; r < rMax; r++) {
    const inner = ringMedian(r, r + 2);
    const outer = ringMedian(r + 4, r + 8);
    if (inner === null || outer === null || Math.abs(inner - outer) < 3) return r;
  }
  return rMax;
}

/** Median colour of the strongest-coloured 40% of glyph pixels (anti-aliased edges excluded). */
function settleColor(img: Rgb, ink: Mask, base: RGB): RGB {
  const w = rectW(ink.rect);
  const near: Array<[number, RGB]> = [];
  for (let i = 0; i < ink.bits.length; i++) {
    if (!ink.bits[i]) continue;
    const c = px(img, ink.rect.x0 + (i % w), ink.rect.y0 + Math.floor(i / w));
    near.push([sq(c, base), c]);
  }
  near.sort((a, b) => a[0] - b[0]);
  const top = near.slice(0, Math.max(1, Math.ceil(near.length * 0.4)));
  return [0, 1, 2].map((i) => median(top.map(([, c]) => c[i]))) as RGB;
}

/**
 * The background in a thin ring right around a hole (other holes excluded),
 * fitted smoothly: its noise says whether the hole sits on something smooth
 * or on texture. A box around the hole would also take in whatever is next to
 * the text (a neighbouring photograph in a collage) and call cream texture.
 */
export function ringFit(img: Rgb, hole: Mask, all: Mask[], width = 5): BackgroundFit {
  const rect = clampRect(padRect(maskBounds(hole) as Rect, width + 1, width + 1), img.w, img.h);
  const grown = dilate(embed(hole, rect), width);
  const exclude = emptyMask(rect);
  for (let i = 0; i < exclude.bits.length; i++) exclude.bits[i] = grown.bits[i] ? 0 : 1;
  for (const h of all) {
    const e = embed(h, rect);
    for (let i = 0; i < exclude.bits.length; i++) exclude.bits[i] |= e.bits[i];
  }
  return fitBackground(img, rect, { exclude });
}

export function separateAll(img: Rgb, reads: ReadLine[]): { found: FoundLine[]; skipped: Skipped[] } {
  const skipped: Skipped[] = [];
  const protect: Rect[] = [];
  const works: Work[] = [];
  for (const read of reads) {
    if (KEPT_IN_PLATE.has(read.role)) {
      protect.push(readerRect(read.box, img));
      skipped.push({ read, reason: 'part of the product or the brand' });
      continue;
    }
    if (read.curved) {
      protect.push(readerRect(read.box, img));
      skipped.push({ read, reason: 'set on an arc or at an angle' });
      continue;
    }
    const approx = readerRect(read.box, img);
    if (rectW(approx) < 2 || rectH(approx) < 2) {
      skipped.push({ read, reason: 'the reader gave no usable box' });
      continue;
    }
    const lineH = Math.max(4, rectH(approx));
    const button = read.button ? findButton(img, read) : null;
    const padX = Math.max(0.35 * lineH, 4);
    const padY = Math.max(0.3 * lineH, 3);
    const near = clampRect(padRect(approx, padX, padY), img.w, img.h);
    const win = button ? button.box : clampRect(padRect(approx, padX + REACH * lineH, padY + MARK_BAND * lineH), img.w, img.h);
    const around = button ? button.color : borderColor(img, near);
    const ink = estimateInk(img, button ? clampRect(approx, img.w, img.h) : approx, rgbOf(read.color), around);
    const contrast = Math.sqrt(sq(ink, around));
    const t = Math.min(70, Math.max(16, 0.38 * contrast));
    let cand: Mask;
    if (button) {
      cand = inkCore(img, win, ink, t);
      const pill = embed(button.pill, win);
      for (let i = 0; i < cand.bits.length; i++) cand.bits[i] &= pill.bits[i];
    } else {
      cand = belongs(img, splitCandidates(img, win, ink, t, approx, lineH), approx, lineH, around);
    }
    works.push({ read, approx, lineH, cy: (approx.y0 + approx.y1) / 2, win, ink, button, cand });
  }

  const inks = claim(img, works, protect);
  const holes = works.map((wk, k) => {
    // A pill's anti-aliased rim lies outside its colour mask: grow the hole over it.
    if (wk.button) return dilate(embed(wk.button.pill, clampRect(padRect(wk.button.pill.rect, 3, 3), img.w, img.h)), 2);
    const r0 = holeRadius(wk.lineH);
    const rMax = Math.max(r0, Math.min(16, Math.round(0.25 * wk.lineH)));
    const area = clampRect(padRect(wk.win, rMax + 10, rMax + 10), img.w, img.h);
    const glyphs = embed(inks[k], area);
    const others = emptyMask(area);
    inks.forEach((m, j) => {
      if (j === k) return;
      const e = embed(m, area);
      for (let i = 0; i < others.bits.length; i++) others.bits[i] |= e.bits[i];
    });
    return dilate(glyphs, shadowRadius(img, glyphs, others, r0, rMax));
  });

  const found: FoundLine[] = [];
  works.forEach((wk, k) => {
    const ink = inks[k];
    if (maskCount(ink) < 10) {
      skipped.push({ read: wk.read, reason: 'no glyphs of the text colour were found' });
      return;
    }
    const inkBox = maskBounds(ink) as Rect;
    const arabic = scriptOf(wk.read.text) === 'arabic';
    const core = arabic ? strokeRows(ink, inkBox) : coreRows(ink, inkBox);
    let bg: BackgroundFit;
    if (wk.button) {
      bg = wk.button.bg;
    } else {
      bg = ringFit(img, holes[k], holes);
    }
    found.push({
      read: wk.read,
      lineH: wk.lineH,
      window: wk.win,
      bg,
      ink,
      inkBox,
      hole: holes[k],
      core,
      baseline: core[1],
      color: settleColor(img, ink, wk.ink),
      noise: bg.noise,
      busy: wk.button ? wk.button.busy : bg.noise > BUSY_NOISE,
      button: wk.button,
    });
  });
  return { found, skipped };
}
