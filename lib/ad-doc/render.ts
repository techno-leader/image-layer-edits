/**
 * The one renderer. Draws a layer document onto a 2D canvas: the editor's
 * planes, the thumbnails and the exported PNG all come from here, so what is
 * on screen is what gets saved.
 *
 * A text layer nobody has touched draws the rasters the scan lifted
 * (pixel-perfect to the source). A live text layer is typeset like a
 * Photoshop paragraph: its lines (split on "\n") one leading apart from its
 * first baseline, each placed by the block's alignment at the layer's x. A
 * live button redraws its pill, widened if the new label needs the room.
 *
 * Fonts and images are injected, so this runs against any context that
 * implements the few canvas calls it uses. The same file holds the browser
 * measurements that place a layer on its scanned ink (calibration) and pick
 * the face that matches it best.
 */
import {
  type AdDoc,
  type Box,
  type FontFamily,
  isRtl,
  leadingOf,
  type Script,
  scriptOf,
  type ImageLayer,
  type PlateLayer,
  type ScanLine,
  type TextLayer,
  type TextStyle,
} from './types';

export interface RenderEnv {
  /** A loaded image for a document asset path, if it has arrived. */
  image(path: string): CanvasImageSource | undefined;
  /** The CSS font-family list for an editor face. */
  family(f: FontFamily): string;
}

export interface DrawOptions {
  /** A text layer being typed into on the canvas: its own text is the editor's overlay, so draw nothing for it. */
  editing?: string | null;
}

export function fontString(style: Pick<TextStyle, 'italic' | 'weight' | 'family'>, size: number, env: RenderEnv): string {
  return `${style.italic ? 'italic ' : ''}${style.weight} ${size.toFixed(2)}px ${env.family(style.family)}`;
}

export function setType(ctx: CanvasRenderingContext2D, style: TextStyle, size: number, env: RenderEnv): void {
  ctx.font = fontString(style, size, env);
  ctx.letterSpacing = `${(style.tracking * size).toFixed(2)}px`;
  ctx.fillStyle = style.fill;
  ctx.textAlign = style.align;
  ctx.textBaseline = 'alphabetic';
}

/**
 * Sets the context's direction for one line and hands the line back: Hebrew
 * and Arabic run right to left, so their punctuation and any Latin or digits
 * inside them fall where a reader expects. Alignment stays absolute (left,
 * centre, right), as in Photoshop.
 */
export function directed(ctx: CanvasRenderingContext2D, line: string): string {
  ctx.direction = isRtl(line) ? 'rtl' : 'ltr';
  return line;
}

/** A text layer's lines, as the paragraph breaks them. */
export function paragraph(layer: Pick<TextLayer, 'text'>): string[] {
  return layer.text.split('\n');
}

function drawAsset(ctx: CanvasRenderingContext2D, env: RenderEnv, path: string | null, box: number[] | null, dx = 0, dy = 0): void {
  if (!path || !box) return;
  const img = env.image(path);
  if (img) ctx.drawImage(img, box[0] + dx, box[1] + dy, box[2] - box[0], box[3] - box[1]);
}

function drawPlate(ctx: CanvasRenderingContext2D, doc: AdDoc, layer: PlateLayer, env: RenderEnv): void {
  drawAsset(ctx, env, layer.asset, [0, 0, doc.w, doc.h]);
  for (const p of layer.patches) drawAsset(ctx, env, p.asset, p.box);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Where a live button's pill goes: its scanned box, widened about its centre if the label needs it. */
export function pillBox(ctx: CanvasRenderingContext2D, layer: TextLayer, env: RenderEnv): Box {
  const pill = layer.pill as NonNullable<TextLayer['pill']>;
  const [x0, y0, x1, y1] = pill.box;
  setType(ctx, { ...layer.style, align: 'center' }, layer.style.size, env);
  const textW = Math.max(...paragraph(layer).map((l) => ctx.measureText(directed(ctx, l)).width));
  const scannedText = Math.max(...layer.lines.map((l) => l.ink[2] - l.ink[0]));
  const pad = Math.max(0, (x1 - x0 - scannedText) / 2);
  const w = Math.max(x1 - x0, textW + 2 * pad);
  const cx = (x0 + x1) / 2 + layer.dx;
  return [cx - w / 2, y0 + layer.dy, cx + w / 2, y1 + layer.dy];
}

function drawLiveText(ctx: CanvasRenderingContext2D, layer: TextLayer, env: RenderEnv): void {
  if (layer.pill) {
    const [x0, y0, x1, y1] = pillBox(ctx, layer, env);
    ctx.fillStyle = layer.pill.fill;
    roundRect(ctx, x0, y0, x1 - x0, y1 - y0, layer.pill.radius);
    ctx.fill();
  }
  setType(ctx, layer.style, layer.style.size, env);
  paragraph(layer).forEach((line, i) => {
    if (line) ctx.fillText(directed(ctx, line), layer.x + layer.dx, layer.y + layer.dy + i * layer.style.leading);
  });
}

export function drawText(ctx: CanvasRenderingContext2D, layer: TextLayer, env: RenderEnv, opts: DrawOptions = {}): void {
  if (opts.editing === layer.id) {
    // The overlay shows the words; the pill stays so the label is typed on its button.
    if (layer.pill) {
      const [x0, y0, x1, y1] = pillBox(ctx, layer, env);
      ctx.fillStyle = layer.pill.fill;
      roundRect(ctx, x0, y0, x1 - x0, y1 - y0, layer.pill.radius);
      ctx.fill();
    }
    return;
  }
  if (layer.live) {
    drawLiveText(ctx, layer, env);
    return;
  }
  if (layer.pill) {
    drawAsset(ctx, env, layer.asset, layer.assetBox, layer.dx, layer.dy);
    return;
  }
  for (const line of layer.lines) drawAsset(ctx, env, line.asset, line.assetBox, layer.dx, layer.dy);
}

function drawImageLayer(ctx: CanvasRenderingContext2D, layer: ImageLayer, env: RenderEnv): void {
  drawAsset(ctx, env, layer.asset, layer.box, layer.dx, layer.dy);
}

function drawOne(ctx: CanvasRenderingContext2D, doc: AdDoc, layer: AdDoc['layers'][number], env: RenderEnv, opts: DrawOptions): void {
  ctx.save();
  if (layer.kind === 'plate') drawPlate(ctx, doc, layer, env);
  else if (layer.kind === 'text') drawText(ctx, layer, env, opts);
  else drawImageLayer(ctx, layer, env);
  ctx.restore();
}

/** One layer, alone, onto a cleared canvas of the document's size. */
export function drawLayer(ctx: CanvasRenderingContext2D, doc: AdDoc, layerId: string, env: RenderEnv, opts: DrawOptions = {}): void {
  ctx.clearRect(0, 0, doc.w, doc.h);
  const layer = doc.layers.find((l) => l.id === layerId);
  if (layer) drawOne(ctx, doc, layer, env, opts);
}

/** The whole ad, every visible layer back to front: the export. */
export function drawDoc(ctx: CanvasRenderingContext2D, doc: AdDoc, env: RenderEnv, opts: DrawOptions = {}): void {
  ctx.clearRect(0, 0, doc.w, doc.h);
  for (const layer of doc.layers) if (!layer.hidden) drawOne(ctx, doc, layer, env, opts);
}

/** Every asset path the document draws, for preloading. */
export function assetPaths(doc: AdDoc): string[] {
  const out: string[] = [];
  for (const layer of doc.layers) {
    if (layer.kind === 'plate') {
      out.push(layer.asset, ...layer.patches.map((p) => p.asset));
    } else if (layer.kind === 'image') {
      out.push(layer.asset);
    } else {
      if (layer.asset) out.push(layer.asset);
      for (const line of layer.lines) if (line.asset) out.push(line.asset);
    }
  }
  return out;
}

/**
 * Where a layer's content is, in document pixels: the box the editor draws its
 * handles on and tests clicks against. Rasters: their scanned ink. Live text:
 * measured, line by line.
 */
export function layerBounds(ctx: CanvasRenderingContext2D, doc: AdDoc, layer: AdDoc['layers'][number], env: RenderEnv): Box {
  if (layer.kind === 'plate') return [0, 0, doc.w, doc.h];
  if (layer.kind === 'image') return [layer.box[0] + layer.dx, layer.box[1] + layer.dy, layer.box[2] + layer.dx, layer.box[3] + layer.dy];
  if (!layer.live) {
    const boxes = layer.pill ? [layer.pill.box] : layer.lines.map((l) => l.ink);
    return [
      Math.min(...boxes.map((b) => b[0])) + layer.dx,
      Math.min(...boxes.map((b) => b[1])) + layer.dy,
      Math.max(...boxes.map((b) => b[2])) + layer.dx,
      Math.max(...boxes.map((b) => b[3])) + layer.dy,
    ];
  }
  if (layer.pill) return pillBox(ctx, layer, env);
  setType(ctx, layer.style, layer.style.size, env);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  paragraph(layer).forEach((line, i) => {
    const m = ctx.measureText(directed(ctx, line || ' '));
    const x = layer.x + layer.dx;
    const y = layer.y + layer.dy + i * layer.style.leading;
    const ascent = Math.max(m.actualBoundingBoxAscent, layer.style.size * 0.7);
    const descent = Math.max(m.actualBoundingBoxDescent, layer.style.size * 0.2);
    x0 = Math.min(x0, x - m.actualBoundingBoxLeft);
    x1 = Math.max(x1, x + m.actualBoundingBoxRight);
    y0 = Math.min(y0, y - ascent);
    y1 = Math.max(y1, y + descent);
  });
  return [x0, y0, x1, y1];
}

/** The front-most visible layer whose content is under the point (plate excluded). */
export function hitLayer(ctx: CanvasRenderingContext2D, doc: AdDoc, x: number, y: number, env: RenderEnv, pad = 6): string | null {
  for (let i = doc.layers.length - 1; i >= 1; i--) {
    const layer = doc.layers[i];
    if (layer.hidden) continue;
    const [x0, y0, x1, y1] = layerBounds(ctx, doc, layer, env);
    if (x >= x0 - pad && x <= x1 + pad && y >= y0 - pad && y <= y1 + pad) return layer.id;
  }
  return null;
}

export interface LineCalibration {
  size: number;
  tracking: number;
  anchorX: number;
  baseline: number;
}

/**
 * How a face must be set to cover one scanned line's ink. Height decides the
 * size, since that is what reads as "the same type"; tracking absorbs the
 * difference in width, within reason. Where the face is far wider or narrower
 * than the original, the size gives way so the line keeps its footprint. The
 * anchor and baseline are placed from the measured glyph bounds.
 */
export function calibrateLine(ctx: CanvasRenderingContext2D, line: ScanLine, style: TextStyle, env: RenderEnv): LineCalibration {
  const s0 = style.size;
  setType(ctx, { ...style, tracking: 0 }, s0, env);
  const m0 = ctx.measureText(directed(ctx, line.text));
  const inkW0 = m0.actualBoundingBoxLeft + m0.actualBoundingBoxRight;
  const inkH0 = m0.actualBoundingBoxAscent + m0.actualBoundingBoxDescent;
  const targetW = line.ink[2] - line.ink[0];
  const targetH = line.ink[3] - line.ink[1];
  if (inkW0 <= 0 || inkH0 <= 0) {
    return { size: s0, tracking: style.tracking, anchorX: (line.ink[0] + line.ink[2]) / 2, baseline: line.baseline };
  }
  const sizeH = (s0 * targetH) / inkH0;
  const sizeW = (s0 * targetW) / inkW0;
  const size = Math.round(Math.min(sizeH, sizeW * 1.05) * 10) / 10;
  const gaps = Math.max(1, [...line.text].length - 1);
  const widthAtSize = (inkW0 * size) / s0;
  const tracking = Math.round(Math.min(0.25, Math.max(-0.06, (targetW - widthAtSize) / (gaps * size))) * 1000) / 1000;

  setType(ctx, { ...style, tracking }, size, env);
  const m = ctx.measureText(directed(ctx, line.text));
  let anchorX: number;
  if (style.align === 'left') anchorX = line.ink[0] + m.actualBoundingBoxLeft;
  else if (style.align === 'right') anchorX = line.ink[2] - m.actualBoundingBoxRight;
  else anchorX = (line.ink[0] + line.ink[2]) / 2 - (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2;
  const baseline = line.ink[1] + m.actualBoundingBoxAscent;
  return { size, tracking, anchorX: Math.round(anchorX * 10) / 10, baseline: Math.round(baseline * 10) / 10 };
}

function median(v: number[]): number {
  const s = v.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export interface LayerCalibration {
  size: number;
  tracking: number;
  leading: number;
  x: number;
  y: number;
}

/**
 * A whole block placed on its scanned lines: one size and tracking (the
 * median of its lines), the leading its baselines actually keep, x from its
 * alignment (the left-most left edge, the right-most right edge, or the
 * median centre) and its first baseline.
 */
export function calibrateLayer(ctx: CanvasRenderingContext2D, layer: TextLayer, style: TextStyle, env: RenderEnv): LayerCalibration {
  const cals = layer.lines.map((l) => calibrateLine(ctx, l, style, env));
  const size = median(cals.map((c) => c.size));
  const gaps = cals.slice(1).map((c, i) => c.baseline - cals[i].baseline);
  const leading = leadingOf(gaps, size) ?? (style.leading * size) / style.size;
  let x: number;
  if (layer.pill) x = (layer.pill.box[0] + layer.pill.box[2]) / 2;
  else if (style.align === 'left') x = Math.min(...cals.map((c) => c.anchorX));
  else if (style.align === 'right') x = Math.max(...cals.map((c) => c.anchorX));
  else x = median(cals.map((c) => c.anchorX));
  return {
    size,
    tracking: median(cals.map((c) => c.tracking)),
    leading: Math.round(leading * 10) / 10,
    x: Math.round(x * 10) / 10,
    y: cals[0].baseline,
  };
}

/** A face the editor can set, with the weights it really has. */
export interface FaceOption {
  family: FontFamily;
  weights: number[];
  italic: boolean;
  /** Right-to-left scripts the face has letters for: the only candidates for a layer set in one. */
  scripts?: Script[];
}

export type CanvasFactory = (w: number, h: number) => CanvasRenderingContext2D | null;

/**
 * Coverage, 0..255 per pixel, cleaned for comparison: anything under a
 * quarter is dropped so faint fringes do not read as stroke weight, then a
 * 3x3 box blur, so a sub-pixel offset in small type does not swamp the
 * difference between faces.
 */
export function cleanCoverage(values: Uint8Array, w: number, h: number): Uint8Array {
  const raw = new Uint8Array(w * h);
  for (let i = 0; i < raw.length; i++) {
    const a = values[i];
    raw[i] = a < 64 ? 0 : Math.min(255, (a - 64) * 2);
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += raw[yy * w + xx];
          n++;
        }
      }
      out[y * w + x] = Math.round(s / n);
    }
  }
  return out;
}

function alphaOf(ctx: CanvasRenderingContext2D, w: number, h: number): Uint8Array {
  const data = ctx.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3];
  return out;
}

/** Soft overlap of two coverages: sum of minima over sum of maxima (1 = same glyphs, 0 = disjoint). */
export function overlap(a: Uint8Array, b: Uint8Array): number {
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < a.length; i++) {
    lo += Math.min(a[i], b[i]);
    hi += Math.max(a[i], b[i]);
  }
  return hi ? lo / hi : 0;
}

/** How much ink a coverage holds: the stroke-weight signal. */
export function density(a: Uint8Array): number {
  let s = 0;
  for (const v of a) s += v;
  return s / (a.length * 255);
}

/**
 * How well a candidate's coverage matches the scanned one: their overlap, less
 * a penalty for carrying more or less ink (a bolder or lighter weight).
 */
export function similarity(ref: Uint8Array, got: Uint8Array): number {
  const dr = density(ref);
  const dg = density(got);
  const weightGap = dr && dg ? Math.abs(Math.log(dg / dr)) : 1;
  return overlap(ref, got) - 0.5 * weightGap;
}

/** Same broad class as the face the reader described: serif faces for serif type, sans for sans. */
const SERIF: ReadonlySet<FontFamily> = new Set<FontFamily>(['playfair', 'lora', 'dm-serif', 'frank-ruhl', 'noto-naskh']);
export function sameClass(a: FontFamily, b: FontFamily): boolean {
  return SERIF.has(a) === SERIF.has(b);
}

const MATCH_PAD = 6;

interface Frame {
  w: number;
  h: number;
  scale: number;
  x0: number;
  y0: number;
}

function frameFor(line: ScanLine): Frame {
  const [x0, y0, x1, y1] = line.ink;
  const scale = Math.min(1, 320 / Math.max(1, x1 - x0 + 2 * MATCH_PAD));
  return {
    w: Math.max(1, Math.round((x1 - x0 + 2 * MATCH_PAD) * scale)),
    h: Math.max(1, Math.round((y1 - y0 + 2 * MATCH_PAD) * scale)),
    scale,
    x0: x0 - MATCH_PAD,
    y0: y0 - MATCH_PAD,
  };
}

/**
 * How much of each pixel of a line's frame is ink, measured on the source:
 * how far the source pixel S has moved from the rebuilt plate B towards the
 * ink colour I, i.e. the projection of S − B on I − B. Exact coverage for type
 * that is ink over background, and blind to the light sharpening halo image
 * models leave around dark type (it moves away from the ink, not towards it).
 */
export function sourceCoverage(line: ScanLine, fill: string, plate: PlateLayer, doc: AdDoc, env: RenderEnv, make: CanvasFactory): Uint8Array | null {
  const source = env.image(plate.asset);
  const patches = plate.patches.map((p) => ({ box: p.box, img: env.image(p.asset) }));
  if (!source || patches.some((p) => !p.img)) return null;
  const f = frameFor(line);
  const s = make(f.w, f.h);
  const b = make(f.w, f.h);
  if (!s || !b) return null;
  for (const ctx of [s, b]) {
    ctx.setTransform(f.scale, 0, 0, f.scale, -f.x0 * f.scale, -f.y0 * f.scale);
    ctx.drawImage(source, 0, 0, doc.w, doc.h);
  }
  for (const p of patches) b.drawImage(p.img as CanvasImageSource, p.box[0], p.box[1], p.box[2] - p.box[0], p.box[3] - p.box[1]);
  const S = s.getImageData(0, 0, f.w, f.h).data;
  const B = b.getImageData(0, 0, f.w, f.h).data;
  const ink = [0, 1, 2].map((c) => Number.parseInt(fill.slice(1 + 2 * c, 3 + 2 * c), 16));
  const out = new Uint8Array(f.w * f.h);
  for (let i = 0; i < out.length; i++) {
    const o = i * 4;
    let dot = 0;
    let len2 = 0;
    for (let c = 0; c < 3; c++) {
      const axis = ink[c] - B[o + c];
      dot += (S[o + c] - B[o + c]) * axis;
      len2 += axis * axis;
    }
    out[i] = len2 < 100 ? 0 : Math.round(Math.min(1, Math.max(0, dot / len2)) * 255);
  }
  return cleanCoverage(out, f.w, f.h);
}

/** A scanned line set in `style` at its calibration, as coverage over the same frame. */
export function textCoverage(line: ScanLine, style: TextStyle, cal: LineCalibration, make: CanvasFactory, env: RenderEnv): Uint8Array | null {
  const f = frameFor(line);
  const ctx = make(f.w, f.h);
  if (!ctx) return null;
  ctx.setTransform(f.scale, 0, 0, f.scale, -f.x0 * f.scale, -f.y0 * f.scale);
  setType(ctx, { ...style, size: cal.size, tracking: cal.tracking, fill: '#000000' }, cal.size, env);
  ctx.fillText(directed(ctx, line.text), cal.anchorX, cal.baseline);
  return cleanCoverage(alphaOf(ctx, f.w, f.h), f.w, f.h);
}

/** Weights to try for a face: the reader's guess and its neighbours, from what the face has. */
export function nearWeights(face: FaceOption, weight: number): number[] {
  return [...face.weights].sort((a, b) => Math.abs(a - weight) - Math.abs(b - weight)).slice(0, 3);
}

export interface FaceMatch {
  family: FontFamily;
  weight: number;
  score: number;
}

export interface FaceScores {
  /** The scanned ink the scores rest on, in square pixels. */
  area: number;
  scores: FaceMatch[];
}

/**
 * Render-and-compare: set every scanned line of a layer in each candidate face
 * and weight, calibrated to the line's ink, and score how well its glyphs cover
 * the scanned glyphs. One score per face and weight over the whole layer, so a
 * block stays one face.
 */
export function scoreLayerFaces(
  doc: AdDoc,
  layer: TextLayer,
  faces: FaceOption[],
  env: RenderEnv,
  make: CanvasFactory,
  measure: CanvasRenderingContext2D,
): FaceScores | null {
  const plate = doc.layers[0];
  const seen = layer.source.style;
  const refs = layer.lines.map((l) => sourceCoverage(l, seen.fill, plate, doc, env, make));
  if (refs.every((r) => !r)) return null;
  const scores: FaceMatch[] = [];
  let total = 0;
  const script = layer.lines.map((l) => scriptOf(l.text)).find((s) => s !== 'latin');
  for (const face of faces.filter((f) => sameClass(f.family, seen.family) && (!script || (f.scripts ?? []).includes(script)))) {
    for (const w of nearWeights(face, seen.weight)) {
      const style = { ...seen, family: face.family, weight: w, italic: seen.italic && face.italic };
      let score = 0;
      let area = 0;
      layer.lines.forEach((l, i) => {
        const ref = refs[i];
        if (!ref) return;
        const got = textCoverage(l, style, calibrateLine(measure, l, style, env), make, env);
        if (!got) return;
        const a = (l.ink[2] - l.ink[0]) * (l.ink[3] - l.ink[1]);
        score += similarity(ref, got) * a;
        area += a;
      });
      scores.push({ family: face.family, weight: w, score: area ? score / area : 0 });
      total = Math.max(total, area);
    }
  }
  return { area: total, scores };
}

function bestOf(scores: FaceMatch[]): FaceMatch | null {
  return scores.reduce<FaceMatch | null>((best, s) => (!best || s.score > best.score ? s : best), null);
}

/** The face and weight that cover a layer's scanned glyphs best. */
export function matchLayerFace(
  doc: AdDoc,
  layer: TextLayer,
  faces: FaceOption[],
  env: RenderEnv,
  make: CanvasFactory,
  measure: CanvasRenderingContext2D,
): FaceMatch | null {
  const scored = scoreLayerFaces(doc, layer, faces, env, make, measure);
  return scored ? bestOf(scored.scores) : null;
}

/**
 * One face for layers the reader described alike (same class, weight and
 * slant): the face and weight with the best score across all of them, each
 * layer weighted by its ink. A line or two of small type is a noisy witness on
 * its own; body copy set in three faces is the louder mistake. A layer that
 * shares no candidate with the rest of its group keeps its own best.
 */
export function agreeFaces(entries: { id: string; group: string; faces: FaceScores }[]): Record<string, FaceMatch> {
  const key = (m: FaceMatch) => `${m.family}:${m.weight}`;
  const out: Record<string, FaceMatch> = {};
  const groups = new Map<string, typeof entries>();
  for (const e of entries) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  for (const members of groups.values()) {
    const common = members[0].faces.scores.map(key).filter((k) => members.every((m) => m.faces.scores.some((s) => key(s) === k)));
    let pick: string | null = null;
    let pickScore = -Infinity;
    for (const k of common) {
      let sum = 0;
      let area = 0;
      for (const m of members) {
        sum += (m.faces.scores.find((s) => key(s) === k) as FaceMatch).score * m.faces.area;
        area += m.faces.area;
      }
      const mean = area ? sum / area : 0;
      if (mean > pickScore) {
        pickScore = mean;
        pick = k;
      }
    }
    for (const m of members) {
      const chosen = (pick && m.faces.scores.find((s) => key(s) === pick)) || bestOf(m.faces.scores);
      if (chosen) out[m.id] = chosen;
    }
  }
  return out;
}
