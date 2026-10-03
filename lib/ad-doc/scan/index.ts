/**
 * The layer scan: one flat ad in, a layer document and its files out.
 *
 *   read      which copy is where (read.ts; the reader is injected)
 *   separate  the exact ink of every line, and each button's pill (separate.ts)
 *   rebuild   the background under all of it, as a patch over the source (plate.ts)
 *   un-mix    every line (and button) as an RGBA raster against that plate
 *   verify    lay the files back over the plate and measure against the source
 *
 * Pure apart from the reader: no database, no object storage. The job runner
 * stores what this returns.
 */
import { DOC_VERSION, adDocSchema, type AdDoc, type PlateLayer, type ScanReport } from '../types';
import { buildLayers, groupLines } from './group';
import { decode, encodeRgba, type Rect } from './image';
import { buildPlate, recomposite, unmix, type Lift, type Raster } from './plate';
import type { Reader } from './read';
import { separateAll, type FoundLine } from './separate';

export interface ScanFile {
  /** Relative to the document's folder. */
  path: string;
  body: Buffer;
  contentType: string;
}

export interface ScanOutput {
  doc: AdDoc;
  files: ScanFile[];
}

export interface ScanOptions {
  sourceImageId: string;
  /** Extension and type of the source as stored, e.g. ['png', 'image/png']. */
  source: { ext: string; contentType: string };
  reader: Reader;
  /** Called at each phase, before the work; the runner turns it into a heartbeat. */
  onPhase?: (phase: 'reading' | 'separating' | 'rebuilding' | 'verifying') => Promise<void>;
  /** Folder for this scan's files inside the document's, so a rescan never reuses a cached path. */
  assetPrefix?: string;
  /** Clock, for the report's timing. */
  now?: () => number;
}

export async function runScan(image: Buffer, opts: ScanOptions): Promise<ScanOutput> {
  const now = opts.now ?? Date.now;
  const at = (path: string) => (opts.assetPrefix ? `${opts.assetPrefix}/${path}` : path);
  const t0 = now();
  const phase = async (p: 'reading' | 'separating' | 'rebuilding' | 'verifying') => {
    if (opts.onPhase) await opts.onPhase(p);
  };

  await phase('reading');
  const img = await decode(image);
  const read = await opts.reader(image);

  await phase('separating');
  const { found, skipped } = separateAll(img, read.lines);
  const blocks = groupLines(found);

  await phase('rebuilding');
  const lifts: Lift[] = [];
  const owners: FoundLine[] = [];
  // Only a block's chosen button lifts its pill (groupLines keeps one); a second pill in the ad
  // stays in the plate and its label lifts as ordinary text. Rasters are named by layer and line.
  blocks.forEach((b, k) => {
    b.found.forEach((f, j) => {
      const pill = b.button === f ? (f.button as NonNullable<FoundLine['button']>) : null;
      lifts.push(
        pill
          ? { id: `t${k + 1}`, hard: f.hole, feather: 0, bg: pill.bg, color: pill.color, solid: pill.pill, texture: pill.busy }
          : { id: `t${k + 1}-${j + 1}`, hard: f.hole, feather: 0, bg: f.bg, color: f.color, texture: f.busy },
      );
      owners.push(f);
    });
  });
  const built = buildPlate(img, lifts);
  const rasters: Raster[] = [];
  const rasterOf = new Map<FoundLine, { asset: string; rect: Rect }>();
  const files: ScanFile[] = [{ path: at(`source.${opts.source.ext}`), body: image, contentType: opts.source.contentType }];
  for (let k = 0; k < lifts.length; k++) {
    const raster = unmix(img, built.plate, built, k, lifts[k]);
    if (!raster) continue;
    rasters.push(raster);
    const asset = at(`layers/${lifts[k].id}.webp`);
    rasterOf.set(owners[k], { asset, rect: raster.rect });
    const { x0, y0, x1, y1 } = raster.rect;
    files.push({ path: asset, body: await encodeRgba(raster.rgba, x1 - x0, y1 - y0), contentType: 'image/webp' });
  }
  const layers = buildLayers(blocks, rasterOf);

  const patches: PlateLayer['patches'] = [];
  if (built.patch) {
    const r = built.patch.rect;
    files.push({
      path: at('patch.webp'),
      body: await encodeRgba(built.patch.rgba, r.x1 - r.x0, r.y1 - r.y0),
      contentType: 'image/webp',
    });
    patches.push({ asset: at('patch.webp'), box: [r.x0, r.y0, r.x1, r.y1] });
  }

  await phase('verifying');
  const check = recomposite(img, built.plate, rasters);
  let lifted = 0;
  for (const m of built.weight) if (m > 0) lifted++;

  const warnings: string[] = [];
  for (const f of found) {
    if (f.busy) {
      warnings.push(`"${f.read.text}" sits on a photograph or texture; the background behind it was rebuilt from the texture around it.`);
    }
  }
  const scan: ScanReport = {
    reader: 'vision',
    model: read.model,
    seconds: Math.round((now() - t0) / 100) / 10,
    meanError: Math.round(check.meanError * 1000) / 1000,
    within2: Math.round(check.within2 * 100) / 100,
    lifted: Math.round((lifted / (img.w * img.h)) * 1000) / 10,
    skipped: skipped.map((s) => ({ text: s.read.text, reason: s.reason })),
    warnings,
  };
  const doc: AdDoc = adDocSchema.parse({
    v: DOC_VERSION,
    w: img.w,
    h: img.h,
    sourceImageId: opts.sourceImageId,
    layers: [
      { id: 'plate', kind: 'plate', name: 'Background', hidden: false, asset: at(`source.${opts.source.ext}`), patches },
      ...layers,
    ],
    scan,
  });
  return { doc, files };
}
