/**
 * Content-aware fill on our own server: rebuild what was under a hole from the
 * texture around it.
 *
 * Multi-scale PatchMatch (Barnes et al. 2009) with expectation-maximisation
 * voting (Wexler et al. 2007), the method behind Photoshop's Content-Aware
 * Fill. Every hole pixel is the centre of a 7x7 target patch; PatchMatch finds,
 * for each, the most similar patch made only of known pixels nearby, and every
 * hole pixel then takes the average of what the patches covering it propose.
 * Run coarse to fine, so structure comes from the coarse levels and texture
 * from the fine ones.
 *
 * Glyph-shaped holes are thin, so this works well for type over photographs:
 * a face, hair, fabric, bokeh. A smooth gradient is rebuilt better by the
 * harmonic fill in plate.ts, which is exact on smooth ground.
 */
import { rectH, rectW, type Rect, type Rgb } from './image';

export interface InpaintOptions {
  /** Patch radius: 3 gives 7x7 patches. */
  radius?: number;
  /** Seed for the random search, so a scan is reproducible. */
  seed?: number;
  /** Coarsest level kept at least this many pixels on its short side. */
  minSide?: number;
  /** How far from the hole source patches may come from, px at full size. */
  reach?: number;
}

/** A small deterministic generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Level {
  w: number;
  h: number;
  /** Interleaved RGB, current estimate (known pixels are fixed). */
  c: Float32Array;
  /** 1 = to fill. */
  m: Uint8Array;
}

/**
 * Halve a level. A parent with any child to fill is itself to fill, so the
 * hole keeps its shape at coarse levels and structure is solved there; its
 * starting colour averages the known children (or all of them).
 */
export function downsample(l: Level): Level {
  const w = Math.ceil(l.w / 2);
  const h = Math.ceil(l.h / 2);
  const c = new Float32Array(w * h * 3);
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const known = [0, 0, 0];
      const any = [0, 0, 0];
      let nk = 0;
      let na = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const xx = 2 * x + dx;
          const yy = 2 * y + dy;
          if (xx >= l.w || yy >= l.h) continue;
          const i = yy * l.w + xx;
          for (let ch = 0; ch < 3; ch++) any[ch] += l.c[i * 3 + ch];
          na++;
          if (!l.m[i]) {
            for (let ch = 0; ch < 3; ch++) known[ch] += l.c[i * 3 + ch];
            nk++;
          }
        }
      }
      const o = y * w + x;
      if (nk < na) m[o] = 1;
      const from = nk ? known : any;
      const n = nk || na;
      for (let ch = 0; ch < 3; ch++) c[o * 3 + ch] = from[ch] / n;
    }
  }
  return { w, h, c, m };
}

/** Which patch centres are usable sources: inside the level, made only of known pixels, and near the hole. */
export function validSources(l: Level, r: number, near?: Uint8Array): Uint8Array {
  // Integral image of the to-fill mask.
  const W = l.w + 1;
  const sum = new Int32Array(W * (l.h + 1));
  for (let y = 0; y < l.h; y++) {
    let row = 0;
    for (let x = 0; x < l.w; x++) {
      row += l.m[y * l.w + x];
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row;
    }
  }
  const ok = new Uint8Array(l.w * l.h);
  for (let y = r; y < l.h - r; y++) {
    for (let x = r; x < l.w - r; x++) {
      const x0 = x - r;
      const y0 = y - r;
      const x1 = x + r + 1;
      const y1 = y + r + 1;
      const holes = sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0];
      if (!holes && (!near || near[y * l.w + x])) ok[y * l.w + x] = 1;
    }
  }
  return ok;
}

function patchDistance(l: Level, t: number, s: number, r: number, cap: number): number {
  const tx = t % l.w;
  const ty = (t - tx) / l.w;
  const sx = s % l.w;
  const sy = (s - sx) / l.w;
  let d = 0;
  for (let dy = -r; dy <= r; dy++) {
    const yt = ty + dy;
    if (yt < 0 || yt >= l.h) continue;
    for (let dx = -r; dx <= r; dx++) {
      const xt = tx + dx;
      if (xt < 0 || xt >= l.w) continue;
      const a = (yt * l.w + xt) * 3;
      const b = ((sy + dy) * l.w + sx + dx) * 3;
      const e0 = l.c[a] - l.c[b];
      const e1 = l.c[a + 1] - l.c[b + 1];
      const e2 = l.c[a + 2] - l.c[b + 2];
      d += e0 * e0 + e1 * e1 + e2 * e2;
    }
    if (d >= cap) return d;
  }
  return d;
}

/** Pixels within `reach` of the hole: sources stay local, so a fill on cream never borrows from a photograph next to it. */
export function nearHole(l: Level, reach: number): Uint8Array {
  const d = new Float32Array(l.w * l.h);
  for (let i = 0; i < d.length; i++) d[i] = l.m[i] ? 0 : 1e9;
  for (let y = 0; y < l.h; y++) {
    for (let x = 0; x < l.w; x++) {
      const i = y * l.w + x;
      if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 1);
      if (y > 0) d[i] = Math.min(d[i], d[i - l.w] + 1);
    }
  }
  for (let y = l.h - 1; y >= 0; y--) {
    for (let x = l.w - 1; x >= 0; x--) {
      const i = y * l.w + x;
      if (x < l.w - 1) d[i] = Math.min(d[i], d[i + 1] + 1);
      if (y < l.h - 1) d[i] = Math.min(d[i], d[i + l.w] + 1);
    }
  }
  const out = new Uint8Array(l.w * l.h);
  for (let i = 0; i < d.length; i++) out[i] = d[i] <= reach ? 1 : 0;
  return out;
}

/**
 * One level: PatchMatch for every to-fill pixel, then vote; `iterations`
 * times. `nnf` maps each pixel to its source centre (-1 where unset).
 */
function solveLevel(l: Level, nnf: Int32Array, r: number, iterations: number, rand: () => number, reach: number): void {
  const ok = validSources(l, r, nearHole(l, reach));
  const sources: number[] = [];
  for (let i = 0; i < ok.length; i++) if (ok[i]) sources.push(i);
  if (!sources.length) return;
  const targets: number[] = [];
  for (let i = 0; i < l.m.length; i++) if (l.m[i]) targets.push(i);
  const cost = new Float64Array(l.w * l.h).fill(Infinity);
  const pick = () => sources[Math.floor(rand() * sources.length)];

  for (const t of targets) {
    if (nnf[t] < 0 || !ok[nnf[t]]) nnf[t] = pick();
  }

  const tryCandidate = (t: number, s: number) => {
    if (s < 0 || s >= ok.length || !ok[s]) return;
    const d = patchDistance(l, t, s, r, cost[t]);
    if (d < cost[t]) {
      cost[t] = d;
      nnf[t] = s;
    }
  };

  for (let it = 0; it < iterations; it++) {
    for (const t of targets) cost[t] = patchDistance(l, t, nnf[t], r, Infinity);
    for (let pass = 0; pass < 2; pass++) {
      const forward = pass === 0;
      const order = forward ? targets : targets.slice().reverse();
      const step = forward ? 1 : -1;
      for (const t of order) {
        const tx = t % l.w;
        // Propagation: a neighbour's source, shifted back by the same step.
        if (tx - step >= 0 && tx - step < l.w && l.m[t - step] && nnf[t - step] >= 0) tryCandidate(t, nnf[t - step] + step);
        const up = t - step * l.w;
        if (up >= 0 && up < l.m.length && l.m[up] && nnf[up] >= 0) tryCandidate(t, nnf[up] + step * l.w);
        // Random search around the current best, halving the radius.
        for (let R = Math.max(l.w, l.h); R >= 1; R = Math.floor(R / 2)) {
          const best = nnf[t];
          const bx = best % l.w;
          const by = (best - bx) / l.w;
          const x = Math.round(bx + (rand() * 2 - 1) * R);
          const y = Math.round(by + (rand() * 2 - 1) * R);
          if (x >= 0 && x < l.w && y >= 0 && y < l.h) tryCandidate(t, y * l.w + x);
        }
      }
    }
    // Vote: each to-fill pixel takes the mean of what the patches covering it propose, the closer
    // matches counting more (a plain mean blurs texture into blotches).
    const acc = new Float64Array(l.w * l.h * 3);
    const n = new Float64Array(l.w * l.h);
    const sorted = targets.map((t) => cost[t]).sort((a, b) => a - b);
    const sigma2 = Math.max(1, sorted[Math.floor(sorted.length * 0.75)]);
    for (const t of targets) {
      const wt = Math.exp(-cost[t] / (2 * sigma2));
      const tx = t % l.w;
      const ty = (t - tx) / l.w;
      const s = nnf[t];
      const sx = s % l.w;
      const sy = (s - sx) / l.w;
      for (let dy = -r; dy <= r; dy++) {
        const yt = ty + dy;
        if (yt < 0 || yt >= l.h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xt = tx + dx;
          if (xt < 0 || xt >= l.w) continue;
          const p = yt * l.w + xt;
          if (!l.m[p]) continue;
          const q = ((sy + dy) * l.w + sx + dx) * 3;
          acc[p * 3] += wt * l.c[q];
          acc[p * 3 + 1] += wt * l.c[q + 1];
          acc[p * 3 + 2] += wt * l.c[q + 2];
          n[p] += wt;
        }
      }
    }
    for (const t of targets) {
      if (!n[t]) continue;
      for (let ch = 0; ch < 3; ch++) l.c[t * 3 + ch] = acc[t * 3 + ch] / n[t];
    }
  }
}

/**
 * Fill the `hole` pixels of `rect` in `plate`, in place, from the known
 * pixels of `rect`. `hole` is rect-sized, 1 = fill. The plate's current values
 * in the hole are the starting guess (the harmonic fill), refined coarse to fine.
 */
export function inpaint(plate: Rgb, rect: Rect, hole: Uint8Array, opts: InpaintOptions = {}): void {
  const r = opts.radius ?? 3;
  const rand = rng(opts.seed ?? 1);
  const w = rectW(rect);
  const h = rectH(rect);
  const base: Level = { w, h, c: new Float32Array(w * h * 3), m: hole.slice() };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = ((rect.y0 + y) * plate.w + rect.x0 + x) * 3;
      const o = (y * w + x) * 3;
      base.c[o] = plate.data[p];
      base.c[o + 1] = plate.data[p + 1];
      base.c[o + 2] = plate.data[p + 2];
    }
  }
  const levels: Level[] = [base];
  const minSide = opts.minSide ?? 24;
  while (levels.length < 4 && Math.min(levels[levels.length - 1].w, levels[levels.length - 1].h) / 2 >= minSide) {
    levels.push(downsample(levels[levels.length - 1]));
  }

  let nnf: Int32Array | null = null;
  for (let li = levels.length - 1; li >= 0; li--) {
    const l = levels[li];
    const next = new Int32Array(l.w * l.h).fill(-1);
    if (nnf) {
      // Start from the coarser level: its colours as the guess, its matches doubled.
      const c = levels[li + 1];
      for (let y = 0; y < l.h; y++) {
        for (let x = 0; x < l.w; x++) {
          const i = y * l.w + x;
          if (!l.m[i]) continue;
          const pi = (y >> 1) * c.w + (x >> 1);
          for (let ch = 0; ch < 3; ch++) l.c[i * 3 + ch] = c.c[pi * 3 + ch];
          const s = nnf[pi];
          if (s >= 0) {
            const sx = (s % c.w) * 2 + (x & 1);
            const sy = Math.floor(s / c.w) * 2 + (y & 1);
            if (sx < l.w && sy < l.h) next[i] = sy * l.w + sx;
          }
        }
      }
    }
    solveLevel(l, next, r, li === 0 ? 4 : 5, rand, Math.max(r + 2, (opts.reach ?? 28) / 2 ** li));
    nnf = next;
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!hole[i]) continue;
      const p = ((rect.y0 + y) * plate.w + rect.x0 + x) * 3;
      plate.data[p] = base.c[i * 3];
      plate.data[p + 1] = base.c[i * 3 + 1];
      plate.data[p + 2] = base.c[i * 3 + 2];
    }
  }
}
