/**
 * Rebuild the background under everything that is lifted off, and un-mix
 * each lifted piece against the rebuilt background so that the stack
 * re-composites to the original.
 *
 * The hole under a line is filled with the line's background model plus a
 * harmonic correction: Laplace's equation solved for (original − model) with
 * the surrounding original as the boundary. The model carries the gradient
 * across the hole; the correction removes the faint tonal seam a polynomial
 * leaves where it meets untouched pixels. The fill is feathered a few pixels
 * past the glyphs so a soft halo around the type goes with the type.
 *
 * Un-mixing works per pixel: with the plate P known, the source S is
 * a·C + (1 − a)·P, and the colour C is taken to lie on the line from P through
 * the ink colour, so alpha reads as glyph coverage. The smallest alpha that
 * keeps C inside 0..255 is enforced, or JPEG ringing lighter than the plate
 * would clip and the stack would stop matching the source.
 */
import { evalFit, type BackgroundFit } from './fit';
import { clampRect, distanceTo, emptyMask, padRect, rectH, rectW, type Mask, type Rect, type Rgb } from './image';
import { inpaint } from './inpaint';

export interface Lift {
  /** Raster id: a line id, or a layer id for a button. */
  id: string;
  /** Pixels that are certainly foreground. */
  hard: Mask;
  /** Width of the ramp beyond `hard`, px. */
  feather: number;
  bg: BackgroundFit;
  /** Ink (or pill) colour: the direction foreground pixels lean in. */
  color: [number, number, number];
  /** Pixels known to be fully opaque (a pill's interior). */
  solid?: Mask;
  /** The hole sits on texture: rebuild it from the texture around it (content-aware), not smoothly. */
  texture?: boolean;
}

export interface PlateResult {
  /**
   * The plate exactly as the editor will draw it: the source with `patch`
   * laid over it, quantised the way the stored patch is. Un-mix against this.
   */
  plate: Rgb;
  /** The rebuilt background, alpha = how much of it replaces the source. Null when nothing was lifted. */
  patch: Raster | null;
  /** Per pixel: index of the lift that owns it, or -1. */
  owner: Int16Array;
  /** Per pixel: how much of the plate is rebuilt (1 under the ink, ramping to 0). */
  weight: Float32Array;
}

export interface Raster {
  id: string;
  rect: Rect;
  rgba: Uint8Array;
}

function maskAt(m: Mask, x: number, y: number): number {
  if (x < m.rect.x0 || x >= m.rect.x1 || y < m.rect.y0 || y >= m.rect.y1) return 0;
  return m.bits[(y - m.rect.y0) * rectW(m.rect) + (x - m.rect.x0)];
}

/** `m` re-expressed over a larger rect. */
export function embed(m: Mask, rect: Rect): Mask {
  const out = emptyMask(rect);
  const w = rectW(rect);
  for (let y = rect.y0; y < rect.y1; y++) {
    for (let x = rect.x0; x < rect.x1; x++) out.bits[(y - rect.y0) * w + (x - rect.x0)] = maskAt(m, x, y);
  }
  return out;
}

export function buildPlate(img: Rgb, lifts: Lift[], opts: { maxIterations?: number } = {}): PlateResult {
  const N = img.w * img.h;
  const owner = new Int16Array(N).fill(-1);
  const best = new Float32Array(N).fill(Infinity);
  const weight = new Float32Array(N);

  lifts.forEach((lift, k) => {
    const rect = clampRect(padRect(lift.hard.rect, lift.feather + 2, lift.feather + 2), img.w, img.h);
    const dist = distanceTo(embed(lift.hard, rect));
    const w = rectW(rect);
    for (let y = rect.y0; y < rect.y1; y++) {
      for (let x = rect.x0; x < rect.x1; x++) {
        const d = dist[(y - rect.y0) * w + (x - rect.x0)];
        const m = d <= 0 ? 1 : lift.feather > 0 ? Math.max(0, 1 - d / lift.feather) : 0;
        if (m <= 0) continue;
        const p = y * img.w + x;
        if (d < best[p]) {
          best[p] = d;
          owner[p] = k;
        }
        weight[p] = Math.max(weight[p], m);
      }
    }
  });

  // The hole, in scanline order, and the background model under it.
  const hole: number[] = [];
  for (let p = 0; p < N; p++) if (weight[p] > 0) hole.push(p);
  const slot = new Int32Array(N).fill(-1);
  hole.forEach((p, i) => (slot[p] = i));
  const H = hole.length;
  const base = new Float32Array(H * 3);
  const px = [0, 0, 0];
  const t = new Float64Array(16);
  hole.forEach((p, i) => {
    const x = p % img.w;
    evalFit(lifts[owner[p]].bg, x, (p - x) / img.w, px, t);
    base.set(px, i * 3);
  });

  // Each hole pixel: its hole neighbours, and the fixed contribution of the ones outside the hole.
  const nbr = new Int32Array(H * 4).fill(-1);
  const fixed = new Float32Array(H * 3);
  const deg = new Uint8Array(H);
  hole.forEach((p, i) => {
    const x = p % img.w;
    const y = (p - x) / img.w;
    const bg = lifts[owner[p]].bg;
    let k = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= img.w || yy >= img.h) continue;
      deg[i]++;
      const q = yy * img.w + xx;
      if (slot[q] >= 0) {
        nbr[i * 4 + k++] = slot[q];
      } else {
        evalFit(bg, xx, yy, px, t);
        for (let c = 0; c < 3; c++) fixed[i * 3 + c] += img.data[q * 3 + c] - px[c];
      }
    }
  });

  // Successive over-relaxation on the residual; it starts at 0, which is the model itself.
  const u = new Float32Array(H * 3);
  const omega = 1.9;
  const maxIt = opts.maxIterations ?? 800;
  for (let it = 0; it < maxIt; it++) {
    let delta = 0;
    for (let i = 0; i < H; i++) {
      if (!deg[i]) continue;
      for (let c = 0; c < 3; c++) {
        let s = fixed[i * 3 + c];
        for (let k = 0; k < 4; k++) {
          const j = nbr[i * 4 + k];
          if (j >= 0) s += u[j * 3 + c];
        }
        const next = (1 - omega) * u[i * 3 + c] + (omega * s) / deg[i];
        delta = Math.max(delta, Math.abs(next - u[i * 3 + c]));
        u[i * 3 + c] = next;
      }
    }
    if (delta < 0.01) break;
  }

  // The smooth fill, written into a working copy of the source.
  const work: Rgb = { w: img.w, h: img.h, data: img.data.slice() };
  hole.forEach((p, i) => {
    for (let c = 0; c < 3; c++) work.data[p * 3 + c] = base[i * 3 + c] + u[i * 3 + c];
  });
  textureFill(work, lifts, owner, weight, hole);

  // The patch: the rebuilt background with the feather as its alpha. The plate
  // the editor draws is the untouched source with this patch laid over it, so
  // every pixel outside the patch stays exactly the source's.
  const plate: Rgb = { w: img.w, h: img.h, data: img.data.slice() };
  if (!H) return { plate, patch: null, owner, weight };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (const p of hole) {
    const x = p % img.w;
    const y = (p - x) / img.w;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const rect: Rect = { x0, y0, x1: x1 + 1, y1: y1 + 1 };
  const pw = rect.x1 - rect.x0;
  const rgba = new Uint8Array(pw * (rect.y1 - rect.y0) * 4);
  hole.forEach((p) => {
    const x = p % img.w;
    const y = (p - x) / img.w;
    const o = ((y - y0) * pw + (x - x0)) * 4;
    const A = Math.round(weight[p] * 255);
    rgba[o + 3] = A;
    for (let c = 0; c < 3; c++) {
      const fill = Math.min(255, Math.max(0, Math.round(work.data[p * 3 + c])));
      rgba[o + c] = fill;
      plate.data[p * 3 + c] = img.data[p * 3 + c] * (1 - A / 255) + fill * (A / 255);
    }
  });
  return { plate, patch: { id: 'patch', rect, rgba }, owner, weight };
}

/** Room around a textured hole the fill may borrow from, px. */
export const TEXTURE_MARGIN = 36;

/**
 * Rebuild the holes of textured lifts from the texture around them (inpaint.ts),
 * over the smooth fill already in `work`. Lifts whose padded holes touch are
 * filled together, so a hole never borrows from a neighbour's unfilled one.
 */
function textureFill(work: Rgb, lifts: Lift[], owner: Int16Array, weight: Float32Array, hole: number[]): void {
  const boxes = new Map<number, Rect>();
  for (const p of hole) {
    const k = owner[p];
    if (!lifts[k].texture || weight[p] < 1) continue;
    const x = p % work.w;
    const y = (p - x) / work.w;
    const b = boxes.get(k);
    if (b) {
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x + 1);
      b.y1 = Math.max(b.y1, y + 1);
    } else {
      boxes.set(k, { x0: x, y0: y, x1: x + 1, y1: y + 1 });
    }
  }
  // Group the lifts whose padded boxes overlap.
  const groups: Array<{ rect: Rect; lifts: Set<number> }> = [];
  for (const [k, b] of boxes) {
    let rect = clampRect(padRect(b, TEXTURE_MARGIN, TEXTURE_MARGIN), work.w, work.h);
    const members = new Set<number>([k]);
    for (let g = groups.length - 1; g >= 0; g--) {
      const o = groups[g];
      if (o.rect.x0 < rect.x1 && rect.x0 < o.rect.x1 && o.rect.y0 < rect.y1 && rect.y0 < o.rect.y1) {
        rect = { x0: Math.min(rect.x0, o.rect.x0), y0: Math.min(rect.y0, o.rect.y0), x1: Math.max(rect.x1, o.rect.x1), y1: Math.max(rect.y1, o.rect.y1) };
        for (const m of o.lifts) members.add(m);
        groups.splice(g, 1);
      }
    }
    groups.push({ rect, lifts: members });
  }
  groups.forEach((g, gi) => {
    const w = rectW(g.rect);
    const mask = new Uint8Array(w * rectH(g.rect));
    for (let y = g.rect.y0; y < g.rect.y1; y++) {
      for (let x = g.rect.x0; x < g.rect.x1; x++) {
        const p = y * work.w + x;
        if (owner[p] >= 0 && g.lifts.has(owner[p]) && weight[p] >= 1) mask[(y - g.rect.y0) * w + (x - g.rect.x0)] = 1;
      }
    }
    const before = cropRgb(work, g.rect);
    inpaint(work, g.rect, mask, { seed: 17 + gi });
    // Texture from the patch fill, tone from the smooth fill: a patch that came from the wrong
    // side of an edge (dark hair copied onto skin) shows as a blotch, which is a low-frequency
    // error, so the patch fill's low frequencies are swapped for the smooth fill's.
    const after = cropRgb(work, g.rect);
    const lowBefore = boxBlur(before, w, rectH(g.rect), TONE_RADIUS);
    const lowAfter = boxBlur(after, w, rectH(g.rect), TONE_RADIUS);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const x = g.rect.x0 + (i % w);
      const y = g.rect.y0 + Math.floor(i / w);
      const o = (y * work.w + x) * 3;
      for (let c = 0; c < 3; c++) work.data[o + c] = after[i * 3 + c] + lowBefore[i * 3 + c] - lowAfter[i * 3 + c];
    }
  });
}

/** Radius of the box blur that separates tone from texture in a textured fill, px. */
export const TONE_RADIUS = 6;

function cropRgb(img: Rgb, rect: Rect): Float32Array {
  const w = rectW(rect);
  const out = new Float32Array(w * rectH(rect) * 3);
  for (let y = rect.y0; y < rect.y1; y++) {
    out.set(img.data.subarray((y * img.w + rect.x0) * 3, (y * img.w + rect.x1) * 3), (y - rect.y0) * w * 3);
  }
  return out;
}

/** Separable box blur of an interleaved RGB buffer, edges clamped. */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r);
      const hi = Math.min(w - 1, x + r);
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let k = lo; k <= hi; k++) s += src[(y * w + k) * 3 + c];
        tmp[(y * w + x) * 3 + c] = s / (hi - lo + 1);
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const lo = Math.max(0, y - r);
    const hi = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let k = lo; k <= hi; k++) s += tmp[(k * w + x) * 3 + c];
        out[(y * w + x) * 3 + c] = s / (hi - lo + 1);
      }
    }
  }
  return out;
}

/**
 * One lifted piece as RGBA, cropped to its alpha. `plate` must be the plate as
 * the editor will draw it (PlateResult.plate), or the stack drifts.
 */
export function unmix(img: Rgb, plate: Rgb, built: PlateResult, k: number, lift: Lift): Raster | null {
  const rect = clampRect(padRect(lift.hard.rect, lift.feather + 2, lift.feather + 2), img.w, img.h);
  const w = rectW(rect);
  const h = rectH(rect);
  const A = new Uint8Array(w * h);
  const C = new Uint8Array(w * h * 3);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = rect.y0; y < rect.y1; y++) {
    for (let x = rect.x0; x < rect.x1; x++) {
      const p = y * img.w + x;
      if (built.owner[p] !== k) continue;
      const d = [0, 1, 2].map((c) => img.data[p * 3 + c] - plate.data[p * 3 + c]);
      let a: number;
      if (lift.solid && maskAt(lift.solid, x, y)) {
        a = 1;
      } else {
        const axis = [0, 1, 2].map((c) => lift.color[c] - plate.data[p * 3 + c]);
        const len2 = Math.max(1, axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2);
        const proj = (d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2]) / len2;
        // The floor keeps 8-bit alpha precise enough for an off-axis residual (error under ~0.5
        // level) without fattening glyph edges: alpha should still read as coverage.
        a = Math.max(proj, Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])) / 200);
      }
      for (let c = 0; c < 3; c++) {
        const pl = plate.data[p * 3 + c];
        const need = d[c] > 0 ? d[c] / Math.max(255 - pl, 1e-3) : d[c] < 0 ? -d[c] / Math.max(pl, 1e-3) : 0;
        a = Math.max(a, need);
      }
      const q = Math.round(Math.min(1, Math.max(0, a)) * 255);
      if (q < 2) continue;
      const aq = q / 255;
      const i = (y - rect.y0) * w + (x - rect.x0);
      A[i] = q;
      for (let c = 0; c < 3; c++) {
        const v = q === 255 ? img.data[p * 3 + c] : plate.data[p * 3 + c] + d[c] / aq;
        C[i * 3 + c] = Math.min(255, Math.max(0, Math.round(v)));
      }
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const out: Rect = { x0, y0, x1: x1 + 1, y1: y1 + 1 };
  const ow = out.x1 - out.x0;
  const rgba = new Uint8Array(ow * (out.y1 - out.y0) * 4);
  for (let y = out.y0; y < out.y1; y++) {
    for (let x = out.x0; x < out.x1; x++) {
      const i = (y - rect.y0) * w + (x - rect.x0);
      const o = ((y - out.y0) * ow + (x - out.x0)) * 4;
      rgba[o] = C[i * 3];
      rgba[o + 1] = C[i * 3 + 1];
      rgba[o + 2] = C[i * 3 + 2];
      rgba[o + 3] = A[i];
    }
  }
  return { id: lift.id, rect: out, rgba };
}

/** Lay the rasters over the plate, as the editor will, and measure the result against the source. */
export function recomposite(img: Rgb, plate: Rgb, rasters: Raster[]): { meanError: number; within2: number; image: Rgb } {
  const comp: Rgb = { w: plate.w, h: plate.h, data: plate.data.slice() };
  for (const r of rasters) {
    const rw = r.rect.x1 - r.rect.x0;
    for (let y = r.rect.y0; y < r.rect.y1; y++) {
      for (let x = r.rect.x0; x < r.rect.x1; x++) {
        const o = ((y - r.rect.y0) * rw + (x - r.rect.x0)) * 4;
        const a = r.rgba[o + 3] / 255;
        if (!a) continue;
        const p = (y * img.w + x) * 3;
        for (let c = 0; c < 3; c++) comp.data[p + c] = r.rgba[o + c] * a + comp.data[p + c] * (1 - a);
      }
    }
  }
  let sum = 0;
  let ok = 0;
  const N = img.w * img.h;
  for (let p = 0; p < N; p++) {
    let e = 0;
    for (let c = 0; c < 3; c++) e = Math.max(e, Math.abs(comp.data[p * 3 + c] - img.data[p * 3 + c]));
    sum += e;
    if (e <= 2) ok++;
  }
  return { meanError: sum / N, within2: (ok / N) * 100, image: comp };
}
