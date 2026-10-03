/**
 * The scan's pixel plumbing: an RGB float image, its rectangles and masks,
 * and the few morphology operations the separation needs. Plain typed arrays,
 * no image library in the loop: sharp decodes and encodes at the edges only.
 */
import sharp from 'sharp';

export interface Rgb {
  w: number;
  h: number;
  /** Interleaved RGB, 0..255, length w*h*3. */
  data: Float32Array;
}

/** Half-open pixel rectangle. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export async function decode(buf: Buffer): Promise<Rgb> {
  const { data, info } = await sharp(buf)
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, data: Float32Array.from(data) };
}

export function toBytes(img: Rgb): Buffer {
  const out = Buffer.alloc(img.data.length);
  for (let i = 0; i < img.data.length; i++) out[i] = Math.min(255, Math.max(0, Math.round(img.data[i])));
  return out;
}

export async function encodeJpeg(img: Rgb, quality = 92): Promise<Buffer> {
  return sharp(toBytes(img), { raw: { width: img.w, height: img.h, channels: 3 } })
    .jpeg({ quality, chromaSubsampling: '4:4:4', mozjpeg: true })
    .toBuffer();
}

/** RGBA bytes to a lossless WebP: lifted glyph edges must survive exactly. */
export async function encodeRgba(rgba: Uint8Array, w: number, h: number): Promise<Buffer> {
  return sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), { raw: { width: w, height: h, channels: 4 } })
    .webp({ lossless: true, effort: 4 })
    .toBuffer();
}

export function rectW(r: Rect): number {
  return r.x1 - r.x0;
}
export function rectH(r: Rect): number {
  return r.y1 - r.y0;
}

export function clampRect(r: Rect, w: number, h: number): Rect {
  return {
    x0: Math.max(0, Math.min(w, Math.floor(r.x0))),
    y0: Math.max(0, Math.min(h, Math.floor(r.y0))),
    x1: Math.max(0, Math.min(w, Math.ceil(r.x1))),
    y1: Math.max(0, Math.min(h, Math.ceil(r.y1))),
  };
}

export function padRect(r: Rect, px: number, py: number): Rect {
  return { x0: r.x0 - px, y0: r.y0 - py, x1: r.x1 + px, y1: r.y1 + py };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

export function union(a: Rect, b: Rect): Rect {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/** A mask over a rectangle of the image. */
export interface Mask {
  rect: Rect;
  /** Row-major over the rect, 1 = set. */
  bits: Uint8Array;
}

export function emptyMask(rect: Rect): Mask {
  return { rect, bits: new Uint8Array(rectW(rect) * rectH(rect)) };
}

export function maskCount(m: Mask): number {
  let n = 0;
  for (const b of m.bits) n += b;
  return n;
}

/** Tight bounds of the set pixels, in image coordinates; null when empty. */
export function maskBounds(m: Mask): Rect | null {
  const w = rectW(m.rect);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < m.bits.length; i++) {
    if (!m.bits[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  return { x0: m.rect.x0 + x0, y0: m.rect.y0 + y0, x1: m.rect.x0 + x1 + 1, y1: m.rect.y0 + y1 + 1 };
}

/**
 * Chamfer (3-4) distance, in pixels, from every pixel of the rect to the
 * nearest set pixel. Two passes; within a few percent of Euclidean, which is
 * all a dilation radius or a feather ramp needs.
 */
export function distanceTo(m: Mask): Float32Array {
  const w = rectW(m.rect);
  const h = rectH(m.rect);
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = m.bits[i] ? 0 : INF;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 3);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 3);
        if (x > 0) v = Math.min(v, d[i - w - 1] + 4);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 3);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4);
        if (x > 0) v = Math.min(v, d[i + w - 1] + 4);
      }
      d[i] = v;
    }
  }
  for (let i = 0; i < d.length; i++) d[i] /= 3;
  return d;
}

export function dilate(m: Mask, r: number): Mask {
  const d = distanceTo(m);
  const out = emptyMask(m.rect);
  for (let i = 0; i < d.length; i++) out.bits[i] = d[i] <= r ? 1 : 0;
  return out;
}

/**
 * Connected components (8-connected). Returns a label per pixel (0 = unset)
 * and each component's size and bounds in image coordinates.
 */
export function components(m: Mask): { labels: Int32Array; parts: Array<{ size: number; rect: Rect }> } {
  const w = rectW(m.rect);
  const h = rectH(m.rect);
  const labels = new Int32Array(w * h);
  const parts: Array<{ size: number; rect: Rect }> = [];
  const stack: number[] = [];
  for (let start = 0; start < labels.length; start++) {
    if (!m.bits[start] || labels[start]) continue;
    const id = parts.length + 1;
    const part = { size: 0, rect: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } };
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop() as number;
      const x = i % w;
      const y = (i - x) / w;
      part.size++;
      part.rect.x0 = Math.min(part.rect.x0, m.rect.x0 + x);
      part.rect.y0 = Math.min(part.rect.y0, m.rect.y0 + y);
      part.rect.x1 = Math.max(part.rect.x1, m.rect.x0 + x + 1);
      part.rect.y1 = Math.max(part.rect.y1, m.rect.y0 + y + 1);
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (m.bits[j] && !labels[j]) {
            labels[j] = id;
            stack.push(j);
          }
        }
      }
    }
    parts.push(part);
  }
  return { labels, parts };
}

/** Set every unset pixel that the rect's border cannot reach: the holes inside a shape. */
export function fillHoles(m: Mask): Mask {
  const w = rectW(m.rect);
  const h = rectH(m.rect);
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const seed = (i: number) => {
    if (!m.bits[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop() as number;
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w);
    if (y < h - 1) seed(i + w);
  }
  const out = emptyMask(m.rect);
  for (let i = 0; i < out.bits.length; i++) out.bits[i] = outside[i] ? 0 : 1;
  return out;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function hexOf(rgb: ArrayLike<number>): string {
  return (
    '#' +
    [0, 1, 2]
      .map((c) => Math.min(255, Math.max(0, Math.round(rgb[c]))).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function rgbOf(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
