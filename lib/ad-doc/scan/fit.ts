/**
 * A smooth model of the background around a line of copy: a low-degree 2-D
 * polynomial per channel, fitted robustly so the glyphs (and anything else
 * that is not background) are voted out rather than averaged in.
 *
 * Generated ads mostly set copy on studio gradients, which a quadratic over a
 * window a few lines tall describes to within JPEG noise. Over a photograph it
 * does not, and `noise` says so: the scan keeps the line but warns that the
 * rebuilt background under it may show.
 */
import { median, rectH, rectW, type Mask, type Rect, type Rgb } from './image';

export interface BackgroundFit {
  rect: Rect;
  degree: number;
  /** Per channel, one coefficient per basis term. */
  coef: [Float64Array, Float64Array, Float64Array];
  /** Typical residual of the pixels that fit, in levels: the window's noise floor. */
  noise: number;
  /** Share of the sampled pixels the final fit kept. */
  kept: number;
}

/** Number of terms of a full polynomial of this degree in two variables. */
export const termCount = (deg: number) => ((deg + 1) * (deg + 2)) / 2;

function terms(deg: number, u: number, v: number, out: Float64Array): void {
  let k = 0;
  for (let i = 0; i <= deg; i++) {
    for (let j = 0; j <= deg - i; j++) out[k++] = u ** i * v ** j;
  }
}

/** Window coordinates scaled to -1..1, so the normal equations stay well conditioned. */
function uv(rect: Rect, x: number, y: number): [number, number] {
  const w = Math.max(1, rectW(rect) - 1);
  const h = Math.max(1, rectH(rect) - 1);
  return [((x - rect.x0) / w) * 2 - 1, ((y - rect.y0) / h) * 2 - 1];
}

/** Solve A x = b in place (Gaussian elimination with partial pivoting). Singular columns get 0. */
export function solve(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const M = A.slice();
  const x = b.slice();
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[p * n + c])) p = r;
    if (Math.abs(M[p * n + c]) < 1e-12) continue;
    if (p !== c) {
      for (let k = 0; k < n; k++) [M[c * n + k], M[p * n + k]] = [M[p * n + k], M[c * n + k]];
      [x[c], x[p]] = [x[p], x[c]];
    }
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r * n + c] / M[c * n + c];
      if (!f) continue;
      for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k];
      x[r] -= f * x[c];
    }
  }
  const out = new Float64Array(n);
  for (let c = 0; c < n; c++) out[c] = Math.abs(M[c * n + c]) < 1e-12 ? 0 : x[c] / M[c * n + c];
  return out;
}

/**
 * Fit the background of `rect`, ignoring pixels set in `exclude`.
 *
 * Iteratively trimmed least squares: fit, measure each sample's residual,
 * keep the ones within a robust threshold of the fit, refit. The threshold is
 * the median residual plus 3.5 MADs, floored at 4 levels so a perfectly flat
 * gradient does not trim its own JPEG noise away.
 */
export function fitBackground(
  img: Rgb,
  rect: Rect,
  opts: { degree?: number; exclude?: Mask; maxSamples?: number; iterations?: number } = {},
): BackgroundFit {
  const deg = opts.degree ?? 2;
  const n = termCount(deg);
  const w = rectW(rect);
  const h = rectH(rect);
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / (opts.maxSamples ?? 9000))));

  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = rect.y0; y < rect.y1; y += step) {
    for (let x = rect.x0; x < rect.x1; x += step) {
      const ex = opts.exclude;
      if (ex && x >= ex.rect.x0 && x < ex.rect.x1 && y >= ex.rect.y0 && y < ex.rect.y1) {
        if (ex.bits[(y - ex.rect.y0) * rectW(ex.rect) + (x - ex.rect.x0)]) continue;
      }
      xs.push(x);
      ys.push(y);
    }
  }
  const count = xs.length;
  const basis = new Float64Array(count * n);
  const t = new Float64Array(n);
  for (let s = 0; s < count; s++) {
    const [u, v] = uv(rect, xs[s], ys[s]);
    terms(deg, u, v, t);
    basis.set(t, s * n);
  }
  const keep = new Uint8Array(count).fill(1);
  const coef: [Float64Array, Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  let noise = 0;
  const iterations = opts.iterations ?? 7;

  for (let it = 0; it < iterations; it++) {
    const AtA = new Float64Array(n * n);
    const Atb = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    for (let s = 0; s < count; s++) {
      if (!keep[s]) continue;
      const o = s * n;
      const p = (ys[s] * img.w + xs[s]) * 3;
      for (let a = 0; a < n; a++) {
        const ba = basis[o + a];
        for (let b = a; b < n; b++) AtA[a * n + b] += ba * basis[o + b];
        for (let c = 0; c < 3; c++) Atb[c][a] += ba * img.data[p + c];
      }
    }
    for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) AtA[a * n + b] = AtA[b * n + a];
    for (let c = 0; c < 3; c++) coef[c] = solve(AtA, Atb[c], n);

    const res = new Float64Array(count);
    const kept: number[] = [];
    for (let s = 0; s < count; s++) {
      const o = s * n;
      const p = (ys[s] * img.w + xs[s]) * 3;
      let r = 0;
      for (let c = 0; c < 3; c++) {
        let f = 0;
        for (let a = 0; a < n; a++) f += coef[c][a] * basis[o + a];
        r = Math.max(r, Math.abs(img.data[p + c] - f));
      }
      res[s] = r;
      if (keep[s]) kept.push(r);
    }
    const med = median(kept);
    const mad = median(kept.map((r) => Math.abs(r - med)));
    noise = med + 1.4826 * mad;
    const thr = Math.max(4, med + 3.5 * 1.4826 * mad);
    for (let s = 0; s < count; s++) keep[s] = res[s] < thr ? 1 : 0;
  }
  let kept = 0;
  for (const k of keep) kept += k;
  return { rect, degree: deg, coef, noise, kept: count ? kept / count : 0 };
}

/** The fitted background colour at (x, y), written into `out`. Valid outside the rect too (extrapolated). */
export function evalFit(fit: BackgroundFit, x: number, y: number, out: Float64Array | number[], t?: Float64Array): void {
  const n = termCount(fit.degree);
  const buf = t ?? new Float64Array(n);
  const [u, v] = uv(fit.rect, x, y);
  terms(fit.degree, u, v, buf);
  for (let c = 0; c < 3; c++) {
    let f = 0;
    for (let a = 0; a < n; a++) f += fit.coef[c][a] * buf[a];
    out[c] = f;
  }
}

/** The fit evaluated over `rect` (any rect; outside the fitted one it extrapolates), interleaved RGB. */
export function renderFit(fit: BackgroundFit, rect: Rect): Float32Array {
  const w = rectW(rect);
  const out = new Float32Array(w * rectH(rect) * 3);
  const t = new Float64Array(termCount(fit.degree));
  const px = [0, 0, 0];
  for (let y = rect.y0; y < rect.y1; y++) {
    for (let x = rect.x0; x < rect.x1; x++) {
      evalFit(fit, x, y, px, t);
      const o = ((y - rect.y0) * w + (x - rect.x0)) * 3;
      out[o] = px[0];
      out[o + 1] = px[1];
      out[o + 2] = px[2];
    }
  }
  return out;
}
